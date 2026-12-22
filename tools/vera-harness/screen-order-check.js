// What a screen is for comes first and is shown once. Settings the request does not state are folded under one row at the foot of the
// screen; a whole number is set the same way each time; a yes or a no is not shown as 1 or 0; every section says what it already has,
// so a section written beside it does not draw it again (Water reminder, Pantry expiry, Shared costs, the Settings group). No network.
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {loadVera} = require('./source-loader')
const c = loadVera('VeraCompose')
const nc = loadVera('NeedsChoose')
const sp = loadVera('ScreenPlan')
const {fragments} = loadVera('VeraTemplates')
const {compileVeraSource} = loadVera('VeraCompiler')
const {smokeRun} = loadVera('VeraSmoke')

// A whole number over a short range is a stepper, over a long one or with a fraction it is typed; other kinds are left to Jev.
const input = (over) => Object.assign(new c.SketchInput(), {id: 'x', label: 'X', kind: 'count', min: 0, max: 100, value: 12}, over)
assert.equal(c.countWidget(input()), 'stepper')
assert.equal(c.countWidget(input({max: 5000, value: 2000})), 'typed_number')
assert.equal(c.countWidget(input({value: 2.5})), 'typed_number')
assert.equal(c.countWidget(input({kind: 'amount'})), '')

// A condition worked out as 1 or 0 is a yes or a no.
assert.ok(c.isYesNoFormula('currentTemp >= feverThreshold ? 1 : 0'))
assert.ok(c.isYesNoFormula('(a < b && c == 1) ? 0 : 1'))
assert.ok(!c.isYesNoFormula('total / goal'))
assert.ok(!c.isYesNoFormula('x > 3 ? 1 : 1'))

// Settings: marked by the plan or by their words, never when the request states their value.
const fixture = file => fs.readFileSync(path.join(__dirname, 'compose', 'pill-calendar', file), 'utf8')
const withInputs = () => {
  const s = c.parseSketch(fixture('sketch.json'))
  s.inputs.push(input({id: 'dailyGoal', label: 'Daily goal (ml)', max: 5000, value: 2000}))
  s.inputs.push(input({id: 'hoursBefore', label: 'Hours before flight', value: 12, setting: true}))
  s.inputs.push(input({id: 'doses', label: 'Doses a day', value: 3}))
  return s
}
{
  const s = withInputs()
  assert.deepEqual(nc.markSettings(s, 'a water tracker; I land with 12 hours before my flight'), ['Daily goal (ml)'])
  assert.deepEqual(s.inputs.map(i => i.setting), [true, false, false], 'the stated 12 is not a setting; "doses a day" is not one by its words')
}
// Folded at the foot of the screen, under the list and its sections, and it runs.
{
  const s = withInputs()
  nc.markSettings(s, 'a pill tracker')
  const comp = c.readComposition(fixture('jev-answer.json'), s, false)
  for (const i of s.inputs) comp.inputs.includes(i) || comp.inputs.push(i)
  assert.deepEqual(c.foldedSettings(comp), ['dailyGoal', 'hoursBefore'])
  const plan = c.screenPlan(comp, [])
  const source = sp.assemblePlan(plan, true)
  const at = t => source.indexOf(t)
  assert.ok(at('"Settings"') > 0, 'a Settings row')
  assert.ok(at('"Settings"') > at('state.entries'), 'after the list')
  assert.ok(at('"Doses a day"') < at('"Settings"'), 'what is not a setting stays above')
  assert.ok(at('"Daily goal (ml)"') > at('"Settings"'), 'the setting is under the row')
  assert.equal(smokeRun(compileVeraSource(source), false), '')
  // A screen of inputs alone keeps them: they are all it has.
  const bare = c.parseSketch(JSON.stringify({title: 'T', inputs: [{id: 'goal', label: 'Goal', kind: 'count', min: 0, max: 10, value: 3, setting: true}],
    values: [], events: [], other: []}))
  const alone = c.readComposition('{"answers": {}}', bare, false)
  assert.deepEqual(c.foldedSettings(alone), [])
}

// Every section that stands on a screen says what it already has, its buttons among it.
for (const kind of ['checklist', 'timer', 'interval_timer', 'itinerary', 'progress_goal']) {
  const spec = fragments().find(f => f.kind === kind)
  assert.ok(spec.owns.length > 0, kind + ' says what it has')
}

// A written section does not draw a button the rest of the screen already has, wrapped in a When or not.
{
  const {withoutRepeatedButtons} = loadVera('agent/AgentClaims')
  const rest = 'ui.Button("danger", "Start over", "clearRecordsIDX", 0, n > 0), ui.Button("secondary", "Remove last", "removeLastRecordIDX", 0, n > 0)'
  const view = '{\n  sections.push(ui.Section("content", "Paid", "", [ui.Text("body", "x"), ui.ActionBar("end", [ui.Button("secondary", "Remove last", "c_undo", 0, true), ' +
    'ui.When(state.n > 0, ui.Button("danger", "Start Over", "c_clear", 0, true)), ui.Button("primary", "Share", "c_share", 0, true)])]));\n}'
  const out = withoutRepeatedButtons(view, rest)
  assert.equal(out, '{\n  sections.push(ui.Section("content", "Paid", "", [ui.Text("body", "x"), ui.ActionBar("end", [ui.Button("primary", "Share", "c_share", 0, true)])]));\n}')
  // The last in a list takes the comma before it.
  assert.equal(withoutRepeatedButtons('[ui.Text("body", "a"), ui.Button("danger", "Start over", "c", 0, true)]', rest), '[ui.Text("body", "a")]')
  assert.equal(withoutRepeatedButtons(view, 'ui.Button("primary", "Add", "a", 0, true)'), view, 'one-word labels stay')
  // A button that sets the section's own state is its own action: a quiz's "Start over" restarts the quiz (review of #46).
  const quiz = '[ui.Text("body", "a"), ui.Button("danger", "Start over", "c", 0, true)]'
  const restarts = 'function c(state: AppState, ignored: number): AppState {\n  return {c_score: 0__PASSTHROUGH__};\n}'
  assert.equal(withoutRepeatedButtons(quiz, rest, restarts), quiz, 'own action stays')
  const clears = 'function c(state: AppState, ignored: number): AppState {\n  return {entries: []__PASSTHROUGH__};\n}'
  assert.equal(withoutRepeatedButtons(quiz, rest, clears), '[ui.Text("body", "a")]', 'the log\'s action again goes')
  console.log('screen-order-check: no button twice')
}

// A number field answered as a JSON number is taken, not dropped for the fallback.
{
  const {parseContentResponse} = loadVera('VeraTemplateContent')
  const {ContentFieldSpec} = loadVera('VeraTemplates')
  const fields = [new ContentFieldSpec('__A__', 'amount', '1', 'h', 6, true), new ContentFieldSpec('__U__', 'unit', '', 'h', 8)]
  const r = parseContentResponse('{"amount": 250, "unit": "ml"}', fields)
  assert.equal(r.values.get('__A__'), '250')
  console.log('screen-order-check: numbers as numbers')
}

// Minutes since midnight are a time of day, whatever kind the plan wrote.
{
  const s = c.parseSketch(JSON.stringify({title: 'T', inputs: [
    {id: 'sleepStart', label: 'Sleep starts', kind: 'count', measure: 'minutes', unit: 'minutes since midnight', min: 0, max: 1439, value: 1320},
    {id: 'rest', label: 'Rest', kind: 'count', measure: 'minutes', unit: 'min', min: 1, max: 60, value: 5}], values: [], events: [], other: []}))
  assert.equal(s.inputs[0].kind, 'time')
  assert.equal(s.inputs[0].value, 1320)
  assert.equal(s.inputs[1].kind, 'count')
  console.log('screen-order-check: minutes since midnight')
}

// A reading the request gives, in a unit the list keeps: readings with a status, starting from it.
{
  const nc5 = loadVera('NeedsChoose')
  const s = c.parseSketch(JSON.stringify({title: 'Fever', inputs: [], constants: [],
    list: {label: 'Temperature readings', fields: [{id: 'temperature', label: 'Temperature', kind: 'number', unit: '°C'}, {id: 'note', label: 'Note', kind: 'text'}]},
    values: [], events: [{id: 'warn', when: 'a reading is added', what: 'checks whether it is a fever', asked: true}], other: []}))
  assert.equal(nc5.seedFromRequest(s, 'a baby care card'), '')
  assert.match(nc5.seedFromRequest(s, 'My baby has a fever of 37.5°C.'), /37\.5/)
  assert.equal(s.list.fields.find(f => f.id === 'temperature').seed, 37.5)
  console.log('screen-order-check: readings')
}

// From the review of PR 46.
{
  const nc6 = loadVera('NeedsChoose')
  const {withoutRepeatedButtons} = loadVera('agent/AgentClaims')
  // Fahrenheit is not Celsius.
  assert.deepEqual(nc6.requestedMeasures('a fever of 101 degrees Fahrenheit'), [[101, 'fahrenheit']])
  assert.equal(nc6.unitKey('Temperature (°F)'), 'fahrenheit')
  // A time or a length the request states, in its own words, is not a setting.
  const s = c.parseSketch(JSON.stringify({title: 'T', inputs: [
    {id: 'wake', label: 'Wake time', kind: 'time', measure: 'minutes', min: 0, max: 1439, value: 450},
    {id: 'gap', label: 'Reminder every', kind: 'count', measure: 'minutes', min: 1, max: 600, value: 120}], values: [], events: [], other: []}))
  assert.deepEqual(nc6.markSettings(s, 'wake me at 7:30 and remind me every 2 hours'), [])
  // A button that is not an element of a list stays: cut out, the code would not compile.
  const rest = 'ui.Button("secondary", "Remove last", "x", 0, true)'
  const pushed = 'buttons.push(ui.Button("secondary", "Remove last", "c_undo", 0, true));'
  assert.equal(withoutRepeatedButtons(pushed, rest), pushed)
  const comp = c.readComposition(fixture('jev-answer.json'), c.parseSketch(fixture('sketch.json')))
  const plan = c.screenPlan(comp)
  assert.ok(plan.components.length >= 2)
  // A notice drawn under the title keeps the blocks' numbers: put first, it took block 1, and a section written against the
  // program before it existed read another block's names (review of #46, ScreenPlan.ets).
  {
    const hole = loadVera('agent/AgentHole')
    const before = sp.assemblePlan(plan, true)
    plan.components.push(new sp.PlanComponent(sp.FILL_REPORTED, hole.noticeBlock(true, 'This phone cannot do that.'), new Map()))
    const after = sp.assemblePlan(plan, true)
    const fields = src => src.slice(src.indexOf('class AppState {'), src.indexOf('}', src.indexOf('class AppState {')))
    assert.equal(fields(after), fields(before), 'the same state fields with and without the notice')
    // the header, then the notice, then the blocks
    const drawn = after.slice(after.indexOf('function view(')).split('\n').filter(l => /sections\.push\(/.test(l))
    assert.match(drawn[0], /ui\.Header\(/)
    assert.match(drawn[1], /InsetBanner\("warning", "Not available on this phone"/, drawn.slice(0, 3).join('\n'))
    compileVeraSource(after)
    plan.components.pop()
  }
}
