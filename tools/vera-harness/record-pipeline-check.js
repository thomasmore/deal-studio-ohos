'use strict'
// Fixed NeedsPlan inputs and simulated selector votes. Exercises real routing, compilation and VM, not selector accuracy.
const assert = require('node:assert/strict')
const {loadVera} = require('./codeask-test-loader')
const {AgentHost} = loadVera('agent/AgentHost')
const {AgentRequest, runAgent} = loadVera('agent/VeraAgent')
const {setRecordBench} = loadVera('RecordBench')
const {parseSketch} = loadVera('VeraCompose')
const {UI} = require('./record-ui')

const entries = (...fields) => ({type:'entries', label:'Items', fields:fields.map(([id,kind])=>({id,label:id,kind}))})
const numbers = entries(['score','number'],['weight','number'])
const average = {type:'figure',id:'average',label:'Weighted average',format:'plain',means:'weighted average',
  formula:'entries.productTotal / entries.secondTotal',example:{given:{'entries.productTotal':9200,'entries.secondTotal':100},result:92}}
const other = what => ({type:'other',what})
async function probe(needs, {arm='D', layout='computed', role='total', verify='yes', prompt='Show each product and their sum', overrides={}}={}) {
  setRecordBench(arm)
  const host=new AgentHost(), calls=[]
  let plans=0, writes=0
  host.askPlan=async()=>{ plans++; return JSON.stringify({title:'Items',needs}) }
  host.askJev=async body=>{
    const questions=JSON.parse(body).questions, answers={}
    calls.push(Object.keys(questions))
    if ('does.0' in questions && verify==='missing') return '{}'
    for (const k in questions) {
      const choice=overrides[k] ?? (k==='record.layout'?layout:k==='row.operation'?'multiply':k==='row.total'?'sum':
        k.startsWith('record.need.')?role:k.startsWith('written.')?'right':k.startsWith('show.')?'stat':
        k.startsWith('asked.')?'asked':k.startsWith('does.')?verify:k==='theme'?'clean':k==='list.part'?'part':'none')
      answers[k]={choice,confidence:1,probabilities:{[choice]:1,yes:choice==='yes'?1:0}}
    }
    return JSON.stringify({answers})
  }
  host.language='VERA-L'
  host.askCode=async()=>{ writes++; return '<cannot>Unsupported in this fixture.</cannot>' }
  const result=await runAgent(Object.assign(new AgentRequest(),{prompt}),host)
  assert.equal(plans,1)
  for(const keys of calls) if(keys.includes('record.layout')) assert.ok(keys.includes('theme'),'no separate record request')
  return {result,calls,writes}
}
function drive(run) {
  assert.equal(run.writes,0)
  assert.ok(run.result.vbc2.length,run.result.note+' '+run.result.errors)
  const ui=new UI(run.result.source)
  const act=(name,i=0)=>ui.nodes.filter(n=>n.action===name&&n.enabled)[i]
  const tap=(name,i)=>ui.tap(act(name,i))
  const put=(name,value)=>ui.send(act('set_draft_'+name),value)
  const add=values=>{ for(const k in values)put(k,values[k]); tap('addEntry') }
  const rows=()=>ui.summary().filter(n=>n.kind==='listitem').map(n=>n.text.split(' | ')[0])
  return {ui,tap,put,add,rows}
}
async function main(){
  const need=other('Show each product and their sum')
  const covered=await probe([numbers,need])
  const calc=drive(covered)
  assert.ok(covered.result.composed.answers.includes('functional.verified=1,remaining=0'))
  assert.equal(covered.calls.length,2) // composition including layout, assembled-source check
  calc.add({score:'3',weight:'4'});calc.add({score:'2',weight:'5'})
  assert.ok(calc.ui.texts().includes('22.00'))
  for (const verify of ['no','missing']) {
    const rejected=await probe([numbers,need],{verify})
    assert.ok(!rejected.calls.some(keys=>keys.includes('need.0')),'no second catalogue lookup')
    assert.ok(rejected.writes>0,'unverified obligation goes to the writer')
    assert.equal(rejected.calls.filter(keys=>keys.includes('does.0')).length,1)
  }
  const edit=await probe([numbers,other('Edit any row')],{layout:'editable',role:'edit',prompt:'Edit any row'})
  assert.ok(edit.result.composed.answers.includes('functional.verified=1,remaining=0'))
  drive(edit)
  const plain=await probe([numbers],{arm:'off',layout:'none'})
  assert.equal(plain.calls.length,1);assert.ok(!plain.result.source.includes('editRecord'))
  const weighted=await probe([numbers,average],{prompt:'Calculate the weighted average of my entries'})
  const g=drive(weighted)
  assert.equal(weighted.calls.length,plain.calls.length)
  g.add({score:'80',weight:'25'});g.add({score:'96',weight:'75'})
  assert.ok(g.ui.texts().includes('92.0'));assert.ok(!g.ui.texts().includes('Total'))
  g.tap('editRecord',1);g.add({score:'60',weight:'25'});g.ui.reload();assert.ok(g.ui.texts().includes('87.0'))
  g.tap('removeEntry');assert.ok(g.ui.texts().includes('60.0'));g.tap('undoRemove');assert.ok(g.ui.texts().includes('87.0'))
  for(const figure of [{...average,example:{...average.example,result:45}},{...average,example:{given:{},result:92}}]){
    const bad=await probe([numbers,figure],{overrides:{'expr.average':'copy:entryTotal:'}})
    assert.ok(bad.writes>0,'invalid aggregate cannot be replaced by the first-field sum')
  }
  const product={...average,id:'product',label:'Product',means:'product per row',formula:'score * weight',
    example:{given:{score:3,weight:4},result:12}}
  const productOptions={role:'result',prompt:'Show each product',overrides:{'expr.product':'copy:entryTotal:'}}
  const exact=drive(await probe([numbers,product],productOptions))
  exact.add({score:'3',weight:'4'})
  assert.ok(exact.ui.texts().includes('Product: 12.0000') || exact.ui.texts().some(s=>/^Product: 12(\.0+)?$/.test(s)))
  assert.ok(!exact.ui.texts().includes('Product'))
  const invalid=await probe([numbers,{...product,example:{...product.example,result:45}}],productOptions)
  assert.ok(invalid.writes>0)
  const sum={...average,id:'products',label:'Total',means:'Sum of products',formula:'entries.productTotal',
    example:{given:{'entries.productTotal':12},result:12}}
  const single=drive(await probe([numbers,sum,need]))
  single.add({score:'3',weight:'4'})
  assert.equal(single.ui.texts().filter(s=>s==='Total').length,1)
  const warning={...average,id:'warning',label:'Warning',format:'yes_no',means:'Whether weights do not total 100',
    formula:'abs(entries.secondTotal - 100) > 0.000001',example:{given:{'entries.secondTotal':90},result:1}}
  const check=drive(await probe([numbers,average,warning]))
  check.add({score:'80',weight:'25'});assert.ok(check.ui.texts().includes('Yes'))
  check.add({score:'96',weight:'75'});assert.ok(check.ui.texts().includes('No'))
  for(const order of ['earliest','latest']){
    const list=entries(['title','text'],['visit','time'])
    const run=await probe([list,other('Sort by visit time')],{layout:order,role:'order',prompt:'Order visits by time'})
    const t=drive(run)
    t.add({title:'A',visit:600});t.add({title:'B',visit:480});t.add({title:'C',visit:600})
    const expected=order==='earliest'?['B','A','C']:['A','C','B']
    assert.deepEqual(t.rows(),expected);t.tap('editRecord',expected.indexOf('A'));t.add({title:'A',visit:420});t.ui.reload()
    const sorted=order==='earliest'?['A','B','C']:['C','B','A']
    assert.deepEqual(t.rows(),sorted);t.tap('removeEntry',1);assert.deepEqual(t.rows(),[sorted[0],sorted[2]])
    t.tap('undoRemove');assert.deepEqual(t.rows(),sorted)
  }
  const shifts=entries(['startDay','date'],['startTime','time'],['endDay','date'],['endTime','time'],['pause','number'],['rate','number'])
  const six=await probe([shifts],{layout:'editable',prompt:'Edit these rows'})
  const t=drive(six)
  t.add({startDay:20500,startTime:1320,endDay:20501,endTime:360,pause:'30',rate:'20'})
  t.add({startDay:20502,startTime:540,endDay:20502,endTime:720,pause:'0',rate:'30'})
  t.ui.reload();t.tap('editRecord',1)
  assert.deepEqual(t.ui.nodes.filter(n=>n.kind==='field').map(n=>n.value),['30','20'])
  assert.deepEqual(t.ui.nodes.filter(n=>['datefield','timefield'].includes(n.kind)).map(n=>n.numberValue),[20500,1320,20501,360])
  assert.equal(parseSketch(JSON.stringify({list:{...shifts,fields:[...shifts.fields,{id:'extra',kind:'text'}]}})),null)
  setRecordBench('off')
  assert.equal(parseSketch(JSON.stringify({list:shifts})).list.fields.length,6)
  console.log('PASS fixed record plans: verified coverage, writer recovery, aggregate math, ordering, six-field storage and isolation')
}
main().catch(e=>{console.error(e.diagnostics||e);process.exitCode=1})
