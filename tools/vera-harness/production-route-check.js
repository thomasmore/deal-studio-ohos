'use strict'
// Exercise the app's paired block callbacks and the atomic host with identical helper replies.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const {loadVera} = require('./codeask-test-loader')
const {asPlan} = require('./needs-lib')
const {UI} = require('./record-ui')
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

async function verifyWidgetClaims(paired, hasClock) {
  const request = new route.RouteRequest()
  request.agent = new AgentRequest()
  request.agent.widget = true
  const content = 'Pack a passport and charger'
  const need = hasClock ? 'Show elapsed time' : content
  request.agent.prompt = need
  const host = new AgentHost()
  host.language = 'VERA-L'
  if (paired) {
    host.prepareBlocks = async () => assert.fail('widget should not need catalogue sections')
    host.resumeBlocks = host.prepareBlocks
  }
  host.askPlan = async () => JSON.stringify({title: 'Widget', needs: hasClock ?
    [{type: 'stopwatch', label: 'Elapsed time'}, {type: 'other', what: need}] :
    [{type: 'content', what: content, from: content}]})
  const checked = []
  let writes = 0
  let choices = 0
  host.askJev = async body => {
    const {questions, state} = JSON.parse(body)
    if (!questions['does.0']) { choices++; return '{"answers":{}}' }
    checked.push({need: questions['does.0'].instructions, state})
    // Even an unconditional yes must not close a slot against an empty scaffold.
    return '{"answers":{"does.0":{"choice":"yes","probabilities":{"yes":1,"no":0}}}}'
  }
  host.askCode = async (_system, user) => {
    writes++
    assert.ok(user.includes(content))
    return `<classes></classes><fields></fields><functions></functions><view>
sections.push(ui.Section("content", "", "", [ui.Text("body", "${content}")]));
</view>`
  }
  const result = await route.buildScreen(request, host)
  assert.equal(choices, 1, 'a real widget plan reached composition')
  assert.equal(result.kind, route.OUTCOME_AGENT, result.reason)
  assert.equal(writes, hasClock ? 0 : 1, 'only a backed claim may avoid the writer')
  assert.equal(checked.length, 1)
  assert.ok(checked[0].need.includes(need))
  assert.ok(checked[0].state.includes(hasClock ? 'function onTick(' : 'ui.Text("body", "' + content + '")'))
  const slot = result.agent.screen.slots.find(s => s.id === 'custom.0')
  assert.equal(slot.need, need)
  assert.equal(slot.fill, hasClock ? 'part' : 'hole')
  if (hasClock) assert.equal(slot.by, result.agent.screen.slots.find(s => s.id === 'clock').by)
  const widget = new UI(result.agent.source)
  if (hasClock) {
    assert.ok(widget.nodes.some(n => n.action === 'onTick'))
    assert.ok(widget.nodes.some(n => n.action === 'onStart' && n.enabled))
  } else {
    assert.ok(widget.texts().some(text => text.includes(content)), JSON.stringify(widget.summary()))
  }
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
  if (process.env.VERA_PARITY_PROVIDER !== 'legacy') {
    for (const paired of [false, true]) {
      await verifyWidgetClaims(paired, false)
      await verifyWidgetClaims(paired, true)
    }
  }
  if (upstream) {
    const base = spawnSync(process.execPath, [__filename], {encoding: 'utf8',
      env: {...process.env, VERA_SOURCE_ROOT: path.resolve(upstream), VERA_PARITY_PROVIDER: 'legacy'}})
    assert.equal(base.status, 0, base.stderr)
    assert.deepEqual(fingerprints, JSON.parse(base.stdout.trim().split('\n').pop()))
  }
  console.log(JSON.stringify(fingerprints))
})().catch(error => { console.error(error); process.exitCode = 1 })
