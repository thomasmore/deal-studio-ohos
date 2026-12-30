// The on-device model in place of the cloud (LocalModel.ets) with a stand-in for libllama.so: a request reaches the
// model as the Qwen prompt it was trained on, its reply comes back in the shape each caller reads (SSE lines through
// harness/Discovery's reader, a response body for VeraAsk and VeraLive), tool calls come out of the text and are never
// shown as text, requests run one at a time, and a cancelled one stops or never starts. No network, no model.
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const rawfile = name => fs.readFileSync(path.join(__dirname, '../../entry/src/main/resources/rawfile', name), 'utf8')

const native = {
  replies: [],     // what the next requests answer: {text, finish?, error?}
  prompts: [],     // the prompts they were given
  params: [],
  active: 0,
  maxActive: 0,
  stopped: 0,
  stopFlag: false,
  inits: 0,
  initConfig: null,
  llamaChatInit: async configJson => { native.inits++; native.initConfig = JSON.parse(configJson); return true },
  llamaChatStop: () => { native.stopped++; native.stopFlag = true },
  frees: 0,
  llamaChatFree: () => { native.frees++ },
  llamaChatRun: async (paramsJson, onPiece) => {
    const params = JSON.parse(paramsJson)
    native.prompts.push(params.prompt)
    native.params.push(params)
    native.active++
    native.maxActive = Math.max(native.maxActive, native.active)
    native.stopFlag = false
    const reply = native.replies.shift() || {text: ''}
    let text = ''
    try {
      for (let i = 0; i < reply.text.length; i += 3) {
        await new Promise(r => setTimeout(r, reply.slow ? 2 : 0))
        if (native.stopFlag) {
          return {text, finish: 'cancelled', error: '', inputTokens: 10, cachedTokens: 0, outputTokens: i, prefillMs: 1, decodeMs: 1}
        }
        const piece = reply.text.substring(i, i + 3)
        text += piece
        onPiece(piece)
      }
      return {text, finish: reply.finish || 'stop', error: reply.error || '', inputTokens: 100, cachedTokens: 40,
        outputTokens: 7, prefillMs: 5, decodeMs: 6}
    } finally {
      native.active--
    }
  }
}
// The download tasks made, for the last case.
const downloads = {push() {}}
globalThis.__veraModules = {
  '@kit.BasicServicesKit': {request: {downloadFile: async (_context, config) => {
    const task = {config, on_: {}, deleted: false, on(event, cb) { task.on_[event] = cb }, delete: async () => { task.deleted = true; return true }}
    downloads.push(task)
    return task
  }}},
  'libllama.so': {default: native},
  // The model's files are "there" and whole, at the sizes local-model.json gives.
  '@kit.CoreFileKit': {fileIo: {statSync: file => {
    const m = modelConfig.localModelConfig.release, a = m.adapters.find(x => String(file).endsWith('/' + x.file))
    return {size: a ? a.bytes : m.bytes}
  }, mkdirSync() {}, unlinkSync() {}}},
  // The cloud's stream is decoded as the phone decodes it (the plan's request, below).
  '@kit.ArkTS': {util: {TextDecoder: {create: () => { const d = new TextDecoder(); return {decodeToString: (bytes, o) => d.decode(bytes, o)} }}}},
}

const {loadVera} = require('./source-loader')
const {settings} = loadVera('SettingsStore')
const local = loadVera('harness/model/local/LocalModel')
// The model the phone uses is the one rawfile/local-model.json describes, read as EntryAbility reads it.
const modelConfig = loadVera('harness/model/local/LocalModelConfig')
function localModelConfigContext(text) {
  return {resourceManager: {getRawFileContentSync(name) {
    assert.equal(name, 'local-model.json')
    return new Uint8Array(Buffer.from(text))
  }}}
}
const loadLocalModelConfig = text => modelConfig.localModelConfig.load(localModelConfigContext(text))
assert.equal(loadLocalModelConfig(rawfile('local-model.json')), '', 'the bundled description is one the code takes')
const {OperationController} = loadVera('OperationCancellation')
const ask = loadVera('VeraAsk')
const {ModelGateway, ModelSettings} = loadVera('harness/model/ModelGateway')
const newGateway = () => new ModelGateway(new ModelSettings(settings))
const {CodeGenHarness} = loadVera('harness/CodeGenHarness')
const {ToolLoopObserver} = loadVera('harness/ToolContract')
const {LocalInferenceServer} = loadVera('harness/model/local/LocalInferenceServer')
const {createCodeWriter} = loadVera('codewriter/routing/CodeWriter')
const {InferenceOptions, InferencePrompt, InferenceSuffix} = loadVera('harness/model/Inference')
const {extractVeraSource} = loadVera('codewriter/pipelines/SourceText')
const {modelUnreachableError} = loadVera('ModelUnreachable')

const sideEvents = []
const localServer = new LocalInferenceServer()

class SideCallView {
  purpose = ''; model = ''; onPhone = false; ms = 0
  inputTokens = 0; cachedTokens = 0; outputTokens = 0; ok = true
}
function sideCall(invocation) {
  const out = new SideCallView()
  out.purpose = invocation.purpose; out.model = invocation.model
  out.onPhone = invocation.location === 'local'; out.ms = invocation.durationMs()
  out.inputTokens = Math.max(0, invocation.usage.inputTokens); out.cachedTokens = Math.max(0, invocation.usage.cachedTokens)
  out.outputTokens = Math.max(0, invocation.usage.outputTokens); out.ok = invocation.isOk()
  return out
}
function remember(result, label) {
  if (result.attempts === 0) return
  let invocation = result.suffix.invocation
  if (label.length > 0) invocation.purpose = label
  sideEvents.push(invocation)
}
const deepseek = {
  run(request, onToken, onProgress, cancellation) {
    const observer = new ToolLoopObserver()
    if (onProgress !== undefined) observer.onProgress = onProgress
    return new CodeGenHarness(newGateway(), false).run(request, onToken, observer, cancellation)
  },
  codeRequestHandler(cancellation) { return createCodeWriter(newGateway(), cancellation) },
  async extractTemplateAnswer(system, user, maxTokens, purpose = 'Holes', thinking = false, cancellation) {
    const options = new InferenceOptions(maxTokens, thinking)
    options.temperature = 0.2
    options.label = purpose
    const result = await newGateway().complete(InferencePrompt.withSystemUser(system, user), options, cancellation)
    remember(result, purpose)
    if (result.error !== undefined || result.suffix.text === null) return {text: null, finishReason: ''}
    return {text: extractVeraSource(result.suffix.text), finishReason: result.suffix.finishReason}
  },
  async extractTemplateContent(system, user, maxTokens, purpose = 'Holes', thinking = false, cancellation) {
    return (await this.extractTemplateAnswer(system, user, maxTokens, purpose, thinking, cancellation)).text
  },
  async extractSketch(system, user, onText = () => {}, thinking = false, cancellation) {
    const options = new InferenceOptions(thinking ? 12000 : 3000, thinking)
    options.temperature = 0
    options.label = thinking ? 'Plan of needs, thinking' : 'Plan of needs'
    let soFar = ''
    options.observer = {onText: piece => { soFar += piece; onText(soFar) }, onReasoning: () => {}, onActivity: () => {}}
    const gateway = newGateway()
    const result = await gateway.completeCloud(InferencePrompt.withSystemUser(system, user), options, cancellation)
    remember(result, options.label)
    let error = result.error
    if (error !== undefined) {
      if (!gateway.cloudAvailable()) return null
      throw modelUnreachableError(error)
    }
    return result.suffix.text
  },
  clearSideCalls() { sideEvents.length = 0 },
  getSideCalls() { return sideEvents.map(sideCall) },
}

function optionsFromPayload(payload) {
  const options = new InferenceOptions(payload.max_tokens || 4096, false)
  options.temperature = typeof payload.temperature === 'number' ? payload.temperature : 0.2
  if (Array.isArray(payload.tools)) options.tools = payload.tools
  if (typeof payload.tool_choice === 'string') options.toolChoice = payload.tool_choice
  if (typeof payload.top_p === 'number') options.topP = payload.top_p
  if (typeof payload.seed === 'number') options.seed = payload.seed
  return options
}
function promptFromPayload(payload) {
  return new InferencePrompt(payload.messages)
}
async function localComplete(payload, onText, cancellation, deadlineMs = 0) {
  const options = optionsFromPayload(payload)
  options.deadlineMs = deadlineMs
  if (onText) {
    options.observer = {onText: piece => onText(piece), onReasoning: () => {}, onActivity: () => {}}
  }
  return await localServer.complete(promptFromPayload(payload), options, cancellation)
}
function bodyFromSuffix(suffix) {
  const message = {role: 'assistant', content: suffix.text || ''}
  if (suffix.toolCalls.length > 0) message.tool_calls = suffix.toolCalls.map((call, i) => ({id: call.id || 'call_local_' + i, type: 'function', function: {name: call.name, arguments: call.arguments}}))
  const choice = {index: 0, message, finish_reason: suffix.finishReason}
  const usage = {prompt_tokens: Math.max(0, suffix.invocation.usage.inputTokens), completion_tokens: Math.max(0, suffix.invocation.usage.outputTokens), prompt_cache_hit_tokens: Math.max(0, suffix.invocation.usage.cachedTokens)}
  return JSON.stringify({model: modelConfig.localModelConfig.release.name, choices: [choice], usage})
}
async function localChatBody(payload, cancellation) {
  return bodyFromSuffix(await localComplete(payload, null, cancellation))
}
async function localChatBodyWithin(payload, ms) {
  return bodyFromSuffix(await localComplete(payload, null, undefined, ms))
}


// The setting itself: on, no key is needed, the cloud's dialect is not spoken, the cloud model is still known.
settings.model = 'deepseek-flash'
settings.baseUrl = 'https://api.deepseek.com'
settings.apiKey = ''
settings.loaded = true
settings.root = ''
assert.equal(settings.hasApiKey(), false)
settings.localModel = '1'
assert.equal(settings.useLocalModel(), true)
assert.equal(settings.hasApiKey(), true, 'a change needs no cloud key')
assert.equal(settings.hasCloudKey(), false, 'a new screen\'s plan does')
assert.equal(settings.isDeepSeek(), false, 'no thinking fields for the model on the phone')
assert.equal(settings.getModel(), 'vera-v4-e2-qwen3.5-2b-base')
assert.equal(settings.getCloudModel(), 'deepseek-flash')
assert.equal(settings.providerLabel(true), 'On-device')
local.localModelRuntime.init('/data/files')

const run = async () => {

  // A Generate/Chat widget fallback constructs CodeGenHarness with thinking: true; local execution
  // must still use its fixed non-thinking template instead of being rejected by LocalInferenceServer.
  {
    const {GenerationRequest}=loadVera('harness/CodeGenHarness')
    const thinkingGeneration=new CodeGenHarness(newGateway(), true)
    const req=new GenerationRequest(); req.systemPrompt='SYS'; req.userPrompt='USER'
    native.replies.push({text:'ok'})
    await thinkingGeneration.run(req, () => {})
    assert.ok(native.params.at(-1).temperature !== undefined)
  }
  // A side call through harness/Discovery: the prompt in the template, the reply read by the cloud's own SSE reader.
  native.replies.push({text: '{"holes": {"a": "return 1;"}}'})
  const answer = await deepseek.extractTemplateAnswer('SYS', 'USER', 300, 'Holes')
  assert.equal(answer.text, '{"holes": {"a": "return 1;"}}')
  assert.equal(answer.finishReason, 'stop')
  assert.equal(native.prompts.at(-1), '<|im_start|>system\nSYS<|im_end|>\n<|im_start|>user\nUSER<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n',
    'Qwen3.5\'s template, thinking off')
  assert.equal(native.params.at(-1).max_tokens, 300)
  assert.equal(native.params.at(-1).temperature, 0.2)
  assert.equal(native.inits, 1, 'the model is loaded once')
  console.log('local-model: a harness/Discovery side call is answered on the phone')
  {
    const {ProgramEditRequest}=loadVera('codewriter/routing/CodeRequestRouter')
    const req=new ProgramEditRequest(300,true)
    req.language='LANGUAGE';req.source='class AppState { count: number; }';req.prompt='counter';req.change='increase count (repair this error)';req.plain=true
    native.replies.push({text:'<cannot>not available</cannot>'})
    const result=await deepseek.codeRequestHandler()(req)
    assert.equal(result.text,'<cannot>not available</cannot>')
    // A program edit would go to the refine adapter (TrainedProgramEditPipeline); VERA v4 has none, so to the model itself.
    assert.equal(native.params.at(-1).adapter,'')
    assert.ok(native.prompts.at(-1).includes('You change a VERA-L program as the person asks.'))
    assert.ok(!native.prompts.at(-1).includes('\nLANGUAGE'))
    assert.equal(result.metadata.invocations[0].location,'local')
    assert.equal(result.metadata.invocations[0].usage.inputTokens,100)
    assert.equal(result.metadata.invocations[0].isOk(),true)
    const {GenerationRequest}=loadVera('harness/CodeGenHarness')
    const generation=new GenerationRequest()
    generation.baseLanguage='BASE LANGUAGE'
    generation.systemPrompt='BASE LANGUAGE\nKeep widget and screen instructions'
    generation.userPrompt='write a program'
    generation.toolsOff=true;generation.maxTokens=30
    native.replies.push({text:'candidate'})
    await deepseek.run(generation,()=>{})
    assert.ok(native.prompts.at(-1).includes('Keep widget and screen instructions'),native.prompts.at(-1))
    assert.ok(!native.prompts.at(-1).includes('BASE LANGUAGE'))
    const opts=new InferenceOptions(25, false);opts.modelAdapter='repair'
    const prompt=InferencePrompt.withSystemUser('ALREADY PREPARED','repair request')
    // VERA v4 has no adapters, so asking for one is refused; the framing is still the same with a release that has them.
    await assert.rejects(new LocalInferenceServer().complete(prompt,opts),/not installed: repair/)
    const release=loadVera('harness/model/local/LocalModelConfig').localModelConfig.release
    const shipped=release.adapters
    release.adapters=[{name:'refine',file:'r.gguf'},{name:'repair',file:'p.gguf'}]
    native.replies.push({text:'candidate'})
    const nativeSuffix=await new LocalInferenceServer().complete(prompt,opts)
    release.adapters=shipped
    let hostBody
    const host=require('./trained-local-inference').trainedLocalInference({endpoint:'http://127.0.0.1:1/v1',contextTokens:16384,adapters:{refine:0,repair:1},
      post:async(url,body)=>{if(url.endsWith('/tokenize')){assert.equal(body.content,native.prompts.at(-1));return {tokens:[1,2]}}hostBody=body;return {content:'candidate',stop_type:'eos',tokens_evaluated:100,tokens_predicted:7,tokens_cached:40,timings:{prompt_ms:5,predicted_ms:6}}}})
    const hostSuffix = await host.complete(prompt,opts)
    assert.deepEqual([hostSuffix.text, hostSuffix.finishReason, hostSuffix.invocation.usage.inputTokens, hostSuffix.invocation.usage.outputTokens, hostSuffix.invocation.usage.cachedTokens, hostSuffix.toolCalls],
      [nativeSuffix.text, nativeSuffix.finishReason, nativeSuffix.invocation.usage.inputTokens, nativeSuffix.invocation.usage.outputTokens, nativeSuffix.invocation.usage.cachedTokens, nativeSuffix.toolCalls])
    assert.deepEqual(hostBody.lora,[{id:0,scale:0},{id:1,scale:1}])
    const stray='<tool_call>\n<function=web_search>\n<parameter=query>\nrate\n</parameter>\n</function>\n</tool_call>'
    native.replies.push({text:stray})
    const noTools=new InferenceOptions(100, false)
    const nativeStray=await new LocalInferenceServer().complete(prompt,noTools)
    assert.equal(nativeStray.toolCalls.length,0)
    assert.equal(nativeStray.text,stray)
    const hostStray=require('./trained-local-inference').trainedLocalInference({endpoint:'http://127.0.0.1:1/v1',contextTokens:16384,adapters:{refine:0,repair:1},
      post:async(url,body)=>url.endsWith('/tokenize')?{tokens:[1,2]}:{content:stray,stop_type:'eos'}})
    const hostNoTools=await hostStray.complete(prompt,noTools)
    assert.equal(hostNoTools.toolCalls.length,0)
    assert.equal(hostNoTools.text,stray)
  }
  console.log('local-model: typed local pipeline and native/host inference framing and adapter parity')


  // A reply that runs out of tokens says so, as the cloud's does.
  native.replies.push({text: 'partial', finish: 'length'})
  const cut = await deepseek.extractTemplateAnswer('SYS', 'USER', 5, 'Holes')
  assert.equal(cut.finishReason, 'length')

  // A streaming request with tools: the text before a call is shown, the call is not, and comes out as a tool call.
  {
    let shown = ''
    native.replies.push({text: 'Let me look.\n\n<tool_call>\n<function=web_search>\n<parameter=query>\nrate\n</parameter>\n</function>\n</tool_call>'})
    const tools = [{type: 'function', function: {name: 'web_search', parameters: {type: 'object', properties: {query: {type: 'string'}}}}}]
    const suffix = await localComplete({messages: [{role: 'system', content: 'S'}, {role: 'user', content: 'U'}], tools, stream: true}, piece => shown += piece)
    assert.ok(native.prompts.at(-1).includes('# Tools'), 'the tools are in the prompt')
    assert.equal(shown, 'Let me look.\n\n')
    assert.ok(!shown.includes('tool_call'))
    assert.equal(suffix.toolCalls.length, 1)
    assert.equal(suffix.toolCalls[0].name, 'web_search')
    assert.deepEqual(JSON.parse(suffix.toolCalls[0].arguments), {query: 'rate'})
    assert.equal(suffix.finishReason, 'tool_calls')
    assert.deepEqual([suffix.invocation.usage.inputTokens, suffix.invocation.usage.outputTokens, suffix.invocation.usage.cachedTokens], [100, 7, 40])
  }
  // The same with tool_choice none (the forced last round): a call written anyway is dropped.
  {
    native.replies.push({text: '<tool_call>\n<function=web_search>\n</function>\n</tool_call>'})
    const suffix = await localComplete({messages: [{role: 'user', content: 'U'}], tools: [{type: 'function', function: {name: 'web_search'}}], tool_choice: 'none'})
    assert.equal(suffix.toolCalls.length, 0)
    assert.equal(suffix.finishReason, 'stop')
    assert.equal(suffix.text, '<tool_call>\n<function=web_search>\n</function>\n</tool_call>', 'its text stays the answer')
  }
  // Cut by the limit inside a parameter: no tool round with an argument the model never finished; it stays 'length'.
  {
    native.replies.push({text: 'Let me look.\n\n<tool_call>\n<function=web_search>\n<parameter=query>\nMercedes', finish: 'length'})
    const tools = [{type: 'function', function: {name: 'web_search', parameters: {type: 'object', properties: {query: {type: 'string'}}, required: ['query']}}}]
    const suffix = await localComplete({messages: [{role: 'user', content: 'U'}], tools, stream: true})
    assert.equal(suffix.toolCalls.length, 0)
    assert.equal(suffix.finishReason, 'length')
  }
  console.log('local-model: tool calls are read out of the reply and never shown as text')

  // A response body, as VeraAsk and VeraLive read it; VeraAsk answers through it.
  {
    native.replies.push({text: 'Hello there.'})
    const body = JSON.parse(await localChatBody({messages: [{role: 'user', content: 'hi'}], max_tokens: 50}))
    assert.equal(body.choices[0].message.content, 'Hello there.')
    assert.equal(body.choices[0].finish_reason, 'stop')
    native.replies.push({text: 'Three ideas.'})
    const text = await ask.askText(new Map([['prompt', 'Give me ideas'], ['maxWords', '20']]))
    assert.equal(text, 'Three ideas.')
    assert.ok(native.prompts.at(-1).includes('Give me ideas'))
  }
  console.log('local-model: VeraAsk is answered on the phone')

  // Requests at once run one after another, in order.
  {
    native.maxActive = 0
    native.replies.push({text: 'first reply'}, {text: 'second reply'}, {text: 'third reply'})
    const got = await Promise.all([1, 2, 3].map(i => localChatBody({messages: [{role: 'user', content: 'q' + i}]})))
    assert.deepEqual(got.map(b => JSON.parse(b).choices[0].message.content), ['first reply', 'second reply', 'third reply'])
    assert.equal(native.maxActive, 1, 'never two at once')
  }
  console.log('local-model: requests queue and run one at a time')

  // Cancelling the request being written stops it; a cancelled request still waiting never reaches the model.
  {
    const running = new OperationController()
    const waiting = new OperationController()
    native.replies.push({text: 'x'.repeat(300), slow: true}, {text: 'never'})
    const before = native.prompts.length
    const a = local.localModelRuntime.chat({messages: [{role: 'user', content: 'long'}]}, () => {}, running)
    const b = local.localModelRuntime.chat({messages: [{role: 'user', content: 'queued'}]}, () => {}, waiting)
    await new Promise(r => setTimeout(r, 5))
    running.cancel()
    waiting.cancel()
    await assert.rejects(a, e => e.name === 'OperationCancelledError')
    await assert.rejects(b, e => e.name === 'OperationCancelledError')
    assert.ok(native.stopped >= 1, 'the native side was told to stop')
    assert.equal(native.prompts.length, before + 1, 'the waiting request never started')
    native.replies.length = 0
    native.replies.push({text: 'after'})
    const after = JSON.parse(await localChatBody({messages: [{role: 'user', content: 'again'}]}))
    assert.equal(after.choices[0].message.content, 'after', 'the queue goes on after a cancel')
  }
  console.log('local-model: a cancel stops the reply being written and drops the waiting ones')

  // The on-device model is told only the form of its answer (LocalPrompt.ets): the language and the rules are cut out of a
  // writer's system prompt, the request-specific parts kept.
  {
    const lp = loadVera('codewriter/local/LocalPrompt')
    const {SECTION_FORMAT} = loadVera('agent/SectionFormat')
    const app = loadVera('agent/AppFormat')
    const {languageWith} = loadVera('codewriter/pipelines/CatalogueLanguage')
    const refine = loadVera('VeraWidgetRefine')
    const custom = require('./codeask-test-loader').loadVera('agent/AgentCustom')  // writeSection with a text ask
    const L = 'LANG head\nUI constructors (all return ui.View):\n  ui.Column\nClock -- time.\nLANG tail'
    // Every system prompt the section writer builds (writeSection): plain, with phone functions, as one app (pages, tabs).
    const systems = []
    for (const setup of [r => {}, r => { r.phone = 'For "x":\nfind_sdk_function:\nsdk.call("Kit.m.f", [], "onAnswer") -- d' },
      r => { r.needs = ['roll two dice in 3D'] },
      r => { r.appPlan = {compact: false, presentation: 'pages', needs: [], base: {}, screens: [], startScreen: 'home'} },
      r => { r.appPlan = {compact: true, presentation: 'tabs', needs: [], base: {}, screens: [], startScreen: 'home'} }]) {
      const r = new custom.CustomRequest(); r.prompt = 'p'; r.needs = ['n']; r.whole = true; r.compose = () => 'x'; setup(r)
      await custom.writeSection(r, L, async s => { systems.push(s); throw Error('stop') }).catch(() => {})
    }
    assert.equal(systems.length, 5)
    for (const s of systems.slice(0, 3)) assert.equal(lp.localSystem(s, 'Request: x', [L]), lp.LOCAL_SECTION_SYSTEM, 'a section is told its form')
    assert.ok(lp.LOCAL_SECTION_SYSTEM.startsWith(SECTION_FORMAT) && lp.LOCAL_SECTION_SYSTEM.length < 2000)
    for (const rule of ['c_', '__PASSTHROUGH__', '<cannot need=', loadVera('VeraAsk').ASK_TARGET]) assert.ok(lp.LOCAL_SECTION_SYSTEM.includes(rule), rule)
    const pages = lp.localSystem(systems[3], 'x', [L]), tabs = lp.localSystem(systems[4], 'x', [L])
    for (const a of [pages, tabs]) assert.ok(a.startsWith(app.APP_FORMAT) && a.includes('__PASSTHROUGH__') && a.endsWith(app.APP_COMPONENTS) && a.length < systems[3].length / 2)
    assert.ok(pages.includes(app.APP_PAGES) && !pages.includes(app.APP_TABS) && !pages.includes(app.APP_COMPACT), 'the presentation the plan chose')
    assert.ok(tabs.includes(app.APP_TABS) && tabs.includes(app.APP_COMPACT) && !tabs.includes(app.APP_PAGES))
    // A program edit or repair asked with the language alone, and the whole program written again.
    assert.equal(lp.localSystem(L, 'The program: ...\nAdd a button', [L]), lp.EDIT_SYSTEM)
    assert.equal(lp.localSystem(L, 'The program: ...\nWrite the whole program again with the change made', [L]), lp.REWRITE_SYSTEM)
    assert.equal(lp.localSystem(L, 'x is your previous attempt and it failed validation', [L]), lp.EDIT_SYSTEM)
    // Make widget: its answer's form; another writer built around the language (a game) keeps what replaced the catalogue.
    assert.equal(lp.localSystem(languageWith(L, refine.CARD_KINDS, refine.widgetRefinementPrompt(false)), 'The program:', [L]), lp.LOCAL_WIDGET_SYSTEM)
    assert.ok(lp.LOCAL_WIDGET_SYSTEM.includes(refine.WIDGET_ONLY.trim()))
    const game = languageWith(L, ['Surface'], 'SURFACE GUIDE')
    assert.ok(lp.localSystem(game, 'x', [L]).endsWith('SURFACE GUIDE'), 'a game keeps its guide')
    // The training data, cut already (vera-tuning's export.js), is given the same form by localForm.
    for (const s of systems.concat(languageWith(L, refine.CARD_KINDS, refine.widgetRefinementPrompt(false)), game))
      assert.equal(lp.localForm(lp.cutLanguage(s, 'x', [L])), lp.localSystem(s, 'x', [L]))
    assert.equal(lp.localForm(systems[0].slice(L.length).trimStart()), lp.LOCAL_SECTION_SYSTEM)
    assert.equal(lp.localForm(lp.EDIT_SYSTEM), lp.EDIT_SYSTEM)
    // An unknown tail and a prompt without the language are sent as they are.
    assert.equal(lp.localSystem(L + '\n\nSome new writer.', 'x', [L]), 'Some new writer.')
    assert.equal(lp.localSystem('You turn a request into a JSON plan', 'Tip calculator', [L]), 'You turn a request into a JSON plan')
    // A release trained so is sent the form alone (formOnly); an earlier one the cloud's prompt with the language cut, its rules kept.
    const release = loadVera('harness/model/local/LocalModelConfig').localModelConfig.release
    const trained = release.formOnly
    assert.equal(trained, true, 'VERA v4 was trained on the form alone')
    for (const formOnly of [false, true]) {
      release.formOnly = formOnly
      const want = formOnly ? lp.LOCAL_SECTION_SYSTEM.trim() : systems[0].slice(L.length).trim()
      const msgs = lp.localMessages([{role: 'system', content: systems[0]}, {role: 'user', content: 'Request: x'}], [L], formOnly)
      assert.equal(msgs[0].content.trim(), want.trim(), 'the model is sent the cut prompt')
    }
    // The codewriter's trained pipelines (what the phone's own writer runs) send the same form, by the release's formOnly.
    {
      const {trainedModelPipelines} = loadVera('codewriter/routing/implementations/TrainedModelRouter')
      const {SectionInitialRequest, SectionWriterRequest} = loadVera('codewriter/routing/CodeRequestRouter')
      for (const formOnly of [false, true]) {
        let sent = null
        const inference = {complete: async prefix => { sent = prefix.messages[0].content; const r=new InferenceSuffix(); r.text='x'; r.finishReason='stop'; r.toolCalls=[]; return r }}
        const req = Object.assign(new SectionInitialRequest(300), {section: Object.assign(new SectionWriterRequest(), {language: L, prompt: 'p', needs: ['n'], program: 'x'})})
        await trainedModelPipelines(false, [], false, formOnly).sectionInitial.handle(req, inference)
        // Without it, the cloud's system with the language cut out: the form and every rule after it.
        assert.ok(formOnly ? sent === lp.LOCAL_SECTION_SYSTEM : sent.startsWith(SECTION_FORMAT) && sent.length > lp.LOCAL_SECTION_SYSTEM.length, 'formOnly ' + formOnly)
      }
    }
    release.formOnly = false
    assert.equal(lp.localMessages([{role: 'system', content: systems[3]}, {role: 'user', content: 'x'}], [L])[0].content, systems[3].slice(L.length).trimStart())
    release.formOnly = trained
    // Make widget's request carries every constructor a card may use, before what the program was made for.
    const sig = loadVera('codewriter/local/LocalSignatures')
    const blockHead = 'Constructors and functions for this (arguments in order; those in [] may be left off at the end):'
    const asked = 'The program:\nfunction view(s) {}\n\nIt was made for: a counter\n\nThe home-screen widget should show: the count'
    const widget = user => sig.localSignatures.withSignatures([{role: 'system', content: lp.LOCAL_WIDGET_SYSTEM}, {role: 'user', content: user}])[1].content
    const withCards = widget(asked)
    assert.ok(withCards.indexOf(blockHead) > withCards.indexOf('function view') && withCards.indexOf(blockHead) < withCards.indexOf('It was made for'))
    for (const k of refine.CARD_KINDS) assert.ok(withCards.includes('ui.' + k + '('), k)
    assert.equal(widget(withCards), withCards, 'never twice')
    assert.equal(widget('Request: x'), 'Request: x')
  }
  // Whether a request starts something, changes it or mends it, which is what its adapter is chosen by.
  {
    const lp = loadVera('codewriter/local/LocalPrompt')
    const repair = lp.describeRequest('Now you do not write a whole program.', 'Request: x\n\nIt failed:\n12:3 E1001 unknown name foo\n\nMend your section by edits')
    assert.deepEqual([repair.turn, repair.problem], ['repair', '12:3 E1001 unknown name foo'])
    const edit = lp.describeRequest(lp.EDIT_SYSTEM, 'The program:\n...\nThe change asked for now: bigger title')
    assert.deepEqual([edit.turn, edit.problem], ['refine', ''])
    const holes = lp.describeRequest('You write the bodies of small functions for a program', 'x\nCompiler errors: [{"hole": "a"}]\n')
    assert.deepEqual([holes.turn, holes.problem], ['repair', '[{"hole": "a"}]'])
    assert.equal(lp.describeRequest('You turn a request for a small phone app into a JSON plan', 'Tip calculator').turn, 'first')
  }
  console.log('local-model: the language and the rules are cut out, the form of the answer kept')

  // The plan is the cloud's even while the phone answers the rest: never trained on, it looped and did not parse there.
  {
    const sent = []
    let clients = 0
    globalThis.__veraHttp = () => {
      clients++
      const listeners = {}
      return {
        on(event, cb) { listeners[event] = cb },
        off() {},
        destroy() {},
        requestInStream(url, options) {
          sent.push({url, body: JSON.parse(options.extraData), auth: options.header.Authorization})
          const chunk = s => new TextEncoder().encode(s).buffer
          listeners.dataReceive(chunk('data: {"choices":[{"delta":{"content":"{\\"title\\": \\"Tips\\"}"}}]}\n'))
          listeners.dataReceive(chunk('data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n'))
          return Promise.resolve(200)
        }
      }
    }
    const before = native.prompts.length
    deepseek.clearSideCalls()
    settings.apiKey = ''
    assert.equal(await deepseek.extractSketch('PLAN SYSTEM', 'Tip calculator', () => {}), null, 'no cloud key: no plan')
    assert.equal(clients, 0, 'no cloud key: no HTTP client')
    assert.equal(native.prompts.length, before, 'no cloud key: the plan does not go to the local model either')
    assert.deepEqual(deepseek.getSideCalls(), [], 'no cloud key: no dispatched side call')
    settings.apiKey = 'sk-test'
    const plan = await deepseek.extractSketch('PLAN SYSTEM', 'Tip calculator', () => {})
    assert.equal(plan, '{"title": "Tips"}')
    assert.equal(native.prompts.length, before, 'the phone model was not asked for the plan')
    assert.equal(sent.length, 1)
    assert.ok(sent[0].url.startsWith('https://api.deepseek.com'))
    assert.equal(sent[0].body.model, 'deepseek-flash', 'the cloud model, not the phone one')
    assert.equal(sent[0].body.thinking.type, 'disabled', 'in the cloud dialect')
    assert.equal(sent[0].auth, 'Bearer sk-test')
    // ...and the next hole is the phone's again.
    native.replies.push({text: '{"holes": {}}'})
    await deepseek.extractTemplateAnswer('SYS', 'USER', 100, 'Holes')
    assert.equal(native.prompts.length, before + 1)
    assert.equal(sent.length, 1)
    native.replies.push({text: '', finish: 'error', error: 'local request refused'})
    assert.equal(await deepseek.extractTemplateContent('SYS', 'USER', 100, 'Failed holes'), null)
    assert.equal(native.prompts.length, before + 2, 'the failed request reached the local stub')
    assert.equal(sent.length, 1, 'a local failure does not retry in the cloud')
    // Record the model each call went to, even if it did not answer.
    const calls = deepseek.getSideCalls().map(c => [c.purpose, c.model, c.onPhone, c.ok])
    assert.deepEqual(calls, [
      ['Plan of needs', 'deepseek-flash', false, true],
      ['Holes', 'vera-v4-e2-qwen3.5-2b-base', true, true],
      ['Failed holes', 'vera-v4-e2-qwen3.5-2b-base', true, false]
    ])
    settings.apiKey = ''
    delete globalThis.__veraHttp
  }
  console.log('local-model: the plan goes to the cloud, the rest stays on the phone')

  // A request the model refuses (over its context) fails with its reason.
  native.replies.push({text: '', finish: 'error', error: 'the request is 20000 tokens, the model\'s context 16384'})
  await assert.rejects(localChatBody({messages: [{role: 'user', content: 'big'}]}), /20000 tokens/)
  // Which adapter answers: a change of what exists, what failed, neither; and only one the release has.
  {
    const release = modelConfig.localModelConfig.release
    const ask = user => [{role: 'system', content: 'You change a VERA-L program as the person asks.'}, {role: 'user', content: user}]
    const both = [{name: 'refine', file: 'r.gguf'}, {name: 'repair', file: 'p.gguf'}]
    const change = ask('The program:\nx\n\nThe change asked for now: Rename it'), broken = ask('The change: Rename it\n\nfailed validation:\n3:1 E2019 no\n\nRepair the failed source')
    const shipped = release.adapters
    const lp = loadVera('codewriter/local/LocalPrompt')
    const adapterOf = async (messages, adapters) => lp.localAdapterFor(messages, adapters.map(a => a.name))
    assert.equal(await adapterOf(change, both), 'refine')
    assert.equal(await adapterOf(broken, both), 'repair')
    assert.equal(await adapterOf(ask('Add a section'), both), '')
    assert.equal(await adapterOf(change, []), '', 'a release without adapters')
    assert.equal(await adapterOf(broken, [{name: 'refine', file: 'r.gguf'}]), '', 'one without this one')
    release.adapters = shipped
    const n = native.params.length
    native.replies.push({text: 'ok'})
    await localChatBody({messages: change})
    // The release the phone uses (VERA v4) has no adapters at all: every request goes to the one model, and no adapter
    // path is loaded. A release that names them is still read and still routed -- the lines above are that rule.
    assert.equal(native.params[n].adapter, '', 'VERA v4 answers everything with the model itself')
    assert.deepEqual(release.adapters, [], 'VERA v4 is one file')
    assert.equal(native.initConfig.n_ctx, release.nCtx, 'loaded with the context local-model.json gives')
    assert.ok(native.initConfig.model_path.endsWith('/models/' + release.name + '.gguf'))
    assert.equal(native.initConfig.refine_path, undefined, 'no adapter to load')
  }
  console.log('local-model: a change and a repair are sent to their adapters, and this release has none')
  // A <think> block written anyway is neither shown nor part of the answer, with calls or without.
  {
    const shownOf = async text => {
      let shown = ''
      native.replies.push({text})
      const c = await local.localModelRuntime.chat({messages: [{role: 'user', content: 'q'}]}, p => { shown += p })
      return [shown, c.text]
    }
    assert.deepEqual(await shownOf('<think>\n\n</think>\n\nhello there'), ['hello there', 'hello there'])
    assert.deepEqual(await shownOf('\n<think>abc</think>{"a": 1}'), ['{"a": 1}', '{"a": 1}'])
    assert.deepEqual(await shownOf('<thin ice'), ['<thin ice', '<thin ice'])
    assert.deepEqual(await shownOf('  plain'), ['  plain', '  plain'])
    assert.deepEqual(await shownOf('<think>never closed'), ['<think>never closed', '<think>never closed'])
    assert.deepEqual(await shownOf('a </think> b'), ['a </think> b', 'a </think> b'])
  }
  console.log('local-model: a think block is not shown')

  // A caller with a person waiting is told in time, while the queue is busy or its own reply is slow; what it asked is dropped.
  {
    native.replies.push({text: 'y'.repeat(300), slow: true})
    const busy = local.localModelRuntime.chat({messages: [{role: 'user', content: 'long'}]}, () => {})
    const before = native.prompts.length
    const started = Date.now()
    await assert.rejects(localChatBodyWithin({messages: [{role: 'user', content: 'waits'}]}, 30), /did not answer/)
    assert.ok(Date.now() - started < 150, 'given up while the one before still writes')
    await busy
    assert.equal(native.prompts.length, before + 1, 'the request given up never reached the model')
    native.replies.push({text: 'z'.repeat(600), slow: true})
    const stops = native.stopped
    await assert.rejects(localChatBodyWithin({messages: [{role: 'user', content: 'slow'}]}, 30), /did not answer/)
    assert.equal(native.stopped, stops + 1, 'a reply being written is stopped')
    native.replies.push({text: 'quick'})
    const body = JSON.parse(await localChatBodyWithin({messages: [{role: 'user', content: 'q'}]}, 5000))
    assert.equal(body.choices[0].message.content, 'quick')
  }
  console.log('local-model: Vera.Ask and Vera.Live are answered in time or told no')

  // Switched off, its memory is let go once what was asked is written; switched on again meanwhile, it is kept; and it loads again.
  {
    native.replies.push({text: 'w'.repeat(60), slow: true})
    const inits = native.inits
    const last = local.localModelRuntime.chat({messages: [{role: 'user', content: 'last'}]}, () => {})
    await local.localModelRuntime.release(() => true)
    assert.equal(native.frees, 0, 'on: kept')
    settings.localModel = ''
    const kept = local.localModelRuntime.release(() => settings.useLocalModel())
    settings.localModel = '1'
    await kept
    assert.equal(native.frees, 0, 'switched on again before release: kept')
    settings.localModel = ''
    const freed = local.localModelRuntime.release(() => settings.useLocalModel())
    await last
    await freed
    assert.equal(native.frees, 1)
    await local.localModelRuntime.release(() => settings.useLocalModel())
    assert.equal(native.frees, 1, 'nothing to let go twice')
    settings.localModel = '1'
    native.replies.push({text: 'again'})
    await localChatBody({messages: [{role: 'user', content: 'q'}]})
    assert.equal(native.inits, inits + 1, 'loaded anew')
  }
  console.log('local-model: switched off, the memory is let go')

  // Cancelling a caller does not wait for native loading or for its turn in the queue.
  {
    await local.localModelRuntime.release(() => false)
    const init = native.llamaChatInit
    let notifyLoading, finishLoad
    const loading = new Promise(resolve => { notifyLoading = resolve })
    const loadGate = new Promise(resolve => { finishLoad = resolve })
    native.llamaChatInit = async config => {
      notifyLoading()
      await loadGate
      return init(config)
    }
    const before = native.prompts.length
    const stops = native.stopped
    try {
      const loadingCaller = new OperationController()
      const queuedCaller = new OperationController()
      const a = localComplete({messages: [{role: 'user', content: 'cancel during load'}]}, null, loadingCaller)
      await loading
      const b = localComplete({messages: [{role: 'user', content: 'cancel while queued'}]}, null, queuedCaller, 60000)
      const rejected = Promise.all([a, b].map(call => assert.rejects(call, {name: 'OperationCancelledError'})))
      loadingCaller.cancel()
      queuedCaller.cancel()
      await Promise.race([rejected, new Promise((_, reject) => setImmediate(() => {
        reject(new Error('cancelled callers did not reject while native loading remained blocked'))
      }))])
      assert.equal(native.prompts.length, before, 'no inference started during loading')
      assert.equal(native.stopped, stops, 'neither cancellation stops the shared model load')
    } finally {
      finishLoad()
      native.llamaChatInit = init
    }
    native.replies.push({text: 'after loading'})
    const next = await localComplete({messages: [{role: 'user', content: 'after cancelled callers'}]})
    assert.equal(next.text, 'after loading')
    assert.equal(native.prompts.length, before + 1, 'neither cancelled request reached native inference')
    assert.match(native.prompts.at(-1), /after cancelled callers/)
  }
  console.log('local-model: cancelling callers rejects before native loading or queue completion')

  // A release is asked as it was trained: data v1's form without signatures, data v2's with them (VERA v2, the one the phone uses).
  {
    const S = loadVera('codewriter/local/LocalSignatures')
    const lp = loadVera('codewriter/local/LocalPrompt')
    const messages = [{role: 'system', content: lp.EDIT_SYSTEM}, {role: 'user', content: 'The program:\nx\n\nThe change asked for now: add a button to edit an entry'}]
    S.localSignatures.setRequestIndexText('{"version":"v","names":["ui.Button"],"requests":[["let me edit an entry",[0]]]}')
    assert.equal(modelConfig.localModelConfig.release.requestsV2, true)
    assert.equal(modelConfig.localModelConfig.release.requestIndex, JSON.parse(rawfile('local-requests.json')).version,
      'trained with the request index this build ships')
    const v1 = JSON.parse(rawfile('local-model.json'))
    delete v1.requestsV2; delete v1.requestIndex; delete v1.formOnly
    assert.equal(loadLocalModelConfig(JSON.stringify(v1)), '')
    assert.equal(modelConfig.localModelConfig.release.requestsV2, false, 'a model trained on data v1 says nothing')
    let prepared = lp.localMessages(messages, [], modelConfig.localModelConfig.release.formOnly)
    if (modelConfig.localModelConfig.release.requestsV2) prepared = S.localSignatures.withSignatures(prepared)
    assert.ok(!JSON.stringify(prepared).includes('ui.Button('), 'a data v1 model is not shown signatures')
    assert.equal(prepared[1].content, messages[1].content, 'its request is sent unchanged')
    assert.equal(loadLocalModelConfig(rawfile('local-model.json')), '')
    prepared = lp.localMessages(messages, [], modelConfig.localModelConfig.release.formOnly)
    if (modelConfig.localModelConfig.release.requestsV2) prepared = S.localSignatures.withSignatures(prepared)
    assert.ok(JSON.stringify(prepared).includes('ui.Button('), 'a data v2 model is shown signatures')
    S.localSignatures.setRequestIndexText('')
  }
  console.log('local-model: the release decides the form of its requests')

  // A download that ends in no 'complete' and no 'fail' is given up and can be asked for again.
  {
    const tasks = []
    const fsStub = globalThis.__veraModules['@kit.CoreFileKit'].fileIo
    const statSync = fsStub.statSync
    fsStub.statSync = () => { throw Error('absent') }
    downloads.push = t => { tasks.push(t) }
    const realSetTimeout = global.setTimeout
    const stalls = []
    global.setTimeout = (fn, ms, ...args) => {
      if (ms === 60000) { stalls.push(fn); return -1 }
      return realSetTimeout(fn, ms, ...args)
    }
    try {
      const stalled = local.localModelRuntime.download({}, () => {})
      for (let i = 0; i < 5 && stalls.length === 0; i++) await new Promise(r => realSetTimeout(r, 0))
      assert.equal(stalls.length, 1)
      stalls[0]()
      assert.equal(await stalled, false, 'nothing came')
      assert.equal(tasks.length, 1)
      assert.equal(tasks[0].config.enableMetered, false)
      assert.ok(tasks[0].deleted, 'the task is not left running')
      const removed = local.localModelRuntime.download({}, () => {})
      await new Promise(r => realSetTimeout(r, 5))
      tasks[1].on_.remove()
      assert.equal(await removed, false)
      assert.ok(/was removed/.test(local.localModelRuntime.status()))
      const paused = local.localModelRuntime.download({}, () => {})
      await new Promise(r => realSetTimeout(r, 5))
      tasks[2].on_.pause()
      assert.equal(await paused, false)
      assert.ok(/paused/.test(local.localModelRuntime.status()))
    } finally {
      global.setTimeout = realSetTimeout
      fsStub.statSync = statSync
    }
  }
  console.log('local-model: a stalled download is given up')

  // The description: every value the code cannot use is refused whole, naming it, and the phone then has no model and says why.
  {
    const good = rawfile('local-model.json')
    assert.equal(loadLocalModelConfig(good), '')
    const m = modelConfig.localModelConfig.release
    assert.deepEqual([m.name, m.template, m.nCtx, m.rewrites, m.adapters.length], ['vera-v4-e2-qwen3.5-2b-base', 'qwen3.5', 8192, false, 0])
    // A release that does name adapters is read whole: this one simply has none.
    const withAdapters = JSON.parse(good)
    withAdapters.files.refine = Object.assign({}, withAdapters.files.base)
    withAdapters.files.repair = Object.assign({}, withAdapters.files.base)
    assert.equal(loadLocalModelConfig(JSON.stringify(withAdapters)), '')
    assert.deepEqual(modelConfig.localModelConfig.release.adapters.map(a => a.name), ['refine', 'repair'])
    const bad = (change, why) => {
      const o = JSON.parse(good)
      change(o)
      assert.match(loadLocalModelConfig(JSON.stringify(o)), why)
    }
    bad(o => { o.template = 'llama3' }, /template "llama3" is not one of qwen2.5, qwen3.5/)
    bad(o => { o.files.style = o.files.base }, /files has "style": the adapters are refine, repair/)
    bad(o => { delete o.files.base }, /files.base is missing/)
    bad(o => { o.files.base.url = 'http://example.com/m.gguf' }, /files.base.url must be https/)
    bad(o => { o.files.refine = Object.assign({}, o.files.base, {sha256: 'AB'}) }, /files.refine.sha256 must be 64 lowercase hex digits/)
    bad(o => { o.files.repair = Object.assign({}, o.files.base, {bytes: 0}) }, /files.repair.bytes must be a positive whole number/)
    bad(o => { o.nctx = 8192 }, /unknown field "nctx"/)
    bad(o => { delete o.nCtx }, /nCtx must be a positive whole number/)
    bad(o => { o.name = '../model' }, /name may hold only/)
    bad(o => { delete o.requestIndex }, /requestIndex must be a non-empty string/)
    bad(o => { o.requestsV2 = false }, /requestIndex is for a model with requestsV2/)
    bad(o => { o.formOnly = 1 }, /formOnly must be true or false/)
    bad(o => { delete o.requestIndex; o.requestsV2 = false; o.formOnly = true }, /formOnly is for a model with requestsV2/)
    bad(o => { o.rewrites = 'yes' }, /rewrites must be true or false/)
    assert.match(loadLocalModelConfig('{'), /not JSON/)
    const adapterless = JSON.parse(good)
    delete adapterless.files.refine; delete adapterless.files.repair
    assert.equal(loadLocalModelConfig(JSON.stringify(adapterless)), '')
    assert.deepEqual(modelConfig.localModelConfig.release.adapters, [], 'the model alone answers everything')

    assert.match(loadLocalModelConfig('{"name": "x"}'), /^local-model.json: /)
    assert.equal(modelConfig.localModelConfig.release.name, '')
    assert.equal(local.localModelRuntime.present(), false)
    assert.equal(settings.getModel(), '')
    let said = ''
    assert.equal(await local.localModelRuntime.download({}, s => { said = s }), false)
    assert.match(said, /^No on-device model: local-model.json: /)
    assert.equal(loadLocalModelConfig(good), '')
    assert.equal(modelConfig.localModelConfig.error(), '')
    assert.equal(settings.getModel(), 'vera-v4-e2-qwen3.5-2b-base')
  }
  console.log('local-model: the model is the one local-model.json describes, and only one the code can use')
  console.log('local-model: all cases pass')
}
run().catch(e => { console.error(e); process.exit(1) })
