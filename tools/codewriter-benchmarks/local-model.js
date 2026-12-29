'use strict'
const {fs,path,repo}=require('./lib')
const {loadVera}=require('../vera-harness/source-loader')
function loadLocalModel(){
  const raw=path.join(repo,'entry/src/main/resources/rawfile')
  const config=loadVera('harness/model/local/LocalModelConfig')
  const text=fs.readFileSync(path.join(raw,'local-model.json'),'utf8')
  const error=config.localModelConfig.load({resourceManager:{getRawFileContentSync:name=>{
    if(name!=='local-model.json')throw Error('unexpected rawfile '+name)
    return new Uint8Array(Buffer.from(text))
  }}})
  if(error)throw Error(error)
  const release=config.localModelConfig.release
  if(release.requestsV2)loadVera('codewriter/local/LocalSignatures').localSignatures.setRequestIndexText(fs.readFileSync(path.join(raw,'local-requests.json'),'utf8'))
  return release
}
async function checkLocalBackend(writer,props){
  if(!writer.templateName)return null
  const release=loadLocalModel(),base=writer.endpoint.replace(/\/v1\/?$/,'').replace(/\/$/,'')
  if(writer.templateName!==release.template||writer.contextTokens!==release.nCtx)throw Error('Trained release template/context mismatch')
  const response=await fetch(base+'/lora-adapters',{signal:AbortSignal.timeout(10000)})
  if(!response.ok)throw Error('LoRA metadata HTTP '+response.status)
  const adapters=await response.json()
  if(!Array.isArray(adapters))throw Error('Malformed LoRA metadata')
  for(const a of release.adapters){
    const actual=adapters.find(x=>x.id===writer.adapters[a.name])
    if(!actual||typeof actual.path!=='string'||!actual.path.endsWith('/'+a.file)&&actual.path!==a.file)throw Error('LoRA identity mismatch: '+a.name)
  }
  if(adapters.length!==release.adapters.length)throw Error('Unexpected additional LoRA adapters')
  return adapters
}
module.exports={loadLocalModel,checkLocalBackend}
