'use strict'
// Offline. One synthetic TypeSafe response per turn. Both independent votes must
// select the same complete menu item; this tests decoding, not Jev's prose accuracy.
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const v = loadVera('VeraCompose')
const {RecordLayout} = loadVera('RecordLayout')
const {layoutEditRequest, readLayoutChange} = loadVera('LayoutEditChoices')

function rows(kinds = ['text', 'number', 'number', 'toggle', 'date', 'text']) {
  const s = new v.Sketch()
  s.title = 'Records'
  s.list = new v.SketchList()
  s.list.label = 'Items'
  s.list.fields = kinds.map((kind, i) => Object.assign(new v.ListField(), {id: 'col' + i,
    label: ['Name', 'Price', 'Quantity', 'Done', 'Day', 'Notes'][i], kind}))
  return new v.Composition(s)
}
function reply(choice, whole = choice, confidence = 1, type) {
  const answers = {'layout.change': {choice, confidence: 1}, 'layout.whole': {choice: whole, confidence}}
  if (type !== undefined) answers['layout.type'] = {choice: type, confidence: 1}
  return JSON.stringify({answers})
}
function menu(c, ask) {
  const body = JSON.parse(layoutEditRequest(ask, c))
  assert.equal(body.model, 'jev-latest')
  assert.equal(typeof body.state, 'string')
  assert.ok(body.state.includes(JSON.stringify(ask)))
  const keys = ['layout.change', 'layout.whole']
  if (body.questions['layout.type']) keys.push('layout.type')
  assert.deepEqual(Object.keys(body.questions), keys)
  for (const question of Object.values(body.questions)) {
    assert.deepEqual(question, v.choice(question.instructions, new Map(Object.entries(question.criteria))))
    assert.ok(Object.values(question.criteria).every(x => typeof x === 'string'))
  }
  const q = body.questions['layout.change']
  assert.deepEqual(q.criteria, body.questions['layout.whole'].criteria)
  assert.ok(!Object.keys(q.criteria).some(k => k.includes('split_')))
  return q.criteria
}
function change(c, ask, key) {
  const options = menu(c, ask)
  assert.ok(Object.hasOwn(options, key), key)
  const type = key.startsWith('add_') ? key.slice(4) : options.add_text ? 'none' : undefined
  const vote = reply(key, key, 1, type)
  assert.equal(readLayoutChange(ask, c, vote), true, key)
  assert.equal(readLayoutChange(ask, c, vote), false, 'no repeat ' + key)
}
function reject(c, ask, raw) {
  const before = JSON.stringify(c, (_, value) => value instanceof Map ? [...value] : value)
  assert.equal(readLayoutChange(ask, c, raw), false, raw)
  assert.equal(JSON.stringify(c, (_, value) => value instanceof Map ? [...value] : value), before)
}
const c = rows()
for (const raw of ['', 'null', '[]', '{}', '{', reply('decline'), reply('constructor'), reply('__proto__'),
  reply('search_f0', 'decline'), reply('search_f0', 'details'), reply('search_f1'), reply('group_sum_f1_f0'),
  reply('group_split_f0_f1'), reply('add_text'), reply('high'), reply('remove_search'), reply('delete'),
  reply('edit', 'edit', 0.69), reply('edit', 'edit', 1.1), reply('edit', 'edit', '1'), reply('edit', 'edit', null),
  reply('edit').replace('"confidence":1', '"confidence":0.1'), reply('edit').replace('"layout.change"', '"block"'),
  reply('edit').replace('"layout.change"', '"extra":{},"layout.change"'), '{"answers":{"layout.change":{"choice":"edit","confidence":1}}}']) {
  reject(c, 'Search names and email the results', raw)
}
change(c, 'Edit saved rows', 'edit')
change(c, 'Search all text and open details', 'search_all_details')
change(c, 'Chart the sum of price by name', 'group_sum_f0_f1')
change(c, 'Adjust quantity', 'adjust_f2')
change(c, 'Show done progress', 'status_f3')
change(c, 'Order by day earliest first', 'earliest')
change(c, 'Show quantity divided by price highest first', 'row_inverse_high')
const r = c.recordLayout
assert.deepEqual(r.search, ['col0', 'col5'])
assert.equal(r.group, 'col0'); assert.equal(r.amount, 'col1'); assert.equal(r.details, true)
assert.equal(r.adjust, 'col2'); assert.equal(r.status, 'col3')
assert.equal(r.operation, 'divide'); assert.equal(r.reverse, true); assert.equal(r.order, 'high')
assert.ok(!menu(c, 'Remove ratio').remove_result)
change(c, 'Order by lowest result first', 'low')
change(c, 'Order by latest day first', 'latest')
change(c, 'Remove the result', 'remove_result')
assert.equal(r.reverse, false); assert.equal(r.order, 'latest')
change(c, 'Count by notes', 'group_count_f5')
assert.equal(r.amount, ''); assert.equal(r.group, 'col5')
for (const key of ['search', 'details', 'status', 'adjust', 'group']) change(c, 'Remove ' + key, 'remove_' + key)
assert.equal(r.order, 'latest')
for (const op of ['multiply', 'add', 'subtract', 'reverse', 'divide', 'inverse']) {
  const a = rows()
  change(a, 'Compute ' + op + ' and total', 'row_' + op + '_total')
  assert.equal(a.recordLayout.operation, ({reverse: 'subtract', inverse: 'divide'})[op] || op)
  assert.equal(a.recordLayout.reverse, ['reverse', 'inverse'].includes(op))
  assert.ok(a.recordLayout.total)
  assert.ok(!menu(a, 'remove').remove_result)
  change(a, 'Remove total', 'remove_total')
}
const small = rows(['text', 'number'])
for (const ask of ['Add text field "A" and "B"', 'Add "Cost"', 'Add text field "Name"', 'Add text "x);"', 'Add text "A\nB"']) {
  reject(small, ask, reply('add_text'))
}
const quoted = 'Добавь поле "Cost" числового типа'
const kinds = ['text', 'number', 'toggle', 'date', 'time']
assert.deepEqual(Object.keys(menu(small, quoted)).filter(k => k.startsWith('add_')), kinds.map(k => 'add_' + k))
assert.deepEqual(Object.keys(JSON.parse(layoutEditRequest(quoted, small)).questions['layout.type'].criteria), [...kinds, 'none'])
reject(small, quoted, reply('add_text', 'add_text', 1, 'number'))
reject(small, quoted, reply('add_number'))
reject(small, 'Add "Cost"', reply('add_number', 'add_number', 1, 'none'))
reject(small, quoted, reply('add_number', 'add_number', 1, 'number').replace('"choice":"number","confidence":1', '"choice":"number","confidence":0.6'))
reject(small, quoted, reply('rename_f0', 'rename_f0', 1, 'number'))
reject(small, 'Rename Name to "Price"', reply('rename_f0'))
change(small, 'Rename Name to "Customer name"', 'rename_f0')
assert.equal(small.sketch.list.fields[0].id, 'col0')
assert.equal(small.sketch.list.fields[0].label, 'Customer name')
change(small, quoted, 'add_number')
assert.equal(small.sketch.list.fields[2].label, 'Cost'); assert.equal(small.sketch.list.fields[2].kind, 'number')
assert.equal(small.recordLayout, null)
reject(small, 'Add number field "Another"', reply('add_number'))
const figure = Object.assign(new v.SketchValue(), {id: 'ratio', label: 'Ratio', format: 'percent'})
small.sketch.values.push(figure)
const b = Object.assign(new v.Binding(), {formula: 'written', expr: 'entryCount'})
small.bindings.set('ratio', b)
change(small, 'Show Ratio as progress', 'figure_0_progress')
assert.equal(b.show, 'progress')
change(small, 'Make Ratio prominent', 'figure_0_hero')
change(small, 'Hide Ratio', 'figure_0_hide')
assert.equal(b.expr, 'entryCount'); assert.equal(figure.hidden, true)
assert.ok(!Object.keys(menu(small, 'show')).some(k => k.startsWith('figure_') || k.endsWith('_total')))
const persisted = rows(['text', 'text'])
persisted.sketch.list.fields[0].seed = null
delete persisted.sketch.list.fields[1].seed
change(persisted, 'Search names', 'search_f0')
persisted.sketch.values.push(Object.assign(new v.SketchValue(), {id: 'matches', hidden: true, formula: 'entryCount'}))
persisted.bindings.set('matches', new v.Binding())
reject(persisted, 'Remove search', reply('remove_search'))
reject(persisted, 'Search all text', reply('search_all'))
change(persisted, 'Show details', 'details')
assert.deepEqual(persisted.recordLayout.search, ['col0'])
const seeded = rows()
seeded.sketch.list.fields[1].seed = 0
assert.equal(layoutEditRequest('Edit', seeded), '')
const limited = rows(['date', 'time', 'number'])
assert.deepEqual(Object.keys(menu(limited, 'Edit')).sort(), ['adjust_f2', 'decline', 'details', 'edit'])
limited.recordLayout = Object.assign(new RecordLayout(), {order: 'high'})
assert.equal(layoutEditRequest('Edit', limited), '')
assert.equal(layoutEditRequest('  ', rows()), '')
assert.equal(layoutEditRequest('Edit', new v.Composition(new v.Sketch())), '')
console.log('layout-edit-choices-check: passed')
