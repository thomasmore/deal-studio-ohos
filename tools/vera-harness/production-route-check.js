'use strict'
// Exercise the app's paired block callbacks and the atomic host with identical helper replies.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const {loadVera} = require('./codeask-test-loader')
const {asPlan} = require('./needs-lib')
const {AgentHost} = loadVera('agent/AgentHost')
const {AgentRequest} = loadVera('agent/VeraAgent')
const {modelUnreachableError} = loadVera('ModelUnreachable')
const route = loadVera('agent/VeraBuildRoute')
const fixture = file => fs.readFileSync(path.join(__dirname, 'compose', 'sections-beach', file), 'utf8')

async function exercise(scenario, paired) {
  const request = new route.RouteRequest()
  const agent = new AgentRequest()
  request.agent = agent
  agent.prompt = 'Beach packing checklist'
  agent.widget = scenario === 'widget'
  const host = new AgentHost()
  const trace = []
  host.language = 'VERA-L'
  if (scenario === 'resume-cancel') {
    host.fillBlocks = async () => { throw Object.assign(new Error('cancelled'), {name: 'OperationCancelledError'}) }
  }
  if (paired) {
    host.prepareBlocks = async () => ({writes: scenario === 'blocks' || scenario === 'resume-cancel'})
    host.resumeBlocks = async (_, blocks) => host.fillBlocks(blocks)
  }
  host.status = status => trace.push(['status', status])
  host.preview = bytes => trace.push(['preview', bytes])
  host.lookup = async need => { trace.push(['lookup', need]); return '' }
  host.askCode = async (...args) => { trace.push(['writer', ...args]); return '' }
  host.askPlan = async () => {
    trace.push(['plan'])
    if (scenario === 'offline') throw modelUnreachableError('planner unavailable')
    if (scenario === 'cancel') throw Object.assign(new Error('cancelled'), {name: 'OperationCancelledError'})
    if (agent.widget) return 'unusable'
    const sketch = JSON.parse(fixture('sketch.json'))
    // The checklist owns its count and progress. The old recording also asked for two separate
    // zero-valued figures and used retired within.value votes to eliminate them.
    sketch.values = []
    sketch.other = scenario === 'done' ? [] : ['Calculate the weight of the packed items']
    return asPlan(JSON.stringify(sketch))
  }
  host.askJev = async body => {
    trace.push(['jev', body])
    const {questions} = JSON.parse(body)
    if (questions['does.0']) {
      assert.match(questions['does.0'].instructions, /checklist/)
      const answers = {'does.0': {probabilities: {yes: 1, no: 0}}}
      if (scenario !== 'done') {
        assert.match(questions['does.1'].instructions, /weight/)
        answers['does.1'] = {probabilities: {yes: 0, no: 1}}
      }
      return JSON.stringify({answers})
    }
    const recorded = JSON.parse(fixture('jev-answer.json')).answers
    assert.ok(questions['functional.need.0']?.criteria.checklist)
    assert.ok(questions['functional.data.0']?.criteria.written)
    return JSON.stringify({answers: {
      theme: recorded.theme, real_data: recorded.real_data,
      'functional.need.0': recorded['ready.0'], 'functional.data.0': recorded['whose.0']
    }})
  }
  let result
  if (paired && route.prepareScreen && ['hole', 'blocks', 'widget', 'done'].includes(scenario)) {
    const prepared = await route.prepareScreen(request, host)
    const phase = agent.widget ? 'whole' : scenario === 'done' ? 'done' : 'agent'
    assert.equal(prepared.phase, phase)
    if (phase === 'agent') assert.equal(prepared.agent.phase, scenario)
    assert.ok(!trace.some(([role]) => role === 'writer'), 'preparation must stop before writing')
    const before = trace.length
    result = await route.resumeScreen(prepared, host)
    assert.ok(!trace.slice(before).some(([role]) => role === 'plan'), 'resume must not restart planning')
    if (scenario === 'blocks') assert.ok(trace.slice(before).some(([role]) => role === 'jev'))
    assert.equal(prepared.phase, phase, 'resume must leave the checkpoint reusable')
  } else {
    result = await route.buildScreen(request, host)
  }
  const writers = trace.filter(event => event[0] === 'writer')
  if (scenario === 'offline' || scenario.endsWith('cancel')) {
    assert.equal(result.kind, scenario === 'offline' ? route.OUTCOME_NOT_BUILT : route.OUTCOME_CANCELLED)
    if (scenario === 'offline') assert.equal(result.reason, 'planner unavailable')
    assert.ok(!trace.some(([role]) => role === 'lookup' || role === 'writer'))
  } else if (agent.widget) {
    assert.match(writers[0].join(' '), /small widget inside a chat reply/)
  } else {
    assert.deepEqual(result.agent.blocks, ['checklist'])
    if (scenario === 'done') {
      assert.equal(result.kind, route.OUTCOME_AGENT)
      assert.equal(writers.length, 0)
    } else assert.ok(result.agent.custom && writers.length)
    assert.equal(trace.filter(([role]) => role === 'preview').length, 3)
  }
  return {trace, kind: result.kind, reason: result.reason, source: result.agent?.source}
}

;(async () => {
  // Optional upstream ETS root runs the same cases against the pre-refactor implementation.
  const upstream = process.argv[2]
  const scenarios = ['offline', 'cancel', 'widget', 'hole', 'blocks', 'done', 'resume-cancel']
  const fingerprints = {}
  for (const scenario of scenarios) {
    const expected = await exercise(scenario, false)
    const actual = await exercise(scenario, true)
    assert.deepEqual(actual, expected, scenario)
    fingerprints[scenario] = createHash('sha256').update(JSON.stringify(actual)).digest('hex')
  }
  if (upstream) {
    const base = spawnSync(process.execPath, [__filename], {encoding: 'utf8',
      env: {...process.env, VERA_SOURCE_ROOT: path.resolve(upstream), VERA_PARITY_PROVIDER: 'legacy'}})
    assert.equal(base.status, 0, base.stderr)
    assert.deepEqual(fingerprints, JSON.parse(base.stdout.trim().split('\n').pop()))
  }
  console.log(JSON.stringify(fingerprints))
})().catch(error => { console.error(error); process.exitCode = 1 })
