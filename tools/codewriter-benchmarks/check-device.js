'use strict'
// Actual device ETS runner with fake platform IO; no phone/SDK validation.
const {fs,path,assert,repo,lock,read}=require('./lib'),os=require('node:os')
const {loadVera}=require('../vera-harness/source-loader')
globalThis.__veraModules={'@kit.ArkTS':{util:{TextDecoder:{create:()=>({decodeToString:bytes=>Buffer.from(bytes).toString('utf8')})}}}}
const nativePrompts=[]
globalThis.__veraModules['libllama.so']={default:{
  llamaChatInit:async()=>true,
  llamaChatRun:async(params,onPiece)=>{nativePrompts.push(JSON.parse(params));onPiece(editedCounter);return {text:editedCounter,finish:'stop',inputTokens:12,cachedTokens:3,outputTokens:2,prefillMs:5,decodeMs:7}},
  llamaChatStop:()=>{}
}}
globalThis.__veraModules['@kit.CoreFileKit']={fileIo:{statSync:file=>{const release=loadVera('harness/model/local/LocalModelConfig').localModelConfig.release;const adapter=release.adapters.find(a=>file.endsWith('/'+a.file));return {size:adapter?adapter.bytes:release.bytes}}}}
const {deviceRelay}=require('./device-relay')
const {capture}=require('./check-prepared')
const {editTask,editedCounter,screenTask,screenDependency,counterSection}=require('./fixture')
const {SectionInitialRequest}=loadVera('codewriter/routing/CodeRequestRouter')
const {InferenceSuffix}=loadVera('harness/model/Inference')
const skill=name=>fs.readFileSync(path.join(repo,'entry/src/main/resources/rawfile',name),'utf8')
;(async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'request-device-'))
  try{
    const {readJsonBody}=require('./device')
    const payload={prompt:'你好 📚'}
    const bytes=Buffer.from(JSON.stringify(payload))
    assert.deepEqual(await readJsonBody(Array.from(bytes,b=>Buffer.from([b]))),payload)
    await assert.rejects(readJsonBody([Buffer.alloc(12*1024*1024),Buffer.from('x')]),/too large/)
    const task=editTask(),checkpoint=await capture(task.input),errors=[],results=[],prefixes=[]
    const dep=async()=>{throw Error('No dependency expected')}
    const writerReply=()=>Object.assign(new InferenceSuffix(),{text:editedCounter,finishReason:'stop'})
    const relay=deviceRelay({checkpoint,directory:root,server:{complete:async prefix=>{prefixes.push(prefix);return writerReply()}},dependency:dep})
    globalThis.__veraHttp=()=>({destroy(){},async request(url,options){
      const route=url.split('/').at(-1),body=JSON.parse(options.extraData);let value
      if(route==='job')value={prepared:checkpoint,sourceIdentity:'fixture-source',pipelines:'default'}
      else if(route==='done')value={}
      else if(route==='error'){errors.push(body);value={}}
      else{value=await relay.handle(route,body);if(route==='result')results.push(body)}
      return {responseCode:200,result:JSON.stringify(value)}
    }})
    const mgr={getRawFileContent:async name=>new Uint8Array(Buffer.from(name==='codewriter-benchmarks-identity.txt'?'fixture-source':skill(name)))}
    const {runCodewriterBenchmarksDevice}=loadVera('benchmarks/DeviceBenchmarkAdapter')
    const route=loadVera('agent/VeraBuildRoute')
    const whole=route.wholeScreenEnabled()
    try {
      route.setWholeScreenEnabled(!whole)
      await runCodewriterBenchmarksDevice('http://127.0.0.1:28417/'+'a'.repeat(48),mgr)
      assert.match(errors.shift().error,/Workflow controls differ/)
      assert.equal(prefixes.length,0)
    } finally {route.setWholeScreenEnabled(whole)}
    await runCodewriterBenchmarksDevice('http://127.0.0.1:28417/'+'a'.repeat(48),mgr)
    assert.deepEqual(errors,[]);assert.equal(results.length,1);assert.equal(prefixes.length,1)
    const records=directory=>fs.readFileSync(path.join(directory,'execution.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
    const [request,inference,suffix,response]=records(root)
    assert.equal(request.requestKind,'programEdit')
    for(const key of ['prompt','source','change'])assert.equal(request.request[key],task.input[key])
    assert.equal(prefixes[0].messages[0].content,request.request.language)
    assert(prefixes[0].messages[1].content.includes(request.request.change))
    assert.equal(inference.requestInvocation,request.seq)
    assert.equal(suffix.requestInvocation,request.seq)
    assert.equal(suffix.seq,inference.seq)
    assert.equal(response.seq,request.seq)
    assert.equal(response.response.text,editedCounter)
    const hostDir=path.join(root,'host');fs.mkdirSync(hostDir)
    const hostPrefixes=[]
    const host=await require('./production-adapter').execute({mode:'resume',task,workflowLock:lock(),checkpoint,
      writer:{id:'parity',pipelines:'default'},directory:hostDir,dependencyAdapter:dep,
      inferenceServer:{complete:async prefix=>{hostPrefixes.push(prefix);return writerReply()}}})
    assert.deepEqual(JSON.parse(JSON.stringify(hostPrefixes)),prefixes)
    const hostRecords=records(hostDir)
    assert.deepEqual(hostRecords[0],request)
    assert.deepEqual(hostRecords.at(-1).response,response.response)
    assert.equal(fs.readFileSync(path.join(hostDir,'program.vera'),'utf8'),results[0].source)
    assert.equal(results[0].source,editedCounter)
    assert.equal(results[0].operationResponse,null)
    for(const field of ['checkpointVerified','served','route','error','note','errors','requestInvocations','inferenceCalls','custom'])assert.deepEqual(host[field],results[0][field],field)
    assert.equal(results[0].requestInvocations,1);assert.equal(results[0].inferenceCalls,1);assert.equal(results[0].served,true)
    await assert.rejects(runCodewriterBenchmarksDevice('http://example.org/'+'a'.repeat(48),mgr),/loopback/)
    const bad=deviceRelay({checkpoint,directory:root,server:{complete:()=>{throw Error('Must not execute')}},dependency:()=>{}})
    await assert.rejects(bad.handle('inference',{invocation:0,index:0}),/outside an active/)
    await assert.rejects(bad.handle('request',{invocation:0,request:null}),/Invalid request snapshot/)
    const parallelDir=path.join(root,'parallel');fs.mkdirSync(parallelDir)
    let parallelCalls=0
    const parallel=deviceRelay({checkpoint,directory:parallelDir,server:{complete:async()=>{parallelCalls++;return new InferenceSuffix()}},dependency:()=>{}})
    const sectionRequest={requestKind:'sectionInitial',request:new SectionInitialRequest(100)}
    await parallel.handle('request',{invocation:1,...sectionRequest})
    await parallel.handle('inference',{invocation:1,index:1,prefix:{},options:{}})
    assert.equal(parallelCalls,1,'Inference does not wait for historical sibling requests')
    await parallel.handle('request',{invocation:0,...sectionRequest})
    await parallel.handle('inference',{invocation:1,index:0,prefix:{},options:{}})
    await parallel.handle('response',{invocation:1,inferenceCalls:2,response:{}})
    await parallel.handle('response',{invocation:0,inferenceCalls:0,response:{}})
    await parallel.handle('result',{checkpointVerified:true,requestInvocations:2,inferenceCalls:2})
    assert.equal(parallelCalls,2)
    const screen=screenTask(),captureDir=path.join(root,'screen-capture');fs.mkdirSync(captureDir)
    const captured=await require('./production-adapter').execute({mode:'capture',task:screen,workflowLock:lock(),directory:captureDir,dependencyAdapter:screenDependency})
    assert(captured.checkpoint.responses.some(x=>x.role==='plan'))
    const screenDir=path.join(root,'screen-device');fs.mkdirSync(screenDir)
    let plannerCalls=0
    const screenRelay=deviceRelay({checkpoint:captured.checkpoint,directory:screenDir,
      server:{complete:async()=>Object.assign(new InferenceSuffix(),{text:counterSection,finishReason:'stop'})},
      dependency:async(role,input)=>{if(role==='plan')plannerCalls++;return screenDependency(role,input)}})
    const screenResults=[],screenErrors=[]
    globalThis.__veraHttp=()=>({destroy(){},async request(url,options){
      const route=url.split('/').at(-1),body=JSON.parse(options.extraData);let value
      if(route==='job')value={prepared:captured.checkpoint,sourceIdentity:'fixture-source',pipelines:'default'}
      else if(route==='done')value={}
      else if(route==='error'){screenErrors.push(body);value={}}
      else{value=await screenRelay.handle(route,body);if(route==='result')screenResults.push(body)}
      return {responseCode:200,result:JSON.stringify(value)}
    }})
    await runCodewriterBenchmarksDevice('http://127.0.0.1:28417/'+'c'.repeat(48),mgr)
    assert.deepEqual(screenErrors,[]);assert.equal(screenResults.length,1)
    assert.equal(screenResults[0].served,true);assert.equal(plannerCalls,0)
    console.log('PASS device replays frozen planner/Jev responses and builds via actual selected writer')
    const nativeDir=path.join(root,'native');fs.mkdirSync(nativeDir)
    const release=require('./local-model').loadLocalModel()
    loadVera('harness/model/local/LocalModel').localModelRuntime.init('/data/files')
    const nativeRelay=deviceRelay({checkpoint,directory:nativeDir,native:true,server:null,dependency:()=>{throw Error('No dependency')}})
    const nativeResults=[],nativeErrors=[]
    globalThis.__veraHttp=()=>({destroy(){},async request(url,options){
      const route=url.split('/').at(-1),body=JSON.parse(options.extraData)
      let value
      if(route==='job')value={prepared:checkpoint,sourceIdentity:'fixture-source',pipelines:'trained-model',nativeInference:true,model:release.name}
      else if(route==='done')value={}
      else if(route==='error'){nativeErrors.push(body);value={}}
      else{assert.notEqual(route,'inference','native mode must not relay inference');value=await nativeRelay.handle(route,body);if(route==='result')nativeResults.push(body)}
      return {responseCode:200,result:JSON.stringify(value)}
    }})
    await runCodewriterBenchmarksDevice('http://127.0.0.1:28417/'+'b'.repeat(48),mgr)
    assert.deepEqual(nativeErrors,[]);assert.equal(nativeResults.length,1)
    assert.equal(nativeResults[0].served,true)
    assert.equal(nativeResults[0].source,editedCounter)
    assert.equal(nativeRelay.stats.inferenceCalls,1);assert.equal(nativePrompts.length,1)
    const nativeRecords=records(nativeDir)
    const [nativeRequest,nativeInference,nativeSuffix,nativeResponse]=nativeRecords
    assert.deepEqual(nativeRecords.map(e=>e.event),['code-request','inference-request','inference-response','code-response'])
    assert.deepEqual(nativeRequest,request)
    assert.equal(nativeInference.requestInvocation,nativeRequest.seq)
    assert.equal(nativeSuffix.requestInvocation,nativeRequest.seq)
    assert.equal(nativeSuffix.seq,nativeInference.seq)
    assert.equal(nativeResponse.seq,nativeRequest.seq)
    assert.equal(nativeSuffix.suffix.text,editedCounter)
    assert.equal(nativeSuffix.suffix.invocation.usage.inputTokens,12)
    assert.equal(nativeInference.options.modelAdapter,release.adapters.some(a=>a.name==='refine')?'refine':'')
    assert.equal(nativePrompts[0].adapter,nativeInference.options.modelAdapter)
    assert.match(nativeInference.prefix.messages[0].content,/^You change a VERA-L program as the person asks\./)
    assert.equal(nativeResponse.response.text,editedCounter)
    assert.equal(nativeResponse.response.metadata.invocations[0].usage.inputTokens,12)
    console.log('PASS native device inference journals real invocation and never calls host inference (mock llama NAPI)')
    console.log('PASS actual device ETS pipelines execute locally; request verification is separate from inference relay, typed suffixes return to pipeline decoding, invocation accounting and endpoint/tamper guards; host simulation only')
  }finally{fs.rmSync(root,{recursive:true,force:true})}
})().catch(error=>{console.error(error);process.exitCode=1})
