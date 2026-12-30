'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const {runFeatures, hybridComposition} = loadVera('RunFeatures')
const {compositionFromPlan, compositionToJson} = loadVera('VeraComposition')
const {ListField, parseSketch, readComposition, screenPlan} = loadVera('VeraCompose')
const {RecordLayout} = loadVera('RecordLayout')
const {saveLayoutRecipe} = loadVera('LayoutRecipe')
const {FragmentSpec} = loadVera('VeraTemplates')
const {blockDefaults} = loadVera('VeraTemplateContent')

const fields = [
  {id: 'item', label: 'Item', kind: 'text'},
  {id: 'price', label: 'Price', kind: 'number', seed: 493827},
  {id: 'quantity', label: 'Quantity', kind: 'number'},
  {id: 'picked', label: 'Picked', kind: 'toggle'},
  {id: 'day', label: 'Day', kind: 'date'}
]
const prompt = 'Unverified request: upload data, add a map and send a notification'
const votes = { 'expr.payable': {choice: 'copy:entryTotal:', confidence: 1},
  'expr.internal': {choice: 'copy:entryCount:', confidence: 1} }
const sketch = () => parseSketch(JSON.stringify({title: 'Stock', list: {label: 'Items', fields}, values: [
  {id: 'payable', label: 'Payable', formula: 'entryTotal', format: 'plain'},
  {id: 'internal', label: 'Internal only', formula: 'entryCount', shown: false}
]}))
const previous = readComposition(JSON.stringify({answers: votes}), sketch())
assert.ok(previous.bindings.has('payable'))
assert.ok(previous.bindings.has('internal'))
const current = readComposition(JSON.stringify({answers: votes}), sketch())
current.recordLayout = Object.assign(new RecordLayout(), {
  details: true, search: ['item'], group: 'item', amount: 'price', adjust: 'quantity', status: 'picked',
  operation: 'multiply', total: true, rowLabel: 'Line cost', order: 'high'
})
current.bindings.get('payable').show = 'hero'
current.blocks = ['itinerary']
const itinerary = blockDefaults('itinerary')
itinerary.set('__NAVIGATE_IDX__', 'true')
function save(comp, blockValues = [], custom = null, holes = []) {
  const record = compositionFromPlan(screenPlan(comp, blockValues, custom), prompt, blockValues, holes)
  record.layoutRecipe = saveLayoutRecipe(comp)
  assert.ok(record.layoutRecipe, 'real recipe must serialize')
  return compositionToJson(record)
}
const oldMetadata = save(previous)
const metadata = save(current, [itinerary])
assert.deepEqual(runFeatures(metadata, oldMetadata), [
  'Edit saved entries', 'Open entry details', 'Search entries: Item', 'Grouped totals: Price by Item',
  'Adjust an entry amount: Quantity', 'On/off counts and progress: Picked', 'Row calculation: Line cost (Price × Quantity)',
  'Sum of row results', 'Highest row result first', 'Headline figure: Payable', 'Itinerary', 'Directions for itinerary stops'
])
const full = runFeatures(metadata, '')
assert.ok(full.includes('Saved entries: Items'))
assert.ok(full.includes('Number field: Price'))
assert.doesNotMatch(full.join('\n'), /493827|Internal only|Unverified request|notification/i)
assert.deepEqual(runFeatures(metadata, metadata), [])
assert.deepEqual(runFeatures(oldMetadata, metadata), ['Figure: Payable'], 'report the new presentation, not removed features')
assert.deepEqual(runFeatures(metadata, '{invalid'), full)
assert.equal(hybridComposition(metadata), false, 'deterministic recipe, literal parts and catalogue block')

current.recordLayout.order = 'latest'
current.recordLayout.settle = true
current.sketch.list.fields.push(Object.assign(new ListField(), {
  id: 'notes', kind: 'text', label: 'Notes', appended: true
}))
assert.deepEqual(runFeatures(save(current, [itinerary]), metadata), [
  'Text field: Notes', 'Equal split and suggested transfers: Item', 'Latest first: Day'
])

const stale = JSON.parse(metadata)
stale.recipe = JSON.parse(oldMetadata).recipe
assert.deepEqual(runFeatures(JSON.stringify(stale), ''), ['Itinerary', 'Directions for itinerary stops'], 'ignore a recipe not matching saved parts')
const legacy = JSON.parse(metadata)
delete legacy.recipe
legacy.v = 2
assert.deepEqual(runFeatures(metadata, JSON.stringify(legacy)), [], 'no guessed layout changes against a recipe-less saved screen')
for (const broken of ['', 'null', '[]', '{', undefined, JSON.stringify({v: 99, blocks: [{kind: 'timer'}]})]) {
  assert.deepEqual(runFeatures(broken, metadata), [])
  assert.equal(hybridComposition(broken), false)
}

const literal = (kind, viewBlock, functions = '') => ({kind, values: {}, holes: {}, literal: {
  stateFields: [], supportClass: '', initStatements: '', initEntries: '', imports: [], viewBlock, functions,
  criteria: 'not evidence of a capability'
}})
const timer = {kind: 'timer', values: Object.fromEntries(blockDefaults('timer')), holes: {}}
const saved = (...blocks) => JSON.stringify({v: blocks.some(b => b.literal) ? 2 : 1, prompt, blocks})
const notice = literal('notice', 'sections.push(ui.Section("content", "Incomplete", "", []));')
const custom = literal('custom', '{ sections.push(ui.Section("content", "Notes", "", [])); }')
assert.equal(hybridComposition(saved(custom, notice)), false, 'whole-written program plus a notice')
assert.equal(hybridComposition(saved(literal('screen', '{ }'), custom)), false, 'empty composer skeleton')
assert.equal(hybridComposition(saved(timer, notice)), false, 'notice is not written behavior')
assert.equal(hybridComposition(saved(timer, custom)), true)
assert.equal(hybridComposition(saved(timer, literal('custom', '{ // no code\n }', 'function empty(): void { }'))), false)
const mixed = save(current, [itinerary], new FragmentSpec('custom', '', '', [], '', '', '', custom.literal.viewBlock, [], [], []))
assert.equal(hybridComposition(mixed), true)
assert.deepEqual(runFeatures(mixed, save(current, [itinerary])), [], 'do not describe arbitrary written behavior')
const withHole = (body, key = 'whenFinished') => saved({...timer, holes: {[key]: body}})
assert.equal(hybridComposition(withHole('return pick + 7;')), true)
assert.equal(hybridComposition(withHole(' // no code\n')), false)
assert.equal(hybridComposition(withHole('return /* defaults */ 0; // same')), false)
assert.equal(hybridComposition(withHole('return pick + 7;', 'unknown')), false)
assert.equal(hybridComposition(saved({...timer, values: {...timer.values, '__TIMER_LABEL_IDX__': 'return pick + 7;'}})), false)
assert.deepEqual(runFeatures(saved(timer, timer), ''), ['Countdown timer'])
const calculator = readComposition(JSON.stringify({answers:{'expr.sumAmount':{choice:'add:amount:extra',confidence:1},
  'steps.sumAmount':{choice:'one',confidence:1}}}),parseSketch(JSON.stringify({title:'Simple amount',
    inputs:[{id:'amount',kind:'count',label:'Amount'},{id:'extra',kind:'count',label:'Extra'}],
    values:[{id:'sumAmount',label:'Total',format:'plain',means:'Sum',formula:'amount + extra',example:{given:{amount:4,extra:3},result:7}}]})))
const calculatorMetadata = compositionToJson(compositionFromPlan(screenPlan(calculator),'Unrelated prompt',[],[]))
assert.deepEqual(runFeatures(calculatorMetadata,''),[])
assert.deepEqual(runFeatures(calculatorMetadata,'',calculator),['Input: Amount','Input: Extra','Figure: Total'])
assert.deepEqual(runFeatures(saved(timer),'',calculator),['Countdown timer'],'unrelated live plan cannot claim a feature')
console.log('run-features-check ok')
