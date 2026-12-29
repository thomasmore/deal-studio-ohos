'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const {InferenceSuffix} = loadVera('harness/model/Inference')
const {CodeRequestPipelines} = loadVera('codewriter/routing/CodeRequestRouter')
const {CodeRequestRouter} = loadVera('codewriter/routing/CodeRequestRouter')
const {createDefaultRouter} = loadVera('codewriter/routing/implementations/DefaultCodeRequestRouter')
const {createApplicationCodeRequestHandler} = loadVera('codewriter/CodeRequestHandlers')
const {FakeInferenceServer: HttpInferenceServer} = require('./source-loader')
const {OperationController} = loadVera('OperationCancellation')
const operations = {
  SectionInitial: 'section/initial', SectionEdit: 'section/edit', SectionRewrite: 'section/rewrite',
  FunctionBodies: 'function/bodies', FunctionBodiesRepair: 'function/repair',
  ProgramRepair: 'program/repair', Surface: 'program/surface', ProgramEdit: 'program/edit',
  ProgramRewrite: 'program/rewrite', WidgetInitial: 'widget/initial', WidgetRepair: 'widget/repair'
}
;(async () => {
  const suffix = new InferenceSuffix()
  suffix.text = '{"holes":{}}'; suffix.finishReason = 'stop'; suffix.reasoning = 'private reasoning'
  suffix.toolCalls = [{id: 't', name: 'lookup', arguments: '{}'}]
  suffix.invocation.usage.inputTokens = 17; suffix.invocation.usage.outputTokens = 3; suffix.invocation.usage.cachedTokens = 2
  suffix.invocation.timings.sentAt = 100; suffix.invocation.timings.firstByteAt = 104; suffix.invocation.timings.firstContentAt = 109; suffix.invocation.timings.endAt = 110
  const calls = []
  const server = {complete: async (prefix, options, cancellation) => { calls.push({prefix, options, cancellation}); return suffix }}
  const owner = new OperationController()
  const router = createDefaultRouter(server, owner)
  const failing = createApplicationCodeRequestHandler(new HttpInferenceServer(async () => { throw Error('offline') }))
  for (const [operation, directory] of Object.entries(operations)) {
    const contract = loadVera('codewriter/routing/CodeRequestRouter')
    const Request = contract[operation + 'Request'], Response = contract[operation + 'Response']
    const request = new Request(100)
    const response = await router.handleCodeRequest(request)
    assert.ok(response instanceof Response, operation + ' response identity')
    assert.equal('holeBodies' in response, operation.startsWith('FunctionBodies'))
    assert.equal(response.metadata.invocations[0].usage.inputTokens, 17)
    assert.equal(response.metadata.invocations[0].usage.outputTokens, 3)
    assert.equal('provider' in response.metadata, false, 'the router does not stamp or mutate results')
    assert.equal(calls.at(-1).cancellation, owner)
    assert.equal(calls.at(-1).options.maxOutputTokens, 100)
    assert.ok(await failing(request) instanceof Response, 'execution failure preserves ' + operation + ' result shape')
  }
  // Configured instances bind their own exact backend and independent slot snapshot.
  const {SectionInitialRequest, SectionInitialResponse} = loadVera('codewriter/routing/CodeRequestRouter')
  const pipelines = new CodeRequestPipelines()
  let selected = []
  pipelines.sectionInitial = {handle: async (request, inference) => { selected.push(inference); return new SectionInitialResponse() }}
  const other = {complete: async () => { throw Error('unused') }}
  const a = new CodeRequestRouter(server, pipelines), b = new CodeRequestRouter(other, pipelines)
  pipelines.sectionInitial = null
  await a.handleCodeRequest(new SectionInitialRequest(10)); await b.handleCodeRequest(new SectionInitialRequest(10))
  assert.deepEqual(selected, [server, other])
  console.log('PASS 11 concrete response identities, operation-only fields, explicit metadata, typed failure outputs and exact server/configuration binding; no inference')
})().catch(error => { console.error(error); process.exitCode = 1 })
