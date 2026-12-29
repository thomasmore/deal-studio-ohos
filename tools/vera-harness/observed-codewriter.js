'use strict'
// Independent records for route invocations and their zero/one/many inference calls.
const {AsyncLocalStorage} = require('node:async_hooks')
const {loadVera} = require('./source-loader')
const {CodeRequestRouter, codeScenario, codeRequestKind} = loadVera('codewriter/routing/CodeRequestRouter')
const {promptCodeRequestPipelines} = loadVera('codewriter/routing/implementations/DefaultCodeRequestRouter')
const {FunctionBodiesRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {FunctionBodiesRepairRequest} = loadVera('codewriter/routing/CodeRequestRouter')
/** Preserve the legacy OpenAI-style usage object that asks.jsonl consumers read. */
function usageFromInvocation(invocation) {
  if (invocation === undefined || invocation === null) return undefined
  const u = invocation.usage
  const out = {}
  if (u.inputTokens >= 0) out.prompt_tokens = u.inputTokens
  if (u.outputTokens >= 0) out.completion_tokens = u.outputTokens
  if (u.inputTokens >= 0 && u.outputTokens >= 0) out.total_tokens = u.inputTokens + u.outputTokens
  if (u.cachedTokens >= 0) out.prompt_cache_hit_tokens = u.cachedTokens
  if (u.reasoningTokens >= 0) out.completion_tokens_details = {reasoning_tokens: u.reasoningTokens}
  return Object.keys(out).length > 0 ? out : undefined
}
function observedCodewriter({id, server, log, temperature, pipelines = promptCodeRequestPipelines(), cancellation}) {
  const scope = new AsyncLocalStorage()
  // Snapshot/wrap each named slot without a second request-dispatch registry in the observer.
  const observedPipelines = Object.assign(new (loadVera('codewriter/routing/CodeRequestRouter').CodeRequestPipelines)(), pipelines)
  for (const slot of Object.keys(observedPipelines)) {
    const pipeline = observedPipelines[slot]
    if (!pipeline) continue
    const handle = pipeline.handle.bind(pipeline)
    observedPipelines[slot] = {handle: async (...args) => {
      const parent = scope.getStore()
      parent.pipelines.push(slot)
      return handle(...args)
    }}
  }
  const observedServer = {complete: async (prefix, options, owner) => {
    const parent = scope.getStore()
    if (!parent) throw Error('Inference outside a codewriter invocation')
    const seq = log.seq++
    // Undefined keeps the pipeline's default; null means the provider has no temperature control.
    const controls = temperature === undefined ? options : {...options, temperature: temperature ?? undefined}
    const entry = {kind: 'ask', task: parent.task, seq, codewriterInvocation: parent.seq,
      inferenceIndex: parent.inferenceCalls++, provider: id, temperature: controls.temperature,
      budget: controls.maxOutputTokens, think: controls.thinking, prefix, options: controls}
    // Preserve existing asks.jsonl consumers for ordinary system/user requests.
    if (prefix.assistantPrefill === null && prefix.messages.length === 2 &&
        prefix.messages[0].role === 'system' && prefix.messages[1].role === 'user') {
      entry.system = prefix.messages[0].content; entry.user = prefix.messages[1].content
    }
    const started = Date.now()
    try {
      const answer = await server.complete(prefix, controls, owner)
      const invocation = answer.invocation
      const inputTokens = invocation ? invocation.usage.inputTokens : answer.inputTokens
      const outputTokens = invocation ? invocation.usage.outputTokens : answer.outputTokens
      Object.assign(entry, {reply: answer.text, finish: answer.finishReason,
        model: invocation ? (invocation.model || answer.model) : answer.model,
        usage: invocation ? usageFromInvocation(invocation) : answer.usage, reasoning: answer.reasoning,
        inputTokens: inputTokens === undefined ? undefined : Math.max(0, inputTokens),
        outputTokens: outputTokens === undefined ? undefined : Math.max(0, outputTokens)})
      return answer
    } catch (error) {
      if (error.completion) Object.assign(entry, error.completion)
      entry.error = error.message
      throw error
    } finally { entry.ms = Date.now() - started; log.asks.push(entry) }
  }}
  const ask = new CodeRequestRouter(observedServer, observedPipelines, cancellation).handleCodeRequest
  return async request => {
    const entry = {kind: 'codewriter', seq: log.seq++, task: (request instanceof FunctionBodiesRequest || request instanceof FunctionBodiesRepairRequest) ? 'catalogue-hole' : (log.task || 'section'),
      provider: id, writerKind: codeScenario(request), writerScenario: codeScenario(request), writerAttempt: request.attempt,
      requestKind: codeRequestKind(request), request: loadVera('PreparedData').packPrepared(request),
      pipelines: [], inferenceCalls: 0}
    const started = Date.now()
    try {
      const answer = await scope.run(entry, () => ask(request))
      entry.result = loadVera('PreparedData').packPrepared(answer)
      entry.template = answer.metadata?.template; entry.outputContract = answer.metadata?.outputContract
      if (!(request instanceof FunctionBodiesRequest || request instanceof FunctionBodiesRepairRequest)) (log.code = log.code || []).push(answer.text)
      return answer
    } catch (error) { entry.error = error.message; throw error }
    finally { entry.ms = Date.now() - started; log.asks.push(entry) }
  }
}
module.exports = {observedCodewriter, usageFromInvocation}
