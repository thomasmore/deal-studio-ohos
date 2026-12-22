'use strict'
// Record generation preserves the user-owned schema and verifies claims on the assembled screen.
const assert = require('node:assert/strict')
const {loadVera} = require('./codeask-test-loader')
const {UI} = require('./record-ui')
const {AgentHost} = loadVera('agent/AgentHost')
const {AgentRequest,runAgent} = loadVera('agent/VeraAgent')
const {compositionToJson,compositionFromJson,rebuilds} = loadVera('VeraComposition')
const entries = {type:'entries',label:'Workouts',fields:[{id:'date',label:'Date',kind:'date'},
  {id:'activity',label:'Activity',kind:'text'},{id:'minutes',label:'Minutes',kind:'number'}]}
function choice(value) { return {choice:value,confidence:1,probabilities:{[value]:1}} }
async function probe(check, extra, capability = 'edit') {
  const host=new AgentHost(),calls=[]
  const needs=[entries]
  if(extra) needs.push({type:'other',what:extra})
  let plans=0
  const writes=[]
  host.askPlan=async()=>{plans++;return JSON.stringify({title:'Training',needs})}
  host.askJev=async body=>{
    const q=JSON.parse(body).questions
    calls.push(Object.keys(q))
    if (calls.length === 2) {
      assert.deepEqual(Object.keys(q), ['does.0'])
      assert.match(q['does.0'].instructions, new RegExp(extra))
      assert.match(JSON.parse(body).state, /function view\(/)
      return check==='missing'?'{}':JSON.stringify({answers:{'does.0':choice(check)}})
    }
    assert.equal(calls.length, 1, 'one composition batch before verification')
    const votes = {theme:'clean', 'record.layout':'editable', 'record.need.0':capability}
    for (const [k,v] of Object.entries(votes)) assert.ok(q[k]?.criteria[v], k + '=' + v)
    return JSON.stringify({answers:Object.fromEntries(Object.entries(votes).map(([k,v])=>[k,choice(v)]))})
  }
  host.language='VERA-L'
  host.fillBlocks=async()=>assert.fail('record layout must assemble locally')
  host.askCode=async(_system,user)=>{writes.push(user);return '<cannot>The test writer did not supply this feature.</cannot>'}
  const result=await runAgent(Object.assign(new AgentRequest(),{prompt:'Save workouts with dates, activities and minutes. '+extra}),host)
  assert.equal(plans,1)
  assert.equal(result.errors,'',result.note)
  assert.ok(result.vbc2,result.note)
  assert.equal(calls.length,2)
  assert.ok(!calls.flat().some(k=>/^(list\.part|clock\.part|ready\.|need\.|asked\.field\.|section\d+\.)/.test(k)))
  return {result,writes}
}
function persisted(result) {
  assert.ok(result.record, result.note)
  const snapshot=compositionToJson(result.record)
  const restored=compositionFromJson(snapshot)
  assert.ok(restored && rebuilds(restored,result.source))
  assert.ok(restored.layoutRecipe, 'record preserves the editable layout recipe')
}
async function main(){
  const clean=await probe('yes','Edit any workout')
  assert.deepEqual(clean.writes,[])
  assert.equal(clean.result.screen.open().length,0)
  persisted(clean.result)
  const u=new UI(clean.result.source)
  const node=action=>u.nodes.find(n=>n.action===action&&n.enabled)
  for(const [key,value] of [['date',20100],['activity','Cycling'],['minutes','25']]) u.send(node('set_draft_'+key),value)
  u.tap(node('addEntry'));u.reload();u.tap(node('editRecord'))
  assert.equal(node('set_draft_activity').value,'Cycling')
  assert.ok(node('set_draft_date'))
  assert.equal(Number(node('set_draft_minutes').value),25)
  // Even a proposed edit capability must go back to the writer on a negative or omitted verdict.
  for (const [verdict, need, capability] of [
    ['missing', 'Edit any workout', 'edit'],
    ['no', 'Edit any workout', 'edit'],
    ['no', 'Export to a spreadsheet', 'writer']
  ]) {
    const fallback=await probe(verdict,need,capability)
    assert.equal(fallback.writes.length,1)
    assert.ok(fallback.writes[0].includes(need))
    assert.equal(fallback.result.screen.open().length,0)
    const slot = fallback.result.screen.slots.find(s => s.id === 'custom.0')
    assert.ok(slot, `${verdict}: ${JSON.stringify(fallback.result.screen.slots.map(({id,need,fill}) => [id,need,fill]))}`)
    assert.equal(slot.need, need)
    assert.equal(slot.fill, 'reported')
    assert.ok(new UI(fallback.result.source).texts().includes('The test writer did not supply this feature.'))
  }
  console.log('unified-route-check: one selection batch, schema and persistence, verified claims and writer fallback')
}
main().catch(e=>{console.error(e);process.exitCode=1})
