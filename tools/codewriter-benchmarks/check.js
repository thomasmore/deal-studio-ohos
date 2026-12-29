'use strict'
const {fs,path,assert,lock,read}=require('./lib')
const {BENCHMARK_RUN_SCHEMA}=require('./protocol')
const os=require('node:os')
const {loadVera}=require('../vera-harness/source-loader')
const {execute}=require('./production-adapter')
const {editTask,editedCounter,screenTask,screenDependency,counterSection}=require('./fixture')
const {InferenceSuffix,InferenceOptions,InferencePrompt}=loadVera('harness/model/Inference')
const {CodeRequestPipelines,SectionInitialRequest,SectionInitialResponse}=loadVera('codewriter/routing/CodeRequestRouter')
const {OperationController}=loadVera('OperationCancellation')
;(async()=>{
  globalThis.fetch=()=>{throw Error('Network forbidden')}
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'code-request-runner-'))
  const directory=name=>{const dir=path.join(root,name);fs.mkdirSync(dir);return dir}
  const settings=lock(),task=editTask(),dep=async()=>{throw Error('No dependency expected')}
  try{
    const {validateWriter}=require('./validate-writer')
    for(const file of fs.readdirSync(path.join(__dirname,'writers')).filter(f=>f.endsWith('.json')))validateWriter(read(path.join(__dirname,'writers',file)))
    const plain=read(path.join(__dirname,'writers','host-default.json'))
    assert.throws(()=>validateWriter({...plain,pipelines:'trained-model'}),/explicit adapter control/)
    assert.throws(()=>validateWriter({...plain,pipelines:'trained-model',transport:'cloud'}),/explicit adapter control/)
    const {checkpoint}=await execute({mode:'capture',task,workflowLock:settings,directory:directory('capture'),dependencyAdapter:dep})
    assert(!('frontier' in checkpoint));assert.deepEqual(checkpoint.responses,[])
    let calls=0
    const reply='```vera\n'+editedCounter+'\n```'
    const server={complete:async(prefix)=>{calls++;assert.equal(prefix.assistantPrefill,null);const suffix=Object.assign(new InferenceSuffix(),{text:reply,finishReason:'stop'}); suffix.invocation.usage.inputTokens=7; suffix.invocation.usage.outputTokens=2; return suffix}}
    const dir=directory('edit-resume')
    const result=await execute({mode:'resume',task,workflowLock:settings,checkpoint,writer:{id:'edit',pipelines:'default'},directory:dir,inferenceServer:server,dependencyAdapter:dep})
    assert.equal(result.requestInvocations,1);assert.equal(result.inferenceCalls,1);assert.equal(result.served,true);assert.equal(calls,1)
    assert.equal(fs.readFileSync(path.join(dir,'program.vera'),'utf8'),editedCounter)
    const recordsForEdit=fs.readFileSync(path.join(dir,'execution.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
    const [request,inference,suffix,response]=recordsForEdit
    assert.deepEqual(recordsForEdit.map(e=>e.event),['code-request','inference-request','inference-response','code-response'])
    assert.equal(request.requestKind,'programEdit')
    for(const key of ['prompt','source','change'])assert.equal(request.request[key],task.input[key])
    assert.equal(inference.prefix.messages[0].content,request.request.language)
    assert(inference.prefix.messages[1].content.includes(request.request.change))
    assert.equal(inference.options.maxOutputTokens,request.request.maxOutputTokens)
    assert.equal(inference.requestInvocation,request.seq)
    assert.equal(suffix.requestInvocation,request.seq)
    assert.equal(suffix.seq,inference.seq)
    assert.equal(response.seq,request.seq)
    assert.equal(response.inferenceCalls,1)
    assert.equal(suffix.suffix.text,reply)
    assert.equal(response.response.text,editedCounter)
    assert.equal(response.response.metadata.invocations[0].usage.inputTokens,7)
    await assert.rejects(execute({mode:'resume',task,workflowLock:settings,checkpoint,directory:directory('missing-pipeline'),
      pipelines:new CodeRequestPipelines(),inferenceServer:{complete:async()=>assert.fail('Missing pipeline must not infer')},dependencyAdapter:dep}),/Unsupported code request slot: programEdit/)
    const tampered=JSON.parse(JSON.stringify(checkpoint));tampered.responses=[{role:'plan',key:'',value:'{}'}]
    await assert.rejects(execute({mode:'resume',task,workflowLock:settings,checkpoint:tampered,writer:{id:'bad'},directory:directory('tampered'),inferenceServer:server,dependencyAdapter:dep}),/Unused frozen planning responses/)
    await assert.rejects(execute({mode:'resume',task,workflowLock:settings,checkpoint:{...checkpoint,schema:'codewriter-prepared-checkpoint-v2'},writer:{id:'old'},directory:directory('old'),inferenceServer:server,dependencyAdapter:dep}),/Unsupported benchmark format/)
    // A real screen continuation compiles/smokes and makes response-induced Jev calls.
    const screen=screenTask()
    const captured=await execute({mode:'capture',task:screen,workflowLock:settings,directory:directory('screen-capture'),dependencyAdapter:screenDependency})
    assert(captured.checkpoint.responses.some(r=>r.role==='plan'));assert(captured.checkpoint.responses.some(r=>r.role==='selector'));assert(!('frontier' in captured.checkpoint))
    const screenResult=await execute({mode:'resume',task:screen,workflowLock:settings,checkpoint:captured.checkpoint,writer:{id:'screen',pipelines:'default'},directory:directory('screen'),
      inferenceServer:{complete:async()=>Object.assign(new InferenceSuffix(),{text:counterSection,finishReason:'stop'})},dependencyAdapter:async(role,input)=>{assert.notEqual(role,'plan','planner must be replayed');return screenDependency(role,input)}})
    assert.equal(screenResult.served,true);assert.equal(screenResult.requestInvocations,1);assert.equal(screenResult.custom.failed,'')
    const brokenResult=await execute({mode:'resume',task:screen,workflowLock:settings,checkpoint:captured.checkpoint,writer:{id:'broken',pipelines:'default'},directory:directory('broken'),
      inferenceServer:{complete:async()=>Object.assign(new InferenceSuffix(),{text:'not a section',finishReason:'stop'})},dependencyAdapter:screenDependency})
    assert(brokenResult.requestInvocations>1,'Malformed pipeline output induces actual workflow repair requests')
    assert(brokenResult.custom.failed.length>0)
    const pipelines=new CodeRequestPipelines()
    const sectionResponse=()=>Object.assign(new SectionInitialResponse(),{text:counterSection,finishReason:'stop'})
    pipelines.sectionInitial={handle:async(_request,inference,owner)=>{
      await inference.complete(InferencePrompt.withSystemUser('stage one','derive'),new InferenceOptions(10,false),owner)
      await inference.complete(InferencePrompt.withSystemUser('stage two','implement'),new InferenceOptions(20,false),owner)
      return sectionResponse()
    }}
    const multiDir=directory('multi')
    const multi=await execute({mode:'resume',task:screen,workflowLock:settings,checkpoint:captured.checkpoint,writer:{id:'multi'},directory:multiDir,inferenceServer:{complete:async()=>new InferenceSuffix()},pipelines,dependencyAdapter:screenDependency})
    assert.equal(multi.requestInvocations,1);assert.equal(multi.inferenceCalls,2);assert.equal(multi.served,true)
    const records=fs.readFileSync(path.join(multiDir,'execution.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
    assert.equal(records[0].requestKind,'sectionInitial')
    assert.deepEqual(records.filter(r=>r.event.startsWith('inference-')).map(r=>[r.event,r.seq,r.requestInvocation]),[
      ['inference-request',0,0],['inference-response',0,0],['inference-request',1,0],['inference-response',1,0]])
    const sectionRecord=records.at(-1)
    assert.equal(sectionRecord.event,'code-response')
    assert.equal(sectionRecord.seq,records[0].seq)
    assert.equal(sectionRecord.response.text,counterSection)
    assert.equal(sectionRecord.inferenceCalls,2)
    pipelines.sectionInitial={handle:async()=>sectionResponse()}
    const zero=await execute({mode:'resume',task:screen,workflowLock:settings,checkpoint:captured.checkpoint,writer:{id:'zero'},directory:directory('zero'),inferenceServer:{complete:async()=>assert.fail('Unexpected inference')},pipelines,dependencyAdapter:screenDependency})
    assert.equal(zero.inferenceCalls,0);assert.equal(zero.requestInvocations,1);assert.equal(zero.served,true)
    // Records feed the report without conflating request invocations and calls.
    fs.writeFileSync(path.join(multiDir,'exit.json'),JSON.stringify({code:0}))
    const reportRoot=directory('report');fs.mkdirSync(path.join(reportRoot,'cases'));fs.mkdirSync(path.join(reportRoot,'cases','case'))
    fs.cpSync(multiDir,path.join(reportRoot,'cases','case','multi'),{recursive:true})
    fs.writeFileSync(path.join(reportRoot,'configuration.json'),JSON.stringify({schema:BENCHMARK_RUN_SCHEMA,suiteFile:'fixture',workflowLockSha256:'fixture',cases:['case'],writers:[{id:'multi'}]}))
    const summary=require('./report').report(reportRoot)[0]
    assert.equal(summary.requestInvocations,1);assert.equal(summary.inferenceCalls,2)
    const {makeInferenceServer}=require('./writer'),httpDir=directory('http')
    const http=makeInferenceServer({transport:'local',model:'fake',endpoint:'http://127.0.0.1:1/v1',contextTokens:32,timeoutMs:100},httpDir,undefined,{postImpl:async(url,body)=>{
      if(url.endsWith('/apply-template'))return {prompt:'backend prefix'}
      if(url.endsWith('/tokenize'))return {tokens:[1,2,3]}
      assert.equal(body.temperature,.7);assert.equal(body.max_tokens,10)
      return {model:'fake',choices:[{message:{content:'answer'},finish_reason:'stop'}],usage:{prompt_tokens:3,completion_tokens:1}}
    }})
    const options=new InferenceOptions(10,false);options.temperature=.7
    assert.equal((await http.complete(InferencePrompt.withSystemUser('s','u'),options)).text,'answer')
    await assert.rejects(http.complete({kind:'text',text:'literal',messages:[]},options),/ordered messages/)
    await assert.rejects(http.complete(InferencePrompt.withSystemUser('s','u','code prefill'),options),/assistant prefill/)
    options.maxOutputTokens=40;await assert.rejects(http.complete(InferencePrompt.withSystemUser('s','u'),options),/overflow/)
    const cancelled=new OperationController();cancelled.cancel();await assert.rejects(http.complete(InferencePrompt.withSystemUser('s','u'),new InferenceOptions(10,false),cancelled),/cancelled/)
    // Parallel request invocations keep their inference parent, independent of resolution order.
    const parallelDir=directory('parallel'),parallelPipelines=new CodeRequestPipelines()
    parallelPipelines.sectionInitial={handle:async(request,inference)=>{
      const suffix=await inference.complete(InferencePrompt.withSystemUser('parallel',request.section.prompt),new InferenceOptions(10,false))
      return Object.assign(new SectionInitialResponse(),{text:suffix.text})
    }}
    const runner=require('./pipeline-runner').pipelineRunner({server:{complete:async prefix=>{
      const text=prefix.messages[1].content
      if(text==='one')await new Promise(resolve=>setImmediate(resolve))
      return Object.assign(new InferenceSuffix(),{text})
    }},pipelines:parallelPipelines,directory:parallelDir})
    const pair=await Promise.all(['one','two'].map(prompt=>{
      const request=new SectionInitialRequest(10);request.section.prompt=prompt
      return runner.handleCodeRequest(request)
    }))
    assert.deepEqual(pair.map(r=>r.text),['one','two'])
    assert(pair.every(r=>r instanceof SectionInitialResponse))
    const parallelRecords=fs.readFileSync(path.join(parallelDir,'execution.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
    assert.deepEqual(parallelRecords.filter(e=>e.event==='inference-request').map(e=>[e.requestInvocation,e.prefix.messages[1].content]),[[0,'one'],[1,'two']])
    assert.deepEqual(parallelRecords.filter(e=>e.event==='inference-response').map(e=>[e.requestInvocation,e.suffix.text]),[[1,'two'],[0,'one']])
    console.log('PASS actual configured pipelines from frozen planning checkpoints: zero/one/multiple calls, alternate compositions, typed outputs, invocation linkage, tamper/old-format rejection and inference-only HTTP transport; no live inference')
  }finally{fs.rmSync(root,{recursive:true,force:true})}
})().catch(error=>{console.error(error);process.exitCode=1})
