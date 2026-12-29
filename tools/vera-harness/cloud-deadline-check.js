'use strict'
// Run with Node and VERA_TYPESCRIPT_PATH, like deepseek-guard-check.js. No network or real timers.
const assert = require('node:assert/strict')
const {test} = require('node:test')
const {loadVera} = require('./source-loader')
const {OperationController} = loadVera('OperationCancellation')
const {InferenceExecutionError, InferenceOptions, InferencePrompt} = loadVera('harness/model/Inference')
const {ChatEndpoint} = loadVera('harness/model/cloud/ChatEndpoint')
const {ChatCompletionsTransport} = loadVera('harness/model/cloud/ChatCompletionsTransport')

const endpoint = new ChatEndpoint('https://x.invalid', 'key', 'model', 'Cloud', 'openai', '')
const prompt = InferencePrompt.withSystemUser('s', 'u')
const flush = () => new Promise(resolve => setImmediate(resolve))
const isExpiry = error => error instanceof InferenceExecutionError && error.message === 'Cloud request failed: deadline exceeded'

function fixture(t, deadlineMs, send) {
  const clients = [], timers = [], text = []
  const controller = new OperationController()
  let subscriptions = 0
  const cancellation = {
    isCancelled: () => controller.isCancelled(),
    onCancel(callback) {
      subscriptions++
      const off = controller.onCancel(callback)
      return () => { subscriptions--; off() }
    }
  }
  const transport = new ChatCompletionsTransport(endpoint)
  const options = new InferenceOptions(5, false)
  options.deadlineMs = deadlineMs
  options.observer = {onText: piece => text.push(piece), onReasoning() {}, onActivity() {}}
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    const timer = {callback, ms, cleared: false}
    timers.push(timer)
    return timer
  })
  t.mock.method(globalThis, 'clearTimeout', timer => { timer.cleared = true })
  const original = Object.getOwnPropertyDescriptor(globalThis, '__veraHttp')
  globalThis.__veraHttp = () => {
    const client = {
      detached: 0, destroyed: 0,
      on(_event, listener) { this.listener = listener },
      off() { this.detached++ },
      destroy() { this.destroyed++ },
      requestInStream(_url, controls) { this.controls = controls; return send(clients.length) },
      emit(piece) {
        const line = 'data: ' + JSON.stringify({choices: [{delta: {content: piece}}]}) + '\n'
        this.listener(new TextEncoder().encode(line).buffer)
      }
    }
    clients.push(client)
    return client
  }
  t.after(() => {
    if (original) Object.defineProperty(globalThis, '__veraHttp', original)
    else delete globalThis.__veraHttp
  })
  return {
    clients, timers, text, options,
    start: (withCancellation = true) => transport.complete(prompt, options, withCancellation ? cancellation : undefined),
    cancel: () => controller.cancel(),
    assertClean() {
      assert.equal(subscriptions, 0)
      assert.ok(timers.every(timer => timer.cleared), 'clear all timer handles')
      for (const client of clients) {
        assert.equal(client.detached, 1)
        assert.equal(client.destroyed, 1)
      }
    }
  }
}

test('expires and closes an in-flight SSE request before native settlement', async t => {
  let rejectNative
  const pending = new Promise((_, reject) => { rejectNative = reject })
  const f = fixture(t, 150, () => pending)
  const finished = assert.rejects(f.start(false), isExpiry)
  await flush()
  const [client] = f.clients
  assert.equal(client.controls.connectTimeout, f.options.connectTimeoutMs)
  assert.equal(client.controls.readTimeout, f.options.readTimeoutMs)
  client.emit('before')
  const [expiry] = f.timers
  assert.equal(expiry.ms, 150)
  expiry.callback()
  client.emit('queued after expiry')
  await finished
  f.assertClean()
  client.emit('late')
  rejectNative(new Error('late native rejection'))
  await flush()
  assert.deepEqual(f.text, ['before'])
  f.assertClean()
})

test('cleans up the in-flight deadline on completion, failure and cancellation', async t => {
  for (const exit of ['success', 'sync failure', 'cancel']) {
    await t.test(exit, async t => {
      const f = fixture(t, 100, () => {
        if (exit === 'sync failure') throw new Error('native setup failed')
        return exit === 'success' ? Promise.resolve(200) : new Promise(() => {})
      })
      const result = f.start()
      if (exit === 'success') await result
      if (exit === 'sync failure') await assert.rejects(result, /native setup failed/)
      if (exit === 'cancel') {
        const cancelled = assert.rejects(result, {name: 'OperationCancelledError'})
        await flush()
        f.cancel()
        await cancelled
      }
      assert.equal(f.clients.length, 1)
      assert.equal(f.timers.length, 1)
      f.assertClean()
    })
  }
})

test('shares the original deadline across a 429 retry and its backoff', async t => {
  const f = fixture(t, 650, attempt => attempt === 1 ? Promise.resolve(429) : new Promise(() => {}))
  f.options.retryLimit = 2
  const finished = assert.rejects(f.start(), isExpiry)
  await flush()
  assert.deepEqual(f.timers.map(timer => timer.ms), [650, 500])
  assert.equal(f.timers[0].cleared, false)
  f.timers[1].callback()
  await flush()
  assert.equal(f.clients.length, 2)
  assert.deepEqual(f.timers.map(timer => timer.ms), [650, 500], 'the retry must not start another deadline timer')
  f.timers[0].callback()
  await finished
  f.assertClean()
})

test('stops retry backoff on timeout or caller cancellation', async t => {
  await t.test('deadline expires during backoff', async t => {
    const f = fixture(t, 400, () => Promise.resolve(429))
    f.options.retryLimit = 2
    const finished = assert.rejects(f.start(), isExpiry)
    await flush()
    assert.deepEqual(f.timers.map(timer => timer.ms), [400, 500])
    f.timers[0].callback()
    await finished
    await flush()
    assert.equal(f.clients.length, 1)
    f.assertClean()
  })
  await t.test('cancellation', async t => {
    const f = fixture(t, 600, () => Promise.resolve(429))
    f.options.retryLimit = 2
    const cancelled = assert.rejects(f.start(), {name: 'OperationCancelledError'})
    await flush()
    assert.deepEqual(f.timers.map(timer => timer.ms), [600, 500])
    f.cancel()
    await cancelled
    assert.equal(f.clients.length, 1)
    f.assertClean()
  })
})
