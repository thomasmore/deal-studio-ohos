'use strict'
// Inference execution only. No CodeRequest, renderer, decoder or workflow policy.
const {path,append,post,key}=require('./lib')
const {loadVera}=require('../vera-harness/source-loader')
const {requirePlainChatCompletion}=require('../vera-harness/source-loader')
const {InferenceSuffix,InferenceExecutionError}=loadVera('harness/model/Inference')
function makeInferenceServer(writer,directory,signal,{postImpl=post}={}) {
  let sequence=0
  return {async complete(prefix,options,cancellation) {
    cancellation?.throwIfCancelled?.()
    if(signal?.aborted||cancellation?.isCancelled())throw Object.assign(Error('Operation cancelled'),{name:'OperationCancelledError'})
    const trained=writer.transport==='local'&&typeof writer.templateName==='string'
    if(!trained)requirePlainChatCompletion(prefix,options)
    if(!Number.isSafeInteger(options.maxOutputTokens)||options.maxOutputTokens<1)throw Error('Invalid inference allowance')
    const controller=new AbortController(),off=cancellation?.onCancel(()=>controller.abort())||(()=>{})
    const abort=signal?AbortSignal.any([signal,controller.signal]):controller.signal
    const started=performance.now(),seq=sequence++,log=path.join(directory,'transport.jsonl')
    append(log,{event:'request',seq,prefix,options})
    try {
      if(trained){
        const result=await require('../vera-harness/trained-local-inference').trainedLocalInference({
          endpoint:writer.endpoint,contextTokens:writer.contextTokens,adapters:writer.adapters,template:writer.templateName,
          post:(url,body)=>postImpl(url,body,null,abort,writer.timeoutMs),observe:event=>append(log,{...event,seq})
        }).complete(prefix,options,cancellation)
        append(log,{event:'response',seq,ms:performance.now()-started,suffix:result});return result
      }
      const messages=prefix.messages
      const body={model:writer.model,stream:false,temperature:options.temperature,max_tokens:options.maxOutputTokens,messages}
      if(options.tools.length){body.tools=options.tools;body.tool_choice=options.toolChoice}
      if(writer.transport==='cloud')Object.assign(body,{thinking:{type:options.thinking?'enabled':'disabled'},...(options.thinking?{reasoning_effort:'low'}:{})})
      else {
        Object.assign(body,{truncate_prompt:false,chat_template_kwargs:{enable_thinking:options.thinking}})
        const base=writer.endpoint.replace(/\/v1\/?$/,'')
        const applied=await postImpl(base+'/apply-template',{messages,add_generation_prompt:true,chat_template_kwargs:{enable_thinking:options.thinking},...(options.tools.length?{tools:options.tools}: {})},null,abort,writer.timeoutMs)
        if(typeof applied.prompt!=='string')throw Error('Native server did not expose rendered prefix')
        const tokens=await postImpl(base+'/tokenize',{content:applied.prompt,add_special:false},null,abort,writer.timeoutMs)
        if(!Array.isArray(tokens.tokens))throw Error('Invalid native tokenization')
        append(log,{event:'backend-prefix',seq,text:applied.prompt,inputTokens:tokens.tokens.length})
        if(tokens.tokens.length+options.maxOutputTokens>writer.contextTokens)throw Error('Context reservation overflow: '+tokens.tokens.length+' + '+options.maxOutputTokens+' > '+writer.contextTokens)
      }
      const url=writer.transport==='cloud'?writer.endpoint:writer.endpoint.replace(/\/$/,'')+'/chat/completions'
      const wire=await postImpl(url,body,writer.transport==='cloud'?key('ARKESTR_API_KEY'):null,abort,writer.timeoutMs)
      if(abort.aborted||cancellation?.isCancelled())throw Object.assign(Error('Operation cancelled'),{name:'OperationCancelledError'})
      const choice=wire.choices?.[0],message=choice?.message
      if(!message||(typeof message.content!=='string'&&!Array.isArray(message.tool_calls)))throw Error('Invalid inference response')
      if(writer.transport==='local'&&wire.model!==writer.model)throw Error('Local inference model mismatch')
      const suffix=Object.assign(new InferenceSuffix(),{text:message.content??'',finishReason:choice.finish_reason||'',
        reasoning:message.reasoning_content||'',
        toolCalls:(message.tool_calls||[]).map(call=>({id:call.id,name:call.function.name,arguments:call.function.arguments}))})
      suffix.invocation.usage.inputTokens=wire.usage?.prompt_tokens??-1
      suffix.invocation.usage.outputTokens=wire.usage?.completion_tokens??-1
      suffix.invocation.usage.cachedTokens=wire.usage?.prompt_cache_hit_tokens??-1
      append(log,{event:'response',seq,ms:performance.now()-started,suffix,rawResponse:wire})
      return suffix
    }catch(error){
      append(log,{event:'error',seq,ms:performance.now()-started,error:error.message})
      if(abort.aborted||cancellation?.isCancelled()||error.name==='OperationCancelledError')throw Object.assign(Error('Operation cancelled'),{name:'OperationCancelledError'})
      throw error instanceof InferenceExecutionError||error.name==='InferenceUnsupportedError'?error:new InferenceExecutionError(error.message)
    }finally{off()}
  }}
}
module.exports={makeInferenceServer}
