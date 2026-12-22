'use strict'
// Acceptance vectors for the fixed 40-plan comparison only. Never imported by selection or generation.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {UI} = require('../../vera-harness/record-ui')
const dir = process.argv[2]
const load = (id,arm) => JSON.parse(fs.readFileSync(path.join(dir,id+arm+'.json'),'utf8'))
let tried = 0, layouts = 0
for(const {id} of require('./cases.json')) {
  const d=load(id,'D')
  if (d.editTrials) {
    if (d.editOffered) assert.ok(Object.keys(d.editTrials).length, id+': no edit trials')
    if (Object.keys(d.editTrials).length) layouts++
    for (const [key,outcome] of Object.entries(d.editTrials)) {
      tried++
      assert.equal(outcome,'opened',id+': '+key)
    }
  }
  if (!fs.existsSync(path.join(dir,id+'C.json')) && !fs.existsSync(path.join(dir,id+'B.json'))) {
    assert.ok(d.built || d.writer,id+': incomplete')
    continue
  }
  const b=load(id,'B'), c=load(id,'C')
  assert.ok(b.plan===c.plan && c.plan===d.plan,id+': mixed plans')
  assert.ok(!c.built || d.built,id+': lost a writer-free build')
}
if (tried) console.log('PASS synthetic edit choices: '+tried+' opened across '+layouts+' layouts')
function open(id) {
  const app=load(id+'-descriptive','D')
  assert.ok(app.built,id)
  const ui=new UI(app.source)
  const control=(name,i=0)=>{
    const n=ui.nodes.filter(n=>n.action===name && n.enabled)[i]
    assert.ok(n,id+': missing enabled '+name+' '+i)
    return n
  }
  const tap=(name,i)=>ui.tap(control(name,i))
  const send=(name,value)=>ui.send(control(name),value)
  const add=(...values)=>{
    const names=ui.nodes.filter(n=>n.action.startsWith('set_draft_')).map(n=>n.action)
    assert.equal(names.length,values.length)
    values.forEach((v,i)=>send(names[i],v));tap('addEntry');ui.reload()
  }
  const has=text=>assert.ok(ui.texts().some(s=>s.replace(/\u00a0/g,' ').includes(text)),id+' missing '+text+': '+ui.texts().join('|'))
  const rows=()=>ui.nodes.filter(n=>n.kind==='listitem').map(n=>n.text)
  return {ui,tap,send,add,has,rows}
}
{
  const {add,tap,has}=open('hc-03')
  add(20100,'Oven','45','Door');add(20101,'AC','25','Leak');has('$70.00')
  tap('openRecord',1);has('Appliance: Oven');has('Notes: Door');tap('openRecord')
}
{
  const {add,tap,has}=open('hf-02')
  add(20100,'Run','20');add(20101,'Cycle','15');add(20102,'Run','10');has('45 min');has('Run · 30 min');has('Cycle · 15 min')
  tap('editRecord');add(20103,'Cycle','5');has('Run · 20 min');has('Cycle · 20 min')
}
{
  const {add,has,tap}=open('pf-03')
  add('Food','40','Alex');add('Hotel','0','Bo');add('Cafe','0','Cy');has('Names entered: 3')
  add('Taxi','0','Dee');has('Bo pays Alex 10.00');has('Cy pays Alex 10.00');has('Dee pays Alex 10.00')
  tap('removeEntry');has('Names entered: 3');tap('undoRemove');has('Bo pays Alex 10.00')
}
for(const id of ['sc-01','tp-01']) {
  const {add,send,has,rows}=open(id)
  add('North','111','Orange');add('South','222','Blue');send('searchRecords',id==='sc-01'?'NOr':'OrAnGe')
  has('Matches: 1');assert.deepEqual(rows(),['North']);send('searchRecords','');has('Matches: 2')
}
{
  const {add,rows,tap}=open('pt-03');add('Blue');add('Green');tap('editRecord',1);add('Red')
  assert.deepEqual(rows(),['Green','Red']);tap('removeEntry');tap('undoRemove');assert.deepEqual(rows(),['Green','Red'])
}
{
  const {add,send,has,tap}=open('si-02');add('Rice','3');add('Beans','4');tap('editRecord',1)
  send('setAdjustment','3');tap('adjustRecord',1);tap('addEntry');has('Rice · 6');tap('editRecord',1)
  send('setAdjustment','1');tap('adjustRecord');tap('addEntry');has('Rice · 5')
}
{
  const {add,send,has,tap}=open('tp-03');send('set_homeCurrency','USD');add('Meal','10','EUR','1.2');add('Cab','500','JPY','0.01')
  has('17.00 USD');tap('editRecord',1);add('Meal','20','EUR','1.2');has('29.00 USD')
}
{
  const {add,rows,tap}=open('ts-03');add('Late',900);add('Early',510);add('Noon',720)
  assert.deepEqual(rows(),['Early','Noon','Late']);tap('editRecord',1);add('First',480);assert.deepEqual(rows(),['First','Early','Late'])
}
console.log('PASS fixed D outputs: repair details, workout dates and chart, transfers, directory and wishlist search, editing, stock, conversion and ordering')
