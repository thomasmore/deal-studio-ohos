'use strict'
// Compare the first logical inference inputs from a compact-example run on
// one sufficiently large local backend. No CodeRequest reconstruction or
// workflow replay: this is an inference timing diagnostic only.
const {fs,path,args,assert,read,save,fresh}=require('./lib')
const {makeInferenceServer}=require('./writer')
const {validateWriter}=require('./validate-writer')
;(async()=>{
  const o=args(process.argv.slice(2))
  if(!o.source||!o.out)throw Error('compare-first-replies.js --source COMPACT_EXAMPLE_RUN --out NEW_DIR [--writer LOCAL_PROFILE --max-output 2000]')
  const profile={...read(o.writer||path.join(__dirname,'writers','host-default.json')),timeoutMs:300000}
  validateWriter(profile);assert.equal(profile.transport,'local')
  const allowance=Number(o['max-output']||2000)
  assert(Number.isSafeInteger(allowance)&&allowance>0,'Invalid common output allowance')
  const props=await fetch(profile.endpoint.replace(/\/v1\/?$/,'')+'/props',{signal:AbortSignal.timeout(10000)}).then(r=>{if(!r.ok)throw Error('Local props HTTP '+r.status);return r.json()})
  assert.equal(props.model_alias,profile.model);assert.equal(props.total_slots,1);assert.equal(props.default_generation_settings?.n_ctx,profile.contextTokens)
  const root=path.resolve(o.out);fresh(root);save(path.join(root,'backend-props.json'),props)
  for(const id of ['host-small-default','host-compact-section']){
    const event=fs.readFileSync(path.join(o.source,id,'execution.jsonl'),'utf8').trim().split('\n').map(JSON.parse).find(row=>row.event==='inference-request')
    assert(event,'Missing first inference input: '+id)
    const directory=path.join(root,id);fresh(directory)
    const writer={...profile,id},options={...event.options,maxOutputTokens:allowance}
    save(path.join(directory,'measurement-input.json'),{writer,prefix:event.prefix,options})
    const server=makeInferenceServer(writer,directory),started=performance.now()
    try{
      const suffix=await server.complete(event.prefix,options),wallMs=performance.now()-started
      save(path.join(directory,'measurement.json'),{wallMs,suffix})
      console.log(id,JSON.stringify({wallMs,inputTokens:Math.max(0,suffix.invocation?.usage?.inputTokens ?? suffix.inputTokens ?? 0),outputTokens:Math.max(0,suffix.invocation?.usage?.outputTokens ?? suffix.outputTokens ?? 0),finishReason:suffix.finishReason}))
    }catch(error){save(path.join(directory,'error.json'),{error:error.message});console.error(id,error.message);process.exitCode=1}
  }
})().catch(error=>{console.error(error);process.exitCode=1})
