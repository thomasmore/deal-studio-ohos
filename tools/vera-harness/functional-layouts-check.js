'use strict'
// One set of votes, no selector, fill, device or network.
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const {UI} = require('./record-ui')
const v = loadVera('VeraCompose')
const {addFunctionalQuestions, bindFunctionalLayouts} = loadVera('FunctionalLayouts')
const {setRecordBench} = loadVera('RecordBench')
const {blockDefaults} = loadVera('VeraTemplateContent')
setRecordBench('D')
v.setCustomSectionsEnabled(true)

function compose(raw, votes, confidences = {}) {
  const s = v.parseSketch(JSON.stringify({title: 'Test', ...raw}))
  const questions = JSON.parse(v.buildComposeRequest('', s)).questions
  const answers = {}
  for (const [key, choice] of Object.entries(votes)) {
    assert.ok(questions[key]?.criteria[choice], 'not offered: ' + key + '=' + choice)
    answers[key] = {choice, confidence: confidences[key] ?? 0.96}
  }
  const c = v.readComposition(JSON.stringify({answers}), s)
  assert.equal(c.sketch.list, s.list)
  return c
}
function ui(c) {
  const values = c.blocks.map((kind, i) => new Map([...blockDefaults(kind), ...c.layoutValues[i]]))
  return new UI(v.assembleProgram(c, values))
}
const interval = {
  inputs: [
    {id:'a', label:'First', measure:'seconds', min:5, max:240, value:30},
    {id:'b', label:'Second', measure:'seconds', min:0, max:120, value:10},
    {id:'c', label:'Count', measure:'count', min:1, max:50, value:2}
  ],
  countdown:{label:'Clock',length:'a'}, other:['Switch phases']
}
const clockVotes = {
  'countdown.length':'a', 'functional.clock':'interval_timer',
  'functional.setting.a':'work', 'functional.setting.b':'rest', 'functional.setting.c':'rounds',
  'functional.other.0':'yes'
}
const clock = compose(interval, clockVotes, {'functional.other.0':0.46})
assert.deepEqual(clock.blocks, ['interval_timer'])
assert.deepEqual(clock.custom, interval.other)
assert.deepEqual(v.screenPlan(clock,clock.layoutValues).toWrite().map(slot => slot.need), interval.other)
const timed = ui(clock)
assert.deepEqual(timed.nodes.filter(n => n.kind === 'numberfield').map(n => n.numberValue), [30,10,2])
timed.tap(timed.nodes.find(n => n.text === 'Start'))
const tick = ms => timed.send(timed.nodes.find(n => n.kind === 'ticker'), ms)
tick(30000)
assert.ok(timed.texts().includes('Break'))
tick(10000)
assert.ok(timed.texts().includes('Focus'))
tick(30000)
assert.ok(timed.texts().includes('All rounds done'), 'no final break')
const noSkip = compose({...interval, other: ['Alternate work and rest without a Skip button']},
  {...clockVotes, 'functional.other.0':'no'})
assert.deepEqual(noSkip.blocks, [])
assert.deepEqual(noSkip.inputs.map(x => x.id), ['a', 'b', 'c'])
assert.ok(!ui(noSkip).nodes.some(n => n.kind === 'button' && n.text === 'Skip'))
for (const votes of [ {'functional.setting.b':'work'}, {'functional.setting.c':'none'}]) {
  const c = compose(interval, {...clockVotes,...votes})
  assert.deepEqual(c.blocks, [])
  assert.equal(c.sketch.hasCountdown, true)
  assert.deepEqual(c.custom, interval.other)
}
for (const [i,value] of [[0,4],[1,121],[2,51],[2,1.2]]) {
  const bad = structuredClone(interval)
  bad.inputs[i].value = value
  assert.deepEqual(compose(bad, clockVotes).blocks, [])
}
// Work is a choice, rest is bounded, and the round count is fixed. A stock
// timer must not take over these controls even when the selector favors it.
const constrained = compose({
  inputs: [
    {id:'a', label:'Work', kind:'choice', measure:'seconds', value:0, options:[
      {label:'15 seconds',value:15}, {label:'30 seconds',value:30}]},
    {id:'b', label:'Rest', kind:'amount', measure:'seconds', min:5, max:20, value:10}
  ],
  constants: [{id:'c', label:'Rounds', measure:'count', value:3}],
  countdown:{label:'Work',length:'a'}, other:['Alternate work and rest for exactly three rounds']
}, clockVotes)
assert.deepEqual(constrained.blocks, [])
assert.deepEqual(constrained.sketch.constants.map(c => [c.id, c.value]), [['c',3]])
assert.deepEqual(v.screenPlan(constrained).toWrite().map(slot => slot.need), constrained.sketch.other)
const controls = ui(constrained)
const choice = controls.nodes.find(n => n.kind === 'select')
assert.deepEqual(choice.options, ['15 seconds', '30 seconds'])
assert.ok(controls.texts().includes('0:15'))
controls.send(choice, 1)
assert.ok(controls.texts().includes('0:30'))
assert.deepEqual(controls.nodes.filter(n => n.kind === 'numberfield').map(n => [n.minimum,n.maximum,n.numberValue]), [[5,20,10]])
assert.ok(!controls.nodes.some(n => n.action === 'set_c'))

const fixed = compose({constants:[{id:'a', measure:'minutes', value:7}], countdown:{label:'Clock',length:'a'}},
  {'countdown.length':'a', 'functional.clock':'timer'})
assert.deepEqual(fixed.blocks, ['timer'])
assert.ok(fixed.layoutValues[0].get('__PRESETS_IDX__').includes('seconds: 420'))
ui(fixed)

const source = {ready:['Display items'], other:['Keep this unrelated need']}
const content = {'functional.need.0':'search_list','functional.data.0':'written', real_data:'true'}
const written = compose(source, content)
assert.deepEqual(written.blocks, ['search_list'])
assert.equal(written.realData, true)
assert.deepEqual(written.custom, source.other)
assert.deepEqual(written.claimed, source.ready)
assert.deepEqual(compose(source, {...content, 'functional.data.0':'own'}).blocks, [])
assert.deepEqual(compose(source, {'functional.need.0':'search_list', real_data:'false'}).blocks, [])
const uncertain = new v.Composition(v.parseSketch(JSON.stringify({title:'Test', ...source})))
uncertain.custom = source.ready.slice()
bindFunctionalLayouts(uncertain, {
  'functional.need.0':{choice:'search_list',confidence:1},
  'functional.data.0':{choice:'written',confidence:0.91,probabilities:{own:0.3}},
  real_data:{choice:'false',confidence:1}
})
assert.deepEqual(uncertain.blocks, [])
const itinerary = compose(source, {...content, 'functional.need.0':'itinerary',
  'functional.itinerary.__NAVIGATE_IDX__':'true','functional.itinerary.__CALENDAR_IDX__':'false'})
assert.deepEqual(itinerary.blocks, ['itinerary'])
assert.equal(itinerary.layoutValues[0].get('__NAVIGATE_IDX__'), 'true')
ui(itinerary)
const calendar = compose({events:[{id:'send', what:'Add event', when:'Button'}]},
  {'functional.action.send':'calendar_event','functional.calendar_event.__EVENT_HOUR_IDX__':'12'})
assert.deepEqual(calendar.blocks, ['calendar_event'])
assert.equal(calendar.layoutValues[0].get('__EVENT_HOUR_IDX__'), '12')
assert.deepEqual(calendar.claimed, ['Add event (Button)'])
assert.deepEqual(calendar.phoneNeeds, [])
ui(calendar)

const due = {inputs:[{id:'a',label:'Name',kind:'text'}, {id:'b',label:'Date',kind:'text'}],other:['Days left']}
const dateVotes = {'functional.date':'due_items','functional.dateField':'second','functional.other.0':'yes'}
const date = compose(due, {...dateVotes, 'functional.other.0':'no'}, {'functional.date':0.48,'functional.other.0':0.02})
assert.deepEqual(date.blocks, ['due_items'])
assert.deepEqual(date.custom, due.other)
assert.deepEqual(v.screenPlan(date,date.layoutValues).toWrite().map(slot => slot.need), due.other)
assert.deepEqual(compose(due, {...dateVotes,'functional.date':'none'}).blocks, [])
const useTypedDate = compose({...due, other: ['Calculate days left from a typed date, without a date picker']},
  {...dateVotes, 'functional.other.0':'no'})
assert.deepEqual(useTypedDate.blocks, [])
assert.deepEqual(useTypedDate.inputs.map(x => x.id), ['a', 'b'])
assert.ok(!ui(useTypedDate).nodes.some(n => n.kind === 'datefield'))
assert.deepEqual(compose(due, {...dateVotes, 'functional.dateField':'none'}).inputs.map(x => x.id), ['a','b'])
const q = {}
addFunctionalQuestions(q, date.sketch, true)
assert.deepEqual(q, {})
const list = {list:{label:'Things', fields:[{id:'a',label:'Name',kind:'text'}, {id:'b',label:'Date',kind:'date'}]},other:['Days left']}
const records = compose(list, {})
addFunctionalQuestions(q, records.sketch, false)
assert.deepEqual(q, {})
const votes = Object.fromEntries(Object.entries(dateVotes).map(([k,choice]) => [k,{choice,confidence:1}]))
bindFunctionalLayouts(records, votes)
assert.deepEqual(records.blocks, [])
assert.deepEqual(records.custom, list.other)
assert.equal(ui(records).nodes.filter(n => n.kind === 'datefield').length, 1)
for (const confidence of [undefined, '1', 0.2, 1.1, NaN, Infinity]) {
  const c = new v.Composition(v.parseSketch(JSON.stringify({title:'Test', ...due})))
  c.custom = due.other.slice()
  bindFunctionalLayouts(c, {...votes,'functional.dateField':{choice:'second', confidence}})
  assert.deepEqual(c.blocks, [])
  assert.deepEqual(c.custom, due.other)
}
const reversed = compose({...due, inputs:due.inputs.slice().reverse()}, {...dateVotes, 'functional.dateField':'first'})
assert.equal(reversed.layoutValues[0].get('__DATE_LABEL_IDX__'), 'Date')
const dates = ui(date)
assert.equal(dates.nodes.filter(n => n.kind === 'datefield').length, 1)
dates.type(dates.nodes.find(n => n.kind === 'field'), 'Test item')
dates.tap(dates.nodes.find(n => n.text === 'Add' && n.enabled))
assert.ok(dates.texts().includes('Today'))
const field = () => dates.nodes.find(n => n.kind === 'datefield')
const today = field().numberValue
for (const offset of [-3, 5]) {
  dates.type(dates.nodes.find(n => n.kind === 'field'), 'Offset ' + offset)
  dates.send(field(), today + offset)
  dates.tap(dates.nodes.find(n => n.text === 'Add' && n.enabled))
}
assert.ok(dates.texts().includes('Expired 3 days ago'))
assert.ok(dates.texts().includes('In 5 days'))
console.log('PASS functional layouts: settings, final round, fixed timer, content ownership, itinerary, calendar, dates, fallback')
