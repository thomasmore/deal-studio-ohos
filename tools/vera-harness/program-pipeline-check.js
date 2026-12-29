'use strict'
// Offline execution and prompt parity; not an ArkTS/device or model-quality proof.
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const {promptCodeRequestPipelines} = loadVera('codewriter/routing/implementations/DefaultCodeRequestRouter')
const {FakeInferenceServer: HttpInferenceServer} = require('./source-loader')
const {InferencePrompt: InferencePromptClass, InferenceOptions, InferenceUnsupportedError} = loadVera('harness/model/Inference')
const {requirePlainChatCompletion} = require('./source-loader')
const {ProgramEditRequest, ProgramEditResponse} = loadVera('codewriter/routing/CodeRequestRouter')
const {ProgramRepairRequest, ProgramRepairResponse} = loadVera('codewriter/routing/CodeRequestRouter')
const {CodeRequestRouter, CodeRequestPipelines} = loadVera('codewriter/routing/CodeRequestRouter')
const {InferenceSuffix} = loadVera('harness/model/Inference')
const {OperationController} = loadVera('OperationCancellation')
const json = value => JSON.parse(JSON.stringify(value))
const defaultRouter = (server, owner) => new CodeRequestRouter(server, promptCodeRequestPipelines(), owner)
;(async () => {
  const owner = new OperationController(), calls = []
  const server = {complete: async (prefix, options, cancellation) => {
    calls.push({prefix, options, cancellation})
    const suffix = new InferenceSuffix(); suffix.text = 'candidate'; suffix.finishReason = 'stop'; suffix.invocation.usage.inputTokens = 71; suffix.invocation.usage.outputTokens = 3; return suffix
  }}
  const router = defaultRouter(server, owner)
  const edit = new ProgramEditRequest(2048)
  edit.language = 'language\nwidget/refinement notes'; edit.source = 'old program'; edit.change = 'Show a total.'
  const repair = new ProgramRepairRequest(2048)
  repair.language = edit.language; repair.source = 'failed candidate\nline two'
  repair.prompt = edit.change; repair.problem = '2:1 E1001 unexpected token'
  const cases = [[edit, ProgramEditResponse], [repair, ProgramRepairResponse]]
  for (const [request, Response] of cases) {
    request.sampling.grammar = 'root ::= "candidate"'
    request.sampling.temperature = .4; request.sampling.topP = .8; request.sampling.seed = 17
    const result = await router.handleCodeRequest(request), call = calls.at(-1)
    assert(result instanceof Response)
    assert.equal(result.text, 'candidate'); assert.equal(result.metadata.invocations[0].usage.inputTokens, 71)
    assert.equal(result.format, request === edit ? 'edits-or-program' : 'edits')
    assert.equal(result.metadata.outputContract, request === edit ? 'program-edits-or-program-v1' : 'program-edits-v1')
    assert.equal(call.cancellation, owner)
    assert.equal(call.options.maxOutputTokens, 2048); assert.equal(call.options.thinking, false)
    assert.equal(call.options.temperature, .4); assert.equal(call.options.grammar, request.sampling.grammar)
    assert.equal(call.options.topP, .8); assert.equal(call.options.seed, 17)
    assert.equal('kind' in call.prefix, false); assert.equal('text' in call.prefix, false)
    assert.equal(call.prefix.assistantPrefill, null)
  }
  assert.equal(calls.length, cases.length, 'one inference call per operation; no hidden retries')
  await assert.rejects(new CodeRequestRouter(server, new CodeRequestPipelines()).handleCodeRequest(edit), /Unsupported code request slot/)
  const failedServer = {complete: async () => { throw Error('selected server failed') }}
  await assert.rejects(defaultRouter(failedServer).handleCodeRequest(edit), /selected server failed/)
  const cancelled = new OperationController(); let attempted = 0
  const cancelling = {complete: async () => { attempted++; cancelled.cancel(); return new InferenceSuffix() }}
  await assert.rejects(defaultRouter(cancelling, cancelled).handleCodeRequest(edit), /cancelled/)
  assert.equal(attempted, 1)
  await assert.rejects(defaultRouter(server, cancelled).handleCodeRequest(edit), /cancelled/)
  // The HTTP executor gets the pipeline's logical inputs as they are; defaults stay unset for execution to choose.
  const httpCalls = []
  const http = defaultRouter(new HttpInferenceServer(async (prompt, options) => {
    httpCalls.push(json({prompt, options})); return new InferenceSuffix()
  }))
  for (const [request] of cases) { await http.handleCodeRequest(request) }
  assert.equal(httpCalls.length, cases.length)
  const defaultEdit = new ProgramEditRequest(2048)
  await http.handleCodeRequest(defaultEdit)
  assert.equal(httpCalls.at(-1).options.topP, null); assert.equal(httpCalls.at(-1).options.seed, null)
  const prefill = InferencePromptClass.withSystemUser('system', 'task', 'function answer('), options = new InferenceOptions(20, false)
  const unsupported = new HttpInferenceServer(async (prompt, options) => {
    requirePlainChatCompletion(prompt, options); throw Error('must not execute')
  })
  await assert.rejects(unsupported.complete(prefill, options), error => error instanceof InferenceUnsupportedError)
  const {createApplicationCodeRequestHandler} = loadVera('codewriter/CodeRequestHandlers')
  const failingControls = new HttpInferenceServer(async () => { throw new InferenceUnsupportedError('unsupported explicit control') })
  await assert.rejects(createApplicationCodeRequestHandler(failingControls)(defaultEdit), error => error instanceof InferenceUnsupportedError)
  console.log('PASS program edit/repair contracts, sampling/budgets, injected inference, HTTP execution, cancellation, no fallback and unsupported controls; no inference')
})().catch(error => { console.error(error); process.exitCode = 1 })
