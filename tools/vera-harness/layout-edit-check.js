'use strict'
// Exercise the real agent -> saved version -> selector -> migration -> reload chain, offline.
const assert = require('node:assert/strict')
const {loadVera} = require('./codeask-test-loader')
const {UI} = require('./record-ui')
const {AgentHost} = loadVera('agent/AgentHost')
const {AgentRequest, AgentResult, runAgent} = loadVera('agent/VeraAgent')
const {copyPrepared} = loadVera('PreparedData')
const {editLayout} = loadVera('LayoutEdit')
const {OperationController} = loadVera('OperationCancellation')
const {compositionToJson, compositionFromJson, composeFrom, rebuilds, Block} = loadVera('VeraComposition')
const {encodeRuntimeValue} = loadVera('VeraInterpreter')
const {FragmentSpec} = loadVera('VeraTemplates')
const choice = value => ({choice:value,confidence:1,probabilities:{[value]:1}})
const snapshot = u => JSON.stringify(encodeRuntimeValue(u.state))
const node = (u, action) => u.nodes.find(n => n.enabled && n.action === action)
function answer(key) {
  const answers = {'layout.change':choice(key),'layout.whole':choice(key)}
  if (key.startsWith('add_')) answers['layout.type'] = choice(key.slice(4))
  return JSON.stringify({answers})
}
async function optionalText() {
  const v = loadVera('VeraCompose')
  const {compositionFromPlan} = loadVera('VeraComposition')
  const {saveLayoutRecipe} = loadVera('LayoutRecipe')
  const sketch = v.parseSketch(JSON.stringify({title:'Training',list:{label:'Minutes',
    fields:[{id:'minutes',kind:'number',label:'Minutes'}]}}))
  const comp = new v.Composition(sketch)
  comp.recordLayout = new (loadVera('RecordLayout').RecordLayout)()
  const record = compositionFromPlan(v.screenPlan(comp),'Log minutes',[],[])
  record.layoutRecipe = saveLayoutRecipe(comp)
  const source = composeFrom(record), old = new UI(source)
  old.send(node(old,'set_draft_minutes'),'25')
  old.tap(node(old,'addEntry'))
  const result = await editLayout('Add a text field "Notes"',record,source,snapshot(old),async () => answer('add_text'))
  assert.ok(result.applied,result.note)
  const u = new UI(result.source)
  u.start(result.migratedState)
  u.tap(node(u,'editRecord'))
  assert.equal(node(u,'set_draft_addedField1').value,'')
  u.send(node(u,'set_draft_minutes'),'28')
  u.tap(node(u,'addEntry'))
  assert.ok(!node(u,'addEntry'), 'original number remains required')
  u.send(node(u,'set_draft_minutes'),'33')
  u.tap(node(u,'addEntry'))
  u.reload()
  assert.deepEqual(u.state.fields.get('entries').elements.map(r=>r.fields.get('minutes').value),[28,33])
}
async function renameWithLargeNumber() {
  const {Composition, parseSketch, screenPlan} = loadVera('VeraCompose')
  const {compositionFromPlan} = loadVera('VeraComposition')
  const {saveLayoutRecipe} = loadVera('LayoutRecipe')
  const comp = new Composition(parseSketch(JSON.stringify({title: 'Training', list: {label: 'Minutes',
    fields: [{id: 'minutes', kind: 'number', label: 'Minutes'}]}})))
  const record = compositionFromPlan(screenPlan(comp), 'Log minutes', [], [])
  record.layoutRecipe = saveLayoutRecipe(comp)
  const source = composeFrom(record), ui = new UI(source)
  const minutes = Number.MAX_SAFE_INTEGER + 1
  ui.send(node(ui, 'set_draft_minutes'), String(minutes))
  ui.tap(node(ui, 'addEntry'))
  const saved = snapshot(ui)
  const renamed = await editLayout('Rename the list heading to "Training log"', record, source, saved, async () => {
    const reply = JSON.parse(answer('rename_list'))
    reply.answers['layout.type'] = choice('none')
    return JSON.stringify(reply)
  })
  assert.ok(renamed.applied, renamed.note)
  const restored = new UI(renamed.source)
  restored.start(renamed.migratedState)
  assert.equal(restored.state.fields.get('entries').elements[0].fields.get('minutes').value, minutes)
  const editable = await editLayout('Enable editing', record, source, saved, async () => answer('edit'))
  assert.ok(editable.unsafe && !editable.applied, 'the editable target still enforces its numeric bound')
}

async function main() {
  await optionalText()
  await renameWithLargeNumber()
  const host = new AgentHost(), request = new AgentRequest()
  request.prompt = 'Log workouts by activity, minutes and date.'
  const fields = [{id:'activity',label:'Activity',kind:'text'},{id:'minutes',label:'Minutes',kind:'number'},
    {id:'date',label:'Date',kind:'date'}]
  host.askPlan = async () => JSON.stringify({title:'Training',needs:[{type:'entries',label:'Workouts',fields}]})
  host.askJev = async () => JSON.stringify({answers:{theme:choice('clean'),'record.layout':choice('none')}})
  const result = await runAgent(request, host)
  assert.ok(result.record?.layoutRecipe, result.note)
  const restored = AgentResult.fromSnapshot(copyPrepared(result))
  assert.equal(restored.record.layoutRecipe,result.record.layoutRecipe)
  let record = compositionFromJson(compositionToJson(restored.record))
  assert.ok(rebuilds(record,result.source))
  // Simulate an existing written section. It must not be sent to Jev, dropped or rewritten.
  const custom = new Block('custom',new Map(),new Map())
  custom.literal = new FragmentSpec('custom','written','',[],'','','',
    'sections.push(ui.Section("content", "", "", [ui.Text("body", "Personal reminder")]));',[],[],[])
  custom.literal.indexed = false
  record.blocks.push(custom)
  let source = composeFrom(record), ui = new UI(source)
  for (const [activity,minutes,date] of [['Cycling','25',20100],['Swimming','30',20098]]) {
    for (const [key,value] of Object.entries({activity,minutes,date})) ui.send(node(ui,'set_draft_'+key),value)
    ui.tap(node(ui,'addEntry'))
  }
  assert.ok(!node(ui,'editRecord'))
  async function change(ask,key) {
    const old = compositionToJson(record)
    let calls = 0, problem = ''
    const changed = await editLayout(ask,record,source,snapshot(ui),async body => {
      calls++
      const q = JSON.parse(body).questions
      if (!q['layout.whole'].criteria[key] || body.includes('Personal reminder') || body.includes('Cycling')) problem = body
      return answer(key)
    })
    assert.equal(compositionToJson(record),old)
    assert.equal(calls,1,ask)
    assert.equal(problem,'')
    assert.ok(changed.applied,ask+': '+changed.note)
    record = compositionFromJson(compositionToJson(changed.composition))
    source = changed.source
    assert.ok(rebuilds(record,source))
    assert.equal(record.blocks.at(-1).literal.viewBlock,custom.literal.viewBlock)
    ui = new UI(source)
    ui.start(changed.migratedState)
    ui.reload()
    assert.ok(ui.texts().includes('Personal reminder'))
    assert.equal(ui.state.fields.get('entries').elements.length,2)
  }
  await change('Let me edit existing workouts','edit')
  assert.ok(node(ui,'editRecord'))
  await change('Show the most recent dates first','latest')
  await change('Show totals of minutes by activity as bars','group_sum_f0_f1')
  await change('Search by activity and open row details','search_f0_details')
  assert.ok(node(ui,'openRecord'))
  await change('Add a text field "Notes"','add_text')
  ui.tap(node(ui,'editRecord'))
  assert.equal(node(ui,'set_draft_activity').value,'Cycling')
  assert.equal(node(ui,'set_draft_minutes').value,'25')
  assert.ok(node(ui,'set_draft_addedField3'))
  const ask = 'Hide row details', select = async () => answer('remove_details')
  const lost = await editLayout(ask,record,source,'bad state',select)
  assert.ok(lost.unsafe && !lost.applied)
  const controller = new OperationController()
  await assert.rejects(editLayout(ask,record,source,snapshot(ui),async () => { controller.cancel(); return select() },controller),
    e => e.name === 'OperationCancelledError')
  let sent = 0
  const refuse = async () => { sent++; return answer('decline') }
  const stale = record.copy(); stale.layoutRecipe = result.record.layoutRecipe
  for (const [c,s] of [[record,source+' '],[stale,source]]) {
    assert.equal((await editLayout(ask,c,s,'',refuse)).applied,false)
  }
  assert.equal(sent,0)
  assert.equal((await editLayout('Sync with my calendar',record,source,snapshot(ui),refuse)).applied,false)
  assert.equal(sent,1)
  console.log('PASS saved layout: 5 sequential edits, custom code, old data, cancellation, stale metadata and refusal')
}
main().catch(e=>{console.error(e);process.exitCode=1})
