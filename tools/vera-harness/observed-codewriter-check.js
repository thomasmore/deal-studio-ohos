'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const {observedCodewriter} = require('./observed-codewriter')
const {CodeResponse} = loadVera('codewriter/routing/CodeRequestRouter');const {SectionInitialRequest, SectionInitialResponse} = loadVera('codewriter/routing/CodeRequestRouter')
const {SectionWriterRequest} = loadVera('codewriter/routing/CodeRequestRouter')
const {CodeRequestPipelines} = loadVera('codewriter/routing/CodeRequestRouter')
const {InferencePrompt: InferencePromptClass, InferenceOptions, InferenceSuffix} = loadVera('harness/model/Inference')
const {OperationController} = loadVera('OperationCancellation')
const {unpackPrepared} = loadVera('PreparedData')

;(async () => {
  const log = {seq: 0, asks: []}, seen = []
  const server = {complete: async (prefix, options) => {
    assert.equal('request' in options, false)
    seen.push({prefix, options})
    await new Promise(resolve => setImmediate(resolve))
    const suffix = new InferenceSuffix()
    suffix.text = prefix.messages[1].content + ' suffix'
    suffix.finishReason = 'stop'
    suffix.invocation.model = 'test-model'
    suffix.invocation.usage.inputTokens = 7
    suffix.invocation.usage.cachedTokens = 2
    suffix.invocation.usage.outputTokens = 3
    return suffix
  }}
  const pipelines = new CodeRequestPipelines()
  pipelines.sectionInitial = {handle: async (request, inference, owner) => {
    const a = await inference.complete(InferencePromptClass.withSystemUser('first', request.section.prompt), new InferenceOptions(50, false), owner)
    const b = await inference.complete(InferencePromptClass.withSystemUser('second', a.text), new InferenceOptions(100, false), owner)
    return Object.assign(new SectionInitialResponse(), {text: b.text, finishReason: b.finishReason})
  }}
  const ask = observedCodewriter({id: 'test', server, log, pipelines, temperature: .3})
  const request = prompt => Object.assign(new SectionInitialRequest(6000), {
    section: Object.assign(new SectionWriterRequest(), {prompt})
  })
  await Promise.all([ask(request('A')), ask(request('B'))])
  const invocations = log.asks.filter(e => e.kind === 'codewriter')
  const inference = log.asks.filter(e => e.kind === 'ask')
  assert.equal(invocations.length, 2)
  assert.equal(inference.length, 4)
  assert.equal(new Set(log.asks.map(e => e.seq)).size, 6)
  for (const invocation of invocations) {
    const children = inference.filter(e => e.codewriterInvocation === invocation.seq)
    assert.deepEqual(children.map(e => e.inferenceIndex), [0, 1])
    assert.equal(invocation.inferenceCalls, 2)
    const source = invocation.request.section.prompt
    assert.equal(children[0].user, source)
    assert.equal(children[1].user, source + ' suffix')
    assert.equal(unpackPrepared(invocation.result).text, source + ' suffix suffix')
    assert.equal(children[1].budget, 100)
    assert.equal(children[1].temperature, .3)
    assert.equal(children[0].model, 'test-model')
    assert.deepEqual(children[0].usage, {prompt_tokens: 7, completion_tokens: 3, total_tokens: 10, prompt_cache_hit_tokens: 2})
    assert.equal(children[0].inputTokens, 7)
    assert.equal(children[0].outputTokens, 3)
  }
  const failedLog = {seq: 0, asks: []}
  await assert.rejects(observedCodewriter({id: 'failed', log: failedLog,
    server: {complete: async () => { throw Error('offline') }}})(request('fail')), /offline/)
  assert.equal(failedLog.asks.filter(e => e.error === 'offline').length, 2)
  const cancel = new OperationController(); cancel.cancel()
  const canceledLog = {seq: 0, asks: []}
  await assert.rejects(observedCodewriter({id: 'canceled', log: canceledLog, server, cancellation: cancel})(request('cancel')), /cancelled/)
  assert.equal(canceledLog.asks.length, 1)
  assert.equal(canceledLog.asks[0].inferenceCalls, 0)
  console.log('PASS separate codewriter/inference accounting, two sequential calls, concurrent parent linkage, failure and cancellation; no inference')
})().catch(error => { console.error(error); process.exitCode = 1 })
