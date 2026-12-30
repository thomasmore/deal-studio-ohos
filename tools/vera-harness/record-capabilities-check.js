'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const {UI} = require('./record-ui')
const v = loadVera('VeraCompose')
const {recordQuestions} = loadVera('RecordLayout')
const {setRecordBench} = loadVera('RecordBench')
setRecordBench('D')

function bind(schema, votes, weak = '', drift = false) {
  const s = new v.Sketch()
  s.title = 'Rows'
  s.list = new v.SketchList()
  s.list.label = 'Records'
  s.list.fields = Object.entries(schema).map(([id, kind]) => Object.assign(new v.ListField(), {id, label: id, kind}))
  s.other = ['First need', 'Unsupported']
  const c = new v.Composition(s)
  c.custom = s.other.slice()
  const times = Object.keys(schema).filter(k => ['date','time'].includes(schema[k]))
  const q = recordQuestions(Object.keys(schema).filter(k => schema[k] === 'number'), s.other, '', times.length===1 ? times[0] : '')
  v.addRecordCapabilities(q, s.list, s.other)
  const answers = {}
  for (const [key, choice] of Object.entries(votes)) {
    if (!weak) assert.ok(q[key]?.criteria[choice], `${key}=${choice} not offered`)
    answers[key] = {choice, confidence: key === weak ? 0.69 : 1}
  }
  const fields = s.list.fields.map(f => f.id + ':' + f.kind)
  v.bindRecordLayout(c, JSON.stringify({answers}), s.other, drift ? fields.reverse() : fields, '')
  assert.deepEqual(c.custom, s.other)
  assert.ok(!c.recordLayout?.claims.includes('Unsupported'))
  return c
}
function run(c) {
  const u = new UI(v.assembleProgram(c))
  const nodes = action => u.nodes.filter(n => n.action === action && n.enabled)
  const tap = (action, i = 0) => u.tap(nodes(action)[i])
  const type = (label, value) => {
    const field = u.nodes.find(n => ['field','numberfield'].includes(n.kind) && n.label === label)
    assert.ok(field, label + ' missing: ' + JSON.stringify(u.summary()))
    u.type(field, value)
  }
  const add = (...values) => {
    values.forEach((value, i) => type(c.sketch.list.fields[i].label, value))
    tap('addEntry')
  }
  const has = text => assert.ok(u.texts().includes(text), `${text} absent in ${JSON.stringify(u.texts())}`)
  return {u, nodes, tap, type, add, has}
}

function checkPlainDecimal() {
  const {UiHostEnvironment} = loadVera('VeraUi')
  const {VeraNumberValue} = loadVera('VeraInterpreter')
  const host = new UiHostEnvironment()
  const call = (name, args) => host.invoke('std/strings', name, args, false)
  const fallback = new VeraNumberValue(NaN)
  for (const n of [0, -0, Number.MIN_VALUE, -1.23e-20, 0.1 + 0.2, 1.23e21, Number.MAX_VALUE]) {
    const text = call('fromNumber', [new VeraNumberValue(n)])
    assert.match(text.value, /^-?\d+(?:\.\d+)?$/)
    assert.equal(call('toNumber', [text, fallback]).value, n)
  }
  for (const n of [NaN, Infinity, -Infinity]) {
    assert.equal(call('fromNumber', [new VeraNumberValue(n)]).value, '')
  }
}

function checkAdjustmentPrecision() {
  const schema = {item:'text', amount:'number', notes:'text'}
  const votes = {'record.adjust':'f1', 'record.details':'open'}
  for (const [amount, adjustment, button, expected] of [
    ['1.0000000001', '.0000000001', 1, '1.0000000002'],
    ['.000000001', '.000000001', 1, '0.000000002'],
    ['-.000000001', '.000000001', 0, '-0.000000002'],
  ]) {
    const {u, nodes, tap, type, add, has} = run(bind(schema, votes))
    add('Item', amount, 'Note')
    tap('editRecord')
    type('Adjust amount by', adjustment)
    tap('adjustRecord', button)
    assert.equal(nodes('set_draft_amount')[0].value, expected)
    assert.equal(nodes('addEntry')[0]?.text, 'Save changes', 'The adjusted decimal can be saved')
    tap('addEntry')
    u.reload()
    tap('openRecord')
    has('amount: ' + expected)
    const [row] = u.state.fields.get('entries').elements
    assert.equal(row.fields.get('amount').value, Number(expected))
  }
  console.log('PASS saved record adjustments preserve numeric precision in plain decimal text')
}

function checkRetainedDrafts() {
  const schema = {name:'text', amount:'number', at:'time', day:'date', active:'toggle'}
  const {VeraBooleanValue} = loadVera('VeraInterpreter')
  for (const layout of ['none', 'editable']) {
    const {u, nodes, tap, type} = run(bind(schema, {'record.layout':layout}))
    const draft = id => nodes('set_draft_' + id)[0]
    const setControls = (at, day, active) => {
      u.send(draft('at'), at)
      u.send(draft('day'), day)
      u.state = u.vm.execute(draft('active').action, [u.state, new VeraBooleanValue(active)])
      u.render()
    }
    const controls = () => [draft('at').numberValue, draft('day').numberValue, draft('active').checked]
    const form = () => [draft('name').value, draft('amount').value, ...controls()]
    const rows = () => u.state.fields.get('entries').elements.map(row =>
      Object.keys(schema).map(id => row.fields.get(id).value))
    type('name', 'First'); type('amount', '12.5'); setControls(480, 20123, true)
    assert.equal(nodes('addEntry')[0]?.text, 'Add')
    tap('addEntry')
    assert.deepEqual(form(), ['', '', 480, 20123, true], layout + ' Add draft')
    type('name', 'Second'); type('amount', '9'); tap('addEntry')
    assert.deepEqual(rows(), [['First', 12.5, 480, 20123, true], ['Second', 9, 480, 20123, true]])
    if (layout === 'none') continue
    type('name', 'Pending'); type('amount', '3'); setControls(720, 20125, false)
    tap('editRecord')
    assert.deepEqual(form(), ['Second', '9', 480, 20123, true])
    type('name', 'Updated'); type('amount', '4'); setControls(600, 20124, true)
    assert.equal(nodes('addEntry')[0]?.text, 'Save changes')
    tap('addEntry')
    u.reload()
    assert.deepEqual(rows(), [['First', 12.5, 480, 20123, true], ['Updated', 4, 600, 20124, true]])
    assert.deepEqual(form(), ['Pending', '3', 720, 20125, false], 'Save restores the prior Add draft')
  }
  console.log('PASS new Add retains time/date/toggle drafts and Save restores the prior Add draft')
}

function check() {
  const schema = {item:'text', owner:'text', amount:'number', active:'toggle', notes:'text', code:'text'}
  const votes = {'record.layout':'none', 'record.group':'sum_f1_f2', 'record.need.0':'group', 'record.need.1':'writer',
    'record.search':'all', 'record.details':'open', 'record.adjust':'f2', 'record.status':'f3'}
  assert.equal(bind(schema, votes, '', true).recordLayout, null)
  for (const choice of ['sum_f1_f2', 'sum_f2_f1', 'sum_f1_f99', '__proto__']) {
    const c = bind(schema, {...votes, 'record.group':choice}, choice === 'sum_f1_f2' ? 'record.group' : 'unused')
    assert.equal(c.recordLayout.group, '')
    assert.deepEqual(c.recordLayout.claims, [])
  }
  const c = bind(schema, votes)
  assert.deepEqual(c.recordLayout.claims, ['First need'])
  const {u, nodes, tap, type, add, has} = run(c)
  add('Blue','A','10'); add('Green','B','2'); add('Red','A','5')
  has('A · 15.0'); has('B · 2.0'); has('active: 0 of 3 · Off: 3')
  assert.deepEqual(u.nodes.filter(n => n.kind === 'progress').slice(0, 2).map(n => [n.eventValue,n.maximum]), [[15,15],[2,15]])
  tap('editRecord')
  const {VeraBooleanValue} = loadVera('VeraInterpreter')
  const flag = u.nodes.find(n=>n.kind==='toggle' && n.label==='active')
  u.state = u.vm.execute(flag.action, [u.state, new VeraBooleanValue(true)])
  u.render(); tap('addEntry'); has('active: 1 of 3 · Off: 2')
  type('Search item, owner, notes, code', 'lUe'); has('Matches: 1')
  tap('openRecord'); has('item: Blue'); has('amount: 10'); has('active: false'); has('code: ')
  tap('openRecord'); tap('editRecord'); type('Adjust amount by','4'); tap('adjustRecord'); tap('addEntry')
  u.reload(); has('A · 11.0'); has('Matches: 1')
  tap('removeEntry'); has('Matches: 0'); has('A · 5.0'); tap('undoRemove'); has('A · 11.0')
  tap('editRecord'); type('Adjust amount by','1'); tap('adjustRecord',1); tap('cancelRecord'); has('A · 11.0')
  tap('editRecord'); type('Adjust amount by','1'); tap('adjustRecord',1); tap('addEntry'); has('A · 12.0')
  type('Search item, owner, notes, code', '')
  for (let i = 0; i < 10; i++) add('row'+i, 'name'+i, '1')
  tap('summaryPage'); has('name9 · 1.0'); tap('recordPage'); has('Matches: 13')
  assert.equal(nodes('editRecord').length, 3)

  const ranked = run(bind({name:'text', distance:'number', gain:'number'}, {'record.layout':'computed',
    'row.operation':'inverse','record.rank':'high','row.total':'omit','record.need.0':'rank'}))
  ranked.add('A','2','10'); ranked.add('B','4','7'); ranked.add('C','3','12')
  const order = () => ranked.u.nodes.filter(n=>n.kind==='listitem').map(n=>n.text)
  assert.deepEqual(order(), ['A','C','B'])
  ranked.tap('editRecord',2); ranked.type('distance','0'); assert.equal(ranked.nodes('addEntry').length,0)
  ranked.type('distance','1'); ranked.tap('addEntry'); ranked.u.reload(); assert.deepEqual(order(), ['B','A','C'])

  // An edit can move a row across a removal while its undo is still pending.
  ranked.tap('removeEntry',1); ranked.tap('editRecord'); ranked.type('gain','1'); ranked.tap('addEntry')
  ranked.tap('undoRemove'); ranked.u.reload(); assert.deepEqual(order(), ['A','C','B'])
  const timed=run(bind({name:'text',at:'time'},{'record.layout':'earliest'}))
  const appointment=(name,at)=>{
    timed.type('name',name); timed.u.send(timed.nodes('set_draft_at')[0],at);timed.tap('addEntry')
  }
  appointment('A',480);appointment('B',600);appointment('C',720)
  timed.tap('removeEntry',1);timed.tap('editRecord');appointment('A',840);timed.tap('undoRemove');timed.u.reload()
  assert.deepEqual(timed.u.nodes.filter(n=>n.kind==='listitem').map(n=>n.text),['B','C','A'])

  const many=run(bind({name:'text'},{'record.group':'count_f0'}))
  many.add('one')
  const state=loadVera('VeraInterpreter').encodeRuntimeValue(many.u.state)
  const records=state[2].find(([key])=>key==='entries')[1][1]
  const sample=records[0]
  const restore=count=>{
    records.length=0
    for(let i=0;i<count;i++){
      const row=structuredClone(sample);row[2].find(([key])=>key==='name')[1][1]='name'+i;records.push(row)
    }
    many.u.start(JSON.stringify(state))
  }
  restore(499);many.add('last');many.u.reload();many.has('Limit: 500 records. Edit or remove an existing record before adding another.')
  many.type('name','over');assert.equal(many.nodes('addEntry').length,0)
  restore(764);many.u.reload();many.has('Summary unavailable');many.has('name763');many.tap('removeEntry');many.has('name762')
  many.tap('undoRemove');many.has('name763');many.tap('recordPage');many.has('name753')

  const split = run(bind({person:'text', paid:'number'}, {'record.group':'split_f0_f1', 'record.need.0':'split',
    'record.search':'f0'}))
  split.add('A','6'); split.add('A','4'); split.add('B','0'); split.add('C','0')
  split.has('B pays A 3.33'); split.has('C pays A 3.33'); split.has('A · share 3.34 · balance 6.66')
  split.type('Search person','B'); split.has('Matches: 1'); split.has('C pays A 3.33')
  split.type('person','D'); split.type('paid','1.001'); assert.equal(split.nodes('addEntry').length, 0)
  console.log('PASS D record schema, confidence, adjustments, details, filter, paging, grouped bars, ranked ratios and equal settlement')
}
// Exercise the real shared selector request as well as direct binding. No extra
// question round or copied schema. These cases intentionally use different ids.
async function routed(fields, votes, inputs = [], values = []) {
  const s = v.parseSketch(JSON.stringify({title:'Items', list:{label:'Rows',
    fields: Object.entries(fields).map(([id, kind]) => ({id,kind,label:id}))}, inputs, values, other:['Extra']}))
  const result = await v.composeFromSketch(new v.ComposeResult(), 'Records', s, async body => {
    const {questions} = JSON.parse(body)
    assert.ok(questions.theme && questions['record.layout'])
    const answers = {}
    for (const [k, choice] of Object.entries(votes)) assert.ok(questions[k]?.criteria[choice], k + '=' + choice)
    for (const k in questions) {
      const choice = votes[k] || (k === 'theme' ? 'clean' : k.startsWith('widget.') ? 'typed_number' :
        k.startsWith('asked.') ? 'asked' : k.startsWith('written.') ? 'right' : k.startsWith('show.') ? 'stat' : 'none')
      answers[k] = {choice, confidence:1, probabilities:{[choice]:1}}
    }
    return JSON.stringify({answers})
  })
  const comp = result.composition
  assert.ok(comp?.recordLayout, result.note)
  return run(comp)
}
async function fixtures() {
  checkPlainDecimal()
  checkAdjustmentPrecision()
  checkRetainedDrafts()
  check()
  const grouped = await routed({category:'text', units:'number'}, {'record.group':'sum_f0_f1','record.need.0':'group'})
  grouped.add('Work','4'); grouped.add('Travel','2'); grouped.add('Work','1')
  grouped.has('Work · 5.0'); grouped.has('Travel · 2.0')
  const high = await routed({label:'text', value:'number', effort:'number'}, {'record.layout':'computed',
    'row.operation':'divide', 'record.rank':'high', 'record.need.0':'rank'})
  high.add('First','5','1'); high.add('Second','9','3')
  assert.deepEqual(high.u.nodes.filter(n=>n.kind==='listitem').map(n=>n.text), ['First','Second'])
  const split = await routed({payer:'text', contribution:'number'}, {'record.group':'split_f0_f1','record.need.0':'split'},
    [{id:'participants', label:'Participants', kind:'count', value:3}],
    [{id:'perPerson',label:'Per person',format:'plain',means:'Equal share',formula:'entryTotal / participants',
      example:{given:{entryTotal:30, participants:3},result:10}}])
  const noSettlement = () => assert.ok(!split.u.texts().some(t=>t==='Settled'||t.includes(' pays ')||t.includes(' · share ')))
  split.add('P','30'); split.add('Q','0'); noSettlement()
  split.add('R','0'); split.has('Q pays P 10.00'); split.has('R pays P 10.00')
  split.type('Participants','4'); noSettlement()
  split.type('Participants','2'); noSettlement()
  split.type('Participants','3'); split.tap('removeEntry'); noSettlement()
  split.tap('undoRemove'); split.u.reload(); split.has('R pays P 10.00')
  console.log('PASS unified selector grouped summary, high ratio, split with explicit roster and non-payers')
}
fixtures().catch(e=>{ console.error(e.diagnostics || e); process.exitCode = 1 })
