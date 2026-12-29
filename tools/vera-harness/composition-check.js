// The composition record and structural edits: the record rebuilds the program it describes, every edit op produces a
// program that compiles and runs, bad edits are refused, and Jev's answer is read conservatively. No network.
'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const {ModelGateway, ModelSettings} = loadVera('harness/model/ModelGateway')
const {SettingsStore, settings} = loadVera('SettingsStore')
let contentAsked = 0
let contentReply = JSON.stringify(Object.assign({holes: {rowMatches2: 'return query.length() === 0 || strings.contains(strings.toLowerCase(label), strings.toLowerCase(query));'}}, {title: 'Books', section2_items: [['Dune', 'Sand.'], ['Emma', 'Manners.'], ['Ulysses', 'Dublin.']], section1_items: [['Milk', '2 L'], ['Eggs', '12'], ['Bread', '']]}))
function fakeGateway() {
  globalThis.__veraHttp = () => {
    const client = {data: null, on(event, callback) { if (event === 'dataReceive') client.data = callback }, off() {}, destroy() {}}
    client.requestInStream = async () => {
      contentAsked++
      const payload = 'data: ' + JSON.stringify({choices: [{delta: {content: contentReply}, finish_reason: 'stop'}], usage: {prompt_tokens: 4, completion_tokens: 2}}) +
        '\n\ndata: [DONE]\n\n'
      const bytes = Buffer.from(payload)
      client.data(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))
      return 200
    }
    return client
  }
  const store = new SettingsStore()
  store.setBaseUrl('https://fixture.invalid')
  store.setApiKey('k')
  store.setModel('m')
  return new ModelGateway(new ModelSettings(store))
}
const C = loadVera('VeraComposition')
const T = loadVera('VeraTemplates')
const {compileVeraSource} = loadVera('VeraCompiler')
const {VirtualMachine, deserializeVbc2} = loadVera('VeraInterpreter')
const {UiHostEnvironment, decodeVeraUi} = loadVera('VeraUi')
const selector = loadVera('harness/model/DecisionModel')

settings.getSelectorKey = () => 'test-key'
settings.hasExaKey = () => false
const lower = 'return query.length() === 0 || strings.contains(strings.toLowerCase(label), strings.toLowerCase(query));'

// The blocks of a screen in order, 'none' for an empty slot, as the removed section pick handed them over.
function blocks(kinds, layout) {
  return {sections: kinds.filter(k => k !== 'none').map(kind => ({kind})), layout: layout || 'stack'}
}
// A record for the given kinds, the way the composer stores one: the master list carries the rule a model wrote for it.
const built = async (outcome) => {
  const c = new C.Composition()
  c.layout = outcome.layout || 'stack'; c.prompt = 'books'
  for (const s of outcome.sections.filter(x => x.kind !== 'none')) {
    const spec = T.fragments().find(f => f.kind === s.kind)
    const values = new Map()
    for (const f of spec.slots) values.set(f.token, f.values[0])
    for (const f of spec.contentFields) values.set(f.token, f.fallback)
    for (const f of spec.listFields) values.set(f.token, f.fallbackRows.map(r => r.reduce((t, v, i) => t.split('{' + i + '}').join(v), f.rowTemplate)).join(f.separator))
    const holes = new Map(); if (s.kind === 'master_list') holes.set('rowMatches', lower)
    c.blocks.push(new C.Block(s.kind, values, holes))
  }
  const source = C.composeFrom(c)
  return {action: 'template', layout: c.layout, composition: C.compositionToJson(c), source}
}
const runs = src => { const r = compileVeraSource(src); const vm = new VirtualMachine(deserializeVbc2(r.vbc2 !== undefined ? r.vbc2 : r), new UiHostEnvironment()); decodeVeraUi(vm.execute('view', [vm.execute('init')])); return vm }

;(async () => {
  // the record rebuilds what the pipeline built, holes and layout included
  let b = await built(blocks(['filter_box', 'master_list', 'detail_view', 'none'], 'master_detail'))
  assert.equal(b.action, 'template'); assert.equal(b.layout, 'master_detail')
  let c = C.compositionFromJson(b.composition)
  assert.deepEqual(c.kinds(), ['filter_box', 'master_list', 'detail_view'])
  assert.equal(C.composeFrom(c), b.source)
  assert.match(b.source, /strings\.toLowerCase\(label\)/)
  assert.equal(C.compositionToJson(c), b.composition)
  assert.equal(C.compositionFromJson('nonsense'), null); assert.equal(C.compositionFromJson(''), null)
  assert.equal(C.compositionFromJson(b.composition.replace('master_list', 'no_such_kind')), null)

  // a one-block screen
  b = await built(blocks(['checklist', 'none', 'none', 'none']))
  const check = C.compositionFromJson(b.composition)
  assert.deepEqual(check.kinds(), ['checklist']); assert.equal(C.composeFrom(check), b.source)

  const answer = (op, target = 'none', kind = 'none', conf = 0.9) => JSON.stringify({answers: {
    'edit.op': {choice: op, confidence: conf}, 'edit.target': {choice: target, confidence: conf}, 'edit.kind': {choice: kind, confidence: conf}}})
  let selectorReply = ''
  let lastBody = ''
  selector.askSelector = async body => { lastBody = body; return selectorReply }
  const selectWith = reply => { selectorReply = reply; return (request, record, cancellation) => C.selectEdit(request, record, '', cancellation) }
  const gateway = fakeGateway()
  const change = (record, ...choice) => C.editComposition('Edit the screen', record, selectWith(answer(...choice)), undefined, gateway)
  const updated = async (...args) => {
    const result = await change(...args)
    assert.equal(result.applied, true, result.note)
    return result.composition
  }
  // add: a summary beside the checklist; both compile, the summary is wired to the checklist
  const summary = await updated(check, C.OP_ADD, 'none', 'list_summary')
  assert.deepEqual(summary.kinds(), ['checklist', 'list_summary']); runs(C.composeFrom(summary))
  assert.match(C.composeFrom(summary), /doneCount1\(state\)/)
  assert.match((await change(check, C.OP_ADD, 'none', 'checklist')).note, /cannot be applied/, 'a kind already there')
  assert.equal((await change(check, C.OP_ADD, 'none', 'nope')).applied, false)
  // remove / replace / move
  assert.match((await change(check, C.OP_REMOVE, 'checklist')).note, /cannot be applied/, 'never the last block')
  const two = await updated(check, C.OP_ADD, 'none', 'key_facts')
  assert.deepEqual((await updated(two, C.OP_REMOVE, 'checklist')).kinds(), ['key_facts'])
  assert.deepEqual((await updated(two, C.OP_REPLACE, 'key_facts', 'metrics')).kinds(), ['checklist', 'metrics'])
  assert.deepEqual((await updated(two, C.OP_TOP, 'key_facts')).kinds(), ['key_facts', 'checklist'])
  assert.deepEqual((await updated(two, C.OP_BOTTOM, 'checklist')).kinds(), ['key_facts', 'checklist'])
  assert.equal((await change(two, C.OP_REMOVE, 'metrics')).applied, false, 'not on the screen')
  runs(C.composeFrom(await updated(two, C.OP_TOP, 'checklist')))
  runs(C.composeFrom(await updated(two, C.OP_REPLACE, 'checklist', 'metrics')))
  // at most six blocks
  let six = check
  for (const kind of ['key_facts', 'metrics', 'note', 'rating', 'timer']) six = await updated(six, C.OP_ADD, 'none', kind)
  assert.equal(six.kinds().length, 6)
  assert.match((await change(six, C.OP_ADD, 'none', 'spotlight')).note, /cannot be applied/)
  // a layout: removing the detail drops the layout to the stack, holes of the kept blocks survive a move
  const md = C.compositionFromJson((await built(blocks(['filter_box', 'master_list', 'detail_view'], 'master_detail'))).composition)
  const noDetail = await updated(md, C.OP_REMOVE, 'detail_view')
  assert.equal(noDetail.layout, 'stack'); assert.deepEqual(noDetail.kinds(), ['filter_box', 'master_list'])
  assert.match((await change(md, C.OP_TOP, 'detail_view')).note, /cannot be applied/, 'no moves inside a layout')
  const moved = await updated(noDetail, C.OP_BOTTOM, 'filter_box')
  assert.deepEqual(moved.kinds(), ['master_list', 'filter_box'])
  const movedSource = C.composeFrom(moved)
  assert.match(movedSource, /strings\.toLowerCase\(label\)/, 'the model-written rule moves with its block')
  assert.match(movedSource, /\/\/@hole rowMatches1 begin/, 'and its marker follows the new slot number')
  runs(movedSource)

  // reading Jev's answer
  let e = await C.selectEdit('add a summary', check, '')
  assert.deepEqual(Object.keys(JSON.parse(lastBody).questions), ['edit.op', 'edit.target', 'edit.kind'])
  assert.deepEqual(Object.keys(JSON.parse(lastBody).questions['edit.target'].criteria).sort(), ['checklist', 'none'])
  selectorReply = answer('add_block', 'none', 'list_summary')
  e = await C.selectEdit('add a summary', check, '')
  assert.equal(e.op, 'add_block'); assert.equal(e.kind, 'list_summary'); assert.equal(e.target, '')
  selectorReply = answer('remove_block', 'checklist', 'none')
  e = await C.selectEdit('remove the list', check, '')
  assert.equal(e.op, 'remove_block'); assert.equal(e.target, 'checklist')
  selectorReply = answer('add_block', 'none', 'list_summary', 0.3)
  assert.equal((await C.selectEdit('add a summary', check, '')).op, 'none', 'unsure')
  selectorReply = answer('remove_block', 'metrics', 'none')
  assert.equal((await C.selectEdit('remove metrics', check, '')).op, 'none', 'a target that is not on the screen')
  selectorReply = answer('replace_block', 'checklist', 'none')
  assert.equal((await C.selectEdit('replace the list', check, '')).op, 'none', 'replace with nothing')
  selectorReply = answer('none', 'checklist', 'metrics')
  assert.equal((await C.selectEdit('change the items', check, '')).op, 'none')
  selectorReply = 'not json'
  assert.equal((await C.selectEdit('add a summary', check, '')).op, 'none')

  // end to end with a stub selector: the added block gets its own text, the screen rebuilds, a "none" falls through
  contentAsked = 0
  contentReply = JSON.stringify({section1_done_label: 'Ticked', section1_total_label: 'All', section1_left_label: 'To go'})
  let r = await change(check, C.OP_ADD, 'none', 'list_summary')
  assert.equal(r.applied, true); assert.equal(contentAsked, 1); assert.match(r.source, /"Ticked"/); assert.ok(r.vbc2.length > 0)
  assert.deepEqual(r.composition.kinds(), ['checklist', 'list_summary'])
  r = await change(check, C.OP_NONE, 'none', 'none')
  assert.equal(r.applied, false); assert.equal(r.source, ''); assert.equal(contentAsked, 1)
  selectorReply = answer('add_block', 'none', 'list_summary')
  r = await C.editComposition('x', check, async () => { throw Error('selector down') }, undefined, gateway)
  assert.equal(r.applied, false); assert.match(r.note, /selector down/)
  r = await change(check, C.OP_REMOVE, 'checklist')
  assert.equal(r.applied, false, 'the last block stays: the model refines instead')
  console.log('composition-check ok')
})().catch(e => { console.error(e); process.exit(1) })
