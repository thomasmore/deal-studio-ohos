'use strict'
// Use exact source in the phone's compose trace, not hand-authored layouts.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const {UI}=require('../../vera-harness/record-ui')
const dir=process.argv[2]
function load(id){
  const events=fs.readFileSync(path.join(dir,'runs',id+'-descriptive','C','trace.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
  const compose=events.find(e=>e.event==='compose')
  assert.ok(compose.served&&compose.answers.some(x=>x.startsWith('record.layout=')))
  const ui=new UI(compose.source)
  const fill=(...values)=>values.forEach((v,i)=>ui.type(ui.nodes.filter(n=>n.kind==='field')[i],v))
  const tap=(action,i=0)=>ui.tap(ui.nodes.filter(n=>n.action===action&&n.enabled)[i])
  const rows=()=>ui.summary().filter(n=>n.kind==='listitem').map(n=>n.text)
  return {ui,fill,tap,rows}
}
{
  const {ui,fill,tap,rows}=load('pt-03')
  fill('Blue');tap('addEntry');fill('Green');tap('addEntry');tap('editRecord',1);fill('Red');tap('addEntry');ui.reload()
  assert.deepEqual(rows().map(t=>t.split(' | ')[0]),['Green','Red'])
  tap('editRecord');fill('Orange');tap('cancelRecord');tap('removeEntry',1);assert.equal(rows().length,1)
  tap('undoRemove');assert.equal(rows().length,2);assert.ok(rows()[0].startsWith('Green |'))
  console.log('PASS thought inbox: change one of two, reload, cancel, remove, undo')
}
{
  const {ui,fill,tap,rows}=load('tp-03')
  const total=n=>assert.ok(ui.summary().some(x=>x.kind==='stat'&&x.text.startsWith(n+' USD |')))
  fill('USD','Meal','10','EUR','1.2');tap('addEntry');fill('USD','Cab','500','JPY','0.01');tap('addEntry');total('17.00')
  assert.ok(rows()[1].includes('12.00 USD')&&rows()[0].includes('5.00 USD'))
  tap('editRecord',1);fill('USD','Meal','20','EUR','1.2');tap('addEntry');ui.reload();total('29.00')
  tap('removeEntry');total('24.00');tap('undoRemove');total('29.00')
  console.log('PASS travel: 12 + 5 = 17 USD, edit to 29, reload, remove to 24, undo to 29')
}
