// A live tool, its settings and an optional log. Exercise both ways a written section reaches a plan.
// Run with VERA_TYPESCRIPT_PATH set. No model, phone or archived user data.
'use strict'
const assert = require('node:assert/strict')
const {test} = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const {loadVera} = require('./source-loader')
const {UI} = require('./record-ui')
const needs = loadVera('NeedsPlan')
const c = loadVera('VeraCompose')
const p = loadVera('ScreenPlan')
const saved = loadVera('VeraComposition')
const {parseSection} = loadVera('agent/AgentCustom')
const {noticeBlock} = loadVera('agent/AgentHole')
const {SCENE_EXAMPLE} = loadVera('agent/AgentScene')

const log = {type:'entries', label:'History', fields:[
  {id:'roundsA', kind:'number', label:'Rounds A'},
  {id:'pointsB', kind:'number', label:'Points B'},
  {id:'mood', kind:'number', label:'Mood'}
]}
const count = (id, label) => ({id, label, kind:'count', min:1, max:30, value:3})
function compose(inputs, what, answers = {}, entries = true) {
  const plan = needs.parseNeedsPlan(JSON.stringify({title:'Tally', inputs,
    needs:[...(entries ? [log] : []), {type:'other', what}]}))
  assert.ok(plan)
  return c.readComposition(JSON.stringify({answers}), needs.planningSketch(plan))
}

test('shared identifiers survive overlapping record labels, including punctuation and mixed case', () => {
  const comp = compose([count('roundLimit','Rounds to win'), count('targetPoints','Points per round')],
    'Stop at roundLimit. Award a round at (targetPoints).')
  assert.deepEqual(comp.dropped, [])
  assert.deepEqual(comp.customReads, ['roundLimit','targetPoints'])
  assert.deepEqual(c.screenPlan(comp).toWrite()[0].reads, comp.customReads)
  assert.deepEqual(c.customInputs(comp), ['"Rounds to win": state.roundLimit','"Points per round": state.targetPoints'])
})

test('a longer identifier is not a reference, and explicitly unwanted inputs still drop', () => {
  const comp = compose([count('scale','Mood scale'),count('spare','Spare points')],
    'Display scaleFactor and spare.', {'asked.spare':{choice:'added',confidence:1}})
  assert.deepEqual(comp.customReads, [])
  assert.equal(comp.dropped.length, 2)
  assert.match(comp.dropped[1], /not asked for/)
})

function section(view) {
  const spec = parseSection(`<classes></classes>
<fields>c_count: number = 0</fields>
<functions>
function c_add(state: AppState, amount: number): AppState {
  return {c_count: state.c_count + amount__PASSTHROUGH__};
}
</functions>
<view>
sections.push(ui.Section("content", "Live", "", [
  ui.Text("body", ui.numberToString(state.c_count)), ${view}
]));
</view>`)
  assert.ok(spec)
  return spec
}
const pair = 'ui.Button("primary", "Left", "c_add", 1, true), ui.Button("primary", "Right", "c_add", 2, true)'
const controls = () => compose([count('increment','Increment')], 'Tap either side. Keep a log.')
function withHole(comp, spec) {
  const plan = c.screenPlan(comp)
  const at = plan.components.push(new p.PlanComponent(p.FILL_HOLE, spec, new Map())) - 1
  for (const slot of plan.toWrite()) plan.fillWith(slot, p.FILL_HOLE, at)
  return plan
}

test('the interactive section opens before setup and the optional form, including after saving', () => {
  const comp = controls()
  const plan = withHole(comp, section(pair))
  const source = p.assemblePlan(plan)
  assert.equal(source, c.assembleProgram(comp, [], section(pair)))
  const ui = new UI(source)
  const index = action => ui.nodes.findIndex(n => n.action === action)
  assert.ok(index('c_add') >= 0)
  assert.ok(index('c_add') < index('set_increment'), 'controls should precede settings')
  assert.ok(index('c_add') < index('addEntry'), 'controls should precede a blank record form')
  for (const label of ['Left','Right']) ui.tap(ui.nodes.find(n => n.text === label))
  assert.ok(ui.nodes.some(n => n.kind === 'text' && n.text === '3'))
  const record = saved.compositionFromPlan(plan, 'Tally', [], [])
  const restored = saved.compositionFromJson(saved.compositionToJson(record))
  assert.equal(saved.composeFrom(restored), source)
  assert.equal(plan.components[plan.slots.find(s => s.id === 'custom.0').by].spec.kind, 'custom')
})

test('a warning stays above the primary controls, and a supporting action stays below the form', () => {
  const plan = withHole(controls(), section(pair))
  plan.components.push(new p.PlanComponent(p.FILL_REPORTED, noticeBlock(true,'Unavailable'), new Map()))
  const nodes = new UI(p.assemblePlan(plan)).nodes
  const warning = nodes.findIndex(n => n.kind === 'banner')
  assert.ok(warning >= 0 && warning < nodes.findIndex(n => n.action === 'c_add'))
  const record = saved.compositionFromPlan(plan, 'Tally', [], [])
  assert.equal(saved.composeFrom(saved.compositionFromJson(saved.compositionToJson(record))), p.assemblePlan(plan))
  const helper = section('ui.Button("secondary", "Details", "c_add", 1, true)')
  const other = new UI(c.assembleProgram(controls(), [], helper)).nodes
  assert.ok(other.findIndex(n => n.action === 'addEntry') < other.findIndex(n => n.action === 'c_add'))
})

test('a saved plan without a priority keeps the original order, and widgets keep their panes', () => {
  const plan = withHole(controls(), section(pair))
  plan.globals.delete('__CONTROLS_FIRST__')
  const ui = new UI(p.assemblePlan(plan))
  assert.ok(ui.nodes.findIndex(n => n.action === 'addEntry') < ui.nodes.findIndex(n => n.action === 'c_add'))
  const widget = controls()
  widget.widget = true
  const panes = withHole(widget, section(pair))
  assert.equal(panes.globals.has('__CONTROLS_FIRST__'), false)
  assert.match(p.assemblePlan(panes), /ui\.Tabs\(/)
})

test('a live interaction can lead a calculated value, a supporting button or passive drawing cannot', () => {
  const fixture = file => fs.readFileSync(path.join(__dirname, 'compose', 'tip', file), 'utf8')
  const comp = c.readComposition(fixture('jev-answer.json'), c.parseSketch(fixture('sketch.json')))
  comp.custom.push('A second activity')
  assert.ok(comp.bindings.size)
  const leads = (spec, action) => {
    const nodes = new UI(c.assembleProgram(comp, [], spec)).nodes
    const first = nodes.findIndex(n => n.action.startsWith('set_'))
    const at = nodes.findIndex(n => n.action === action)
    assert.ok(first >= 0 && at >= 0)
    return at < first
  }
  assert.equal(leads(section(pair), 'c_add'), false)
  const live = section('ui.Ticker("default", "c_clock", 100, true, "c_add"), ' + pair)
  assert.equal(leads(live, 'c_add'), true)
  assert.equal(leads(parseSection(SCENE_EXAMPLE), 'c_spin'), true)
  const passive = SCENE_EXAMPLE.replace('"c_draw", "c_frame", "c_tap"', '"c_draw", "c_frame", ""')
  assert.equal(leads(parseSection(passive), 'c_spin'), false)
})

test('a comment or a quoted example cannot promote an auxiliary control', () => {
  const spec = section('ui.Button("secondary", "Details", "c_add", 1, true)')
  spec.viewBlock = '// ui.Button("primary", "Example", "c_add", 1, true)\n' + spec.viewBlock
  spec.viewBlock = spec.viewBlock.replace('Details', 'Example ui.Ticker(')
  const ui = new UI(c.assembleProgram(controls(), [], spec))
  assert.ok(ui.nodes.findIndex(n => n.action === 'addEntry') < ui.nodes.findIndex(n => n.action === 'c_add'))
})

test('a touch surface using only the duration leads its setup, while a dependent surface follows Start', () => {
  const pick = choice => ({type:'choice', choice, confidence:1})
  const comp = c.readComposition(JSON.stringify({answers:{'countdown.length':pick('duration'), 'unit.duration':pick('seconds')}}),
    c.parseSketch(JSON.stringify({title:'Activity', constants:[{id:'duration', label:'Length', value:30, measure:'seconds'}],
      countdown:{label:'Timer', length:'duration'}, other:['An animation controlled by touch']})))
  const surfaceFirst = reply => {
    const plan = withHole(comp, parseSection(reply))
    const source = p.assemblePlan(plan)
    const ui = new UI(source)
    const surface = ui.nodes.findIndex(n => n.kind === 'surface')
    const start = ui.nodes.findIndex(n => n.action === 'onStart' && n.enabled)
    assert.ok(surface >= 0 && start >= 0)
    const record = saved.compositionFromPlan(plan, 'Activity', [], [])
    assert.equal(saved.composeFrom(saved.compositionFromJson(saved.compositionToJson(record))), source)
    return surface < start
  }
  const independent = SCENE_EXAMPLE.replace('540 + math.randomBelow', 'countdownSeconds(state) + math.randomBelow')
  assert.equal(surfaceFirst(independent), true)
  assert.equal(surfaceFirst(independent.replace('state.c_speed > 0', '!state.running || state.c_speed > 0')), false)
  assert.equal(surfaceFirst(independent.replace('countdownSeconds(state)', 'countdownSeconds(state) - state.elapsedMs')), false)
  assert.equal(surfaceFirst(independent.replace('"Spin", "c_spin"', '"Reset", "onReset"')), false)
  assert.equal(surfaceFirst(independent.replace('c_seed: seed,', 'running: true, c_seed: seed,')), false)
  assert.equal(surfaceFirst(independent.replace('"c_draw", "c_frame", "c_tap"', '"c_draw", "c_frame", ""')), false)
  assert.equal(surfaceFirst(SCENE_EXAMPLE), false)
  assert.equal(surfaceFirst(SCENE_EXAMPLE.replace('<functions>', '<functions>\n// countdownSeconds(state)')), false)
})
