// E2E for fresh prompts, persisted semantic novelty, retries, and cancellation. No live provider participates.
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const cp = require('node:child_process')
const crypto = require('node:crypto')
const {createPlayground} = require('./server')
const {withTempDir} = require('../vera-harness/temp')
async function main() {
  const keep = process.argv.includes('--keep')
  await withTempDir('vera-fresh-prompts-', async dir => {
  const nativeFetch = global.fetch
  const modes = {VERA_SELECTOR: '', VERA_WRITER: 'deepseek', VERA_DEVAGENT_MODEL: 'cortex-light',
    VERA_CODER_PROVIDER: 'cloud', VERA_CODER_MODE: 'production'}
  const previous = Object.keys(modes).map(name => [name, process.env[name]])
  const requests = [], pairs = [], plans = []
  const water = 'Help me track how much water I drink each day, with a daily goal and a log.'
  const plants = 'I need a small plant-care diary with watering dates and a note for each plant.'
  const bicycle = 'Keep a bicycle maintenance log with service dates, distance, and a next-service checklist.'
  const tools = 'Keep a woodworking tool inventory with blade sizes, storage locations, and maintenance notes.'
  const words = 'Give me a vocabulary practice app with word cards and a record of words I have learned.'
  const groceries = 'Track what is in my kitchen and make a shopping list when an ingredient runs low.'
  let candidates = [water], hold = false, holdNovelty=false, outage=false, noveltyFailures=0, held, gate, release, blockAt = Infinity
  global.fetch = async (url, options) => {
    assert.equal(url, 'https://api.deepseek.com/chat/completions', 'no live provider may participate')
    const body = JSON.parse(options.body), user = JSON.parse(body.messages[1].content)
    requests.push({system:body.messages[0].content,user,at:Date.now()})
    const noveltyCall=body.messages[0].content.includes('semantic novelty')
    if ((hold&&!noveltyCall)||(holdNovelty&&noveltyCall)) return new Promise((resolve,reject) => {
      held = true
      options.signal.addEventListener('abort', () => reject(Object.assign(Error('cancelled'),{name:'AbortError'})), {once:true})
    })
    if (body.messages[0].content.includes('semantic novelty')) {
      if(user.candidate===bicycle&&noveltyFailures-->0)return new Response('verification unavailable',{status:503})
      assert.match(body.messages[0].content, /language|translation/i)
      const plantTask=/plant|растени/i.test(user.candidate)
      const waterTask=!plantTask&&/water|вод|水/i.test(user.candidate)
      const matching = user.previous.find(row => plantTask?/plant|растени/i.test(row.prompt):waterTask&&!/plant|растени/i.test(row.prompt)&&/water|вод|水/i.test(row.prompt))
      return Response.json({choices:[{message:{content:JSON.stringify({duplicate:Boolean(matching),matching_id:matching?.id || null,reason:matching?'Same core task, despite different wording or language.':'Different primary workflow.'})}}]})
    }
    if(outage)return new Response('provider unavailable',{status:503})
    const next = candidates.shift()
    assert.ok(next, 'test must supply every prompt generation attempt')
    if (next === 'HTTP503') return new Response('provider unavailable', {status:503})
    return Response.json({choices:[{message:{content:JSON.stringify({prompt:next})}}]})
  }
  const open = async (extra={}) => {
    const app = createPlayground({output:dir,retryBaseMs:5,retryMaxMs:20,credentials:()=>({ARKESTR_API_KEY:'fixture-offline'}),
      capturePlan:async prompt => {plans.push(prompt);return {status:'complete',sha256:'fixture-shared',planningCalls:1,ms:1}},
      runPath:async(kind,prompt,target)=>{
        pairs.push({kind,prompt})
        fs.mkdirSync(target,{recursive:true})
        if(kind==='cloud' && plans.length===blockAt) await new Promise(resolve=>{release=resolve;gate=true})
        return {status:kind==='local'?'uncertain':'complete',uncertainty:kind==='local'?['uncalibrated_model']:[],critical:false,planSha256:'fixture-shared',planningCalls:0}
      }, ...extra})
    await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve))
    const base='http://127.0.0.1:'+app.server.address().port
    const state=async()=>nativeFetch(base+'/api/state').then(res=>res.json())
    const initial=await state()
    const post=async(endpoint,body={})=>nativeFetch(base+endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Playground-Token':initial.token},body:JSON.stringify(body)})
    const until=async condition=>{for(let i=0;i<1000;i++){const s=await state();if(condition(s))return s;await new Promise(r=>setTimeout(r,10))}throw Error('workflow timeout')}
    return {app,base,state,post,until,close:async()=>{app.close();await new Promise(resolve=>app.server.close(resolve))}}
  }
  let client
  try {
    Object.assign(process.env, modes)
    client=await open()
    assert.equal(requests.length,0,'page load must not call a provider')
    assert.equal((await client.post('/api/random')).status,202)
    let s=await client.until(s=>!s.busy)
    assert.equal(s.promptGeneration.prompt,water)
    assert.equal(plans.length,0,'Random must not plan or run a comparison')
    candidates=['Напомни мне пить воду и записывать выпитые стаканы каждый день.','每天记录饮水量，设置每日目标并查看喝水日志。',water,water,water,'HTTP503',plants]
    const before=requests.length
    await client.post('/api/random')
    s=await client.until(s=>!s.busy)
    assert.equal(s.promptGeneration.prompt,plants)
    assert.equal(s.promptGeneration.attemptCount,7,'duplicates and provider failures must recover beyond a fixed retry cap')
    assert.ok(requests.slice(before).filter(r=>r.system.includes('semantic novelty')).length>=2,'paraphrases require semantic checks')
    const retryCalls=requests.slice(before).filter(r=>!r.system.includes('semantic novelty'))
    assert.ok(retryCalls.slice(1).every((r,i)=>r.at-retryCalls[i].at>=4),'retries must wait instead of forming a tight loop')
    const generated=requests.filter(r=>!r.system.includes('semantic novelty'))
    assert.equal(new Set(generated.map(r=>r.user.seed)).size,generated.length,'each attempt needs a fresh diversity seed')
    assert.ok(generated.some((r,i)=>i>0&&r.user.language!==generated[i-1].user.language))
    const plantId=s.promptGeneration.id
    await client.close();client=await open()
    const startupCalls=requests.length
    await client.state();assert.equal(requests.length,startupCalls,'restart must not resume generation')
    candidates=['A plant watering diary with a note and last-watered date for every plant.',bicycle,tools];noveltyFailures=1
    await client.post('/api/random')
    s=await client.until(s=>!s.busy)
    assert.equal(s.promptGeneration.prompt,tools,'persisted duplicates and a novelty-provider failure must recover')
    assert.equal(s.promptGeneration.attemptCount,3)
    const persisted=JSON.parse(fs.readFileSync(path.join(dir,'prompt-generations',s.promptGeneration.id+'.json'),'utf8'))
    assert.ok(persisted.attempts[0].rejected,'a persisted unrun request must reject its paraphrase')
    assert.equal(persisted.attempts[1].error,'DeepSeek novelty HTTP 503')
    assert.ok(requests.slice(startupCalls).some(r=>r.user.previous?.some(p=>p.id.startsWith(plantId))))
    candidates=['HTTP503',words,groceries]
    blockAt=plans.length+2
    await client.post('/api/run',{auto:true})
    await client.until(()=>gate)
    await client.post('/api/stop')
    blockAt=Infinity
    release()
    s=await client.until(s=>!s.busy)
    assert.equal(s.auto,false)
    assert.deepEqual(plans,[words,groceries])
    assert.deepEqual(pairs.map(p=>p.prompt),[words,words,groceries,groceries])
    assert.ok(s.history.every(row=>row.promptGeneration?.status==='complete'))
    assert.equal(s.history.find(row=>row.prompt===words).promptGeneration.attemptCount,2,'Auto must retry prompt HTTP 503')
    assert.ok(s.history.every(row=>fs.existsSync(path.join(dir,row.id,'shared/prompt-generation.json'))))
    const used=s.history[0]
    assert.equal((await client.post('/api/run',{prompt:used.prompt,promptGenerationId:used.promptGeneration.id})).status,400,'a consumed provenance ID must retain its original comparison')
    const afterStop=requests.length
    await new Promise(r=>setTimeout(r,60));await client.state();assert.equal(requests.length,afterStop,'Stop prevents another iteration')
    hold=true;held=false
    await client.post('/api/random')
    await client.until(()=>held)
    assert.equal((await client.post('/api/run',{auto:true})).status,409,'prompt generation must not overlap another operation')
    await client.post('/api/stop')
    s=await client.until(s=>!s.busy)
    assert.equal(s.promptGeneration.status,'cancelled')
    const cancelledCalls=requests.length
    await new Promise(r=>setTimeout(r,60));assert.equal(requests.length,cancelledCalls,'cancelled generation must not retry')
    assert.equal(plans.length,2)
    await client.close();client=await open({retryBaseMs:10000,retryMaxMs:10000})
    hold=false;outage=true
    await client.post('/api/random')
    await client.until(s=>s.promptGeneration.status==='retrying')
    const beforeTimerStop=Date.now()
    await client.post('/api/stop')
    await client.until(s=>!s.busy)
    assert.ok(Date.now()-beforeTimerStop<2000,'Stop must cancel a ten-second retry delay promptly')
    const stoppedBackoff=requests.length
    await new Promise(r=>setTimeout(r,60));assert.equal(requests.length,stoppedBackoff,'Stop must cancel a retry timer')
    await client.close();client=await open()
    outage=false;holdNovelty=true;held=false;candidates=['Record scores for our board-game evenings, with player names and a season leaderboard.']
    await client.post('/api/random')
    await client.until(s=>held&&s.promptGeneration.status==='verifying')
    await client.post('/api/stop')
    s=await client.until(s=>!s.busy)
    assert.equal(s.promptGeneration.status,'cancelled','Stop must cancel semantic verification')
    const afterVerificationStop=requests.length
    await new Promise(r=>setTimeout(r,60));assert.equal(requests.length,afterVerificationStop)
    await client.close();client=await open({leaseMs:100})
    holdNovelty=false;hold=true;held=false
    await client.post('/api/random')
    await new Promise(r=>setTimeout(r,350))
    s=await client.state()
    assert.equal(s.busy,false,'heartbeat expiry must abort a pending provider call')
    assert.match(s.promptGeneration.error,/heartbeat expired/)
    await client.close();client=await open()
    const plansBeforeAutoCancel=plans.length
    held=false;hold=true;holdNovelty=false
    await client.post('/api/run',{auto:true})
    await client.until(()=>held)
    await client.post('/api/stop')
    s=await client.until(s=>!s.busy)
    assert.equal(s.auto,false)
    assert.equal(s.history[0].plan.status,'not-started')
    assert.equal(s.history[0].promptGeneration.status,'cancelled')
    assert.ok(Object.values(s.history[0].paths).every(value=>value.status==='interrupted'))
    assert.equal(plans.length,plansBeforeAutoCancel,'Auto Stop during generation must not plan a pair')
    await client.close();client=await open({leaseMs:100})
    held=false
    await client.post('/api/run',{auto:true})
    await new Promise(r=>setTimeout(r,350))
    s=await client.state()
    assert.equal(s.busy,false)
    assert.equal(s.auto,false)
    assert.equal(s.history[0].plan.status,'not-started')
    assert.equal(s.history[0].promptGeneration.status,'cancelled')
    assert.equal(held,true,'the Auto heartbeat test must hold a live provider call')
    assert.match(s.history[0].promptGeneration.error,/heartbeat expired/)
    assert.ok(Object.values(s.history[0].paths).every(value=>value.status==='interrupted'))
    assert.equal(plans.length,plansBeforeAutoCancel,'Auto heartbeat expiry must not plan a pair')
    await client.close()
    const interruptedId=String(Date.now())+'-abcdef01'
    const interrupted={id:interruptedId,prompt:'',startedAt:new Date().toISOString(),plan:{status:'pending'},promptGeneration:{id:interruptedId,status:'retrying',attemptCount:1},paths:{cloud:{status:'pending'},local:{status:'pending'}}}
    fs.mkdirSync(path.join(dir,interruptedId));fs.writeFileSync(path.join(dir,interruptedId,'comparison.json'),JSON.stringify(interrupted))
    fs.writeFileSync(path.join(dir,'prompt-generations',interruptedId+'.json'),JSON.stringify({id:interruptedId,mode:'auto',status:'retrying',attemptCount:1,attempts:[]}))
    const beforeRestart=requests.length
    client=await open();s=await client.state()
    assert.equal(requests.length,beforeRestart)
    assert.equal(s.history[0].promptGeneration.status,'interrupted')
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,interruptedId,'comparison.json'),'utf8')).promptGeneration.status,'interrupted')
    await client.close()
    const cortexDir = path.join(dir,'cortex')
    process.env.VERA_SELECTOR = 'cortex'
    client=await open({output:cortexDir})
    const buildsBeforeCortex = pairs.length, plansBeforeCortex = plans.length
    hold=false;candidates=[water]
    assert.equal((await client.post('/api/random')).status,202)
    s=await client.until(s=>!s.busy)
    assert.equal(s.cortexOnly,true)
    assert.equal(s.promptGeneration.status,'complete')
    assert.equal(s.promptGeneration.prompt,water)
    assert.match(s.notice,/Select Generate program\./)
    assert.doesNotMatch(s.notice,/comparison/i)
    assert.equal(s.history.length,0,'Random prompt must not start a program run')

    const assertCortexCancellation = (state, reason) => {
      const row = state.history[0]
      assert.equal(state.busy,false)
      assert.equal(state.auto,false)
      assert.equal(state.canStop,false)
      assert.equal(row.promptGeneration.status,'cancelled')
      assert.match(row.promptGeneration.error,reason)
      assert.equal(row.paths.cloud.status,'interrupted')
      assert.deepEqual(row.paths.local,{status:'skipped'})
      assert.equal(row.plan,null)
      const saved = JSON.parse(fs.readFileSync(path.join(cortexDir,row.id,'comparison.json'),'utf8'))
      assert.deepEqual(saved.paths,row.paths)
    }
    for (const stage of ['generating','verifying']) {
      held=false;hold=stage==='generating';holdNovelty=stage==='verifying';candidates=[plants]
      assert.equal((await client.post('/api/run',{auto:true})).status,202)
      s=await client.until(s=>held&&s.promptGeneration?.status===stage)
      assert.equal(s.history[0].paths.local.status,'skipped')
      assert.equal((await client.post('/api/stop')).status,200)
      s=await client.until(s=>!s.busy)
      assertCortexCancellation(s,/No new program run will start/)
    }
    await client.close();client=await open({output:cortexDir,leaseMs:100})
    held=false;hold=true;holdNovelty=false
    assert.equal((await client.post('/api/run',{auto:true})).status,202)
    assert.equal(held,true,'the Cortex heartbeat test must hold a live provider call')
    // Polling /api/state would renew the heartbeat lease.
    await new Promise(r=>setTimeout(r,350))
    assertCortexCancellation(await client.state(),/heartbeat expired/)
    assert.equal(pairs.length,buildsBeforeCortex,'cancelled Cortex requests must never start a build')
    assert.equal(plans.length,plansBeforeCortex,'Cortex must never start shared planning')

    const manualPrompt = 'Keep a log of library books and their return dates.'
    const expectedWriter = {provider:'DeepSeek',model:'deepseek-flash'}
    assert.equal((await client.post('/api/run',{prompt:manualPrompt})).status,202)
    s=await client.until(s=>!s.busy&&s.history[0]?.prompt===manualPrompt)
    const run = s.history[0]
    assert.equal(run.paths.cloud.status,'complete')
    assert.deepEqual(run.writer,expectedWriter)
    const savedRun = JSON.parse(fs.readFileSync(path.join(cortexDir,run.id,'comparison.json'),'utf8'))
    assert.deepEqual(savedRun.writer,expectedWriter)
    await client.close()
    process.env.VERA_WRITER = 'cortex'
    client=await open({output:cortexDir})
    s=await client.state()
    assert.equal(s.writer.provider,'DevAgent')
    assert.deepEqual(s.history.find(row=>row.id===run.id)?.writer,expectedWriter,'saved runs keep their original writer after restart')
    await client.close()

    const failureBase = 'https://fixture.invalid/v1'
    const buildsBeforeFailures = pairs.length
    const failureCalls = {DevAgent:0,DeepSeek:0}
    const permanentFailures = [[401,plants], [403,bicycle], [404,tools]]
    for (const [provider, writer] of [['DevAgent','cortex'], ['DeepSeek','deepseek']]) {
      process.env.VERA_WRITER = writer
      const devAgent = provider === 'DevAgent'
      for (const [mode, endpoint, body] of [['manual','/api/random',{}], ['auto','/api/run',{auto:true}]]) {
        const calls = []
        let rejection, transientFailures = []
        global.fetch = async (url, options) => {
          assert.equal(url, (devAgent ? failureBase : 'https://api.deepseek.com')+'/chat/completions')
          const {messages} = JSON.parse(options.body)
          const stage = messages[0].content.includes('semantic novelty') ? 'novelty' : 'prompt'
          calls.push(stage)
          failureCalls[provider]++
          if (stage === rejection?.stage) return new Response('request rejected', {status:rejection.status})
          const failure = transientFailures.shift()
          if (failure === 'transport') throw Error('socket closed')
          if (failure) return new Response('unavailable', {status:failure})
          assert.equal(stage,'prompt','the novelty call must receive the fixture failure')
          return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({prompt:rejection?.candidate ?? water})}}]})
        }
        const output = path.join(dir,`${writer}-failure-${mode}`)
        client=await open({output,credentials:()=>devAgent ? {DEVAGENT_BASE_URL:failureBase,DEVAGENT_API_KEY:'fixture-offline'} : {ARKESTR_API_KEY:'fixture-offline'}})
        const assertPermanentFailure = async (stage, status, candidate) => {
          rejection = {stage,status,candidate}
          const beforeAttempt = calls.length
          assert.equal((await client.post(endpoint,body)).status,202)
          const result = await client.until(s=>!s.busy||s.promptGeneration?.status==='retrying')
          const generation = result.promptGeneration
          const error = devAgent ? `DevAgent HTTP ${status}` : `DeepSeek ${stage} HTTP ${status}`
          assert.equal(generation.status,'failed',`${provider} ${mode} must stop on ${stage} HTTP ${status}`)
          assert.equal(result.busy,false)
          assert.equal(result.auto,false)
          assert.equal(result.canStop,false)
          assert.equal(generation.error,error)
          assert.equal(generation.attemptCount,1)
          assert.equal(generation.nextRetryAt,null)
          assert.equal(generation.usedBy,undefined)
          assert.deepEqual(calls.slice(beforeAttempt),stage==='prompt'?['prompt']:['prompt','novelty'])
          const saved = JSON.parse(fs.readFileSync(path.join(output,'prompt-generations',generation.id+'.json'),'utf8'))
          assert.deepEqual(saved.attempts.map(({status,error})=>({status,error})),[{status:'error',error}])
          if (mode === 'auto') {
            assert.equal(result.history[0].promptGeneration.error,error)
            assert.equal(result.history[0].paths.cloud.status,'interrupted')
          }
        }
        for (const [status] of permanentFailures) await assertPermanentFailure('prompt', status)
        rejection = null; transientFailures = [429,503,'transport']
        assert.equal((await client.post('/api/random')).status,202,'another request can start after a permanent HTTP failure')
        s=await client.until(s=>!s.busy)
        assert.equal(s.promptGeneration.prompt,water)
        const recovered = JSON.parse(fs.readFileSync(path.join(output,'prompt-generations',s.promptGeneration.id+'.json'),'utf8'))
        const prefix = devAgent ? 'DevAgent' : 'DeepSeek prompt'
        assert.deepEqual(recovered.attempts.map(attempt=>attempt.error),
          [`${prefix} HTTP 429`,`${prefix} HTTP 503`,`${prefix} transport or response failure`,undefined])
        for (const [status,candidate] of permanentFailures) await assertPermanentFailure('novelty', status, candidate)
        await client.close();client=null
      }
    }
    assert.equal(pairs.length,buildsBeforeFailures,'permanent HTTP failures must stop Auto before handing off to the build')

    const report={revision:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),command:'node tools/vera-playground/prompt-check.js',
      inputs:'isolated DeepSeek and DevAgent candidates, novelty checks, HTTP 401/403/404/429/503 and transport failures, persisted generated-but-unrun history, duplicates in English/Russian/Chinese, Auto, Stop, heartbeat cancellation, Cortex selector',
      expected:'fresh generation on each request/iteration, semantic duplicate rejection, retries without terminal cap for temporary failures, no retry after prompt or novelty HTTP 401/403/404 in Random or Auto, one shared plan per pair, no calls after Stop or on load, no local path on Cortex cancellation, Cortex Random prompt names Generate program, saved Cortex runs retain their writer after a restart',
      observed:{status:'pass',providerCalls:requests.length+failureCalls.DeepSeek+failureCalls.DevAgent,devAgentCalls:failureCalls.DevAgent,plans,pairs,cancelled:true,cortexCancellation:true,persistedWriter:savedRun.writer},artifactRoot:keep?dir:null,
      scopedStatus:cp.execFileSync('git',['status','--porcelain','--','tools/vera-playground','tools/vera-harness/agent-run.js'],{encoding:'utf8'}),
      sourceHashes:Object.fromEntries(['server.js','public/app.js','public/index.html','public/style.css','README.md','check.js','pipeline-check.js','prompt-check.js','../vera-harness/agent-run.js'].map(file=>[file,crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname,file))).digest('hex')]))}
    const reportFile=keep?path.join(dir,'report.json'):null
    if(reportFile)fs.writeFileSync(reportFile,JSON.stringify(report,null,2))
    console.log(JSON.stringify({status:'pass',artifact:reportFile}))
  } finally {
    try { if(client)await client.close() }
    finally {
      global.fetch=nativeFetch
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  }
  }, {keep})
}
main().catch(error=>{console.error(error);process.exitCode=1})
