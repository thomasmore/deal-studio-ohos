'use strict'
// Test-only adapter for historical text-response fixtures. Application hosts expose ONLY handleCodeRequest(request).
const loader = require('./source-loader')
const patched = new Set()
const typed = new WeakSet()
function loadVera(name) {
  const mod = loader.loadVera(name)
  if (process.env.VERA_PARITY_PROVIDER === 'legacy') return mod
  if (patched.has(name)) return mod
  patched.add(name)
  const adapt = (ask, finish = () => '') => {
    if (typed.has(ask)) return ask
    if (globalThis.__veraTextAskWrap) ask = globalThis.__veraTextAskWrap(ask)
    const {FakeInferenceServer: HttpInferenceServer} = require('./source-loader')
    const {createCodeRequestHandler} = loader.loadVera('codewriter/CodeRequestHandlers')
    const {InferenceSuffix} = loader.loadVera('harness/model/Inference')
    const server = new HttpInferenceServer(async (prefix, options) => {
      if (prefix.messages.length !== 2 || options.tools.length > 0) throw Error('Historical fixture requires system/user messages without tools')
      const suffix = new InferenceSuffix()
      suffix.text = await ask(prefix.messages[0].content, prefix.messages[1].content, options.maxOutputTokens, options.thinking)
      suffix.finishReason = finish()
      return suffix
    })
    const handleCodeRequest = createCodeRequestHandler(server)
    typed.add(handleCodeRequest)
    return handleCodeRequest
  }
  if (name === 'agent/AgentHost') {
    Object.defineProperty(mod.AgentHost.prototype, 'askCode', {
      set(ask) { this.handleCodeRequest = ask ? adapt(ask, () => this.lastCodeFinish || '') : null },
      configurable: true
    })
  }
  if (name === 'agent/AgentCustom') {
    const write = mod.writeSection
    mod.writeSection = (request, language, ask, cancellation, finish) => write(request, language, adapt(ask, finish), cancellation)
  }
  if (name === 'agent/AgentRepair') {
    const repair = mod.repairProgram
    mod.repairProgram = (source, errors, prompt, language, ask, check, cancellation, editContext) =>
      repair(source, errors, prompt, language, adapt(ask), check, cancellation, editContext)
  }
  return mod
}
module.exports = {...loader, loadVera}
