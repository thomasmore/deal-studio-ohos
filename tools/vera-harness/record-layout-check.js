'use strict'
const assert=require('node:assert/strict')
const {loadVera}=require('./source-loader'),v=loadVera('VeraCompose')
const {UI}=require('./record-ui')
const {readCapabilities,RecordOptions}=loadVera('RecordLayout')
function decode(body,numeric) {
  const schema=new RecordOptions()
  for(let i=0;i<numeric;i++){schema.ids.push('n'+i);schema.labels.push('Number '+i);schema.kinds.push('number')}
  return readCapabilities(body,schema,1,false,false)
}
const reply=(layout,op,need,confidence=1)=>JSON.stringify({answers:{'record.layout':{choice:layout,confidence},'row.operation':{choice:op,confidence},'row.total':{choice:'sum',confidence},'record.need.0':{choice:need,confidence},'record.need.1':{choice:'total',confidence}}})
function candidate(){
  const s=new v.Sketch();s.title='Test';s.list=new v.SketchList();s.list.label='Rows'
  s.list.fields=['label','price','quantity'].map((id,i)=>Object.assign(new v.ListField(),{id,label:id,kind:i?'number':'text'}))
  s.other=['Row work','Additional obligation']
  const comp=new v.Composition(s);comp.custom=s.other.slice();return comp
}
function bind(c,answer){
  v.bindRecordLayout(c,answer,c.custom.slice(),c.sketch.list.fields.map(f=>f.id+':'+f.kind),c.inputs[0]?.label||'')
}
async function test(layout,op,need){
  const comp=candidate();bind(comp,reply(layout,op,need))
  assert.deepEqual(comp.custom,comp.sketch.other)
  const ui=new UI(v.assembleProgram(comp)),tap=(action,index=0)=>ui.tap(ui.nodes.filter(n=>n.action===action&&n.enabled)[index])
  const enter=(...args)=>args.forEach((value,i)=>ui.type(ui.nodes.filter(n=>n.kind==='field')[i],value))
  const check=(length,total)=>{
    assert.equal(ui.nodes.filter(n=>n.kind==='listitem').length,length)
    if(layout==='computed')assert.equal(Number(ui.summary().find(n=>n.kind==='stat').text.split(' | ')[0]),total)
  }
  enter('A','2.5','4');tap('addEntry');enter('B','5','3');tap('addEntry');check(2,25)
  enter('Unfinished','20','40');tap('editRecord',1);enter('Changed','3','4');tap('cancelRecord');check(2,25)
  assert.deepEqual(ui.nodes.filter(n=>n.kind==='field').map(n=>n.value),['Unfinished','20','40'])
  tap('editRecord',1);enter('New','3','4');ui.reload();tap('addEntry');check(2,27)
  assert.ok(ui.summary().some(n=>n.kind==='listitem'&&n.text.startsWith('New |')))
  tap('removeEntry');check(1,12);tap('editRecord');tap('cancelRecord');tap('undoRemove');ui.reload();check(2,27)
  enter('Bad','9'.repeat(350),'2');assert.ok(!ui.nodes.some(n=>n.action==='addEntry'&&n.enabled))
  for(let i=0;i<9;i++){enter('row'+i,'0.0000000001','1');tap('addEntry')}
  tap('editRecord');assert.equal(ui.nodes.filter(n=>n.kind==='field')[1].value,'0.0000000001');tap('addEntry')
  ui.tap(ui.nodes.find(n=>n.text==='Older'));check(1,27);tap('editRecord');enter('Oldest','4','4');tap('addEntry');check(1,31)
  tap('removeEntry');check(10,15)
  enter('Bad','invalid','2');assert.ok(!ui.nodes.some(n=>n.action==='addEntry'&&n.enabled));check(10,15)
}
async function main(){
  for(const body of ['','{}',reply('computed','bogus','result'),reply('none','multiply','total')])assert.equal(decode(body,2),null)
  assert.equal(decode(reply('computed','add','total'),1),null)
  assert.equal(decode(reply('editable','add','total',0),2),null)
  const comp=candidate();bind(comp,'');assert.equal(comp.recordLayout,null);assert.deepEqual(comp.custom,comp.sketch.other)
  const unit=candidate()
  unit.inputs.push(Object.assign(new v.SketchInput(),{id:'kg',kind:'text',label:'Unit'}))
  unit.recordFigures.set(unit.custom[0],Object.assign(new v.SketchValue(),{formula:'price * quantity',unit:'kg',
    given:new Map([['price',7],['quantity',2]]),result:14}))
  const ambiguous=JSON.parse(reply('computed','multiply','result'))
  ambiguous.answers['row.suffix']={choice:'use',confidence:1}
  bind(unit,JSON.stringify(ambiguous))
  assert.deepEqual(unit.custom,unit.sketch.other)
  for(const [op,symbol,result] of [['add','+',9],['multiply','*',14],['subtract','-',5],['reverse','-',-5]]){
    const c=candidate(),formula=op==='reverse'?'quantity - price':'price '+symbol+' quantity'
    for(const [i,expr] of [formula,'entryTotal'].entries())c.recordFigures.set(c.custom[i],Object.assign(new v.SketchValue(),{
      formula:expr,given:new Map([['price',7],['quantity',2]]),result,label:'Result',decimals:4}))
    bind(c,reply('computed',op,'result'))
    assert.deepEqual(c.custom,['Additional obligation']) // entryTotal is not a sum of products
    const u=new UI(v.assembleProgram(c))
    for(const [i,x] of ['Entry','7','2'].entries())u.type(u.nodes.filter(n=>n.kind==='field')[i],x)
    u.tap(u.nodes.find(n=>n.action==='addEntry'))
    assert.ok(!u.summary().some(n=>n.kind==='stat'),'no unrequested intermediate sum beside planned figures')
    assert.ok(u.summary().some(n=>n.kind==='listitem'&&n.text.includes('Result: '+result.toFixed(4))))
  }
  await test('computed','multiply','total');await test('editable','none','edit')
  console.log('PASS record edit, cancel, save, invalid input, computed rows, totals, reload, remove, undo and residual preservation')
}
main().catch(e=>{console.error(e.diagnostics||e);process.exitCode=1})
