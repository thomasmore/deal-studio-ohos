'use strict'
// Run the actual agent up to the first code request. No planner, writer, or phone requests.
// A private, append-only cache is shared across runs. Only --execute permits new cloud selector calls.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const assert = require('node:assert/strict')
const {parseArgs} = require('node:util')
const {loadVera} = require('../../vera-harness/codeask-test-loader')
const {UI} = require('../../vera-harness/record-ui')
const {AgentHost} = loadVera('agent/AgentHost')
const {AgentRequest, runAgent} = loadVera('agent/VeraAgent')
const {setRecordBench} = loadVera('RecordBench')
const {compositionToJson, compositionFromJson} = loadVera('VeraComposition')
const {editLayout} = loadVera('LayoutEdit')
const rows = require('./cases.json')
const hash = body => crypto.createHash('sha256').update(body).digest('hex')
const read = file => fs.readFileSync(file, 'utf8')
const put = (file, value) => fs.writeFileSync(file, JSON.stringify(value) + '\n', {flag:'wx', mode:0o600})
const {values: opts} = parseArgs({options:{archive:{type:'string'},cache:{type:'string'},out:{type:'string'},
  'check-edits':{type:'boolean'}, seed:{type:'string'}, arms:{type:'string',default:'D'},execute:{type:'boolean'},limit:{type:'string',default:'0'}}})
process.umask(0o077)
const db = new Map(), plans = new Map()
let fresh = 0, failure = null
function privateDir(dir) {
  const absolute = path.resolve(dir)
  if (!fs.existsSync(absolute)) fs.mkdirSync(absolute,{mode:0o700})
  const stat = fs.lstatSync(absolute)
  assert.ok(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077))
  const repo = fs.realpathSync(path.resolve(__dirname,'../../..'))
  assert.ok(!(fs.realpathSync(absolute) + '/').startsWith(repo + '/'))
}
function loadArchive() {
  for (const row of rows) {
    const events = read(path.join(opts.archive,row.id,'B','ordinary.jsonl')).trim().split('\n').map(JSON.parse)
    assert.equal(events[0].prompt,row.prompt)
    const replies = events.filter(e=>e.type==='result' && e.stage==='plan' && e.reply.includes('"needs"'))
    assert.equal(replies.length,1)
    plans.set(row.id,replies[0].reply)
    for (const attempt of events.filter(e=>e.type==='attempt' && e.stage==='jev')) {
      const answer = events.find(e=>e.id===attempt.id && e.type==='result' && e.status==='ok')
      if (answer) db.set(hash(attempt.request),answer.reply)
    }
  }
  for (const dir of [opts.seed,opts.cache].filter(Boolean)) {
    for (const file of fs.readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.reply$/.test(f))) {
      const base = path.join(dir,file.slice(0,64))
      const key = hash(JSON.parse(read(base+'.request')).body)
      assert.equal(key,file.slice(0,64))
      if (!db.has(key)) db.set(key,JSON.parse(read(base+'.reply')).reply)
    }
  }
}
async function select(body) {
  const key = hash(body), base = path.join(opts.cache,key)
  if (db.has(key)) return db.get(key)
  if (failure) throw failure
  if (fs.existsSync(base+'.request')) throw Error('Uncertain request, not replayed: '+key)
  if (!opts.execute || !process.env.TYPESAFE_API_KEY || !(fresh < Number(opts.limit))) throw Error('Missing reply: '+key)
  put(base+'.request',{body,at:Date.now()})
  fresh++
  const start = Date.now()
  const res = await fetch('https://api.typesafe.ai/v1/systemone',{method:'POST',redirect:'error',
    headers:{'content-type':'application/json',authorization:'Bearer '+process.env.TYPESAFE_API_KEY},body,
    signal:AbortSignal.timeout(30000)})
  const reply = await res.text()
  if (!res.ok || !JSON.parse(reply).answers) throw Error('Unusable selector response '+res.status+' '+key)
  put(base+'.reply',{reply,ms:Date.now()-start})
  db.set(key,reply)
  return reply
}
// Exercise every offered operation from the same unmodified base. This tests deterministic
// compatibility, not Jev accuracy: the votes below are synthetic and never sent to a service.
async function probeEdits(record, source) {
  const {encodeRuntimeValue} = loadVera('VeraInterpreter')
  const ask = 'Add a text field "Extra note"'
  const seed = JSON.stringify(encodeRuntimeValue(new UI(source).state))
  let questions
  await editLayout(ask, record, source, seed, async body => {
    questions = JSON.parse(body).questions
    return '{}'
  })
  const trials = {}
  if (!questions) return trials
  const vote = choice => ({choice,confidence:1})
  for (const key of Object.keys(questions['layout.change'].criteria)) {
    if (key === 'decline') continue
    const answers = {'layout.change':vote(key),'layout.whole':vote(key)}
    if (questions['layout.type']) answers['layout.type'] = vote(key.startsWith('add_') ? key.slice(4) : 'none')
    const result = await editLayout(ask, record, source, seed, async () => JSON.stringify({answers}))
    trials[key] = result.applied ? 'opened' : result.note
    if (result.applied) new UI(result.source).start(result.migratedState)
  }
  return trials
}
async function run(row,arm) {
  setRecordBench(arm)
  const plan = plans.get(row.id), host = new AgentHost(), calls = []
  let requested = 0, writer = false, result
  host.language = 'VERA-L'
  host.askPlan = async()=>{ assert.equal(++requested,1); return plan }
  host.askCode = async()=>{ writer = true; throw Error('writer boundary') }
  host.askJev = async body=>{
    try {
      const questions = Object.keys(JSON.parse(body).questions)
      if (arm==='D') assert.ok(!questions.some(k=>/^(list\.part|clock\.part|ready\.|need\.|section\d+\.)/.test(k)),questions[0])
      const reply = await select(body), usage = JSON.parse(reply).usage
      calls.push({hash:hash(body),first:questions[0],input:usage.input_tokens,output:usage.output_tokens})
      return reply
    } catch (e) { failure = e; throw e }
  }
  try { result = await runAgent(Object.assign(new AgentRequest(),{prompt:row.prompt}),host) }
  catch (e) { if (!writer) throw e }
  if (failure) throw failure
  assert.equal(requested,1)
  const built = !!result?.vbc2?.length && !writer
  if (built) new UI(result.source)
  // Count lists reaching the new edit selector after a real save/load boundary, not successful edits.
  let recipeBytes = 0, editOffered = false, editTrials
  if (built && result.record?.layoutRecipe) {
    const restored = compositionFromJson(compositionToJson(result.record))
    recipeBytes = Buffer.byteLength(restored.layoutRecipe)
    if (opts['check-edits']) editTrials = await probeEdits(restored, result.source)
    await editLayout('Show details of a saved row.', restored, result.source, '', async () => {
      editOffered = true
      return '{}'
    })
  }
  return {id:row.id,arm,plan:hash(plan),calls,writer,built,recipeBytes,editOffered,editTrials,note:result?.note,answers:result?.composed?.answers,
    source:built ? result.source : undefined}
}
async function main() {
  assert.match(opts.arms,/^D$/)
  assert.ok(Number.isSafeInteger(Number(opts.limit)) && Number(opts.limit)>=0)
  privateDir(opts.cache); privateDir(opts.out)
  assert.equal(fs.readdirSync(opts.out).length,0,'Choose a new private result directory')
  loadArchive()
  const totals = {}
  for (const row of rows) {
    const summary=[]
    for (const arm of opts.arms) {
      const r = await run(row,arm)
      put(path.join(opts.out,row.id+arm+'.json'),r)
      const t = totals[arm] ||= {built:0,writer:0,incomplete:0,calls:0,input:0,output:0}
      const status = r.built?'built':r.writer?'writer':'incomplete'
      t[status]++; t.calls+=r.calls.length
      for (const c of r.calls) { t.input+=c.input; t.output+=c.output }
      summary.push(arm+':'+status+'/'+r.calls.length)
    }
    console.log(row.id,...summary)
  }
  console.log({fresh,totals})
  put(path.join(opts.out,'summary.json'),{fresh,totals})
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
