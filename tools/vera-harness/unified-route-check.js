'use strict'
// D never delegates its user-owned schema to a catalogue entry, even on a stale or hostile reply.
const assert = require('node:assert/strict')
const {loadVera} = require('./codeask-test-loader')
const {UI} = require('./record-ui')
const {AgentHost} = loadVera('agent/AgentHost')
const {AgentRequest,runAgent} = loadVera('agent/VeraAgent')
const {setRecordBench} = loadVera('RecordBench')
const {compositionToJson,compositionFromJson,rebuilds} = loadVera('VeraComposition')
const entries = {type:'entries',label:'Workouts',fields:[{id:'date',label:'Date',kind:'date'},
  {id:'activity',label:'Activity',kind:'text'},{id:'minutes',label:'Minutes',kind:'number'}]}
function choice(value) { return {choice:value,confidence:1,probabilities:{[value]:1}} }
async function probe(arm,check,extra) {
  setRecordBench(arm)
  const host=new AgentHost(),calls=[]
  const needs=[entries]
  if(extra) needs.push({type:'other',what:extra})
  let plans=0,writes=0,sections=0
  host.askPlan=async()=>{plans++;return JSON.stringify({title:'Training',needs})}
  host.askJev=async body=>{
    const q=JSON.parse(body).questions
    calls.push(Object.keys(q))
    if ('does.0' in q) return check==='missing'?'{}':JSON.stringify({answers:{'does.0':choice(check)}})
    const answers={theme:choice('clean'),'record.layout':choice('editable'),'record.need.0':choice('edit'),
      'list.part':choice('record_log'),'asked.field.date':choice('added'),'covers.0':choice('list'),'asked.other.0':choice('added')}
    return JSON.stringify({answers})
  }
  host.language='VERA-L'
  const fill=host.fillBlocks
  // Preserve the pre-hole values like SectionFill.prepareSections on the phone.
  host.fillBlocks=async req=>{sections++;const filled=await fill(req);filled.baseValues=filled.values;return filled}
  host.askCode=async()=>{writes++;return '<cannot>Outside the offline test.</cannot>'}
  const result=await runAgent(Object.assign(new AgentRequest(),{prompt:'Save workouts with dates, activities and minutes. '+(extra||'')}),host)
  assert.equal(plans,1)
  if(arm==='D') {
    assert.equal(sections,0)
    assert.ok(!calls.flat().some(k=>/^(list\.part|clock\.part|ready\.|need\.|asked\.field\.|section\d+\.)/.test(k)))
    assert.equal(calls.filter(keys=>keys.includes('theme')).length,1)
    assert.ok(calls[0].includes('record.layout'))
  }
  return {result,calls,writes,sections}
}
function persisted(result) {
  assert.ok(result.record, result.note)
  const snapshot=compositionToJson(result.record)
  const restored=compositionFromJson(snapshot)
  assert.ok(restored && rebuilds(restored,result.source))
  return snapshot
}
async function main(){
  const legacy=await probe('C')
  assert.equal(legacy.sections,1)
  const old=persisted(legacy.result)
  const clean=await probe('D','yes','Edit any workout')
  assert.equal(clean.writes,0)
  assert.equal(clean.calls.length,2)
  assert.equal(clean.calls[1][0],'does.0')
  const current=persisted(clean.result)
  assert.ok(rebuilds(compositionFromJson(old),legacy.result.source))
  const u=new UI(clean.result.source)
  const node=action=>u.nodes.find(n=>n.action===action&&n.enabled)
  for(const [key,value] of [['date',20100],['activity','Cycling'],['minutes','25']]) u.send(node('set_draft_'+key),value)
  u.tap(node('addEntry'));u.reload();u.tap(node('editRecord'))
  assert.equal(node('set_draft_activity').value,'Cycling')
  assert.ok(node('set_draft_date'))
  assert.equal(Number(node('set_draft_minutes').value),25)
  for (const response of ['missing','no']) {
    const fallback=await probe('D',response,'Export to a spreadsheet')
    assert.ok(fallback.writes>0)
    assert.equal(fallback.calls.filter(keys=>keys.includes('does.0')).length,1)
  }
  const normal=await probe('off','yes','Edit any workout')
  assert.deepEqual(normal.calls,clean.calls)
  assert.equal(normal.result.source,clean.result.source)
  assert.ok(rebuilds(compositionFromJson(current),clean.result.source))
  console.log('PASS unified route: one selection, preserve schema, verify prose, recover writer, round-trip both records')
}
main().catch(e=>{console.error(e);process.exitCode=1})
