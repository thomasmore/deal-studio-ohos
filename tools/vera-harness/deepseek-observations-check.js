'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {test} = require('node:test')
const {setImmediate: immediate} = require('node:timers/promises')
const {loadVera} = require('./source-loader')

// Register the native and file stand-ins before source-loader caches the imports.
const noop = () => {}
const native = {
  llamaChatInit: async () => true,
  llamaChatRun: async () => { throw new Error('unexpected native chat run') },
  llamaChatStop: noop,
  llamaChatFree: noop
}
const previousModules = globalThis.__veraModules
globalThis.__veraModules = {
  ...previousModules,
  'libllama.so': {default: native},
  '@kit.ArkTS': {util: {TextDecoder: {create: () => {
    const decoder = new TextDecoder()
    return {decodeToString: (bytes, options) => decoder.decode(bytes, options)}
  }}}},
  '@kit.CoreFileKit': {fileIo: {statSync(file) {
    const LOCAL_MODEL = localModelConfig.release
    const adapter = LOCAL_MODEL.adapters.find(a => String(file).endsWith('/' + a.file))
    return {size: adapter ? adapter.bytes : LOCAL_MODEL.bytes}
  }}}
}
const {localModelConfig} = loadVera('harness/model/local/LocalModelConfig')
const {localModelRuntime} = loadVera('harness/model/local/LocalModel')
const {ModelGateway, ModelSettings} = loadVera('harness/model/ModelGateway')
const {OperationController} = loadVera('OperationCancellation')
const {GenerationRequest, CodeGenHarness} = loadVera('harness/CodeGenHarness')
const {ToolLoopObserver} = loadVera('harness/ToolContract')
const {RunTelemetry} = loadVera('RunTelemetry')
const {appAgentHost} = loadVera('agent/AgentAppHost')
const {appBlockCalls} = loadVera('SectionFillApp')
const {createCodeWriter} = loadVera('codewriter/routing/CodeWriter')
const {settings} = loadVera('SettingsStore')
const {SectionInitialRequest, SectionWriterRequest} = loadVera('codewriter/routing/CodeRequestRouter')
if (previousModules === undefined) delete globalThis.__veraModules
else globalThis.__veraModules = previousModules

const cancelled = {name: 'OperationCancelledError'}
const usage = {prompt_tokens: 19, prompt_cache_hit_tokens: 5, completion_tokens: 7}
const typedLocalDispatch = ['A section of its own', 'stub-local', true, false, -1, -1, -1]

function deferred() {
  let resolve
  let reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return {promise, resolve, reject}
}

function fixture(t) {
  t.mock.method(settings, 'hasApiKey', () => true)
  t.mock.method(settings, 'hasCloudKey', () => true)
  t.mock.method(settings, 'getApiKey', () => 'stub')
  t.mock.method(settings, 'getCloudModel', () => 'stub-cloud')
  t.mock.method(settings, 'getBaseUrl', () => 'https://unused.invalid')
  t.mock.method(settings, 'useLocalModel', () => false)
  t.mock.method(settings, 'hasExaKey', () => false)
  const queued = []
  const previous = globalThis.__veraHttp
  t.after(() => {
    if (previous === undefined) delete globalThis.__veraHttp
    else globalThis.__veraHttp = previous
  })
  globalThis.__veraHttp = () => {
    assert.ok(queued.length, 'unexpected extra HTTP request')
    const next = queued.shift()
    return {
      on(_event, receive) { next.receive = receive },
      off() {},
      destroy() {},
      requestInStream() { next.started.resolve(); return next.reply.promise }
    }
  }
  return {
    nextRequest() {
      const started = deferred(), reply = deferred()
      const next = {started, reply, emit(frame) {
        next.receive(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n').buffer)
      }}
      queued.push(next)
      return next
    }
  }
}

function localFixture(t) {
  fixture(t)
  settings.useLocalModel.mock.mockImplementation(() => true)
  t.mock.method(settings, 'getModel', () => 'stub-local')
  const config = fs.readFileSync(path.join(__dirname, '../../entry/src/main/resources/rawfile/local-model.json'), 'utf8')
  assert.equal(localModelConfig.load({resourceManager: {getRawFileContentSync: () => Buffer.from(config)}}), '')
  localModelRuntime.init('/data/files')
  t.after(() => localModelRuntime.release(() => false))
}

// The page gives each run its own gateway and records the completed writer turns from the tool loop.
function session() {
  const owner = new OperationController()
  const telemetry = new RunTelemetry()
  const gateway = new ModelGateway(new ModelSettings(settings), (source, call) => {
    if (source === 'sketch' || source === 'template') telemetry.recordSide([call])
  })
  const observer = new ToolLoopObserver()
  observer.onInvocation = call => telemetry.recordWriter([call])
  const host = appAgentHost(noop, noop, () => false, '', '', owner, gateway)
  const blocks = appBlockCalls(false, noop, () => false, owner, undefined, gateway)
  return {
    owner, gateway, telemetry, host, blocks,
    write: () => createCodeWriter(gateway, owner)(codeTask()),
    generate: (toolsOff = false) => {
      const request = new GenerationRequest()
      request.userPrompt = 'Write a program'
      request.toolsOff = toolsOff
      return new CodeGenHarness(gateway, false).run(request, noop, observer, owner)
    }
  }
}

function codeTask() {
  const request = new SectionInitialRequest(100)
  request.section = new SectionWriterRequest()
  request.section.prompt = 'Write a section'
  return request
}

function sideCalls({gateway, telemetry}) {
  const pending = gateway.unfinishedInvocations().filter(c => c.purpose !== 'gen')
  return [...telemetry.sideInvocations, ...pending].sort((a, b) => a.dispatch - b.dispatch)
}

function observed(run) {
  return sideCalls(run).map(c => [c.purpose, c.model, c.location === 'local', c.isOk(),
    c.usage.inputTokens, c.usage.cachedTokens, c.usage.outputTokens])
}

function turns({gateway, telemetry}) {
  return telemetry.writerCalls + gateway.unfinishedInvocations().filter(c => c.purpose === 'gen').length
}

test('a cloud client that fails before dispatch does not count as a model call', async t => {
  fixture(t)
  globalThis.__veraHttp = () => { throw Error('client setup failed') }
  const run = session()
  assert.equal((await run.write()).text, null)
  assert.deepEqual(sideCalls(run), [])
  assert.equal(turns(run), 0)
})

test('side calls appear at dispatch, retain reported usage on failure, and keep snapshots stable', {timeout: 3000}, async t => {
  const {nextRequest} = fixture(t)
  const run = session(), other = session()
  const typed = nextRequest()
  const code = run.write()
  await typed.started.promise
  const before = sideCalls(run)
  assert.deepEqual(observed(run), [['A section of its own', 'stub-cloud', false, false, -1, -1, -1]])
  assert.deepEqual(sideCalls(other), [])

  const plan = nextRequest()
  const planning = run.host.askPlan('s', 'u', noop, true)
  const planFailure = assert.rejects(planning, /offline/)
  await plan.started.promise
  const content = nextRequest()
  const writing = other.blocks.content('s', 'u', 100)
  await content.started.promise
  content.emit({choices: [{delta: {content: 'answer'}, finish_reason: 'stop'}], usage})
  content.reply.resolve(200)
  assert.equal(await writing, 'answer')
  plan.reply.reject(new Error('offline'))
  typed.emit({usage})
  typed.reply.resolve(503)
  assert.equal((await code).text, null, 'the typed writer keeps its normal fallback')
  await planFailure
  assert.deepEqual(observed(run), [
    ['A section of its own', 'stub-cloud', false, false, 19, 5, 7],
    ['Plan of needs, thinking', 'stub-cloud', false, false, -1, -1, -1]
  ])
  assert.deepEqual(observed(other), [['Text for the blocks', 'stub-cloud', false, true, 19, 5, 7]])
  assert.equal(sideCalls(run).length + sideCalls(other).length, 3)
  assert.equal(before[0].usage.inputTokens, -1, 'old snapshots are not updated in place')
})

test('stop preserves the usage already streamed and ignores late replies', {timeout: 3000}, async t => {
  const {nextRequest} = fixture(t)
  const run = session()
  const stopped = nextRequest()
  let atStop
  const planning = run.host.askPlan('s', 'u', () => {
    run.owner.cancel()
    atStop = observed(run)
  }, false)
  const rejected = assert.rejects(planning, cancelled)
  await stopped.started.promise
  stopped.emit({choices: [{delta: {content: 'partial'}}], usage})
  assert.deepEqual(atStop, [['Plan of needs', 'stub-cloud', false, false, 19, 5, 7]])
  await rejected
  stopped.emit({usage: {prompt_tokens: 99}})
  stopped.reply.resolve(200)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(observed(run), atStop)
  await assert.rejects(run.blocks.content('s', 'u', 100), cancelled)
  assert.deepEqual(observed(run), atStop)
})

test('typed local dispatch is observed and native usage is attached on completion', {timeout: 3000}, async t => {
  localFixture(t)
  const started = deferred(), reply = deferred()
  t.mock.method(native, 'llamaChatRun', () => {
    started.resolve()
    return reply.promise
  })
  const run = session()
  const writing = run.write()
  await started.promise
  assert.deepEqual(observed(run), [typedLocalDispatch])
  reply.resolve({text: 'answer', finish: 'stop', error: '', inputTokens: 11, cachedTokens: 4, outputTokens: 3,
    prefillMs: 1, decodeMs: 1})
  assert.equal((await writing).text, 'answer')
  assert.deepEqual(observed(run), [['A section of its own', 'stub-local', true, true, 11, 4, 3]])
})

function localCounts(run) {
  return [observed(run), turns(run)]
}

for (const [kind, invoke, one] of [
  ['typed local side call', run => run.write(), [[typedLocalDispatch], 0]],
  ['default local conversation', run => run.generate(true), [[], 1]]
]) {
  const none = [[], 0]
  test(`${kind} counts the native start, not a cancelled queued request`, {timeout: 3000}, async t => {
    localFixture(t)
    const active = session(), queued = session()
    const started = deferred(), reply = deferred()
    const run = t.mock.method(native, 'llamaChatRun', () => {
      started.resolve(localCounts(active))
      return reply.promise
    })
    const stop = t.mock.method(native, 'llamaChatStop')
    const finish = () => reply.resolve({text: '', finish: 'cancelled', error: '',
      inputTokens: 0, cachedTokens: 0, outputTokens: 0, prefillMs: 0, decodeMs: 0})
    const running = invoke(active)
    try {
      const atStart = await Promise.race([started.promise, running.then(() => assert.fail('expected a native chat start'))])
      const waiting = invoke(queued)
      waiting.catch(noop) // Check the rejection after cancellation, not during the event-loop turn below.
      await immediate() // Let the second writer reach the queue while the native reply is held.
      const whileWaiting = localCounts(queued)
      const rejected = Promise.all([assert.rejects(waiting, cancelled), assert.rejects(running, cancelled)])
      queued.owner.cancel()
      const stopsAfterWaitingCancel = stop.mock.callCount()
      active.owner.cancel()
      finish()
      await rejected
      await localModelRuntime.release(() => true) // With local mode on, this only drains the queue.
      assert.deepEqual(atStart, one, 'the count is already visible at native entry')
      assert.deepEqual(whileWaiting, none, 'a queued request does not count before cancellation')
      assert.deepEqual(localCounts(queued), none, 'the cancelled queued request never counts')
      assert.deepEqual(localCounts(active), one, 'cancellation neither erases nor duplicates the native start')
      assert.equal(run.mock.callCount(), 1)
      assert.equal(stopsAfterWaitingCancel, 0, 'cancelling the queued request does not stop the running one')
      assert.equal(stop.mock.callCount(), 1)
    } finally {
      finish()
    }
  })

  test(`${kind} does not count while loading or on model load failure`, {timeout: 3000}, async t => {
    localFixture(t)
    const current = session()
    const loading = deferred(), loaded = deferred()
    t.mock.method(native, 'llamaChatInit', () => {
      loading.resolve(localCounts(current))
      return loaded.promise
    })
    const run = t.mock.method(native, 'llamaChatRun')
    const request = invoke(current)
    const whileLoading = await Promise.race([loading.promise, request.then(() => assert.fail('expected native model init'))])
    loaded.resolve(false)
    if (kind === 'typed local side call') {
      assert.equal((await request).text, null, 'the typed writer keeps its fallback')
    } else {
      await assert.rejects(request, /on-device model did not load/)
    }
    assert.equal(run.mock.callCount(), 0)
    assert.deepEqual(whileLoading, none, 'model init is not a dispatch')
    assert.deepEqual(localCounts(current), none, 'failed model init never counts')
    assert.deepEqual(current.gateway.unfinishedInvocations(), [])
  })
}

test('conversation counts include a dispatched follow-up without a final result', {timeout: 3000}, async t => {
  const {nextRequest} = fixture(t)
  const run = session(), other = session()
  const first = nextRequest()
  const workflow = run.generate()
  const rejected = assert.rejects(workflow, cancelled)
  await first.started.promise
  assert.equal(turns(run), 1)
  assert.equal(turns(other), 0)
  const followup = nextRequest()
  first.emit({choices: [{delta: {tool_calls: [{index: 0, id: 'tool', function: {name: 'unknown', arguments: '{}'}}]},
    finish_reason: 'tool_calls'}], usage})
  first.reply.resolve(200)
  await followup.started.promise
  assert.equal(turns(run), 2)
  run.owner.cancel()
  await rejected
  followup.reply.resolve(200)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(turns(run), 2)
  assert.deepEqual(sideCalls(run), [], 'conversation turns are not also side calls')
  other.owner.cancel()
  const aborted = other.generate()
  await assert.rejects(aborted, cancelled)
  assert.equal(turns(other), 0)
})
