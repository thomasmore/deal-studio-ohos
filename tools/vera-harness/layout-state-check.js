'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const v = loadVera('VeraCompose')
const {RecordLayout} = loadVera('RecordLayout')
const {FragmentSpec, StateFieldSpec} = loadVera('VeraTemplates')
const {compileVeraSource} = loadVera('VeraCompiler')
const {encodeRuntimeValue, VeraStringValue, VeraNumberValue} = loadVera('VeraInterpreter')
const {migrateLayoutState, validateLayoutCarry} = loadVera('LayoutState')
const {UI} = require('./record-ui')

const schema = {item:'text', price:'number', qty:'number', startAt:'time'}
function program(layout, fields = schema, custom = 'string', view = '') {
  const s = new v.Sketch()
  s.title = 'Records'
  s.list = new v.SketchList()
  s.list.label = 'Orders'
  s.list.fields = Object.entries(fields).map(([id, kind]) => Object.assign(new v.ListField(), {id, label:id, kind}))
  const c = new v.Composition(s)
  c.inputs = s.inputs = [Object.assign(new v.SketchInput(), {id:'currency', label:'Currency', kind:'text', setting:true})]
  c.widgets.set('currency', 'text_field')
  if (layout) c.recordLayout = Object.assign(new RecordLayout(), layout)
  const extra = custom && new FragmentSpec('custom', '', '', [new StateFieldSpec('memo', custom)], '',
    'memo: ' + (custom === 'string' ? '""' : '0'), '', view, [], [])
  const source = v.assembleProgram(c, [], extra || null)
  return {c, source, code:compileVeraSource(source).vbc2}
}
// Edit only serialized fixtures. The live state crosses the codec or UI boundary.
const encode = state => JSON.stringify(encodeRuntimeValue(state))
const fieldTag = (record, name) => record[2].find(([key]) => key === name)?.[1]
const put = (record, name, value) => {
  const pair = record[2].find(([key]) => key === name)
  assert.ok(pair, 'fixture has no field ' + name)
  pair[1] = value
}
const rows = (record, name = 'entries') => fieldTag(record, name)[1]
const field = (record, name) => fieldTag(record, name)[1]
const saved = u => encodeRuntimeValue(u.state)
const names = u => rows(saved(u)).map(row => field(row, 'item')).reverse()
function changeSnapshot(payload, change) {
  const record = JSON.parse(payload)
  change(record)
  return JSON.stringify(record)
}
function send(u, action, value = 0) {
  u.state = u.vm.execute(action, [u.state, typeof value === 'string' ? new VeraStringValue(value) : new VeraNumberValue(value)])
}
function add(u, name, price, qty, time) {
  for (const [k, value] of Object.entries({item:name, price, qty, startAt:time})) send(u, 'set_draft_' + k, value)
  send(u, 'addEntry')
}
function move(from, to, snapshot) {
  const payload = migrateLayoutState(from.c, to.c, to.code, snapshot)
  assert.ok(payload, 'migration refused')
  const u = new UI(to.source)
  u.start(payload)
  return u
}
const plain = program(null)
const u = new UI(plain.source)
add(u, 'A', '2', '3', 300)
add(u, 'B', '1', '6', 300)
add(u, 'C', '0.0000000123', '4', 100)
add(u, 'D', '3', '2', 300)
add(u, 'E', '4', '4', 400)
send(u, 'removeEntry', 1)
send(u, 'set_draft_price', '12,')
const snapshot = changeSnapshot(encode(u.state), record => {
  put(record, 'currency', ['s', 'EUR'])
  put(record, 'settingsOpen', ['b', true])
  put(record, 'memo', ['s', 'notes'])
})
u.start(snapshot)
const editable = program({details:true}, {...schema, done:'toggle', note:'text'})
const upgraded = move(plain, editable, snapshot)
const upgradedState = saved(upgraded)
assert.equal(field(upgradedState, 'removedAt'), 1)
assert.equal(field(rows(upgradedState, 'removedEntries')[0], 'typed_qty'), '6')
assert.equal(field(rows(upgradedState)[1], 'typed_price'), '0.0000000123')
for (const row of [...rows(upgradedState), ...rows(upgradedState, 'removedEntries')]) {
  assert.equal(field(row, 'done'), false)
  assert.equal(field(row, 'note'), '')
}
for (const [key, expected] of Object.entries({memo:'notes', currency:'EUR', settingsOpen:true, draft_price:'12,', editingRow:-1})) {
  assert.equal(field(upgradedState, key), expected)
}
const high = program({order:'high', operation:'multiply', details:true, group:'item'})
for (const [target, order] of [
  [program({order:'earliest'}), ['C','A','B','D','E']],
  [program({order:'latest'}), ['E','A','B','D','C']],
  [high, ['E','A','B','D','C']],
  [program({order:'low', operation:'multiply'}), ['C','A','B','D','E']],
  [program({order:'high', operation:'divide', reverse:true}), ['C','B','A','E','D']]
]) {
  const moved = move(plain, target, snapshot)
  assert.equal(field(saved(moved), 'removedAt'), order.slice().reverse().indexOf('B'))
  send(moved, 'undoRemove')
  moved.reload()
  assert.deepEqual(names(moved), order)
  assert.deepEqual(names(move(target, target, encode(moved.state))), order)
}
const editing = move(plain, high, snapshot)
send(editing, 'editRecord', 0)
send(editing, 'set_draft_qty', '4,50')
const editingSnapshot = changeSnapshot(encode(editing.state), record => {
  for (const key of ['recPage', 'recOpen', 'recordOffset']) put(record, key, ['n', 10])
})
const low = program({order:'low', operation:'multiply', details:true, group:'item'})
const moved = move(high, low, editingSnapshot)
const movedState = saved(moved)
assert.equal(field(movedState, 'editingRow'), 3)
assert.equal(field(movedState, 'draft_qty'), '4,50')
for (const [k, n] of Object.entries({recPage:0, recOpen:-1, recordOffset:0})) assert.equal(field(movedState, k), n)
send(moved, 'cancelRecord')
assert.equal(field(saved(moved), 'draft_price'), '12,')
assert.equal(migrateLayoutState(high.c, plain.c, plain.code, encode(editing.state)), null)
assert.equal(migrateLayoutState(plain.c, high.c, high.code, ''), '')
assert.equal(migrateLayoutState(plain.c, high.c, 'bad bytecode', snapshot), null)
for (const bad of ['{', '["n",1]', snapshot.replace('["n",2]', '["n","2"]'), snapshot.replace('["n",2]', '["n",1e999]')]) {
  assert.equal(migrateLayoutState(plain.c, high.c, high.code, bad), null)
}
for (const mutate of [
  state => { const row = rows(state)[0]; row[2] = row[2].filter(([key]) => key !== 'item') },
  state => put(rows(state)[0], 'minute', ['n', -1]),
  state => put(rows(state, 'removedEntries')[0], 'price', ['s', '1']),
  state => rows(state, 'removedEntries').push(rows(state)[0]),
  state => put(state, 'removedAt', ['n', 9]),
  state => put(state, 'draft_qty', ['n', 3]),
  state => put(state, 'memo', ['n', 5]),
  state => state[2].push(['memo', ['s', 'duplicate']])
]) {
  const bad = changeSnapshot(snapshot, mutate)
  assert.equal(migrateLayoutState(plain.c, high.c, high.code, bad), null)
}
const oversized = changeSnapshot(snapshot, state => put(state, 'memo', ['s', 'é'.repeat(600000)]))
assert.equal(migrateLayoutState(plain.c, high.c, high.code, oversized), null)
assert.equal(validateLayoutCarry(plain.code, oversized), null)
for (const target of [program({}, {item:'text'}), program({}, {...schema, startAt:'date'}),
  program({}, schema, ''), program({}, schema, 'number'),
  program({}, schema, 'string', '{ let fail: LogEntry = state.entries[99]; }')]) {
  assert.equal(migrateLayoutState(plain.c, target.c, target.code, snapshot), null)
}
// Only the filter and navigation are transient. An active adjustment is an unsaved draft.
const controls = program({details:true, search:['item'], group:'item', adjust:'price'})
const filtered = move(plain, controls, snapshot)
send(filtered, 'searchRecords', 'nothing matches')
send(filtered, 'openRecord', 2)
const filteredSnapshot = encode(filtered.state)
const basic = program({})
const cleared = move(controls, basic, filteredSnapshot)
const clearedState = saved(cleared)
for (const name of ['recQuery', 'recChange', 'recOpen', 'recPage']) assert.equal(fieldTag(clearedState, name), undefined)
assert.deepEqual(names(cleared), names(filtered))
assert.equal(field(rows(clearedState, 'removedEntries')[0], 'item'), 'B')
send(filtered, 'editRecord', 0)
send(filtered, 'setAdjustment', '1.50')
assert.equal(migrateLayoutState(controls.c, basic.c, basic.code, encode(filtered.state)), null)
assert.equal(field(saved(move(controls, controls, encode(filtered.state))), 'recChange'), '1.50')

// A chronological view may still display a ratio. Validate even an invisible denominator awaiting Undo.
const ratio = program({order:'earliest', operation:'divide'})
assert.deepEqual(names(move(plain, ratio, snapshot)), ['C','A','D','E'])
const zero = changeSnapshot(snapshot, state => put(rows(state, 'removedEntries')[0], 'qty', ['n', 0]))
assert.equal(migrateLayoutState(plain.c, ratio.c, ratio.code, zero), null)
const statusSchema = {status:'number'}
const status = program(null, statusSchema)
const numeric = new UI(status.source)
send(numeric, 'set_draft_status', '1.25')
send(numeric, 'addEntry')
const withStatus = move(status, program({}, statusSchema), encode(numeric.state))
assert.equal(field(rows(saved(withStatus))[0], 'typed_status'), '1.25')
const moreFields = program({}, {...statusSchema, countAdded:'number', dateAdded:'date', timeAdded:'time'})
send(withStatus, 'editRecord', 0)
const active = move(program({}, statusSchema), moreFields, encode(withStatus.state))
const activeState = saved(active)
assert.equal(field(activeState, 'draft_countAdded'), '0')
assert.equal(field(rows(activeState)[0], 'dateAdded'), field(activeState, 'draft_dateAdded'))
assert.equal(field(rows(activeState)[0], 'timeAdded'), 0)
send(active, 'addEntry')
assert.equal(field(saved(active), 'editingRow'), -1)
assert.equal(field(rows(saved(active))[0], 'typed_countAdded'), '0')
const mistyped = changeSnapshot(encode(active.state), state => put(rows(state)[0], 'typed_status', ['s', '2']))
assert.equal(migrateLayoutState(moreFields.c, moreFields.c, moreFields.code, mistyped), null)

// Carry writes root members in the new init order. It must keep all their values, including row order.
const savedRoot = payload => {
  const [tag, identity, members] = JSON.parse(payload)
  return [tag, identity, new Map(members)]
}
assert.equal(validateLayoutCarry(plain.code, ''), '')
assert.deepEqual(savedRoot(validateLayoutCarry(plain.code, snapshot)), savedRoot(snapshot))
assert.deepEqual(savedRoot(validateLayoutCarry(controls.code, filteredSnapshot)), savedRoot(filteredSnapshot))
assert.equal(validateLayoutCarry(high.code, snapshot), null) // would reset the arrays rather than add typed shadows
assert.equal(validateLayoutCarry(basic.code, filteredSnapshot), null) // no exemption for UI fields without a recipe
assert.equal(validateLayoutCarry(program(null, schema, '').code, snapshot), null)
assert.equal(validateLayoutCarry(program(null, schema, 'number').code, snapshot), null)
assert.equal(validateLayoutCarry(program(null, schema, 'string', '{ let fail: LogEntry = state.entries[99]; }').code, snapshot), null)
assert.equal(validateLayoutCarry(program(null, schema, 'string', '{ state.entries.push(state.entries[0]); }').code, snapshot), null)
assert.equal(encode(u.state), snapshot)
console.log('layout-state-check: passed')
