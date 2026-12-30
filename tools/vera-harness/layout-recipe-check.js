'use strict'
// Resolved recipes are tested against the existing composer and selector, with no network.
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const v = loadVera('VeraCompose')
const {saveLayoutRecipe, loadLayoutRecipe} = loadVera('LayoutRecipe')
const {RecordLayout} = loadVera('RecordLayout')
const {FragmentSpec} = loadVera('VeraTemplates')
const {blockDefaults} = loadVera('VeraTemplateContent')
const {layoutEditRequest, readLayoutChange} = loadVera('LayoutEditChoices')
const {compileVeraSource} = loadVera('VeraCompiler')
const {smokeRun} = loadVera('VeraSmoke')
loadVera('RecordBench').setRecordBench('D')
v.setCustomSectionsEnabled(true)

const fields = [
  {id: 'item', label: 'Item', kind: 'text'},
  {id: 'price', label: 'Price', kind: 'number'},
  {id: 'quantity', label: 'Quantity', kind: 'number'},
  {id: 'picked', label: 'Picked', kind: 'toggle'},
  {id: 'day', label: 'Day', kind: 'date'}
]
const stock = {title: 'Stock', list: {label: 'Items', fields}}
const vote = choice => ({choice, confidence: 1})
const reply = choices => JSON.stringify({answers: Object.fromEntries(Object.entries(choices).map(([k, c]) => [k, vote(c)]))})

function compose(raw, votes = {}) {
  const sketch = v.parseSketch(JSON.stringify(raw))
  assert.ok(sketch)
  const comp = v.readComposition(reply(votes), sketch)
  assert.deepEqual(comp.unbound, [])
  return comp
}

function source(comp, custom = null) {
  return v.assembleProgram(comp, comp.blocks.map((kind, i) => new Map([...blockDefaults(kind), ...(comp.layoutValues[i] ?? [])])), custom)
}

function roundTrip(comp, custom = null) {
  const before = source(comp, custom)
  assert.ok(before)
  const text = saveLayoutRecipe(comp)
  assert.ok(text, comp.sketch.title)
  const loaded = loadLayoutRecipe(text)
  assert.ok(loaded instanceof v.Composition)
  assert.ok(loaded.sketch instanceof v.Sketch)
  assert.deepEqual(v.compositionParts(loaded), v.compositionParts(comp))
  assert.equal(source(loaded, custom), before)
  assert.equal(smokeRun(compileVeraSource(before), false), '')
  assert.equal(saveLayoutRecipe(loaded), text)
  return loaded
}

const basic = compose(stock)
const restored = roundTrip(basic)
assert.equal(restored.recordLayout, null)
assert.ok(restored.sketch.list instanceof v.SketchList)
assert.ok(restored.sketch.list.fields[0] instanceof v.ListField)
assert.ok(Number.isNaN(restored.sketch.list.fields[0].seed))
assert.equal(layoutEditRequest('Search by item and open details', basic), layoutEditRequest('Search by item and open details', restored))
assert.ok(readLayoutChange('Search by item and open details', restored,
  reply({'layout.change': 'search_f0_details', 'layout.whole': 'search_f0_details'})))
assert.deepEqual(restored.recordLayout.search, ['item'])
assert.equal(restored.recordLayout.details, true)
assert.equal(basic.recordLayout, null)
roundTrip(restored)

// A checked written aggregate, a dependent vocabulary binding and computed row arithmetic.
const editable = compose({...stock, values: [
  {id: 'stockValue', label: 'Stock value', formula: 'round(entry_product_total / 3)',
    example: {given: {entry_product_total: 24}, result: 8}, shown: false},
  {id: 'totalValue', label: 'Total value', formula: 'stockValue'}
]}, {'written.stockValue': 'right', 'expr.totalValue': 'copy:stockValue:'})
v.bindRecordLayout(editable, reply({'record.layout': 'computed', 'row.operation': 'multiply', 'record.rank': 'high',
  'record.search': 'f0', 'record.status': 'f3'}), [], fields.map(f => f.id + ':' + f.kind), '')
assert.ok(editable.recordLayout, 'record layout bound by the composer')
assert.equal(editable.bindings.get('stockValue').formula, 'written')
assert.equal(editable.bindings.get('totalValue').formula, 'copy')
assert.match(source(editable), /math\.round\(share\(entry_product_total, 3\)\)/)
const reloaded = roundTrip(editable)
assert.ok(reloaded.recordLayout instanceof RecordLayout)
assert.equal(reloaded.recordLayout.order, 'high')
assert.ok(reloaded.bindings.get('stockValue') instanceof v.Binding)
assert.deepEqual(reloaded.sketch.values[0].given, new Map([['entry_product_total', 24]]))
assert.equal(reloaded.sketch.values[0].hidden, true)
assert.ok(readLayoutChange('Show total value as the headline', reloaded,
  reply({'layout.change': 'figure_1_hero', 'layout.whole': 'figure_1_hero'})))
assert.equal(reloaded.bindings.get('totalValue').show, 'hero')
assert.equal(reloaded.bindings.get('stockValue').expr, editable.bindings.get('stockValue').expr)
roundTrip(reloaded)

const currency = compose({...stock, inputs: [{id: 'currency', label: 'Currency', kind: 'text'}],
  other: ['Set a currency for row results', 'Show an unrelated feature']})
assert.deepEqual(currency.customReads, ['currency'], 'the input is initially kept for a written section')
v.bindRecordLayout(currency, reply({'record.layout': 'computed', 'row.operation': 'multiply', 'row.suffix': 'use'}),
  currency.custom, fields.map(f => f.id + ':' + f.kind), 'Currency')
assert.equal(currency.recordLayout.suffixInput, 'currency')
assert.deepEqual(v.inputsOnlyForCustom(currency), [], 'do not prune a currency input when writing fails')
assert.match(source(currency), /state.currency/)
const restoredCurrency = roundTrip(currency)
assert.equal(restoredCurrency.recordLayout.suffixInput, 'currency')
assert.ok(!saveLayoutRecipe(currency).includes('suffixInput'), 'saved recipes derive the ID without a format change')

const mixed = compose({...stock, other: ['Show a personal reminder']})
assert.deepEqual(mixed.custom, ['Show a personal reminder'])
const custom = new FragmentSpec('custom', '', '', [], '', '', '',
  'sections.push(ui.Section("content", "", "", [ui.Text("body", "Custom literal stays separate")]));', [], [], [])
assert.deepEqual(roundTrip(mixed, custom).custom, mixed.custom)
assert.ok(!saveLayoutRecipe(mixed).includes('Custom literal stays separate'))

const specialist = compose({title: 'Tea', inputs: [
  {id: 'brew', value: 7, measure: 'minutes', min: 1, max: 240},
  {id: 'rest', value: 2, measure: 'minutes', min: 0, max: 120},
  {id: 'rounds', value: 3, measure: 'count', min: 1, max: 50}
], countdown: {label: 'Brew', length: 'brew'}, other: ['Show tea notes']}, {
  'countdown.length': 'brew', 'functional.clock': 'interval_timer',
  'functional.setting.brew': 'work', 'functional.setting.rest': 'rest', 'functional.setting.rounds': 'rounds'
})
assert.deepEqual(specialist.blocks, ['interval_timer'])
assert.equal(specialist.layoutValues[0].get('__WORK_SECONDS_IDX__'), '420')
assert.deepEqual(specialist.custom, ['Show tea notes'])
const timed = roundTrip(specialist, custom)
assert.ok(timed.replaced[0] instanceof v.Replaced)
assert.deepEqual(timed.layoutValues, specialist.layoutValues)
timed.addReplacement('timer', 'another need')
assert.ok(timed.replaced.at(-1) instanceof v.Replaced)

const withEffect = compose({...stock, events: [{id: 'addCalendar', when: 'When an item is added', what: 'Add it to the calendar'}],
  list: {label: 'Items', fields: [{id: 'item', label: 'Item', kind: 'text'}, {id: 'at', label: 'Time', kind: 'time'}]}}, {
  'effect.addCalendar': 'calendar_add', 'moment.addCalendar': 'entry_added',
  'arg.addCalendar.calendar_add.title': 'entry.item', 'arg.addCalendar.calendar_add.time': 'entry.at',
  'arg.addCalendar.calendar_add.repeat': 'fixed.once', 'arg.addCalendar.calendar_add.remind': 'fixed.none'
})
assert.equal(roundTrip(withEffect).args.get('addCalendar').get('time'), 'entry.at')

// The codec must not copy trace fields or unknown data, even from nested objects.
const secret = 'do-not-persist-this-marker'
editable.answers = editable.defaulted = editable.dropped = [secret]
editable.sketch.questions = [Object.assign(new v.SketchQuestion(), {answer: secret})]
editable.recordLayout.covered = editable.recordLayout.claims = [secret]
editable.sketch.list.fields[0].apiKey = secret
editable.apiKey = secret
const text = saveLayoutRecipe(editable)
assert.ok(text && !text.includes(secret))
assert.deepEqual(editable.recordLayout.claims, [secret], 'saving does not mutate the source')
assert.deepEqual(loadLayoutRecipe(text).answers, [])

function reject(change) {
  const recipe = JSON.parse(text)
  change(recipe)
  assert.equal(loadLayoutRecipe(JSON.stringify(recipe)), null)
}
for (const raw of ['', 'null', '[]', '{}', '{', ' '.repeat(130 * 1024)]) { assert.equal(loadLayoutRecipe(raw), null) }
assert.equal(loadLayoutRecipe(text.replace('"v":1', '"v":0,"v":1')), null)
reject(r => { r.v++ })
reject(r => { r.v = String(r.v) })
reject(r => { delete r.comp.sketch.list })
reject(r => { r.comp.sketch.list.fields[0].seed = null })
reject(r => { r.comp.sketch.list.fields[0].seed = {$preparedNumber: 'garbage'} })
reject(r => { r.comp.sketch.list.fields[0].kind = 'object' })
reject(r => { r.comp.recordLayout.search = ['price'] })
reject(r => { r.comp.bindings.$preparedMap[0][1].expr = 'math.round(' })
reject(r => { r.comp.bindings.$preparedMap[0][1].reads = ['missing'] })
reject(r => { r.comp.bindings.$preparedMap = [['stockValue']] })
reject(r => { r.comp.bindings.$preparedMap.push(r.comp.bindings.$preparedMap[0]) })
reject(r => { Object.defineProperty(r.comp.sketch, '__proto__', {value: {}, enumerable: true}) })
reject(r => { r.comp.answers = [] })
for (const key of ['widget', 'provisional', 'unbound']) {
  const unsupported = compose(stock)
  unsupported[key] = key === 'unbound' ? ['missing'] : true
  assert.equal(saveLayoutRecipe(unsupported), '')
}
console.log('layout-recipe-check: passed (basic, editable, formulas, custom, specialist, malformed and unsupported recipes)')
