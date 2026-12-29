'use strict'
// HTTP execution only: no CodeRequest or production-template dependency.
const {loadVera, FakeInferenceServer, requirePlainChatCompletion} = require('./source-loader')
const {parseLocalWriterBase, hasLocalWriterModel} = require('./host-env')
const {InferenceSuffix} = loadVera('harness/model/Inference')
function localInferenceServer({base, model, timeoutMs = 120000}, fetchImpl = fetch) {
  const url = parseLocalWriterBase(base)
  if (!url) throw Error('Local writer requires an explicit loopback HTTP endpoint')
  if (!hasLocalWriterModel(model)) throw Error('Local writer requires an explicit model')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw Error('Invalid local writer timeout')
  url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions'
  const endpoint = url.href
  return new FakeInferenceServer(async (prefix, options, cancellation) => {
    requirePlainChatCompletion(prefix, options)
    if (options.tools.length > 0) throw Error('Local HTTP inference does not support tool offerings')
    const controller = new AbortController()
    const unsubscribe = cancellation?.onCancel(() => controller.abort()) || (() => {})
    try {
      const response = await fetchImpl(endpoint, {method: 'POST', redirect: 'error',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]),
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({model, stream: false, temperature: options.temperature, max_tokens: options.maxOutputTokens,
          truncate_prompt: false, chat_template_kwargs: {enable_thinking: options.thinking}, messages: prefix.messages})})
      if (!response.ok) throw Error('Local writer HTTP ' + response.status)
      const body = await response.json(), choice = body?.choices?.[0]
      if (body.model !== model || typeof choice?.message?.content !== 'string' || !['stop', 'length'].includes(choice.finish_reason)) {
        throw Error('Invalid local writer model/response/finish reason')
      }
      const suffix = new InferenceSuffix()
      suffix.text = choice.message.content; suffix.finishReason = choice.finish_reason
      suffix.reasoning = choice.message.reasoning_content || ''
      suffix.invocation.location = 'local'
      suffix.invocation.model = body.model
      suffix.invocation.usage.inputTokens = body.usage?.prompt_tokens ?? -1
      suffix.invocation.usage.outputTokens = body.usage?.completion_tokens ?? -1
      suffix.invocation.usage.cachedTokens = body.usage?.prompt_cache_hit_tokens ?? -1
      return suffix
    } finally { unsubscribe() }
  })
}
module.exports = {localInferenceServer}
