'use strict'

function writerIdentity(env, writer = env.VERA_WRITER) {
  switch (writer || 'deepseek') {
    case 'deepseek': return {provider: 'DeepSeek', model: 'deepseek-flash'}
    case 'cortex': return {provider: 'DevAgent', model: env.VERA_DEVAGENT_MODEL || 'cortex-light'}
    default: throw Error('VERA_WRITER must be deepseek or cortex')
  }
}

function cortexModelError(model) {
  return model && model !== 'cortex' && model !== 'cortex-light' ? 'VERA_DEVAGENT_MODEL must be cortex or cortex-light' : ''
}

function cortexEndpoint(env) {
  try {
    const base = new URL(env.DEVAGENT_BASE_URL)
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) return null
    const pathname = base.pathname.replace(/\/+$/, '')
    return pathname.endsWith('/v1') ? base.origin + pathname + '/chat/completions' : null
  } catch (_) { return null }
}

function writerConfiguration(env, writer) {
  const identity = writerIdentity(env, writer)
  if (identity.provider === 'DeepSeek') {
    return env.ARKESTR_API_KEY ? {identity} : {error: 'Missing DEEPSEEK_API_KEY or ARKESTR_API_KEY'}
  }
  const modelError = cortexModelError(identity.model)
  if (modelError) return {error: modelError}
  const token = env.DEVAGENT_API_KEY?.trim()
  if (!token) return {error: 'Missing DEVAGENT_API_KEY'}
  const endpoint = cortexEndpoint(env)
  if (!endpoint) return {error: 'DEVAGENT_BASE_URL must be an HTTPS API base ending in /v1'}
  return {identity, endpoint, token}
}

function writerConfigurationError(env, writer) {
  return writerConfiguration(env, writer).error || ''
}

async function askCortex(env, {system, user, messages = [{role: 'system', content: system}, {role: 'user', content: user}],
  maxTokens, json, think = false, signal, retryCodeOnLength = false, onAttempt}) {
  const {error: problem, identity, endpoint, token} = writerConfiguration(env, 'cortex')
  if (problem) throw Error(problem)
  const deadline = AbortSignal.timeout(120000)
  const body = JSON.stringify({model: identity.model, stream: false,
    // Chat Completions counts hidden reasoning against the same budget as visible output.
    max_completion_tokens: Math.min(49152, maxTokens + (think ? 8192 : 4096)), reasoning_effort: think ? 'medium' : 'low',
    messages: messages.map(message => message.role !== 'system' ? message : {...message, role: 'developer',
      content: json ? message.content + '\nReturn only a JSON object.' : message.content})})
  let response
  let reply
  onAttempt?.()
  try {
    response = await fetch(endpoint, {method: 'POST', redirect: 'error', body,
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline})
    if (!response.ok) {
      try { await response.body?.cancel() } catch (_) { /* Keep the HTTP status if cancellation fails. */ }
    } else if (!signal?.aborted) {
      reply = await response.json()
    }
  } catch (_) {
    throw Error('DevAgent transport or response failure')
  } finally {
    signal?.throwIfAborted()
  }
  if (!response.ok) throw Object.assign(Error(`DevAgent HTTP ${response.status}`), {status: response.status})
  const choice = reply?.choices?.[0]
  const finish = choice?.finish_reason
  const completion = {...identity, finish, usage: reply?.usage}
  if (finish === 'length' && retryCodeOnLength && !json) {
    // Let the code caller retry, but never hand it partial source, edits or a <cannot> tag.
    return {content: null, body, ...completion}
  }
  const content = choice?.message?.content
  if (finish === 'stop' && typeof content === 'string' && content.trim()) {
    return {content, body, ...completion}
  }
  const error = Error(finish === 'length' ? 'DevAgent reply exceeded the completion token limit' : 'DevAgent returned no complete text')
  if (reply != null) error.completion = completion
  throw error
}

module.exports = {askCortex, writerConfigurationError, writerIdentity, cortexModelError}
