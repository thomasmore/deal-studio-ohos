'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const {loadVera} = require('./source-loader')
const {CodeRequest, CodeResponse} = loadVera('codewriter/routing/CodeRequestRouter')
const {InferenceOptions, InferenceSuffix, InferencePrompt: InferencePromptClass} = loadVera('harness/model/Inference')
const {CodeRequestPipelines} = loadVera('codewriter/routing/CodeRequestRouter')
const {CodeRequestRouter, codeScenario} = loadVera('codewriter/routing/CodeRequestRouter')
const {createApplicationCodeRequestHandler} = loadVera('codewriter/CodeRequestHandlers')
const {SectionInitialRequest, SectionInitialResponse} = loadVera('codewriter/routing/CodeRequestRouter')
const {FakeInferenceServer: HttpInferenceServer} = require('./source-loader')
const {OperationController} = loadVera('OperationCancellation')
;(async () => {
  // Load each pipeline first in a fresh process to catch initialization cycles.
  for (const [pipeline, operation] of [['section/initial', 'SectionInitial'], ['program/edit', 'ProgramEdit']]) {
    require('node:child_process').execFileSync(process.execPath, ['-e', `
      const {loadVera} = require('./tools/vera-harness/source-loader')
      loadVera('codewriter/pipelines/${pipeline}/Default')
      const router = loadVera('codewriter/routing/CodeRequestRouter')
      const assert = require('node:assert/strict')
      assert.ok(new router['${operation}Request'](100) instanceof router.CodeRequest)
      assert.ok(new router['${operation}Response']() instanceof router.CodeResponse)
    `], {cwd: path.resolve(__dirname, '../..')})
  }
  assert.deepEqual(Object.keys(new CodeResponse()).sort(), ['finishReason', 'metadata', 'text'])
  const options = new InferenceOptions(100,false)
  for (const removed of ['native', 'uiTool', 'searchTool', 'round', 'purpose', 'previousSource']) assert.equal(removed in options, false)
  assert.equal('toolRounds' in new InferenceSuffix(), false)

  const Request = SectionInitialRequest
  let inferred = 0
  const inference = {complete: async () => { inferred++; return {text: 'part'} }}
  const response = Object.freeze(Object.assign(new SectionInitialResponse(), {text: 'assembled'}))
  const owner = new OperationController()
  const pipelines = new CodeRequestPipelines()
  pipelines.sectionInitial = {handle: async (initial, server, cancellation) => {
      assert.equal(initial.section.prompt, 'task'); assert.strictEqual(cancellation, owner)
      await server.complete(InferencePromptClass.withSystemUser('stage one', initial.section.prompt), new InferenceOptions(10,false), cancellation)
      await server.complete(InferencePromptClass.withSystemUser('stage two', 'intermediate'), new InferenceOptions(20,false), cancellation)
      return response
    }}
  const handler = new CodeRequestRouter(inference, pipelines, owner).handleCodeRequest
  assert.strictEqual(await handler(Object.assign(new Request(100), {section: {prompt: 'task'}})), response)
  assert.equal(inferred, 2)
  const diagnosticRequest = Object.assign(new Request(100), {scenario: 'widget', section: {prompt: 'task'}})
  assert.equal(codeScenario(diagnosticRequest), 'widget')
  assert.strictEqual(await handler(diagnosticRequest), response, 'diagnostic classification cannot redirect dispatch')
  assert.equal(inferred, 4)
  // Slot receivers and method bindings are snapshotted for the operation.
  const stateful = {value: 'bound', async handle() { return Object.assign(new SectionInitialResponse(), {text: this.value}) }}
  const snapshotSlots = new CodeRequestPipelines(); snapshotSlots.sectionInitial = stateful
  const snapshot = new CodeRequestRouter(inference, snapshotSlots).handleCodeRequest
  snapshotSlots.sectionInitial = null
  stateful.handle = async () => { throw Error('changed method') }
  assert.equal((await snapshot(new Request(100))).text, 'bound')
  await assert.rejects(snapshot({}), /Expected code request instance/)
  class UnknownRequest extends CodeRequest {}
  await assert.rejects(snapshot(new UnknownRequest(100)), /Unsupported code request class/)

  const request = new SectionInitialRequest(100)
  const failing = new HttpInferenceServer(async () => { throw Error('offline') })
  await assert.rejects(failing.complete(InferencePromptClass.withSystemUser('s', 'u'), options), /offline/)
  assert.equal((await createApplicationCodeRequestHandler(failing)(request)).text, null)
  // Capability and malformed-input errors must not be hidden as unavailable inference.
  const invalid = Object.assign(new SectionInitialRequest(100), {section: null})
  await assert.rejects(createApplicationCodeRequestHandler(failing)(invalid), /Missing request field/)
  const cancel = new OperationController(); cancel.cancel()
  await assert.rejects(createApplicationCodeRequestHandler(failing, cancel)(request), /cancelled/)
  console.log('PASS codewriter module loading, dispatch, pipeline binding, sequential execution, cancellation and failure policy; no inference')
})().catch(error => { console.error(error); process.exitCode = 1 })
