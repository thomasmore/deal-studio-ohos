'use strict'
// A short-prompt router is opt-in; its outputs retain the production section contract.
const {fs,path,assert,lock}=require('./lib')
const os=require('node:os')
const {loadVera}=require('../vera-harness/source-loader')
const {writerPipelines}=loadVera('benchmarks/BenchmarkWriters')
const {CodeRequestRouter}=loadVera('codewriter/routing/CodeRequestRouter')
const {InferenceSuffix}=loadVera('harness/model/Inference')
const {execute}=require('./production-adapter')
const {screenTask,screenDependency,counterSection}=require('./fixture')
;(async()=>{
  const calls=[],server={complete:async(prefix,options)=>{calls.push({prefix,options});return Object.assign(new InferenceSuffix(),{text:'```vera\n'+counterSection+'\n```',finishReason:'stop'})}}
  const baseline=new CodeRequestRouter(server,writerPipelines('default'))
  const compact=new CodeRequestRouter(server,writerPipelines('compact-section'))
  for(const [dir,name] of [['initial','SectionInitial'],['edit','SectionEdit'],['rewrite','SectionRewrite']]){
    const {[name+'Request']:Request}=loadVera('codewriter/routing/CodeRequestRouter')
    const request=new Request(16000)
    request.section.language='Test language '.repeat(2000)
    request.section.prompt='Count things';request.section.needs=['Add a counter'];request.section.program='class AppState {}'
    if(dir!=='initial'){request.previous='prior answer';request.problem='prior diagnostic'}
    await baseline.handleCodeRequest(request)
    const standard=calls.at(-1)
    const result=await compact.handleCodeRequest(request),short=calls.at(-1)
    assert.equal(result.text,counterSection)
    assert(short.prefix.messages[0].content.length < standard.prefix.messages[0].content.length/2)
    assert.match(short.prefix.messages[0].content, /Vera\.Ask\.text/)
    assert.match(short.prefix.messages[0].content, /@jsonable class C_Name/)
    assert.equal(short.prefix.messages[1].content,standard.prefix.messages[1].content,'task and repair context preserved')
    assert.equal(short.options.maxOutputTokens,2000)
    assert.equal(request.maxOutputTokens,16000)
    request.section.appPlan=new (loadVera('NeedsPlan').NeedsPlan)()
    await baseline.handleCodeRequest(request)
    const whole=calls.at(-1)
    await compact.handleCodeRequest(request)
    assert.deepEqual(calls.at(-1).prefix,whole.prefix,'whole-app task retains the original prompt')
    assert.equal(calls.at(-1).options.maxOutputTokens,16000)
  }
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'compact-section-'))
  try{
    const task=screenTask(),settings=lock(),capture=path.join(root,'capture'),resume=path.join(root,'resume')
    fs.mkdirSync(capture);fs.mkdirSync(resume)
    const {checkpoint}=await execute({mode:'capture',task,workflowLock:settings,directory:capture,dependencyAdapter:screenDependency})
    const result=await execute({mode:'resume',task,workflowLock:settings,checkpoint,writer:{id:'compact',pipelines:'compact-section'},directory:resume,inferenceServer:server,dependencyAdapter:screenDependency})
    assert.equal(result.served,true);assert.equal(result.requestInvocations,1)
    assert.match(calls.at(-1).prefix.messages[0].content,/Add only ONE contribution/)
  }finally{fs.rmSync(root,{recursive:true,force:true})}
  console.log('PASS compact initial/edit/rewrite prompts, unchanged task and output contracts, bounded generation, fallback and real checkpoint continuation (mock inference)')
})().catch(error=>{console.error(error);process.exitCode=1})
