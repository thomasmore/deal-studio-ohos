// The one plan format (ScreenPlan.ets): both ways of planning give a ScreenPlan, and the program is assembled from it.
// The blocks' pick (planFromBlocks) assembles to exactly what the blocks' composer gives; a sketch's composition
// (VeraCompose.ets's screenPlan) has a slot for everything the screen does, each naming what fills it, and an open slot
// for what nothing does yet. No network.
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {loadVera} = require('./source-loader')
const c = loadVera('VeraCompose')
const P = loadVera('ScreenPlan')
const {composeProgram, specsOf} = loadVera('VeraSectionCompose')
const {fragments} = loadVera('VeraTemplates')
const {blockDefaults} = loadVera('VeraTemplateContent')
const {compileVeraSource} = loadVera('VeraCompiler')
const {smokeRun} = loadVera('VeraSmoke')

const fixture = (label, file) => fs.readFileSync(path.join(__dirname, 'compose', label, file), 'utf8')
const compositionOf = (label, widget = false) =>
  c.readComposition(fixture(label, 'jev-answer.json'), c.parseSketch(fixture(label, 'sketch.json')), widget)
const slot = (plan, id) => { const s = plan.slots.find(x => x.id === id); assert.ok(s, 'no slot ' + id + ' in\n' + P.describePlan(plan)); return s }
const kindOf = (plan, s) => plan.components[s.by].spec.kind

// The blocks' pick: one slot per chosen section, filled by it, with an empty place taking none, and the same program
// the blocks' composer makes, for every kind alone and every ordered pair.
{
  const globals = new Map([['__THEME__', 'playful'], ['__HEADER_STYLE__', 'compact'], ['__TITLE__', 'T']])
  const kinds = fragments().map(f => f.kind)
  let cases = 0
  for (const a of kinds) {
    for (const b of [null].concat(kinds)) {
      const chosen = b === null ? [a] : [a, 'none', b]
      const values = chosen.map(k => k === 'none' ? new Map() : blockDefaults(k))
      const plan = P.planFromBlocks('p', 'stack', specsOf(chosen), globals, values)
      assert.equal(P.assemblePlan(plan), composeProgram(chosen, globals, values), chosen.join('+'))
      assert.equal(plan.slots.length, b === null ? 1 : 2)
      assert.ok(plan.slots.every(s => s.fill === P.FILL_BLOCK && s.by >= 0))
      cases++
    }
  }
  assert.ok(cases > 100)

}

// These fixtures bind the declared parts and leave only writer obligations open. The preview
// assembled from the plan matches assembleProgram and compiles and runs.
for (const label of ['tip', 'egg', 'soft-egg', 'pill-calendar', 'expenses', 'stopwatch', 'bmi']) {
  for (const widget of [false, true]) {
    const comp = compositionOf(label, widget)
    assert.deepEqual(comp.unbound, [], `${label}, widget=${widget}`)
    const plan = c.screenPlan(comp)
    assert.equal(plan.origin, P.PLAN_FROM_SKETCH)
    assert.deepEqual(plan.open().map(s => s.id), comp.custom.map((_n, i) => 'custom.' + i), label)
    const source = P.assemblePlan(plan, true)
    assert.equal(source, c.assembleProgram(comp), label)
    assert.equal(smokeRun(compileVeraSource(source), false), '', label)
    // Every slot that is filled names a component of the plan.
    for (const s of plan.slots) if (s.fill !== P.FILL_OPEN) assert.ok(s.by >= 0 && s.by < plan.components.length, label + ' ' + s.id)
  }
}

// What fills what: the inputs and figures by the composer's parts, a phone action by its effect, a ready need by the
// section Jev chose for it.
{
  const tip = c.screenPlan(compositionOf('tip'))
  const inputs = tip.slots.filter(s => s.id.startsWith('input.'))
  assert.ok(inputs.length > 0 && inputs.every(s => s.fill === P.FILL_PART && kindOf(tip, s) === 'inputs'), P.describePlan(tip))
  const values = tip.slots.filter(s => s.id.startsWith('value.'))
  assert.ok(values.length > 0 && values.every(s => s.writes.length === 1 && s.reads.length > 0), P.describePlan(tip))
  assert.ok(tip.state.some(x => x.role === 'input') && tip.state.some(x => x.role === 'value'))

  const pill = c.screenPlan(compositionOf('pill-calendar'))
  const event = pill.slots.find(s => s.id.startsWith('event.'))
  assert.ok(event, P.describePlan(pill))
  assert.equal(event.fill, P.FILL_EFFECT)
  assert.equal(event.detail, 'calendar_add')
  assert.equal(kindOf(pill, event), 'effects')
  assert.ok(event.when.length > 0 && event.reads.length > 0, P.describePlan(pill))

  const beach = c.parseSketch(JSON.stringify({title: 'Beach', ready: ['beach packing checklist']}))
  const qs = JSON.parse(c.buildComposeRequest('beach packing checklist', beach)).questions
  const votes = {'functional.need.0': 'checklist', 'functional.data.0': 'written', real_data: 'false'}
  for (const [k,v] of Object.entries(votes)) assert.ok(qs[k]?.criteria[v], k + '=' + v)
  const comp = c.readComposition(JSON.stringify({answers:Object.fromEntries(Object.entries(votes)
    .map(([k,choice]) => [k,{choice,confidence:1}]))}), beach)
  const plan = c.screenPlan(comp, [blockDefaults('checklist')])
  const block = slot(plan, 'section.checklist')
  assert.equal(block.fill, P.FILL_BLOCK)
  assert.equal(kindOf(plan, block), 'checklist')
  assert.deepEqual(plan.open(), [])
  assert.equal(smokeRun(compileVeraSource(P.assemblePlan(plan))), '')
}

// A need nothing ready does is an open slot until its section is written; the written section fills it.
{
  const comp = compositionOf('tip')
  comp.custom = ['round the tip up to a whole coin']
  const open = c.screenPlan(comp)
  assert.equal(slot(open, 'custom.0').fill, P.FILL_OPEN)
  assert.equal(P.assemblePlan(open), '')
  assert.notEqual(P.assemblePlan(open, true), '')
  const {parseSection} = loadVera('agent/AgentCustom')
  const section = parseSection('<classes>\n</classes>\n<fields>\nc_round: boolean = false\n</fields>\n<functions>\n' +
    'function c_flip(state: AppState, v: number): AppState {\n  return {c_round: !state.c_round__PASSTHROUGH__};\n}\n</functions>\n' +
    '<view>\nsections.push(ui.Section("content", "", "", [ui.Button("secondary", "Round up", "c_flip", 0, true)]));\n</view>')
  const filled = c.screenPlan(comp, [], section)
  assert.equal(slot(filled, 'custom.0').fill, P.FILL_HOLE)
  assert.equal(filled.components[slot(filled, 'custom.0').by].spec, section)
  assert.equal(P.assemblePlan(filled), c.assembleProgram(comp, [], section))
  // Anything unbound is open, and the plan is not served.
  comp.unbound = ['event "set an alarm": no effect']
  const refused = c.screenPlan(comp, [], section)
  assert.equal(slot(refused, 'unbound.0').fill, P.FILL_OPEN)
  assert.equal(P.assemblePlan(refused), '')
}

// What the plan leaves open is settled, not refused: a figure the countdown runs from that no formula works out becomes
// a number the person sets, starting from the plan's own example; a personal to-do list starts empty.
{
  const c2 = loadVera('VeraCompose')
  const boil = compositionOf('default-boil')
  assert.deepEqual(boil.unbound, [])
  assert.ok(boil.defaulted.some(d => /set by you, starting at/.test(d)), boil.defaulted.join('; '))
  assert.ok(boil.inputs.some(i => boil.countdownFrom === i.id), boil.countdownFrom)
  assert.equal(smokeRun(compileVeraSource(c2.assembleProgram(boil))), '')
  const sketch = c.parseSketch(JSON.stringify({title: 'My to-dos',
    list: {label: 'Tasks', fields: [{id: 'task', label: 'Task', kind: 'text'}]}}))
  const todos = c.readComposition('{"answers":{}}', sketch)
  const plan = c.screenPlan(todos)
  assert.deepEqual(todos.unbound, [])
  assert.deepEqual(plan.open(), [])
  const {UI} = require('./record-ui')
  const ui = new UI(P.assemblePlan(plan))
  assert.ok(ui.texts().includes('Nothing added yet'), ui.texts().join(' | '))
  ui.send(ui.nodes.find(n => n.action === 'set_draft_task'), 'Buy milk')
  ui.tap(ui.nodes.find(n => n.action === 'addEntry'))
  assert.ok(ui.texts().includes('Buy milk'))
}

console.log('plan-check: ok')
