// Actual Rust/model through the application's host adapter. Cloud writer fixtures only.
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {execFile} = require('node:child_process')
const {promisify} = require('node:util')
const {withTempDir} = require('../vera-harness/temp')
const root = path.resolve(__dirname,'../..')
async function main() {
  const keep = process.argv.includes('--keep')
  await withTempDir('local-jev-integration-', async dir => {
  const preload = path.join(dir,'providers.cjs'), input = path.join(dir,'input.json')
  fs.writeFileSync(input,JSON.stringify({prompt:'A tip calculator: bill, tip percent, people, total and share.'}))
  fs.writeFileSync(preload,`const fs=require('node:fs');
    const {asPlan}=require(${JSON.stringify(path.join(root,'tools/vera-harness/needs-lib.js'))});
    const fixture=name=>fs.readFileSync(${JSON.stringify(path.join(root,'tools/vera-harness/compose/tip/'))}+name,'utf8');
    global.fetch=async(url,options)=>{
      if(url!=='https://api.deepseek.com/chat/completions')throw Error('No selector network allowed');
      const body=JSON.parse(options.body);
      return Response.json({choices:[{message:{content:body.response_format?asPlan(fixture('sketch.json')):'No supported section can be written.'}}]});
    };`)
  await promisify(execFile)(process.execPath,['tools/vera-harness/agent-run.js','-s','local','-i',input,'-o',dir,'-j','1'],{
    cwd:root,timeout:600000,env:{...process.env,HOME:dir,VERA_WRITER:'deepseek',TYPESAFE_API_KEY:'',ARKESTR_API_KEY:'fixture',EXA_API_KEY:'',NODE_OPTIONS:'--require='+JSON.stringify(preload)}})
  const events=fs.readFileSync(path.join(dir,'request/selector-events.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
  assert.ok(events.some(e=>e.response?.scores && e.response.local.diagnostic))
  assert.ok(events.every(e=>!e.error))
  const result=JSON.parse(fs.readFileSync(path.join(dir,'request/result.json')))
  assert.equal(result.transportFailure,'')
  assert.ok(result.served,'fixture calculator renders with standalone local selection')

  assert.ok(events.every(e=>e.response.local.productionAllowed===false))
  const reportFile = keep ? path.join(dir,'report.json') : null
  if (reportFile) fs.writeFileSync(reportFile,JSON.stringify({passed:true,qualityEvidence:false,
    artifactRoot:dir,generation:result,events},null,2))
  console.log(JSON.stringify({passed:true,report:reportFile}))
  }, {keep})
}
main().catch(error=>{console.error(error);process.exitCode=1})
