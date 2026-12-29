'use strict'
const {requireSchema,BENCHMARK_RUN_SCHEMA}=require('./protocol')
const {fs,path,read,save}=require('./lib')
function report(out){
  const config=read(path.join(out,'configuration.json')),rows=[]
  requireSchema(config,BENCHMARK_RUN_SCHEMA)
  for(const id of config.cases)for(const writer of config.writers){
    const dir=path.join(out,'cases',id,writer.id)
    if(!fs.existsSync(path.join(dir,'exit.json')))continue
    const result=fs.existsSync(path.join(dir,'result.json'))?read(path.join(dir,'result.json')):null
    const checks=fs.existsSync(path.join(dir,'checks.json'))?read(path.join(dir,'checks.json')):null
    const file=path.join(dir,'execution.jsonl'),events=fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[]
    const requests=events.filter(e=>e.event==='code-request'),inferences=events.filter(e=>e.event==='inference-request'),responses=events.filter(e=>e.event==='inference-response'),errors=events.filter(e=>e.event==='inference-error')
    rows.push({id,writer:writer.id,result,checks,exit:read(path.join(dir,'exit.json')),requestInvocations:requests.length,inferenceCalls:inferences.length,
      inferenceResponses:responses.length,inferenceErrors:errors.map(e=>e.error),requestErrors:events.filter(e=>e.event==='code-error').map(e=>e.error),
      inputTokens:responses.reduce((n,e)=>n+Math.max(0,e.suffix?.invocation?.usage?.inputTokens ?? e.suffix?.inputTokens ?? 0),0),outputTokens:responses.reduce((n,e)=>n+Math.max(0,e.suffix?.invocation?.usage?.outputTokens ?? e.suffix?.outputTokens ?? 0),0),
      inferenceMs:responses.concat(errors).reduce((n,e)=>n+e.ms,0)})
  }
  const summaries=config.writers.map(writer=>{
    const items=rows.filter(row=>row.writer===writer.id)
    return {writer:writer.id,cases:items.length,verified:items.filter(r=>r.result?.checkpointVerified).length,served:items.filter(r=>r.result?.served).length,
      codingCases:items.filter(r=>r.requestInvocations>0).length,codingCasesServed:items.filter(r=>r.requestInvocations>0&&r.result?.served).length,
      requestInvocations:items.reduce((n,r)=>n+r.requestInvocations,0),inferenceCalls:items.reduce((n,r)=>n+r.inferenceCalls,0),
      inferenceResponses:items.reduce((n,r)=>n+r.inferenceResponses,0),inferenceErrors:items.reduce((n,r)=>n+r.inferenceErrors.length,0),
      inputTokens:items.reduce((n,r)=>n+r.inputTokens,0),outputTokens:items.reduce((n,r)=>n+r.outputTokens,0),inferenceMs:items.reduce((n,r)=>n+r.inferenceMs,0)}
  })
  save(path.join(out,'results.json'),{configuration:config,summaries,rows})
  const lines=['# Code-request pipeline benchmark','',`Suite: \`${config.suiteFile}\``, `Capture lock: \`${config.workflowLockSha256}\``, '',
    'Execution lock: '+(config.runLockSha256||'not recorded'),'','Checkpoints freeze planning decisions; the workflow creates its current code requests during execution. Each configured pipeline owns preprocessing, prompt rendering, inference sequencing, decoding and response composition. The real workflow retains checks and repairs.','',
    '| Writer | Cases | Verified | Served | Served / coding cases | Requests | Inference calls / responses / errors |',
    '|---|---:|---:|---:|---:|---:|---:|',...summaries.map(s=>`| ${s.writer} | ${s.cases} | ${s.verified} | ${s.served} | ${s.codingCasesServed}/${s.codingCases} | ${s.requestInvocations} | ${s.inferenceCalls}/${s.inferenceResponses}/${s.inferenceErrors} |`),'',
    '## Interpretation','',
    '- Cases, CodeRequest invocations and inference calls are separate counts. A pipeline can make zero, one or multiple inference calls.',
    '- Composition-only completion is not writer success. A direct operation response alone is not an accepted application.',
    '- Served means accepted bytecode, not full task correctness. Host compile/smoke tests do not prove device behavior or persistence.',
    '- Frozen planning responses are replayed; code request construction is not locked.',
    '- execution.jsonl records actual requests, operation results and linked inference prefixes/options/suffixes/errors. transport.jsonl records backend IO.',
    '- No transport retries, backend fallback, prompt truncation or budget multiplication. Cancellation and unsupported capabilities reject.',
    '- Downstream planning/selector calls caused by supplied responses are real workflow dependencies; their variability is not eliminated.',
    '- Archived benchmark formats are unsupported; this is not a regenerated historical baseline.','',
    '## Measurements','',...summaries.map(s=>`- ${s.writer}: ${s.inputTokens} reported input tokens, ${s.outputTokens} reported output tokens, ${(s.inferenceMs/1000).toFixed(1)} s summed inference time (parallel calls may overlap).`),'',
    '## Diagnostics','',...rows.filter(r=>r.inferenceErrors.length||r.requestErrors.length||r.result?.error).map(r=>`- ${r.id}/${r.writer}: ${[...r.inferenceErrors,...r.requestErrors,r.result?.error].filter(Boolean).join('; ').replace(/\n/g,' ').slice(0,1200)}`)]
  fs.writeFileSync(path.join(out,'report.md'),lines.join('\n')+'\n')
  return summaries
}
if(require.main===module)report(path.resolve(process.argv[2]))
module.exports={report}
