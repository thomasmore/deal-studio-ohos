'use strict'
// Guard tests for the consolidated model layer: discovery, streaming transport, gateway routing, cancellation and the
// shared code-generation tool loop. Deterministic host checks; no network or device.
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const {settings} = loadVera('SettingsStore')
const {OperationController} = loadVera('OperationCancellation')
const {ModelGateway, ModelSettings} = loadVera('harness/model/ModelGateway')
const newGateway = () => new ModelGateway(new ModelSettings(settings))
const {InferencePrompt, InferenceOptions, InferenceSuffix, InferenceUnsupportedError, TokenUsage, CompletionTimings} = loadVera('harness/model/Inference')
const {ChatEndpoint} = loadVera('harness/model/cloud/ChatEndpoint')
const {ChatCompletionsTransport, ChatHttpError} = loadVera('harness/model/cloud/ChatCompletionsTransport')
const {askJevViaCloud} = loadVera('harness/model/decision/JevProxy')
const {createCodeWriter} = loadVera('codewriter/routing/CodeWriter')
const {ProgramRewriteRequest} = loadVera('codewriter/routing/CodeRequestRouter')
const {CodeGenHarness, GenerationRequest} = loadVera('harness/CodeGenHarness')
const {ToolLoopObserver} = loadVera('harness/ToolContract')
const {discoveryToolResult, SEARCH_MIN_SCORE, SEARCH_MIN_SCORE_AGAIN} = loadVera('harness/Discovery')
const capabilities = loadVera('VeraCapabilities')
const sdkEmbedding = loadVera('VeraSdkEmbeddingCache')
const intentEmbedding = loadVera('VeraIntentEmbeddingCache')
const registry = loadVera('VeraIntentRegistry')
const {resetToolLog, toolCalls} = loadVera('ToolLog')
const {resetServiceHealth, serviceNotes, SERVICE_SEARCH} = loadVera('ServiceHealth')

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return {promise, resolve, reject}
}
async function promptly(promise, label) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(label + ' did not settle promptly')), 500)
    })])
  } finally { clearTimeout(timer) }
}
async function until(predicate, label) {
  const deadline = Date.now() + 500
  while (!predicate()) {
    assert.ok(Date.now() < deadline, label + ' did not start promptly')
    await new Promise(resolve => setImmediate(resolve))
  }
}
function observe(promise) { return promise.then(value => ({value}), error => ({error})) }
async function cancelled(outcome, label) {
  const result = await promptly(outcome, label)
  assert.equal(result.error?.name, 'OperationCancelledError', label)
  assert.equal(result.error.message, 'Operation cancelled', label)
}
async function patched(changes, run) {
  const originals = changes.map(([object, key]) => Object.getOwnPropertyDescriptor(object, key))
  changes.forEach(([object, key, value]) => { object[key] = value })
  try { return await run() } finally {
    changes.forEach(([object, key], i) => {
      if (originals[i]) Object.defineProperty(object, key, originals[i])
      else delete object[key]
    })
  }
}
function configureCloud() {
  settings.model = 'deepseek-flash'; settings.baseUrl = 'https://api.deepseek.com'; settings.apiKey = 'sk-test'
  settings.loaded = true; settings.root = ''; settings.localModel = ''
  settings.getReasoningEffort = () => 'low'
  settings.isDeepSeek = () => true
  settings.cloudIsDeepSeek = () => true
  settings.hasApiKey = () => true
  settings.hasExaKey = () => false
}
function request(prompt) { return Object.assign(new GenerationRequest(), {userPrompt: prompt}) }
function sse(delta, finishReason = null, usage) {
  return 'data: ' + JSON.stringify({choices: [{delta, finish_reason: finishReason}], ...(usage ? {usage} : {})}) + '\n\n'
}
function fakeClient(handler) {
  const client = {destroyed: 0, detached: 0, listened: 0, data: null, handler}
  client.on = (event, callback) => { assert.equal(event, 'dataReceive'); client.listened++; client.data = callback }
  client.off = (event) => { assert.equal(event, 'dataReceive'); client.detached++ }
  client.destroy = () => { client.destroyed++ }
  client.requestInStream = async (url, options) => { client.url = url; client.options = options; return handler(client) }
  return client
}
function streamReply(client, pieces, finish = 'stop', usage = {prompt_tokens: 4, completion_tokens: 2, prompt_cache_hit_tokens: 1}) {
  if (client.destroyed > 0) return 200
  for (const piece of pieces) {
    const delta = typeof piece === 'string' ? {content: piece} : piece
    const bytes = Buffer.from(sse(delta, null, null))
    client.data(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))
  }
  const tail = Buffer.from(sse({}, finish, usage) + 'data: [DONE]\n\n')
  client.data(tail.buffer.slice(tail.byteOffset, tail.byteOffset + tail.length))
  return 200
}

async function discoveryChecks() {
  const calls = []
  let sdkAnswer = () => Promise.resolve([])
  let intentAnswer = () => Promise.resolve([])
  await patched([
    [capabilities, 'searchReady', async () => { calls.push('ready') }],
    [sdkEmbedding, 'findSdkFunctionByEmbedding', (...args) => { calls.push('sdk embedding'); return sdkAnswer(...args) }],
    [intentEmbedding, 'findIntentFunctionByEmbedding', (...args) => { calls.push('intent embedding'); return intentAnswer(...args) }]
  ], async () => {
    for (const name of ['find_sdk_function', 'find_intent_function', 'unknown']) {
      calls.length = 0; resetToolLog()
      const owner = new OperationController(); owner.cancel()
      await cancelled(observe(discoveryToolResult(name, 'need', 1, owner)), name + ' entry boundary')
      assert.deepEqual(calls, []); assert.deepEqual(toolCalls(), [])
    }
    for (const [name, rejects] of [['find_sdk_function', false], ['find_sdk_function', true], ['find_intent_function', false], ['find_intent_function', true]]) {
      calls.length = 0; resetToolLog()
      const pending = deferred(), entered = deferred(), owner = new OperationController()
      sdkAnswer = intentAnswer = () => { entered.resolve(); return pending.promise }
      const result = observe(discoveryToolResult(name, 'need', 1, owner))
      await promptly(entered.promise, name + ' reaches the embedding search')
      owner.cancel(); const before = toolCalls()
      if (rejects) pending.reject(Error('late embedding failure')); else pending.resolve([])
      await cancelled(result, name + ' after the embedding search')
      assert.deepEqual(toolCalls(), before)
      assert.deepEqual(calls, ['ready', name === 'find_sdk_function' ? 'sdk embedding' : 'intent embedding'])
    }
    sdkAnswer = () => Promise.resolve([]); intentAnswer = () => Promise.resolve([])
    for (const name of ['find_sdk_function', 'find_intent_function']) {
      const body = JSON.parse(await discoveryToolResult(name, 'need'))
      assert.deepEqual(body.results, []); assert.deepEqual(Object.keys(body), ['results'])
    }
  })
  for (const [reason, fail] of [
    ['the search model did not download, code 13', {ready: async () => { throw Error('the search model did not download, code 13') }}],
    ['the search model could not embed the query', {search: async () => { throw Error('the search model could not embed the query') }}]
  ]) {
    await patched([
      [capabilities, 'searchReady', fail.ready || (async () => {})],
      [sdkEmbedding, 'findSdkFunctionByEmbedding', fail.search || (async () => [])],
      [intentEmbedding, 'findIntentFunctionByEmbedding', fail.search || (async () => [])]
    ], async () => {
      for (const name of ['find_sdk_function', 'find_intent_function']) {
        resetToolLog(); resetServiceHealth()
        const body = JSON.parse(await discoveryToolResult(name, 'need', 2))
        assert.ok(body.error.includes(reason)); assert.equal(body.results, undefined)
        assert.equal(toolCalls()[0].ok, false)
        const [note] = serviceNotes(); assert.equal(note.service, SERVICE_SEARCH); assert.equal(note.failed, 1); assert.equal(note.lastError, reason)
      }
    })
  }
  const asked = []
  await patched([
    [capabilities, 'searchReady', async () => {}],
    [intentEmbedding, 'findIntentFunctionByEmbedding', async (_need, limit, minScore) => { asked.push(['intent', limit, minScore]); return [] }],
    [sdkEmbedding, 'findSdkFunctionByEmbedding', async (_need, limit, _only, minScore) => { asked.push(['sdk', limit, minScore]); return [] }]
  ], async () => {
    for (const local of [false, true]) {
      await discoveryToolResult('find_intent_function', 'need', 0, undefined, undefined, undefined, SEARCH_MIN_SCORE, local)
      await discoveryToolResult('find_sdk_function', 'need', 0, undefined, undefined, undefined, SEARCH_MIN_SCORE, local)
    }
  })
  assert.deepEqual(asked, [
    ['intent', 16, SEARCH_MIN_SCORE], ['sdk', 16, SEARCH_MIN_SCORE],
    ['intent', 8, SEARCH_MIN_SCORE], ['sdk', 8, SEARCH_MIN_SCORE]
  ])
}

async function dialectChecks() {
  configureCloud()
  const realCloudIsDeepSeek = Object.getPrototypeOf(settings).cloudIsDeepSeek
  for (const [baseUrl, model, expected] of [
    ['https://api.deepseek.com', 'deepseek-flash', 'deepseek'],
    ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'glm-5.2', 'dashscope'],
    ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'deepseek-v4.1-flash-1017', 'deepseek'],
    ['https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', 'qwen3.7-plus', 'alibaba'],
    ['https://bigmodel.cn/api/paas/v4', 'glm-5.2', 'glm'],
    ['https://api.openai.com/v1', 'gpt-4o', 'openai'],
    ['https://example.invalid/v1', 'some-model', 'openai']
  ]) {
    await patched([[settings, 'baseUrl', baseUrl], [settings, 'model', model], [settings, 'localModel', ''],
      [settings, 'cloudIsDeepSeek', () => realCloudIsDeepSeek.call(settings)]], async () => {
      assert.equal(settings.cloudDialect(), expected, baseUrl + ' / ' + model)
      assert.equal(new ModelSettings(settings).cloud.dialect, expected, baseUrl + ' / ' + model)
    })
  }
}

async function transportChecks() {
  configureCloud()
  let client = null
  await patched([[globalThis, '__veraHttp', () => {
    client = fakeClient(c => streamReply(c, [{reasoning_content: 'why'}, 'Hi', ' there',
      {tool_calls: [{index: 0, id: 'call-1', function: {name: 'find_sdk_function', arguments: '{"need":'}}]},
      {tool_calls: [{index: 0, function: {arguments: '"battery"}'}}]}]))
    return client
  }]], async () => {
    const endpoint = new ChatEndpoint('https://api.deepseek.com/', 'sk-test', 'deepseek-flash', 'DeepSeek', 'deepseek', 'low')
    const transport = new ChatCompletionsTransport(endpoint)
    const pieces = []
    const options = new InferenceOptions(100, true)
    options.temperature = 0.3
    options.tools = [{type: 'function', function: {name: 'find_sdk_function'}}]
    options.toolChoice = 'none'
    options.topLogprobs = 5
    options.observer = {onText: p => pieces.push(p), onReasoning: () => {}, onActivity: () => {}}
    const suffix = await transport.complete(InferencePrompt.withSystemUser('SYS', 'USER'), options)
    const sent = JSON.parse(client.options.extraData)
    assert.equal(client.url, 'https://api.deepseek.com/chat/completions')
    assert.equal(sent.stream, true); assert.equal(sent.stream_options.include_usage, true)
    assert.equal(sent.model, 'deepseek-flash'); assert.equal(sent.temperature, 0.3); assert.equal(sent.max_tokens, 100)
    assert.equal(sent.thinking.type, 'enabled'); assert.equal(sent.reasoning_effort, 'low')
    assert.equal(sent.tool_choice, 'none'); assert.equal(sent.logprobs, true); assert.equal(sent.top_logprobs, 5)
    assert.deepEqual(pieces, ['Hi', ' there'])
    assert.equal(suffix.text, 'Hi there'); assert.equal(suffix.reasoning, 'why'); assert.equal(suffix.finishReason, 'stop')
    assert.equal(suffix.toolCalls.length, 1); assert.equal(suffix.toolCalls[0].id, 'call-1')
    assert.equal(suffix.toolCalls[0].name, 'find_sdk_function'); assert.equal(suffix.toolCalls[0].arguments, '{"need":"battery"}')
    assert.equal(suffix.invocation.usage.inputTokens, 4); assert.equal(suffix.invocation.usage.outputTokens, 2); assert.equal(suffix.invocation.usage.cachedTokens, 1)
    assert.ok(suffix.invocation.timings.firstReasoningAt > 0); assert.ok(suffix.invocation.timings.lastReasoningAt >= suffix.invocation.timings.firstReasoningAt)
    assert.ok(suffix.invocation.timings.firstReasoningAt <= suffix.invocation.timings.firstContentAt)
    assert.equal(client.destroyed, 1); assert.equal(client.detached, 1)
  })
  // Dialects decide which thinking fields leave the transport: OpenAI never gets enable_thinking;
  // DashScope, Alibaba and GLM get their switch; DeepSeek keeps its thinking block above.
  for (const [dialect, thinking, expected] of [
    ['openai', false, {}],
    ['openai', true, {reasoning_effort: 'low'}],
    ['dashscope', false, {enable_thinking: false}],
    ['dashscope', true, {enable_thinking: true, reasoning_effort: 'low'}],
    ['alibaba', false, {enable_thinking: false}],
    ['alibaba', true, {enable_thinking: true, reasoning_effort: 'low'}],
    ['glm', false, {enable_thinking: false}],
    ['glm', true, {enable_thinking: true, reasoning_effort: 'low'}],
    ['none', true, {}]
  ]) {
    let sent = {}
    await patched([[globalThis, '__veraHttp', () => {
      const client = fakeClient(c => streamReply(c, ['ok']))
      const request = client.requestInStream
      client.requestInStream = async (url, options) => {
        sent = JSON.parse(options.extraData)
        return request(url, options)
      }
      return client
    }]], async () => {
      const transport = new ChatCompletionsTransport(new ChatEndpoint('https://x.invalid', 'k', 'm', 'Cloud', dialect, 'low'))
      await transport.complete(InferencePrompt.withSystemUser('s', 'u'), new InferenceOptions(5, thinking))
    })
    assert.deepEqual(Object.fromEntries(['thinking', 'enable_thinking', 'reasoning_effort'].filter(k => k in sent).map(k => [k, sent[k]])), expected, dialect + ' thinking=' + thinking)
  }
  // TokenUsage merges across requests; timings are copied as a single-call snapshot.
  {
    const usage = new TokenUsage()
    const one = new TokenUsage(); one.inputTokens = 4; one.cachedTokens = 1; one.outputTokens = 2
    const two = new TokenUsage(); two.inputTokens = 6; two.cachedTokens = 2; two.outputTokens = 3
    usage.merge(one); usage.merge(two)
    assert.deepEqual([usage.inputTokens, usage.cachedTokens, usage.outputTokens], [10, 3, 5])
    const unknown = new TokenUsage(); const known = new TokenUsage(); known.inputTokens = 5
    unknown.inputTokens = 3; unknown.merge(known)
    assert.equal(unknown.inputTokens, 8)
    const timings = new CompletionTimings(); timings.sentAt = 100; timings.firstByteAt = 110; timings.endAt = 150; timings.bodyChars = 10
    const snapshot = new CompletionTimings(); snapshot.copyFrom(timings)
    timings.endAt = 5000
    assert.equal(snapshot.endAt, 150); assert.equal(snapshot.totalMs(), 50); assert.equal(snapshot.bodyChars, 10)
  }
  // HTTP errors retain their status and display message without classifying provider parameters.
  for (const [status, payload, expected] of [
    [400, {message: 'Unsupported parameter', param: 'top_logprobs'}, 'Request rejected (400) -- Unsupported parameter'],
    [500, {message: 'logprobs processing failed', param: 'logprobs'}, 'Provider server error (500) -- logprobs processing failed']
  ]) {
    await patched([[globalThis, '__veraHttp', () => fakeClient(c => {
      const body = Buffer.from(JSON.stringify({error: payload}))
      c.data(body.buffer.slice(body.byteOffset, body.byteOffset + body.length))
      return status
    })]], async () => {
      const transport = new ChatCompletionsTransport(new ChatEndpoint('https://x.invalid', 'k', 'm', 'Cloud', 'openai', ''))
      const error = await transport.complete(InferencePrompt.withSystemUser('s', 'u'), new InferenceOptions(5, false)).then(() => null, e => e)
      assert.ok(error instanceof ChatHttpError)
      assert.equal(error.status, status)
      assert.equal(error.message, expected)
    })
  }
  // Cancellation destroys the transport and rejects promptly; late transport settlement is ignored.
  {
    const pending = deferred(), owner = new OperationController()
    let created = null
    await patched([[globalThis, '__veraHttp', () => {
      created = fakeClient(c => pending.promise)
      return created
    }]], async () => {
      const transport = new ChatCompletionsTransport(new ChatEndpoint('https://x.invalid', 'k', 'm', 'Cloud', 'openai', ''))
      const result = observe(transport.complete(InferencePrompt.withSystemUser('s', 'u'), new InferenceOptions(5, false), owner))
      await until(() => created !== null, 'transport start')
      owner.cancel()
      await cancelled(result, 'transport cancellation')
      assert.equal(created.destroyed, 1); assert.equal(created.detached, 1)
      pending.resolve(200)
      await new Promise(r => setImmediate(r))
      assert.equal(created.destroyed, 1)
    })
  }
  // Cancelling inside a streamed callback stops the rest of the same chunk.
  {
    const owner = new OperationController(); const pieces = []
    await patched([[globalThis, '__veraHttp', () => fakeClient(c => streamReply(c, ['first', 'second', 'third']))]], async () => {
      const transport = new ChatCompletionsTransport(new ChatEndpoint('https://x.invalid', 'k', 'm', 'Cloud', 'openai', ''))
      const options = new InferenceOptions(5, false)
      options.observer = {onText: p => { pieces.push(p); owner.cancel() }, onReasoning: () => {}, onActivity: () => {}}
      await cancelled(observe(transport.complete(InferencePrompt.withSystemUser('s', 'u'), options, owner)), 'callback cancellation')
      assert.deepEqual(pieces, ['first'])
    })
  }
  // 429 retries are bounded by options.retryLimit.
  {
    const timers = []
    await patched([
      [globalThis, '__veraHttp', () => fakeClient(c => 429)],
      [globalThis, 'setTimeout', (callback, ms) => { const item = {callback, ms, cleared: false}; timers.push(item); return item }],
      [globalThis, 'clearTimeout', item => { item.cleared = true }]
    ], async () => {
      const transport = new ChatCompletionsTransport(new ChatEndpoint('https://x.invalid', 'k', 'm', 'Cloud', 'openai', ''))
      const options = new InferenceOptions(5, false); options.retryLimit = 2
      const result = observe(transport.complete(InferencePrompt.withSystemUser('s', 'u'), options))
      await until(() => timers.length === 1, 'first retry timer')
      assert.equal(timers[0].ms, 500); timers[0].callback()
      await until(() => timers.length === 2, 'second retry timer')
      assert.equal(timers[1].ms, 1000); timers[1].callback()
      const resultValue = await result
      assert.equal(resultValue.error.status, 429)
      assert.equal(timers.length, 2)
    })
  }
  // Unsupported controls are refused before creating a client.
  {
    await patched([[globalThis, '__veraHttp', () => assert.fail('unsupported control opened a client')]], async () => {
      const transport = new ChatCompletionsTransport(new ChatEndpoint('https://x.invalid', 'k', 'm', 'Cloud', 'openai', ''))
      const options = new InferenceOptions(5, false); options.grammar = 'root ::= "x"'
      await assert.rejects(transport.complete(InferencePrompt.withSystemUser('s', 'u'), options), error => error instanceof InferenceUnsupportedError)
    })
  }
}

async function gatewayChecks() {
  configureCloud()
  let cloudCalls = 0
  const gateway = newGateway()
  const owner = new OperationController()
  const options = new InferenceOptions(10, false); options.label = 'Plan of needs'
  await patched([[globalThis, '__veraHttp', () => fakeClient(c => {
    cloudCalls++
    return streamReply(c, ['ok'], 'stop', {prompt_tokens: 7, completion_tokens: 2})
  })]], async () => {
    const cloudResult = await gateway.completeCloud(InferencePrompt.withSystemUser('s', 'u'), options, owner)
    assert.equal(cloudResult.error, undefined); assert.equal(cloudResult.suffix.text, 'ok')
    assert.equal(cloudCalls, 1)
    assert.equal(cloudResult.suffix.invocation.purpose, 'Plan of needs')
    assert.equal(cloudResult.suffix.invocation.location, 'cloud')
    assert.equal(cloudResult.suffix.invocation.usage.inputTokens, 7); assert.equal(cloudResult.suffix.invocation.usage.outputTokens, 2)
    await patched([[settings, 'localModel', '1']], async () => {
      assert.equal(gateway.usesLocal(), false, 'the existing gateway keeps its routing')
      const localGateway = newGateway()
      const preferred = await localGateway.complete(InferencePrompt.withSystemUser('s', 'u'), options, owner)
      assert.match(preferred.error, /No on-device model/)
      assert.equal(preferred.suffix.invocation.location, 'local')
      assert.equal(cloudCalls, 1, 'preferred local request does not open HTTP')
      const forced = await localGateway.completeCloud(InferencePrompt.withSystemUser('s', 'u'), options, owner)
      assert.equal(forced.error, undefined); assert.equal(forced.suffix.invocation.location, 'cloud'); assert.equal(cloudCalls, 2)
    })
  })
  // Failure is returned in the result, labelled, and cancellation is thrown before any server call.
  const unsupported = new InferenceOptions(5, false); unsupported.grammar = 'root ::= "x"'
  await patched([[globalThis, '__veraHttp', () => assert.fail('unsupported control opened a client')]], async () => {
    await assert.rejects(() => gateway.completeCloud(InferencePrompt.withSystemUser('s', 'u'), unsupported, owner),
      error => error instanceof InferenceUnsupportedError && /constrained decoding/.test(error.message))
    const cancelledOwner = new OperationController(); cancelledOwner.cancel()
    await cancelled(observe(gateway.completeCloud(InferencePrompt.withSystemUser('s', 'u'), new InferenceOptions(5, false), cancelledOwner)), 'gateway pre-cancel')
  })
  // HTTP failures are failed invocations with partial metrics; a pre-flight rejection is not model spend.
  await patched([[globalThis, '__veraHttp', () => fakeClient(() => 500)]], async () => {
    const failed = await gateway.completeCloud(InferencePrompt.withSystemUser('s', 'u'), options, owner)
    assert.ok(failed.error); assert.equal(failed.suffix.invocation.outcome, 'failed')
    assert.equal(failed.suffix.invocation.httpStatus, 500)
    assert.equal(failed.suffix.invocation.location, 'cloud'); assert.equal(failed.suffix.invocation.model, 'deepseek-flash')
    assert.equal(failed.suffix.invocation.purpose, 'Plan of needs'); assert.ok(failed.suffix.invocation.timings.endAt > 0)
  })
  await patched([[settings, 'getApiKey', () => ''], [settings, 'hasApiKey', () => false]], async () => {
    assert.equal(gateway.cloudAvailable(), true, 'the existing gateway retains its cloud credentials')
    const rejected = await newGateway().completeCloud(InferencePrompt.withSystemUser('s', 'u'), options, owner)
    assert.match(rejected.error, /No cloud API key/); assert.equal(rejected.suffix.invocation.outcome, 'rejected')
  })
}

async function routingSnapshotChecks() {
  configureCloud()
  const generation = new CodeGenHarness(newGateway(), true)
  const clients = []
  await patched([
    [settings, 'localModel', ''], [settings, 'model', 'deepseek-flash'],
    [settings, 'baseUrl', 'https://api.deepseek.com'], [settings, 'apiKey', 'sk-test'],
    [capabilities, 'searchReady', async () => {}],
    [sdkEmbedding, 'findSdkFunctionByEmbedding', async () => {
      settings.localModel = '1'
      settings.model = 'next-model'
      settings.baseUrl = 'https://next.invalid'
      settings.apiKey = 'next-key'
      return []
    }],
    [globalThis, '__veraHttp', () => {
      const client = fakeClient(c => clients.length === 1
        ? streamReply(c, [{tool_calls: [{index: 0, id: 'tool', function: {name: 'find_sdk_function', arguments: '{"need":"battery"}'}}]}], 'tool_calls')
        : streamReply(c, ['done']))
      clients.push(client)
      return client
    }]
  ], async () => {
    assert.equal((await generation.run(request('write a program'), () => {})).finalAnswer, 'done')
    assert.equal(clients.length, 2)
    for (const client of clients) {
      const body = JSON.parse(client.options.extraData)
      assert.equal(client.url, 'https://api.deepseek.com/chat/completions')
      assert.equal(client.options.header.Authorization, 'Bearer sk-test')
      assert.equal(body.model, 'deepseek-flash')
      assert.equal(body.thinking.type, 'enabled')
    }
    const result = await newGateway().completeCloud(InferencePrompt.withSystemUser('s', 'u'), new InferenceOptions(10, false))
    assert.equal(result.error, undefined)
    const next = clients.at(-1)
    assert.equal(next.url, 'https://next.invalid/chat/completions')
    assert.equal(next.options.header.Authorization, 'Bearer next-key')
    assert.equal(JSON.parse(next.options.extraData).model, 'next-model')
  })
  await patched([[settings, 'localModel', '1']], async () => {
    const localGateway = newGateway()
    const write = createCodeWriter(localGateway, undefined)
    settings.localModel = ''
    await patched([[globalThis, '__veraHttp', () => assert.fail('pinned local writer must not use HTTP')]], async () => {
      const reply = await write(new ProgramRewriteRequest(10, true))
      assert.equal(reply.metadata.invocations[0].location, 'local')
      assert.match(reply.metadata.invocations[0].error, /No on-device model/)
    })
  })
}

async function jevProxyChecks() {
  configureCloud()
  const request = Object.fromEntries(Array.from({length: 5}, (_, i) => [`q${i}`, {
    type: 'choice', instructions: 'Pick', criteria: {yes: 'yes', no: 'no'}
  }]))
  const clients = [], first = deferred()
  const oneQuestion = JSON.stringify({questions: {q0: request.q0}})
  const base = 'https://original.invalid'
  let rejectAll = false
  await patched([
    [settings, 'model', 'original-model'], [settings, 'baseUrl', base], [settings, 'apiKey', 'original-key'],
    [globalThis, '__veraHttp', () => {
      const client = fakeClient(async c => {
        if (clients.length <= 4) await first.promise
        return rejectAll || JSON.parse(c.options.extraData).logprobs ? 400 : streamReply(c, ['A'])
      })
      clients.push(client)
      return client
    }]
  ], async () => {
    const gateway = newGateway()
    const reply = observe(askJevViaCloud(JSON.stringify({questions: request}), undefined, undefined, gateway))
    try {
      await until(() => clients.length === 4, 'first selector batch')
      settings.model = 'new-model'; settings.baseUrl = 'https://new.invalid'; settings.apiKey = 'new-key'
    } finally { first.resolve() }
    const outcome = await promptly(reply, 'Jev logprobs fallback')
    assert.equal(outcome.error, undefined)
    assert.equal(Object.keys(JSON.parse(outcome.value).answers).length, 5)
    const offered = clients.map(({url, options}) => {
      const body = JSON.parse(options.extraData)
      assert.equal(url, base + '/chat/completions')
      assert.equal(options.header.Authorization, 'Bearer original-key')
      assert.equal(body.model, 'original-model')
      assert.equal(Object.hasOwn(body, 'top_logprobs'), Object.hasOwn(body, 'logprobs'))
      return Object.hasOwn(body, 'logprobs')
    })
    assert.deepEqual(offered, [true, true, true, true, false, false, false, false, false])

    rejectAll = true
    const failed = await askJevViaCloud(oneQuestion, undefined, undefined, gateway)
    assert.deepEqual(JSON.parse(failed).answers, {})
    assert.equal(clients.length, offered.length + 1, 'a 400 after a cached fallback must not retry')
    const body = JSON.parse(clients.at(-1).options.extraData)
    assert.ok(!Object.hasOwn(body, 'logprobs') && !Object.hasOwn(body, 'top_logprobs'))
  })
  const probes = [], warnings = []
  await patched([
    [settings, 'baseUrl', 'https://parameter-error.invalid'],
    [console, 'warn', message => warnings.push(message)],
    [globalThis, '__veraHttp', () => fakeClient(c => {
      probes.push(JSON.parse(c.options.extraData).logprobs === true)
      if (probes.length <= 2) {
        const bytes = Buffer.from(probes.length === 1 ? 'Invalid temperature' : 'Fallback also failed')
        c.data(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))
        return 400
      }
      return streamReply(c, [{content: 'A', logprobs: {top_logprobs: {A: Math.log(0.75), B: Math.log(0.25)}}}])
    })]
  ], async () => {
    const failed = await askJevViaCloud(oneQuestion, undefined, undefined, newGateway())
    assert.deepEqual(probes, [true, false], 'a 400 gets exactly one retry without logprobs')
    assert.deepEqual(JSON.parse(failed).answers, {})
    assert.ok(warnings.some(message => message.includes('VERA-JEVPROXY cloud 400') && message.includes('Invalid temperature')))
    const next = await askJevViaCloud(oneQuestion, undefined, undefined, newGateway())
    assert.deepEqual(probes, [true, false, true], 'a failed fallback must not stop the next request from probing')
    const answer = JSON.parse(next).answers.q0
    assert.equal(answer.choice, 'yes')
    assert.ok(Math.abs(answer.confidence - 0.75) < 1e-9)
  })
}

async function codeGenerationChecks() {
  configureCloud()
  // A tool round and then the final program: both requests stream, the tool result is replayed, and the final answer is extracted.
  await patched([
    [capabilities, 'searchReady', async () => {}],
    [sdkEmbedding, 'findSdkFunctionByEmbedding', async () => []],
    [intentEmbedding, 'findIntentFunctionByEmbedding', async () => []],
    [globalThis, '__veraHttp', () => fakeClient(c => {
      const decoded = JSON.parse(c.options.extraData)
      const followed = decoded.messages.some(m => m.role === 'tool')
      if (!followed) return streamReply(c, [{tool_calls: [{index: 0, id: 'call-1', function: {name: 'find_sdk_function', arguments: '{"need":"battery"}'}}]}], 'tool_calls')
      return streamReply(c, ['```vera\nprogram\n```'])
    })]
  ], async () => {
    const gateway = newGateway()
    const generation = new CodeGenHarness(gateway, false)
    const tokens = []
    const result = await generation.run(request('write a program'), t => tokens.push(t))
    assert.equal(result.finalAnswer, 'program'); assert.equal(result.toolRounds, 1); assert.equal(tokens.join(''), '```vera\nprogram\n```')
  })
  // Four tool rounds force a tools-off final answer with the lookup note.
  const toolState = { count: 0 }
  await patched([
    [capabilities, 'searchReady', async () => {}],
    [sdkEmbedding, 'findSdkFunctionByEmbedding', async () => []],
    [intentEmbedding, 'findIntentFunctionByEmbedding', async () => []],
    [globalThis, '__veraHttp', () => fakeClient(c => {
      toolState.count++
      if (toolState.count <= 4) return streamReply(c, [{tool_calls: [{index: 0, id: 'call-' + toolState.count, function: {name: 'find_sdk_function', arguments: '{"need":"x"}'}}]}], 'tool_calls')
      return streamReply(c, ['done'])
    })]
  ], async () => {
    const gateway = newGateway()
    const generation = new CodeGenHarness(gateway, false)
    const result = await generation.run(request('x'), () => {})
    assert.equal(result.toolRounds, 4); assert.equal(result.finalAnswer, 'done'); assert.equal(result.finishReason, 'stop')
  })
  // A plain generation request goes through the gateway and maps usage into the conversation result.
  {
    const gateway = newGateway()
    const generation = new CodeGenHarness(gateway, false)
    let body = null
    await patched([[globalThis, '__veraHttp', () => fakeClient(c => {
      body = JSON.parse(c.options.extraData)
      return streamReply(c, ['from gateway'], 'stop', {prompt_tokens: 3, completion_tokens: 1})
    })]], async () => {
      const result = await generation.run(request('typed generation'), () => {})
      assert.equal(result.finalAnswer, 'from gateway'); assert.equal(result.usage.inputTokens, 3); assert.equal(result.usage.outputTokens, 1)
      assert.equal(body.messages.at(-1).content, 'typed generation')
    })
  }
  // A failed later round is reported with partial metrics; earlier completed rounds stay reported.
  {
    const gateway = newGateway()
    const generation = new CodeGenHarness(gateway, false)
    let calls = 0
    await patched([
      [capabilities, 'searchReady', async () => {}],
      [sdkEmbedding, 'findSdkFunctionByEmbedding', async () => []],
      [intentEmbedding, 'findIntentFunctionByEmbedding', async () => []],
      [globalThis, '__veraHttp', () => fakeClient(c => {
        calls++
        if (calls === 1) return streamReply(c, [{tool_calls: [{index: 0, id: 'call-1', function: {name: 'find_sdk_function', arguments: '{"need":"x"}'}}]}], 'tool_calls')
        return 500
      })]
    ], async () => {
      const seen = []
      const observer = new ToolLoopObserver()
      observer.onProgress = () => {}
      observer.onInvocation = invocation => seen.push(invocation)
      const error = await generation.run(request('x'), () => {}, observer, undefined).then(() => null, e => e)
      assert.ok(error); assert.equal(error.name, 'InferenceExecutionError')
      assert.equal(seen.length, 2); assert.equal(seen[0].isOk(), true); assert.equal(seen[1].outcome, 'failed')
      assert.equal(seen[1].httpStatus, 500)
    })
  }
  // Cancellation after a completed round keeps that invocation, without counting the cancelled request as failed.
  {
    const gateway = newGateway()
    const generation = new CodeGenHarness(gateway, false)
    const owner = new OperationController(), pending = deferred()
    let calls = 0
    await patched([
      [capabilities, 'searchReady', async () => {}],
      [sdkEmbedding, 'findSdkFunctionByEmbedding', async () => []],
      [intentEmbedding, 'findIntentFunctionByEmbedding', async () => []],
      [globalThis, '__veraHttp', () => fakeClient(c => {
        calls++
        if (calls === 1) return streamReply(c, [{tool_calls: [{index: 0, id: 'call-1', function: {name: 'find_sdk_function', arguments: '{"need":"x"}'}}]}], 'tool_calls')
        return pending.promise
      })]
    ], async () => {
      const seen = []
      const observer = new ToolLoopObserver()
      observer.onProgress = () => {}
      observer.onInvocation = invocation => seen.push(invocation)
      const result = observe(generation.run(request('x'), () => {}, observer, owner))
      await until(() => calls === 2, 'second model round starts')
      owner.cancel()
      const outcome = await promptly(result, 'cancel during second round')
      assert.equal(outcome.error?.name, 'OperationCancelledError')
      assert.equal(seen.length, 1); assert.equal(seen[0].isOk(), true)
    })
  }
  // An observer failure does not abort the loop or lose its result.
  {
    const gateway = newGateway()
    const generation = new CodeGenHarness(gateway, false)
    let reported = 0
    await patched([[globalThis, '__veraHttp', () => fakeClient(c => streamReply(c, ['still works']))]], async () => {
      const observer = new ToolLoopObserver()
      observer.onProgress = () => {
        reported++
        throw Error('observer failed')
      }
      const result = await generation.run(request('observer failure'), () => {}, observer)
      assert.equal(result.finalAnswer, 'still works')
      assert.ok(reported > 0)
    })
  }
}

async function main() {
  await discoveryChecks()
  await dialectChecks()
  await transportChecks()
  await gatewayChecks()
  await routingSnapshotChecks()
  await jevProxyChecks()
  await codeGenerationChecks()
  console.log('deepseek-guard-check: discovery, transport, gateway, routing, Jev and generation guards ok')
  console.log('deepseek-guard-check: ok (7 suites)')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
