'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const {CodeResponse} = loadVera('codewriter/routing/CodeRequestRouter');const {SectionInitialRequest, SectionInitialResponse} = loadVera('codewriter/routing/CodeRequestRouter');const {SectionEditRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {SectionRewriteRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {SectionRequest} = loadVera('codewriter/routing/CodeRequestRouter')
const {SectionWriterRequest} = loadVera('codewriter/routing/CodeRequestRouter')
const {InferenceOptions, InferenceSuffix, InferencePrompt: InferencePromptClass} = loadVera('harness/model/Inference')
const {FakeInferenceServer: HttpInferenceServer} = require('./source-loader')
const {CodeRequestPipelines} = loadVera('codewriter/routing/CodeRequestRouter')
const {CodeRequestRouter} = loadVera('codewriter/routing/CodeRequestRouter')
const {createCodeRequestHandler, createApplicationCodeRequestHandler} = loadVera('codewriter/CodeRequestHandlers')
const {SECTION_CONTRACT,phoneRule}=loadVera('codewriter/pipelines/section/SectionRules')
const {ASK_RULE}=loadVera('VeraAsk')
const {OperationController} = loadVera('OperationCancellation')

;(async () => {
  const calls = []
  const server = new HttpInferenceServer(async (prefix, options, cancellation) => {
    calls.push({prefix: structuredClone(prefix), options: structuredClone(options), cancellation})
    const suffix = new InferenceSuffix(); suffix.text = 'suffix-' + calls.length; suffix.finishReason = 'stop'; suffix.invocation.usage.inputTokens = 7; return suffix
  })
  const request = Object.assign(new SectionInitialRequest(6000), {
    section: Object.assign(new SectionWriterRequest(), {language: 'language', prompt: 'task', program: 'integration'})
  })
  // Existing one-call pipelines preserve rendered input, output budgets, thinking and metadata.
  for (const [index,Request] of [SectionInitialRequest, SectionEditRequest, SectionRewriteRequest].entries()) {
    const request = Object.assign(new Request(6000), {section: new SectionWriterRequest()})
    const result = await createCodeRequestHandler(server)(request)
    const prefix=calls.at(-1).prefix
    assert.equal(prefix.messages[0].content,request.section.language+SECTION_CONTRACT+phoneRule('')+ASK_RULE)
    const base='Request: '+request.section.prompt+'\n\nThe section must do:\n- '+request.section.needs.join('\n- ')+'\n\nThe program so far, which the section joins (do not repeat it):\n'+request.section.program
    if(index===0)assert.equal(prefix.messages[1].content,base)
    else {
      assert(prefix.messages[1].content.startsWith(base+'\n\nYour section'))
      assert(prefix.messages[1].content.includes(index===1?'Mend your section by edits':'Write the whole section again'))
    }
    assert.equal(calls.at(-1).options.maxOutputTokens, 6000)
    assert.equal(calls.at(-1).options.thinking, false)
    assert.equal(result.metadata.template, 'production-section-prompts-v1')
    assert.equal(result.metadata.outputContract, index===1?'section-edits-or-section-v1':'production-section-v1')
    assert.equal(result.metadata.invocations[0].usage.inputTokens, 7)
  }
  // Same route can use another server; same server can execute different pipelines.
  const pipeline = async (task, inference, cancellation) => {
    const a = await inference.complete(InferencePromptClass.withSystemUser('derive', task.section.prompt), new InferenceOptions(100,false), cancellation)
    const b = await inference.complete(InferencePromptClass.withSystemUser('implement', a.text), new InferenceOptions(200,false), cancellation)
    return Object.assign(new SectionInitialResponse(), {text: a.text + ' / ' + b.text, finishReason: b.finishReason})
  }
  const bindings = Object.assign(new CodeRequestPipelines(), {sectionInitial: {handle: pipeline}})
  const controller = new OperationController()
  const config = {server, pipelines: bindings}
  const ask = new CodeRequestRouter(config.server, config.pipelines, controller).handleCodeRequest
  config.pipelines.sectionInitial = null // The operation retains its selection.
  const before = calls.length
  const result = await ask(request)
  assert.equal(calls.length, before + 2)
  assert.equal(calls.at(-1).prefix.messages[1].content, 'suffix-' + (before + 1))
  assert.equal(calls.at(-1).options.maxOutputTokens, 200)
  assert.equal(calls.at(-1).cancellation, controller)
  assert.equal('provider' in result, false)
  bindings.sectionInitial = {handle: pipeline}
  let otherCalls = 0
  const otherServer = {complete: async () => { otherCalls++; return {text: 'other', finishReason: 'stop'} }}
  assert.equal((await new CodeRequestRouter(otherServer, bindings).handleCodeRequest(request)).text, 'other / other')
  assert.equal(otherCalls, 2)
  // Universal prompt preserves continuation and options across the HTTP executor boundary.
  const continuation = InferencePromptClass.withSystemUser('instructions', 'task', 'function answer(')
  const http = new HttpInferenceServer(async (prompt, options) => {
    assert.strictEqual(prompt, continuation); assert.equal(options.topP, .7)
    const suffix = new InferenceSuffix(); suffix.text = ') {}'; return suffix
  })
  assert.equal((await http.complete(continuation, Object.assign(new InferenceOptions(20,false), {topP: .7}))).text, ') {}')
  await assert.rejects(server.complete({kind:'text',text:'old',messages:[]}, new InferenceOptions(20,false)), /ordered messages/)
  await assert.rejects(server.complete(InferencePromptClass.withSystemUser('s', 'u'), new InferenceOptions(0,false)), /allowance/)
  await assert.rejects(new CodeRequestRouter(server, new CodeRequestPipelines()).handleCodeRequest(request), /Unsupported/)
  // Scenario labels are diagnostics, not a way to select another route.
  request.scenario = 'widget'
  await ask(request)
  // Canceled first inference prevents the second inference and final publication.
  const cancel = new OperationController(); let attempted = 0
  const cancelling = new HttpInferenceServer(async () => { attempted++; cancel.cancel(); return new InferenceSuffix() })
  await assert.rejects(new CodeRequestRouter(cancelling, bindings, cancel).handleCodeRequest(request), /cancelled/)
  assert.equal(attempted, 1)
  controller.cancel()
  const previous = calls.length
  await assert.rejects(ask(request), /cancelled/)
  assert.equal(calls.length, previous)
  const failed = new HttpInferenceServer(async () => { throw Error('HTTP failure') })
  await assert.rejects(createCodeRequestHandler(failed)(request), /HTTP failure/)
  const fenced = new HttpInferenceServer(async () => ({text: '```vera\ncode\n```', finishReason: 'length'}))
  assert.equal((await createApplicationCodeRequestHandler(fenced)(request)).text, 'code')
  assert.equal((await createCodeRequestHandler(fenced)(request)).text, '```vera\ncode\n```')
  console.log('PASS reusable inference/pipeline contracts, sequential specialization, explicit dispatch/capabilities, cancellation, failure and production rendering; no inference')
})().catch(error => { console.error(error); process.exitCode = 1 })
