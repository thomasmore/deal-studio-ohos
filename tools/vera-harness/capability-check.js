// The phone's function search is made ready once (VeraCapabilities.ets): shared reads, the first start's download and
// its progress, failures that say why and are tried again, cancellation; then the renderer's state lifecycle.
'use strict'
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process'), crypto = require('node:crypto')
const assert = require('node:assert/strict')
const ts = process.env.VERA_TYPESCRIPT_PATH ? require(process.env.VERA_TYPESCRIPT_PATH) : require('typescript')
const {reportPath, writeReport} = require('./temp')
const root = path.resolve(__dirname, '../..'), base = path.join(root, 'entry/src/main/ets/vera')
const output = reportPath('vera-capability-verification.json', process.argv[2])
const checks = []
const pause = () => new Promise(resolve => setImmediate(resolve))
function fixture(options = {}) {
  const events = [], statuses = [], cache = new Map(), state = {indexFails: !!options.indexFails}; let exists = !options.missingModel, downloads = 0, loads = 0
  let release; const gate = new Promise(resolve => { release = resolve })
  const sdk = [{kit:'Kit',module:'camera',name:'setTorchMode',params:'enabled: boolean',returnType:'void',description:'Control flashlight',since:'1',file:'camera',permission:'',deprecated:false,systemapi:false}]
  const rawfiles = {'sdk-index.json':JSON.stringify(sdk),'celia-intent-index.json':'{}','intent-summaries.json':'{}'}
  const stubs = {
    '@kit.PerformanceAnalysisKit': {hilog:{info(){},warn(){}}},
    '@kit.NetworkKit': {connection:{getAddressesByName:async()=>[]},http:{RequestMethod:{POST:'POST',GET:'GET'},HttpProtocol:{HTTP1_1:'http1.1'},HttpDataType:{STRING:0,OBJECT:1},createHttp(){return {on(){},destroy(){},request(){return Promise.reject(Object.assign(Error('network is not available in the host harness'),{code:2300028}))}}}}},
    '@kit.BackgroundTasksKit': {backgroundTaskManager:{}},
    '@kit.CoreFileKit':{fileIo:{mkdirSync(){},unlinkSync(){throw Error('absent')},renameSync(from,to){events.push('rename');assert.equal(from,to+'.part');exists=true}}},
    '@kit.AbilityKit': {common:{},insightIntentDriver:{GetInsightIntentFlag:{GET_FULL_INSIGHT_INTENT:1}, async getAllInsightIntentInfo(){events.push('registry');if(options.delayed)await gate;if(state.indexFails||options.registryFails){events.push('registry-refused');throw Object.assign(Error('not a system app'),{code:202})}events.push('registry-done');return []}}},
    // The download: progress, then success, or a failure for the first `failDownloads` tries; `finishedEarly` a task that
    // ended before its listeners were attached, so it sends no event and only its state says so.
    '@kit.BasicServicesKit': {request:{SESSION_SUCCESSFUL:2,SESSION_FAILED:4,SESSION_RUNNING:1,async downloadFile(_context,config){events.push('download');assert(config.filePath.endsWith('.part'));const failing=downloads++<(options.failDownloads||0)
      return {on(name,fn){if(options.finishedEarly)return;if(name==='progress')setImmediate(()=>fn(118,236));if(name==='fail'&&failing)setImmediate(()=>setImmediate(()=>fn(13)));if(name==='complete'&&!failing)setImmediate(()=>setImmediate(fn))},
        async getTaskInfo(){return {status:options.finishedEarly?2:1}},async delete(){events.push('download-deleted');return true}}}}},
    '@kit.LocalizationKit': {resourceManager:{}},
    './RawfileText': {async loadRawfileText(mgr,name){events.push('read:'+name);if(options.delayed)await gate;if(state.indexFails)throw Error('index unavailable');return rawfiles[name]}},
    './VeraIntentCatalog':{INTENT_CATALOG:[],unreachableTarget:()=>false,ignoredIntent:()=>false},
    './VeraEmbeddings':{embedModelExists:()=>exists,embedModelPath:()=>'/test/models/model.gguf',EMBED_MODEL_URL:'https://example.test/model',EMBED_MODEL_BYTES:236,
      fileBytes:p=>{assert(p.endsWith('.part'));return options.shortDownload?118:236},modelSupportNote:()=>options.stub?'No llama.cpp in this build.':'',
      async loadEmbeddingModel(){events.push('model');loads++;assert(exists,'the model is loaded only once it is on disk');return !(options.modelFails&&loads===1)}},
    './VeraSdkEmbeddingCache':{async loadSdkEmbeddings(){assert(events.includes('model'));assert(load('VeraSdkIndex').sdkIndexSize()>0);events.push('sdk-vectors')}},
    './VeraCeliaIntentEmbeddingCache':{async loadCeliaIntentEmbeddings(){assert(events.includes('model'));events.push('celia-vectors')}},
    './VeraIntentEmbeddingCache':{async loadIntentEmbeddings(_dir,_mgr,say){assert(events.includes('registry-done')||events.includes('registry-refused'));say('Preparing the phone\'s actions for search: 0 of 2');events.push('intent-vectors')}},
     ...options.dependencies
  }
  for (const name of options.real || []) delete stubs[name]  // the module itself, not its stand-in
  function load(name){
    if(cache.has(name))return cache.get(name).exports
    const file=path.join(base,name+'.ets'), source=fs.readFileSync(file,'utf8'), mod={exports:{}};cache.set(name,mod)
    const result=ts.transpileModule(source.replace(/^@Concurrent\s*$/gm,''),{fileName:name+'.ts',compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS,experimentalDecorators:true},reportDiagnostics:true})
    assert.equal((result.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,
      file+': '+(result.diagnostics||[]).map(d=>{const at=d.file&&d.file.getLineAndCharacterOfPosition(d.start||0);return (at?`${at.line+1}:${at.character+1} `:'')+ts.flattenDiagnosticMessageText(d.messageText,'\n')}).join('\n'))
    const req=id=>{if(Object.hasOwn(stubs,id))return stubs[id];if(id.startsWith('.'))return load(path.relative(base,path.resolve(path.dirname(file),id)));throw Error('Unexpected dependency '+id)}
    const timer=(fn,ms)=>setTimeout(fn,ms===10000?20:ms)
    const supports = new Set(['SystemCapability.Request.FileTransferAgent','SystemCapability.MiscServices.Download'])
    if(options.unsupported)supports.delete(options.unsupported)
    const canIUse = capability => supports.has(capability)
    new Function('require','module','exports','setTimeout','clearTimeout','canIUse',result.outputText)(req,mod,mod.exports,timer,clearTimeout,canIUse)
    return mod.exports
  }
  return {load,events,statuses,release,state,context:{filesDir:'/test',resourceManager:{}}}
}
async function test(name,fn){try{const observed=await fn();checks.push({name,status:'PASS',observed})}catch(e){checks.push({name,status:'FAIL',observed:String(e.stack||e)})}}
(async()=>{
 const once=(events,names)=>{for(const name of names)assert.equal(events.filter(x=>x===name).length,1,name)}
 await test('Chat and Generate share one delayed preparation; the search is ready only after all of it',async()=>{
   const f=fixture({delayed:true}), service=f.load('VeraCapabilities');let indexes=false, ready=false
   const first=service.ensureCapabilities(f.context).then(()=>{indexes=true}), second=service.ensureCapabilities(f.context)
   const search=service.searchReady(s=>f.statuses.push(s)).then(()=>{ready=true})
   await pause();assert.equal(indexes,false);assert.equal(ready,false);f.release();await Promise.all([first,second,search])
   once(f.events,['read:sdk-index.json','read:celia-intent-index.json','read:intent-summaries.json','registry','model','sdk-vectors','celia-vectors','intent-vectors'])
   assert(!f.events.includes('download'));assert.equal(f.statuses.at(-1),'');assert(f.statuses.includes('Loading the search model'))
   await service.searchReady();once(f.events,['model']);return {events:f.events,statuses:f.statuses}
 })
 await test('Concurrent direct index consumers await the same read',async()=>{
   const f=fixture({delayed:true}), sdk=f.load('VeraSdkIndex'), registry=f.load('VeraIntentRegistry');let done=0
   const reads=[sdk.loadSdkIndex({}),sdk.loadSdkIndex({}),registry.loadRegistry(),registry.loadRegistry()].map(p=>p.then(v=>{done++;return v}))
   await pause();assert.equal(done,0);f.release();const values=await Promise.all(reads);assert.deepEqual(values,[1,1,0,0]);return {values,events:f.events}
 })
 await test('First start: the search waits for the download and reports its progress',async()=>{
   const f=fixture({missingModel:true}), service=f.load('VeraCapabilities')
   await service.ensureCapabilities(f.context);await service.searchReady(s=>f.statuses.push(s))
   once(f.events,['download','rename','model']);assert(f.events.indexOf('rename')<f.events.indexOf('model'))
   for(const s of ['Downloading the search model','Downloading the search model 50%','Loading the search model','Preparing the phone\'s actions for search: 0 of 2',''])assert(f.statuses.includes(s),s)
   return f.statuses
 })
 await test('A failed download fails the waiting search, and the next search tries again',async()=>{
   const f=fixture({missingModel:true,failDownloads:1}), service=f.load('VeraCapabilities')
   await service.ensureCapabilities(f.context)
   await assert.rejects(service.searchReady(),/did not download, code 13/);assert(!f.events.includes('model'))
   await service.searchReady();assert.equal(f.events.filter(x=>x==='download').length,2);once(f.events,['rename','intent-vectors'])
   return f.events
 })
 await test('A model that does not load says why; the next search loads it again',async()=>{
   const f=fixture({modelFails:true}), service=f.load('VeraCapabilities')
   await service.ensureCapabilities(f.context)
   await assert.rejects(service.searchReady(),/did not load/);assert(!f.events.includes('sdk-vectors'))
   await service.searchReady();assert.equal(f.events.filter(x=>x==='model').length,2);return f.events
 })
 await test('A build without llama.cpp says so and downloads nothing',async()=>{
   const f=fixture({stub:true,missingModel:true}), service=f.load('VeraCapabilities')
   await service.ensureCapabilities(f.context)
   await assert.rejects(service.searchReady(),/No llama\.cpp in this build\./)
   assert(!f.events.includes('download'));assert(!f.events.includes('model'));return f.events
 })
 await test('A download that came in short is refused, not renamed into the model',async()=>{
   const f=fixture({missingModel:true,shortDownload:true}), service=f.load('VeraCapabilities')
   await service.ensureCapabilities(f.context)
   await assert.rejects(service.searchReady(),/downloaded as 118 bytes, not 236/)
   assert(!f.events.includes('rename'));assert(!f.events.includes('model'));return f.events
 })
 await test('Unreadable indexes: the screens go on, the search says why, and the next search reads them again',async()=>{
   const f=fixture({indexFails:true}), service=f.load('VeraCapabilities')
   await service.ensureCapabilities(f.context);await assert.rejects(service.searchReady(),/unavailable/)
   assert(!f.events.includes('model'))
   let succeeded=false;service.searchSucceeded().then(()=>{succeeded=true});await pause();assert.equal(succeeded,false)
   f.state.indexFails=false;await service.searchReady();await pause();assert(succeeded,'searchSucceeded resolves after the later success')
   once(f.events,['registry-done','model','intent-vectors']);return f.events
 })
 await test('A screen waits for the indexes at most INDEX_WAIT_MS',async()=>{
   const f=fixture({delayed:true}), service=f.load('VeraCapabilities');let indexes=false
   await service.ensureCapabilities(f.context).then(()=>{indexes=true})
   assert(indexes);assert(!f.events.includes('registry-done'),'resolved by the bound, not by the read');f.release();await service.searchReady()
   return f.events
 })
 await test('A search never started, or cancelled while it waits',async()=>{
   const f=fixture({delayed:true}), service=f.load('VeraCapabilities'), {OperationController,cancellationError}=f.load('OperationCancellation')
   await assert.rejects(service.searchReady(),/never started/)
   service.ensureCapabilities(f.context);const owner=new OperationController(), heard=[]
   const waiting=service.searchReady(s=>heard.push(s),owner);await pause();owner.cancel()
   await assert.rejects(waiting,e=>e.message===cancellationError().message);f.release();await service.searchReady()
   assert(!heard.includes(''),'a cancelled waiter hears nothing more');return {heard}
 })
 await test('The embedding model loads again after a load that failed; a cut-off file is not taken for the model',async()=>{
   let inits=0, size=0
   const f=fixture({dependencies:{
     './LlamaEngine':{async nativeEmbedInit(){inits++;return inits>1},async nativeEmbedBatch(){return []},nativeBuildInfo:()=>'llama'},
     '@kit.CoreFileKit':{fileIo:{statSync(){if(size<0)throw Error('absent');return {size}}}}}})
   const emb=f.load('VeraEmbeddings')
   size=emb.EMBED_MODEL_BYTES-1;assert.equal(emb.embedModelExists('/test'),false,'a file one byte short is not the model')
   assert.equal(await emb.loadEmbeddingModel('/test'),false);assert.equal(inits,0,'nothing is loaded from a cut-off file')
   size=emb.EMBED_MODEL_BYTES;assert.equal(emb.embedModelExists('/test'),true)
   assert.equal(await emb.loadEmbeddingModel('/test'),false);assert.equal(await emb.loadEmbeddingModel('/test'),true)
   assert.equal(await emb.loadEmbeddingModel('/test'),true);assert.equal(inits,2,'a load that worked is kept');return {inits}
 })
 await test('An index read that failed is read again',async()=>{
   const f=fixture({indexFails:true}), sdk=f.load('VeraSdkIndex'), registry=f.load('VeraIntentRegistry'), discovery=f.load('VeraDiscovery')
   await assert.rejects(sdk.loadSdkIndex({}),/unavailable/)
   await assert.rejects(discovery.loadDiscovery('/test',{}),/unavailable/)
   f.state.indexFails=false
   assert.equal(await sdk.loadSdkIndex({}),1);await discovery.loadDiscovery('/test',{})
   return f.events
 })
 await test('A registry the system refuses leaves the SDK searchable and says why',async()=>{
   const f=fixture({registryFails:true}), service=f.load('VeraCapabilities'), registry=f.load('VeraIntentRegistry')
   await service.ensureCapabilities(f.context);await service.searchReady()
   assert.equal(await registry.loadRegistry(),0);assert.equal(registry.registryFailure(),'error 202: not a system app')
   once(f.events,['registry-refused','model','sdk-vectors','celia-vectors','intent-vectors'])
   await service.searchReady();assert.equal(f.events.filter(x=>x==='registry-refused').length,1,'a refused read is not repeated')
   return f.events
 })
 await test('A failed preparation is tried again only after every loader has finished',async()=>{
   let sdkCalls=0, intentRuns=0, intentActive=0, maxActive=0, releaseIntent
   const held=new Promise(resolve=>{releaseIntent=resolve})
   const f=fixture({dependencies:{
     './VeraSdkEmbeddingCache':{async loadSdkEmbeddings(){if(sdkCalls++===0)throw Error('sdk vectors unreadable')}},
     './VeraIntentEmbeddingCache':{async loadIntentEmbeddings(){intentRuns++;intentActive++;maxActive=Math.max(maxActive,intentActive);if(intentRuns===1)await held;intentActive--}}}})
   const service=f.load('VeraCapabilities');service.ensureCapabilities(f.context)
   let failed=false;const first=service.searchReady().catch(e=>{failed=true;return e})
   for(let i=0;i<10;i++)await pause()
   assert.equal(failed,false,'the failure waits for the registry embedding still running')
   const joined=service.searchReady().catch(e=>e);for(let i=0;i<5;i++)await pause()
   assert.equal(intentRuns,1,'a search meanwhile joins the attempt in flight')
   releaseIntent();assert.match((await first).message,/sdk vectors/);assert.match((await joined).message,/sdk vectors/)
   await service.searchReady();assert.equal(sdkCalls,2,'the side that failed is read again')
   assert.equal(intentRuns,1,'the side that was read is kept');assert.equal(maxActive,1,'never two registry embeddings at once')
   return {sdkCalls,intentRuns,maxActive}
 })
 await test('One side that cannot be read leaves the other searchable',async()=>{
   const f=fixture({dependencies:{'./VeraIntentEmbeddingCache':{async loadIntentEmbeddings(){throw Error('intent vectors unreadable')}}}})
   const service=f.load('VeraCapabilities');await service.ensureCapabilities(f.context)
   await service.searchReady(undefined,undefined,service.SEARCH_SDK,service.TOOL_WAIT_MS)
   await assert.rejects(service.searchReady(undefined,undefined,service.SEARCH_INTENTS,service.TOOL_WAIT_MS),/intents' vectors could not be read: intent vectors unreadable/)
   assert.equal(f.events.filter(x=>x==='sdk-vectors').length,1,'the SDK side is read once');return f.events
 })
 await test('A search in a generation waits at most its limit, and the preparation goes on for the next one',async()=>{
   const f=fixture({delayed:true}), service=f.load('VeraCapabilities');service.ensureCapabilities(f.context)
   await assert.rejects(service.searchReady(undefined,undefined,service.SEARCH_SDK,30),/not ready after 0 s/)
   f.release();await service.searchReady(undefined,undefined,service.SEARCH_SDK,service.TOOL_WAIT_MS)
   once(f.events,['model','sdk-vectors']);return f.events
 })
 await test('After a failed download a search in a generation hears the failure instead of downloading again',async()=>{
   const f=fixture({missingModel:true,failDownloads:1}), service=f.load('VeraCapabilities')
   await service.ensureCapabilities(f.context);await assert.rejects(service.searchReady(),/did not download, code 13/)
   await assert.rejects(service.searchReady(undefined,undefined,service.SEARCH_SDK,service.TOOL_WAIT_MS),/did not download, code 13/)
   assert.equal(f.events.filter(x=>x==='download').length,1,'no second download from a tool call')
   await service.searchReady();assert.equal(f.events.filter(x=>x==='download').length,2,'a screen\'s own retry downloads again')
   return f.events
 })
 await test('A download that ended before its listeners were attached is still seen to end',async()=>{
   const f=fixture({missingModel:true,finishedEarly:true}), service=f.load('VeraCapabilities')
   await service.ensureCapabilities(f.context);await service.searchReady()
   once(f.events,['download','rename','model']);return f.events
 })
 await test('A closed screen stops waiting for the search to work',async()=>{
   const f=fixture({stub:true}), service=f.load('VeraCapabilities'), {OperationController}=f.load('OperationCancellation')
   await service.ensureCapabilities(f.context);await assert.rejects(service.searchReady(),/llama/)
   const pages=[0,1,2,3,4].map(()=>{const life=new OperationController();return {life,wait:service.searchSucceeded(life)}})
   for(const page of pages)page.life.cancel()
   assert.deepEqual(await Promise.all(pages.map(page=>page.wait)),[false,false,false,false,false])
   const gone=new OperationController();gone.cancel();assert.equal(await service.searchSucceeded(gone),false)
   const g=fixture({indexFails:true}), later=g.load('VeraCapabilities'), life=new (g.load('OperationCancellation').OperationController)()
   await later.ensureCapabilities(g.context);await assert.rejects(later.searchReady(),/unavailable/)
   const waiting=later.searchSucceeded(life);g.state.indexFails=false;await later.searchReady()
   assert.equal(await waiting,true);assert.equal(life.callbacks.length,0,'a wait that ended leaves no cancel callback');return {}
 })
 await test('Intent vectors that cannot be saved are still searched',async()=>{
   const fnv=s=>{let h=0x811c9dc5;for(const c of s){h=(h^c.charCodeAt(0))>>>0;h=Math.imul(h,0x01000193)>>>0}return h}
   let writes=0, embedded=0
   const entry={kind:'raw',name:'com.example/entry/A/SetThing',summaryKey:'com.example/SetThing',label:'SetThing',summary:'Sets the thing',description:'',domain:'',callHint:''}
   const f=fixture({real:['./VeraIntentEmbeddingCache'],dependencies:{
     '@kit.CoreFileKit':{fileIo:{OpenMode:{CREATE:1,WRITE_ONLY:2,TRUNC:4},readTextSync(){throw Error('absent')},openSync(){writes++;throw Error('ENOSPC: no space left on device')},writeSync(){},closeSync(){}}},
     './VeraIntentIndex':{allEntries:()=>[entry],celiaEntryIfInstalled:()=>null},
     './VeraEmbeddings':{MODEL_FILE:'model.gguf',async embedBatch(texts){embedded+=texts.length;return texts.map(()=>[1,0])},async embedOne(){return [1,0]}},
     './VeraCeliaIntentEmbeddingCache':{scoreCeliaCorpus:()=>[]},
     './RawfileText':{async loadRawfileText(){return JSON.stringify({dimension:2,modelHash:fnv('model.gguf'),vectors:{}})}}}})
   const cache=f.load('VeraIntentEmbeddingCache')
   await cache.loadIntentEmbeddings('/test',{},()=>{})
   assert.deepEqual({writes,embedded},{writes:1,embedded:1})
   const found=await cache.findIntentFunctionByEmbedding('set the thing',8)
   assert.deepEqual(found.map(e=>e.label),['SetThing'],'the vectors in memory are used');return {writes,embedded}
 })
 await test('Generate and renderer use the shared contracts',async()=>{
   const page=fs.readFileSync(path.join(root,'entry/src/main/ets/pages/GeneratePage.ets'),'utf8')
   assert(page.includes('ensureCapabilities('));assert(page.includes('searchReady('))
   const preview=fs.readFileSync(path.join(root,'entry/src/main/ets/components/VeraPreview.ets'),'utf8')
    assert(preview.includes('onStateSnapshot'));assert(preview.includes('private createSubscriber('))

    const {loadVera,loadSource,sourceRoot}=require('./source-loader'), C=loadVera('VeraCompiler'), V=loadVera('VeraInterpreter'), U=loadVera('VeraUi')
    const trace=loadSource(path.join(sourceRoot,'runtime/trace/StageTrace.ets')), {StageTrace}=trace
    global.ObservedV2=c=>c;global.Trace=()=>{}
    const {createPreview,declaration}=require('./preview-fixture')
    assert(declaration(preview,'  private dispatch(').includes('this.dispatchFieldAction('))
    assert(declaration(preview,'  private async configure(').includes('await this.runtime.acquire('))
    assert(declaration(preview,'  private createSubscriber(').includes('this.onStateSnapshot(encoded)'))
     const stateRoot='/capability-fixture/vera', worker=require('./state-io-check').createWorkerFixture(stateRoot)
     const filesystem=new Proxy(worker.filesystem,{get(target,key){
       if(key==='readTextSync')return file=>{
         assert(!worker.workerActive(),'worker must use bounded byte reads')
         if(!worker.disk.has(file))throw Object.assign(Error('absent'),{code:13900002})
         return worker.disk.get(file)
       }
       if(key==='mkdirSync')return file=>{
         if(worker.workerActive())return target.mkdirSync(file)
         if(!worker.memory.nodes.has(file))worker.memory.put(file,'','dir')
       }
       if(key==='statSync')return file=>worker.workerActive()?target.statSync(file):worker.memory.statSync(file)
       return target[key]
     }})
     let tick, machines=0
     const actors=fixture({dependencies:{
       '@kit.CoreFileKit':{fileIo:filesystem},
       '@ohos.fileio':{default:worker.legacyFilesystem},
       '@kit.ArkTS':{taskpool:worker.taskpool,util:worker.util},
       '@kit.CryptoArchitectureKit':{cryptoFramework:worker.cryptoFramework},
       '@kit.BasicServicesKit':{systemDateTime:{TimeType:{STARTUP:0},getUptime:()=>require('node:perf_hooks').performance.now()}},
       '@kit.NetworkKit':{},
       '@kit.BackgroundTasksKit':{backgroundTaskManager:{}},
       '../vera/FormUpdater':{scheduleCardRefresh(){}},
      '../vera/VeraInterpreter':{...V,VirtualMachine:class extends V.VirtualMachine {constructor(...args){super(...args);machines++}}},
      '../vera/VeraUi':U,
      '../vera/VeraGfx':loadVera('VeraGfx'),
      '../vera/VeraStateCarry':loadVera('VeraStateCarry'),
      '../vera/VeraConsentStore':{consent:{has:()=>false,remember(){}}},
      '../vera/VeraIntents':{runRawIntent:()=>{throw Error('Unexpected intent')}},
      '../vera/VeraSdkBackend':{runSdkAdapter:()=>{throw Error('Unexpected SDK call')}},
      './trace/StageTrace':trace
    }})
     const {store}=actors.load('ProjectStore');store.init('/capability-fixture')
     const values=()=>[...worker.disk.keys()].filter(file=>file.endsWith('.state.json'))
     const {InProcessHost,HostOperationFailure}=actors.load('../runtime/InProcessHost')
    const {HostEffectsBridge}=actors.load('../runtime/HostEffectsBridge')
    const runtime=new InProcessHost(), errors=[]
    const {probe:controller}=createPreview({runtime,HostOperationFailure,HostEffectsBridge,mocks:{
      StageTrace,armReveal:()=>{},scheduleCardRefresh:()=>{},
      setInterval:fn=>{tick=fn;return 1},clearInterval:()=>{},
      console:{info(){},warn(){},error(...args){errors.push(args.join(' '))}}
    }})
    const snapshots=[], trees=[], render=controller.renderView.bind(controller)
    controller.renderView=(tree,...args)=>{render(tree,...args);trees.push([tree])}
    Object.assign(controller,{vbc2:C.compileVeraSource(fs.readFileSync(path.join(__dirname,'examples/visual-counter.vera'),'utf8')).vbc2,
      persistKey:'chat-fixture/1',onStateSnapshot:encoded=>snapshots.push(JSON.parse(encoded))})
    const snapshot=()=>runtime.requestSnapshot(controller.handle)
    const count=encoded=>V.decodeRuntimeValue(JSON.parse(encoded)).fields.get('count').value
    async function load(){controller.load();await controller.operations;assert.equal(controller.error,'');assert(controller.handle!==null)}
    try {
      await load();assert.equal(count(JSON.stringify(snapshots.at(-1))),7)
      controller.dispatch('change',{kind:'NUMBER',num:1,str:'',bool:false,phase:'',id:0,x:0,y:0})
      await pause();assert.equal(count(JSON.stringify(snapshots.at(-1))),8)
       const firstHandle=controller.handle, firstMachines=machines, treesBeforeReload=trees.length
       await load();assert.strictEqual(controller.handle,firstHandle);assert.equal(count(await snapshot()),8)
       assert.equal(machines,firstMachines);assert.equal(trees.length,treesBeforeReload+1)
      controller.aboutToDisappear();await controller.operations
      assert.deepEqual(errors,[]);assert.equal(controller.flushFailure,null)
      Object.assign(controller,{disposed:false,acquireGeneration:controller.acquireGeneration+1,activeProgram:'',persistKey:'',seedState:JSON.stringify(snapshots.at(-1))})
      await load();assert.equal(count(await snapshot()),8)
      assert(trees.every(tree=>tree[0].kind==='apptheme'));assert.equal(values().length,1)
      function walk(nodes){return nodes.flatMap(n=>[n,...walk(n.children||[])])}
       assert.deepEqual(trees.map(tree=>walk(tree).find(n=>n.kind==='numbertext').numberValue),[7,8,8,8])
      controller.persistKey='chat-fixture/1';controller.seedState='';await load()
      const extensionVm=new V.VirtualMachine(V.deserializeVbc2(controller.vbc2),new U.UiHostEnvironment())
      const external=extensionVm.execute('change',[V.decodeRuntimeValue(JSON.parse(await snapshot())),new V.VeraNumberValue(5)])
       const storage=store.createStateStorage()
       try {
         const header=await storage.readHeader('chat-fixture/1')
         assert(header)
         const committed=await storage.commit({operationId:'external-widget',pre:{appId:header.appId,vmGeneration:header.vmGeneration,baseRevision:header.revision},
           schemaVersion:1,stamp:controller.stamp(),payload:new TextEncoder().encode(JSON.stringify(V.encodeRuntimeValue(external))).buffer,
           backupPolicy:{eligible:false,everyNCommits:1,minIntervalMs:0,retry:false}})
         assert.equal(committed.result.status,'COMMITTED')
       } finally {await storage.close()}
       const handleBefore=controller.handle, machinesBefore=machines, actorBefore=runtime.registry.get(handleBefore.appId).actor
       controller.onResume();await pause()
       assert.equal(controller.handle.appId,handleBefore.appId);assert.equal(controller.handle.leaseId,handleBefore.leaseId)
       assert.equal(controller.handle.vmGeneration,handleBefore.vmGeneration+1)
       assert.strictEqual(runtime.registry.get(handleBefore.appId).actor,actorBefore);assert.equal(machines,machinesBefore)
       await assert.rejects(runtime.requestSnapshot(handleBefore),/INVALID_HANDLE/)
       assert.equal(count(await store.loadState('chat-fixture','1',controller.stamp())),13);assert.equal(count(await snapshot()),13)
       assert.equal(walk(trees.at(-1)).find(node=>node.kind==='numbertext').numberValue,13)

      controller.startTimer('fixture',{interval:100,action:'change'});controller.appForeground=false
      const stateBefore=await snapshot(), snapshotsBefore=snapshots.length, lastFire=controller.timerLastFire.get('fixture')
      tick();await pause();assert.equal(await snapshot(),stateBefore);assert.equal(snapshots.length,snapshotsBefore);assert.equal(controller.timerLastFire.get('fixture'),lastFire)
      let stopped=0;const stopSurfaceLoop=controller.stopSurfaceLoop.bind(controller)
      controller.stopSurfaceLoop=(...args)=>{stopped++;return stopSurfaceLoop(...args)}
      const released=controller.handle
      controller.aboutToDisappear();await controller.operations
      assert.deepEqual(errors,[]);assert.equal(controller.flushFailure,null)
      assert.equal(stopped,1);assert.equal(controller.timers.size,0);assert.equal(controller.timerConfigs.size,0);assert.equal(controller.timerLastFire.size,0)
      assert.equal(controller.handle,null);await assert.rejects(runtime.requestSnapshot(released),/INVALID_HANDLE/)
    } finally {await runtime.dispose()}

   return {sharedInitialization:true,initialAndActionSnapshots:true,resumeExistingRunner:true,backgroundTicksSkipped:true,disappearTimersStopped:true,snapshots,decodedTrees:trees,savedKeys:values().map(file=>file.slice(stateRoot.length+1,-'.state.json'.length))}
 })
 const hashes={};for(const file of ['entry/src/main/ets/vera/VeraCapabilities.ets','entry/src/main/ets/vera/VeraSdkIndex.ets','entry/src/main/ets/vera/VeraIntentRegistry.ets','entry/src/main/ets/vera/VeraIntentIndex.ets','entry/src/main/ets/pages/GeneratePage.ets','entry/src/main/ets/components/VeraPreview.ets','entry/src/main/ets/runtime/AppActor.ets','entry/src/main/ets/runtime/InProcessHost.ets','entry/src/main/ets/runtime/HostEffectsBridge.ets','entry/src/main/ets/runtime/EffectController.ets','tools/vera-harness/capability-check.js'])hashes[file]=crypto.createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex')
 const report={source_sha256:hashes,expected:'All capability and renderer lifecycle workflows PASS; current values are emitted without migrating state.',observed:checks.every(c=>c.status==='PASS')?'PASS':'FAIL',revision:cp.execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),command:process.argv.join(' '),inputs:'mocked native registry, rawfiles, download, embedding model and vector loads',checks}
 writeReport(output,JSON.stringify(report,null,2)+'\n');if(output)console.log(JSON.stringify({passed:checks.filter(c=>c.status==='PASS').length,failed:checks.filter(c=>c.status==='FAIL').length,output}));else console.log(JSON.stringify(report,null,2));if(checks.some(c=>c.status==='FAIL'))process.exitCode=1
})()
