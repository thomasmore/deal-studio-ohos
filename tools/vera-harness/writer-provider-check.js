'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const {CodeRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {SectionInitialRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {SectionEditRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {SectionRewriteRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {FunctionBodiesRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {ProgramRepairRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {SurfaceRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {ProgramEditRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {WidgetInitialRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {ProgramRewriteRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {codeScenario} = loadVera('codewriter/routing/CodeRequestRouter')
const {SectionWriterRequest} = loadVera('codewriter/routing/CodeRequestRouter')
const {HoleRequest, HoleTask} = loadVera('codewriter/routing/CodeRequestRouter')
const {createCodeRequestHandler} = loadVera('codewriter/CodeRequestHandlers')
const {FakeInferenceServer: HttpInferenceServer} = require('./source-loader')
const {InferenceOptions, InferencePrompt: InferencePromptClass} = loadVera('harness/model/Inference')
const {OperationController} = loadVera('OperationCancellation')
const {AgentHost} = loadVera('agent/AgentHost')
const {localInferenceServer} = require('./writer-transport')

;(async () => {
  const calls = []
  const server = new HttpInferenceServer(async (prefix, options) => {
    calls.push({prefix, options}); return {text: 'candidate', finishReason: 'length'}
  })
  const writeCode = createCodeRequestHandler(server)
  for (const Request of [ProgramRepairRequest, SurfaceRequest, ProgramEditRequest, WidgetInitialRequest, ProgramRewriteRequest]) {
    for (const world of [false, true]) {
      const request = new Request(12000, true)
      const values = {language: 'language', prompt: 'request', source: 'source', change: 'change', guide: 'guide', worldGuide: '3D guide', world}
      for (const key of Object.keys(request)) if (key in values) request[key] = values[key]
      const result = await writeCode(request)
      assert.equal(result.finishReason, 'length')
      assert.equal(calls.at(-1).options.maxOutputTokens, 12000)
    }
  }
  const task = new SectionWriterRequest()
  task.language = 'language'; task.prompt = 'request'; task.program = 'program'
  for (const Request of [SectionInitialRequest, SectionEditRequest, SectionRewriteRequest]) {
    const request = Object.assign(new Request(16000, true), {section: task})
    if (!(request instanceof SectionInitialRequest)) Object.assign(request, {previous: 'old section', problem: 'diagnostic'})
    const result = await writeCode(request)
    assert.equal(result.finishReason, 'length')
    assert.equal(calls.at(-1).options.maxOutputTokens, 16000)
  }
  const holeServer = new HttpInferenceServer(async () => ({
    text: '{"holes":{"testHole":"return true;","unrequested":"return false;"}}', finishReason: 'stop'
  }))
  const holes = new HoleRequest('test requirement', [new HoleTask('testHole', 'function testHole(): boolean', 'test purpose', false)])
  const holeRequest = Object.assign(new FunctionBodiesRequest(500), {functionHoles: holes})
  const bodies = await createCodeRequestHandler(holeServer)(holeRequest)
  assert.deepEqual(bodies.holeBodies, new Map([['testHole', 'return true;']]))
  assert.equal(bodies.metadata.outputContract, 'hole-bodies-json-v1')
  assert.equal(bodies.text, '{"holes":{"testHole":"return true;","unrequested":"return false;"}}')
  assert.equal(bodies.finishReason, 'stop')
  const unavailable = await createCodeRequestHandler(new HttpInferenceServer(async () => ({text: null, finishReason: ''})))(holeRequest)
  assert.equal(unavailable.holeBodies, null)
  const unusable = await createCodeRequestHandler(new HttpInferenceServer(async () => ({text: 'not JSON', finishReason: 'length'})))(holeRequest)
  assert.equal(unusable.holeBodies.size, 0)
  assert.equal(unusable.finishReason, 'length')
  await assert.rejects(writeCode(Object.assign(new SectionInitialRequest(100), {section: null})), /Missing request field/)
  await assert.rejects(writeCode(Object.assign(new FunctionBodiesRequest(100), {functionHoles: null})), /Missing request field/)
  await assert.rejects(writeCode(new WidgetInitialRequest(0)), /Invalid request execution controls/)
  await assert.rejects(writeCode(new CodeRequest(100)), /Unsupported/)
  const host = new AgentHost()
  assert.equal(host.handleCodeRequest, null)
  host.handleCodeRequest = writeCode
  const sectionRequest = Object.assign(new SectionInitialRequest(16000, true), {section: task})
  assert.equal((await host.handleCodeRequest(sectionRequest)).text, 'candidate')
  assert.equal((await host.handleCodeRequest(holeRequest)).holeBodies.size, 0)
  assert.equal(codeScenario(Object.assign(new SectionInitialRequest(100),
    {section: Object.assign(new SectionWriterRequest(), {previous: 'existing section'})})), 'section-refine')
  assert.equal(codeScenario(Object.assign(new SectionInitialRequest(100),
    {section: Object.assign(new SectionWriterRequest(), {appPlan: {screens: []}})})), 'app')
  assert.equal(codeScenario(Object.assign(new SurfaceRequest(100), {world: true})), 'world')
  assert.equal(codeScenario(Object.assign(new ProgramEditRequest(100), {plain: true})), 'program-edit')
  assert.equal(codeScenario(Object.assign(new WidgetInitialRequest(100), {scenario: 'explicit-widget'})), 'explicit-widget')

  let wire
  const ask = localInferenceServer({base: 'http://127.0.0.1:1234/v1', model: 'test-model'}, async (url, options) => {
    wire = {url, ...options, body: JSON.parse(options.body)}
    return {ok: true, json: async () => ({model: 'test-model', choices: [{message: {content: 'raw'}, finish_reason: 'length'}]})}
  })
  const answer = await ask.complete(InferencePromptClass.withSystemUser('exact system', 'exact user'), new InferenceOptions(12000, true))
  assert.equal(wire.url, 'http://127.0.0.1:1234/v1/chat/completions')
  assert.deepEqual(wire.body.messages, [{role: 'system', content: 'exact system'}, {role: 'user', content: 'exact user'}])
  assert.equal(wire.body.max_tokens, 12000)
  assert.equal(wire.body.truncate_prompt, false)
  assert.equal(wire.body.chat_template_kwargs.enable_thinking, true)
  assert.equal(answer.finishReason, 'length')
  for (const base of ['http://example.com/v1', 'http://secret@localhost/v1', 'http://localhost/v1?key=x']) {
    assert.throws(() => localInferenceServer({base, model: 'test-model'}), /loopback/)
  }
  const controller = new OperationController(); controller.cancel()
  await assert.rejects(ask.complete(InferencePromptClass.withSystemUser('s', 'u'), new InferenceOptions(100, false), controller), /cancelled/)
  const active = new OperationController()
  const cancelling = localInferenceServer({base: 'http://127.0.0.1:1234/v1', model: 'test-model'}, async (_url, options) => {
    active.cancel(); options.signal.throwIfAborted()
  })
  await assert.rejects(cancelling.complete(InferencePromptClass.withSystemUser('s', 'u'), new InferenceOptions(100, false), active))
  await assert.rejects(localInferenceServer({base: 'http://127.0.0.1:1234/v1', model: 'test-model'},
    async () => ({ok: false, status: 413})).complete(InferencePromptClass.withSystemUser('s', 'u'), new InferenceOptions(100, false)), /HTTP 413/)
  console.log('PASS codewriter execution controls, response handling, host wiring, and loopback transport; no inference')
})().catch(error => { console.error(error); process.exitCode = 1 })
