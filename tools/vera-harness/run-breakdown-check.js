'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadVera } = require('./source-loader')
const { RunBreakdown, UsageGroup, breakDown } = loadVera('RunBreakdown')

const flash = 'deepseek-flash'
const rates = [0.003, 0.15, 0.6]
const { ModelInvocation } = loadVera('harness/model/Inference')
const { ModelPricing, ModelRates } = loadVera('harness/model/Pricing')
const { RunTelemetry } = loadVera('RunTelemetry')
const pricing = tariff => new ModelPricing('https://api.deepseek.com', flash, () => 0, () => new ModelRates(...tariff))
const priced = pricing(rates)
const unpriced = new ModelPricing('', '')
function side(purpose, { model = flash, onPhone = false, ok = true, repair = false, ms = 14,
  inputTokens = 130, cachedTokens = 30, outputTokens = 20, outcome = ok ? 'ok' : 'failed' } = {}) {
  const call = new ModelInvocation()
  Object.assign(call, { purpose, model, repair, outcome, location: onPhone ? 'local' : 'cloud', dispatch: 1 })
  Object.assign(call.usage, { inputTokens, cachedTokens, outputTokens })
  if (ms >= 0) Object.assign(call.timings, { sentAt: 1, endAt: 1 + ms })
  return call
}
const selector = (fields = {}) => ({
  backend: 'typesafe', model: 'jev-latest', ms: 5, finished: true, requests: 1,
  ok: true, cancelled: false, inputTokens: 2000, cacheHitTokens: 0, outputTokens: 10,
  estimatedUsd: 0.000084, partial: false, ...fields
})
const row = (run, label, model = flash) => {
  const group = run.groups.find(item => item.label === label && item.model === model)
  assert.ok(group instanceof UsageGroup, `missing ${label} (${model})`)
  return group
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`)

test('no model work means no groups, no writer tokens and a known zero cost', () => {
  const run = breakDown([], [], [], unpriced)
  assert.ok(run instanceof RunBreakdown)
  assert.deepEqual(run.groups, [])
  assert.deepEqual([run.writerCalls, run.writerOutput, run.costKnown], [0, 0, true])
  assert.deepEqual([run.reason, run.features, run.preserved], ['', [], false])
  run.features.push('live data')
  assert.deepEqual(new RunBreakdown().features, [])
})

test('planner, text filling and live-source lookup are not executable code requests', () => {
  const calls = [side('Plan of needs'), side('Plan of needs, thinking'), side('Text for the blocks'), side('Live source')]
  const run = breakDown(calls, [selector()], [], priced)
  const planner = row(run, 'Planner')
  const content = row(run, 'Content')
  const choice = row(run, 'Selector', 'jev-latest')
  assert.deepEqual([planner.calls, planner.ms, planner.input, planner.cached, planner.output], [2, 28, 260, 60, 40])
  near(planner.usd, (60 * 0.003 + 200 * 0.15 + 40 * 0.6) / 1e6)
  assert.equal(content.calls, 2)
  assert.equal(choice.usd, 0.000084, 'use the price reported by the selector boundary')
  assert.deepEqual([run.writerCalls, run.writerOutput, run.costKnown], [0, 0, true])
})

test('exact observed code purposes count, including repairs; lookalikes stay unclassified', () => {
  const writer = ['A section of its own', 'A section of its own, thinking', 'A compact section',
    'A compact section, thinking', 'Function bodies for the blocks', 'gen']
  const repair = ['A compact section edit', 'A compact section edit, thinking',
    'A compact section rewrite', 'A compact section rewrite, thinking']
  const calls = [...writer, ...repair, 'A section of its own, please write code'].map(purpose => side(purpose))
  const run = breakDown(calls, [], [], priced)
  assert.equal(row(run, 'Writer').calls, writer.length)
  assert.equal(row(run, 'Repair').calls, repair.length)
  assert.equal(row(run, 'Other').calls, 1)
  assert.equal(row(run, 'Other').partial, true)
  assert.deepEqual([run.writerCalls, run.writerOutput], [10, 200])
})

test('explicit repair metadata overrides a shared first-pass purpose', () => {
  const calls = [side('Function bodies for the blocks'), side('Function bodies for the blocks', { repair: true })]
  const run = breakDown(calls, [], [], priced)
  assert.deepEqual([row(run, 'Writer').calls, row(run, 'Repair').calls, run.writerCalls, run.writerOutput], [1, 1, 2, 40])
})

test('whole-program calls include tool rounds once, regardless of the later compile result', () => {
  const calls = [side('Plan of needs')]
  const turns = [
    side('gen', { ms: 30, inputTokens: 80, cachedTokens: 40, outputTokens: 20 }),
    side('gen', { ms: 30, inputTokens: 80, cachedTokens: 40, outputTokens: 20 }),
    side('gen', { ms: 40, inputTokens: 80, cachedTokens: 60, outputTokens: 30 }),
    side('gen', { repair: true, ms: 67, inputTokens: 360, cachedTokens: 50, outputTokens: 55 }),
    side('gen', { repair: true, ms: 42, ok: false, inputTokens: -1, cachedTokens: -1, outputTokens: -1 })
  ]
  const run = breakDown(calls, [], turns, priced)
  const writer = row(run, 'Writer')
  const repair = row(run, 'Repair')
  assert.deepEqual([writer.calls, writer.ms, writer.output, writer.failed, writer.partial], [3, 100, 70, 0, false])
  assert.deepEqual([repair.calls, repair.ms, repair.output, repair.failed, repair.partial], [2, 109, 55, 1, true])
  near(writer.usd, (140 * 0.003 + 100 * 0.15 + 70 * 0.6) / 1e6)
  near(repair.usd, (50 * 0.003 + 310 * 0.15 + 55 * 0.6) / 1e6)
  assert.deepEqual([run.writerCalls, run.writerOutput, run.costKnown], [5, 125, false])
})

test('a failed or cancelled repair still counts each dispatched follow-up in the right group', () => {
  for (const outcome of ['failed', 'cancelled']) {
    const final = side('gen', { repair: true, outcome, inputTokens: -1, cachedTokens: -1, outputTokens: -1 })
    const run = breakDown([], [], [side('gen'), side('gen', { repair: true }), final], priced)
    assert.equal(row(run, 'Writer').calls, 1)
    assert.equal(row(run, 'Repair').calls, 2)
    assert.equal(row(run, 'Repair').failed, outcome === 'failed' ? 1 : 0)
    assert.equal(run.costKnown, false)
  }
})

test('failed side calls keep measured elapsed time and do not turn missing tokens into zeros', () => {
  const failed = Object.freeze(side('Function bodies for the blocks', {
    ok: false, ms: 30, inputTokens: 0, cachedTokens: 0, outputTokens: 0
  }))
  const run = breakDown(Object.freeze([failed]), [], [], priced)
  const group = row(run, 'Writer')
  assert.deepEqual([group.calls, group.ms, group.input, group.cached, group.output, group.usd], [1, 30, -1, -1, -1, -1])
  assert.deepEqual([group.failed, group.partial, run.writerCalls, run.writerOutput, run.costKnown], [1, true, 1, -1, false])
})

test('count a request with no attempt snapshot without inventing timing, usage or failure', () => {
  const call = side('gen', { outcome: 'cancelled', ms: -1, inputTokens: -1, cachedTokens: -1, outputTokens: -1 })
  const run = breakDown([side('Plan of needs')], [], [call], priced)
  const writer = row(run, 'Writer')
  assert.deepEqual([writer.calls, writer.ms, writer.output, writer.usd, writer.failed, writer.partial], [1, -1, -1, -1, 0, true])
  assert.deepEqual([run.writerCalls, run.writerOutput, run.costKnown], [1, -1, false])
  const telemetry = new RunTelemetry(priced)
  telemetry.beginAttempt()
  call.dispatch = 0
  telemetry.recordWriter([call, side('gen', { outcome: 'rejected' })])
  assert.equal(breakDown([], [], telemetry.writerInvocations, priced).writerCalls, 0,
    'an attempt started without dispatch is not a request')
})

test('selector retries count as requests, while failed invocations and cancellation stay distinct', () => {
  const cloud = { backend: 'llm', model: flash }
  const selectors = [selector({ ...cloud, requests: 3, inputTokens: 180, cacheHitTokens: 80, outputTokens: 2,
    estimatedUsd: 0.00001644, partial: true }),
    selector({ ...cloud, requests: 2, ok: false, ms: 25, inputTokens: -1, cacheHitTokens: -1, outputTokens: -1,
      estimatedUsd: -1, partial: true }),
    selector({ ...cloud, requests: 1, ok: false, ms: 12, cancelled: true, finished: false, inputTokens: -1,
      cacheHitTokens: -1, outputTokens: -1, estimatedUsd: -1, partial: true }),
    selector({ requests: 0, ok: false, inputTokens: -1, cacheHitTokens: -1, outputTokens: -1, estimatedUsd: -1 }),
    selector({ backend: 'local-experimental', model: 'local-jev', requests: 0, ms: 0,
      inputTokens: 0, cacheHitTokens: 0, outputTokens: 0, estimatedUsd: 0 })]
  const run = breakDown([], selectors, [], priced)
  const proxy = row(run, 'Selector')
  const noKey = row(run, 'Selector', 'jev-latest')
  const local = row(run, 'Selector', 'local-jev')
  assert.deepEqual([proxy.calls, proxy.ms, proxy.failed, proxy.input, proxy.cached, proxy.output], [6, 42, 1, 180, 80, 2])
  assert.deepEqual([proxy.usd, proxy.partial, run.costKnown, run.writerCalls], [0.00001644, true, false, 0])
  assert.deepEqual([local.calls, local.ms, local.usd, local.partial], [1, 0, 0, false])
  assert.deepEqual([noKey.calls, noKey.failed, noKey.usd], [0, 1, 0])
})

test('known selector cost is kept even when the answer was incomplete', () => {
  const run = breakDown([], [selector({ ok: false })], [], unpriced)
  const group = row(run, 'Selector', 'jev-latest')
  assert.deepEqual([group.failed, group.usd, group.partial, run.costKnown], [1, 0.000084, false, true])
})

test('local code is free even with missing usage, but its cloud planner is not', () => {
  const local = 'local-writer'
  const calls = [side('Plan of needs'), side('A section of its own', { model: local, onPhone: true })]
  const writers = [side('gen', { model: local, onPhone: true, inputTokens: 0, cachedTokens: 0, outputTokens: 0 })]
  const run = breakDown(calls, [], writers, priced)
  const writer = row(run, 'Writer', local)
  assert.ok(row(run, 'Planner').usd > 0)
  assert.deepEqual([writer.calls, writer.output, writer.usd, writer.partial, run.costKnown], [2, 20, 0, true, true])
  const unknown = breakDown(calls, [], writers, unpriced)
  assert.deepEqual([row(unknown, 'Planner').usd, unknown.costKnown], [-1, false])
})

test('invalid cache counts, rates and unrelated models never receive an invented tariff', () => {
  for (const [call, tariff] of [[side('Text for the blocks', { cachedTokens: 131 }), rates],
    [side('Text for the blocks'), [rates[0], rates[1]]],
    [side('Text for the blocks'), [rates[0], NaN, rates[2]]],
    [side('Text for the blocks', { model: 'different-model' }), rates]]) {
    const run = breakDown([call], [], [], pricing(tariff))
    const group = row(run, 'Content', call.model)
    assert.deepEqual([group.input, group.output, group.usd, group.partial, run.costKnown], [130, 20, -1, true, false])
  }
})
