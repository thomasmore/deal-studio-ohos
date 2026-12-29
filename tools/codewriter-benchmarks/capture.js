'use strict'
const {fs,path,args,read,save,fresh,lock,sha}=require('./lib'),{spawn}=require('node:child_process')
const {BENCHMARK_SUITE_SCHEMA,requireCheckpoint}=require('./protocol')
const os=require('node:os')
const options=args(process.argv.slice(2)),out=path.resolve(options.out||''),input=path.resolve(options.requests||'')
if(!options.out||!options.requests)throw Error('capture.js --requests COHORT.json --out NEW_SUITE_DIR')
fresh(out);fresh(path.join(out,'cases'))
const workflowLock=lock();save(path.join(out,'workflow-lock.json'),workflowLock)
const corpus=read(input),tasks=Array.isArray(corpus)?corpus:corpus.rows
if(!Array.isArray(tasks)||!tasks.length)throw Error('Expected benchmark cases')
const ids=new Set()
for(const task of tasks){
  if(!task||Object.keys(task).sort().join(',')!=='id,input'||typeof task.id!=='string'||
    !/^[-a-zA-Z0-9_]+$/.test(task.id)||ids.has(task.id))throw Error('Expected unique {id, input} cases')
  ids.add(task.id)
  const input=task.input
  if(typeof input?.entry!=='string'||typeof input.prompt!=='string')throw Error('Invalid operation prompt for '+task.id)
}
const manifest={schema:BENCHMARK_SUITE_SCHEMA,id:'codewriter-benchmarks',captureComplete:false,workflowLockSha256:sha(workflowLock),source:{path:path.basename(input),sha256:sha(fs.readFileSync(input))},cases:[]}
function run(jobFile,logFile) {return new Promise(resolve=>{const fd=fs.openSync(logFile,'wx',0o600);const child=spawn(process.execPath,[path.join(__dirname,'worker.js'),'--job',jobFile],{stdio:['ignore',fd,fd]});fs.closeSync(fd);const timer=setTimeout(()=>{child.kill('SIGTERM');setTimeout(()=>child.kill('SIGKILL'),3000).unref()},300000);child.on('exit',(code,signal)=>{clearTimeout(timer);resolve({code,signal})})})}
;(async()=>{
  for(const task of tasks) {
    const directory=path.join(out,'cases',task.id);fresh(directory)
    // Raw request bodies, duplicate source locks and worker logs are capture
    // diagnostics, not the suite. Store them only in an isolated scratch job.
    const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'codewriter-capture-'))
    let retain=false
    try {
      const job=path.join(scratch,'capture-job.json');save(job,{mode:'capture',task,workflowLock,directory:scratch})
      const exit=await run(job,path.join(scratch,'capture.log'))
      const captured=path.join(scratch,'checkpoint.json')
      if(exit.code!==0||!fs.existsSync(captured)) {retain=true;manifest.cases.push({id:task.id,status:'capture-error'});save(path.join(out,'manifest.json'),manifest);throw Error('Capture failed '+task.id+'; retained partial suite; diagnostics: '+scratch)}
      const checkpoint=read(captured);requireCheckpoint(checkpoint)
      const cpFile=path.join(directory,'checkpoint.json')
      fs.copyFileSync(captured,cpFile,fs.constants.COPYFILE_EXCL)
      manifest.cases.push({id:checkpoint.id,directory:'cases/'+task.id,checkpointSha256:sha(fs.readFileSync(cpFile))})
      save(path.join(out,'manifest.json'),manifest)
      console.log(task.id,checkpoint.responses.length+' frozen preparation responses')
    } finally {
      if(!retain){try{fs.rmSync(scratch,{recursive:true,force:true})}catch(_){}}
    }
  }
  await require('./check-suite').verifySuitePreparation(path.join(out,'manifest.json'),manifest,workflowLock)
  manifest.captureComplete=true;save(path.join(out,'manifest.json'),manifest)
})().catch(error=>{console.error(error);process.exitCode=1})
