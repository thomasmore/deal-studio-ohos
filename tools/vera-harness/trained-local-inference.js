'use strict'
const {loadVera}=require('./source-loader')
const {InferenceSuffix,InferenceUnsupportedError}=loadVera('harness/model/Inference')
const qwen=loadVera('harness/model/local/QwenTemplate')
function trainedLocalInference({endpoint,contextTokens,adapters={},template='qwen3.5',post,observe=()=>{}}){
  const base=endpoint.replace(/\/v1\/?$/,'').replace(/\/$/,'')
  return {async complete(prompt,options,cancellation){
    prompt.validate()
    if(prompt.assistantPrefill!==null||options.grammar||options.thinking)throw new InferenceUnsupportedError('Trained local chat uses fixed non-thinking template without prefill/grammar')
    if(!['auto','none'].includes(options.toolChoice))throw new InferenceUnsupportedError('Unsupported tool choice')
    const adapter=options.modelAdapter??''
    if(adapter&&!Number.isSafeInteger(adapters[adapter]))throw new InferenceUnsupportedError('Missing llama-server adapter mapping: '+adapter)
    const tools=options.tools.length?options.tools:null
    const rendered=template==='qwen3.5'?qwen.renderQwen35Prompt(prompt.messages,tools):qwen.renderQwenPrompt(prompt.messages,tools)
    const tok=await post(base+'/tokenize',{content:rendered,add_special:false,parse_special:true},cancellation)
    if(!Array.isArray(tok.tokens))throw Error('Invalid tokenization')
    const n=tok.tokens.length
    observe({event:'backend-prefix',text:rendered,inputTokens:n})
    if(n>=contextTokens)throw Error('Context overflow: '+n+' >= '+contextTokens)
    const body={prompt:rendered,n_predict:Math.min(options.maxOutputTokens,contextTokens-n),temperature:options.temperature,
      top_p:options.topP??0.95,seed:options.seed??Math.floor(Math.random()*2147483647),cache_prompt:true,special:false,
      lora:Object.entries(adapters).map(([name,id])=>({id,scale:name===adapter?1:0}))}
    const wire=await post(base+'/completion',body,cancellation)
    if(typeof wire.content!=='string')throw Error('Invalid local inference response')
    const reply=template==='qwen3.5'?qwen.parseQwen35Reply(wire.content,tools):qwen.parseQwenReply(wire.content)
    if((!tools||options.toolChoice==='none')&&reply.toolCalls.length){reply.toolCalls=[];reply.content=template==='qwen3.5'?qwen.qwen35Answer(wire.content):wire.content}
    const suffix=new InferenceSuffix()
    suffix.text=reply.content
    suffix.finishReason=reply.toolCalls.length?'tool_calls':wire.stop_type==='limit'?'length':'stop'
    suffix.invocation.location='local'
    suffix.invocation.usage.inputTokens=wire.tokens_evaluated||n
    suffix.invocation.usage.outputTokens=wire.tokens_predicted||0
    suffix.invocation.usage.cachedTokens=wire.tokens_cached||0
    suffix.invocation.timings.sentAt=Date.now()
    suffix.invocation.timings.firstByteAt=suffix.invocation.timings.sentAt+(wire.timings?.prompt_ms||0)
    suffix.invocation.timings.firstContentAt=suffix.invocation.timings.firstByteAt+(wire.timings?.predicted_ms||0)
    suffix.invocation.timings.endAt=suffix.invocation.timings.firstContentAt
    suffix.toolCalls=reply.toolCalls.map((call,i)=>({id:'call_local_'+i,name:call.name,arguments:call.arguments}))
    return suffix
  }}
}
module.exports={trainedLocalInference}
