// Load current application sources for host verification. No ArkUI or platform execution.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const sourceRoot = path.resolve(process.env.VERA_SOURCE_ROOT || path.join(__dirname, '../../entry/src/main/ets'))
const cache = new Map()
const tsEntry = process.env.VERA_TYPESCRIPT_PATH || ''
let loadedTs = null
let tsIdentity = null
function typescriptIdentity() {
  if (tsIdentity !== null) return tsIdentity
  try {
    const entry = require.resolve(tsEntry || 'typescript')
    const stat = fs.statSync(entry)
    let dir = path.dirname(entry)
    let version = 'unknown'
    for (let depth = 0; depth < 4; depth++) {
      const manifest = path.join(dir, 'package.json')
      if (fs.existsSync(manifest)) {
        const parsed = JSON.parse(fs.readFileSync(manifest, 'utf8'))
        if (parsed && parsed.name === 'typescript') { version = String(parsed.version || 'unknown'); break }
      }
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
    tsIdentity = [version, stat.size, Math.trunc(stat.mtimeMs)].join(':')
  } catch (_) {
    tsIdentity = 'unavailable'
  }
  return tsIdentity
}
function loadTypeScript() {
  if (loadedTs === null) loadedTs = tsEntry ? require(tsEntry) : require('typescript')
  return loadedTs
}
const cacheDir = process.env.VERA_RUN_TRANSPILE_CACHE ? path.resolve(process.env.VERA_RUN_TRANSPILE_CACHE) : null
function cacheFileKey(file) {
  const relative = path.relative(sourceRoot, file)
  if (relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) return relative
  return file
}
function transpile(file, source) {
  const identity = typescriptIdentity()
  const cacheable = cacheDir !== null && identity !== 'unavailable'
  const key = cacheable ? crypto.createHash('sha256').update(JSON.stringify({
    schema: 1,
    typescript: identity,
    file: cacheFileKey(file),
    options: {module: 'commonjs', target: 'es2020', experimentalDecorators: true},
    source: source,
  })).digest('hex') : ''
  const cached = cacheable ? path.join(cacheDir, key.slice(0, 2), key + '.js') : ''
  if (cached) {
    try { return {outputText: fs.readFileSync(cached, 'utf8'), diagnostics: []} } catch (_) {}
  }
  const ts = loadTypeScript()
  const compiled = ts.transpileModule(source, {fileName: file.replace(/\.ets$/, '.ts'),
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true}, reportDiagnostics: true})
  const errors = (compiled.diagnostics || []).filter(d => d.category === ts.DiagnosticCategory.Error)
  if (errors.length) throw Error(ts.formatDiagnosticsWithColorAndContext(errors, {getCurrentDirectory: () => sourceRoot, getCanonicalFileName: f => f, getNewLine: () => '\n'}))
  if (cached) {
    let temporary
    try {
      fs.mkdirSync(path.dirname(cached), {recursive: true, mode: 0o700})
      temporary = cached + '.' + process.pid + '.' + Math.random().toString(36).slice(2) + '.tmp'
      fs.writeFileSync(temporary, compiled.outputText, {mode: 0o600})
      fs.renameSync(temporary, cached)
      temporary = undefined
    } catch (_) {
      if (temporary) {
        try { fs.unlinkSync(temporary) } catch (_) {}
      }
    }
  }
  return compiled
}
const forbidden = name => new Proxy({}, {get(_target, key) {
  throw Error('Platform access is not available in the host harness: ' + name + '.' + String(key))
}})
const util = {
  TextEncoder: class { encodeInto(text) { return new TextEncoder().encode(text) } },
  TextDecoder: {create(encoding, options) {
    const decoder = new TextDecoder(encoding, options)
    return {decodeToString: (value, decodeOptions) => decoder.decode(value, decodeOptions)}
  }},
  generateRandomUUID: () => require('node:crypto').randomUUID()
}
function loadSource(file) {
  file = path.resolve(file)
  if (cache.has(file)) return cache.get(file).exports
  const source = fs.readFileSync(file, 'utf8')
  const compiled = transpile(file, source)
  const mod = {exports: {}}
  cache.set(file, mod)
  const localRequire = name => {
    // A harness that stands in for a platform or native module (tools/vera-harness/host-lookup.js) registers it here
    // before the first loadVera: globalThis.__veraModules['libllama.so'] = {...}.
    const standIn = globalThis.__veraModules && globalThis.__veraModules[name]
    if (standIn) return standIn
    // The real index once a harness stands in for what it imports (host-lookup.js), the stub otherwise.
    if (name.endsWith('/VeraSdkIndex') && !(globalThis.__veraModules && globalThis.__veraModules['@kit.LocalizationKit'])) return loadSource(path.join(__dirname, 'src/VeraSdkIndex.ts'))
    // Platform modules the template/selector files import for their network calls; the host checks never reach them.
    if (name === '@kit.CoreFileKit') return {fileIo: forbidden(name)}
    if (name === '@ohos.fileio') return {default: forbidden(name)}
    if (name === '@kit.ArkTS') return {util, taskpool: forbidden(name + '.taskpool')}
    if (name === '@kit.BasicServicesKit') return {systemDateTime: {
      TimeType: {STARTUP: 0}, getUptime: () => require('node:perf_hooks').performance.now()
    }}
    if (name === '@kit.CryptoArchitectureKit') return {cryptoFramework: {createMd(algorithm) {
      if (algorithm !== 'SHA256') throw Error('Unsupported host hash: ' + algorithm)
      const hash = require('node:crypto').createHash('sha256')
      return {updateSync({data}) { hash.update(data) }, digestSync() { return {data: hash.digest()} }}
    }}}
    if (name === '@kit.PerformanceAnalysisKit') return {hilog: {info() {}, warn() {}, error() {}, debug() {}}}
    // connection.getAddressesByName on node's resolver, for VeraSource.publicHostError; a check may replace it with __veraResolve.
    if (name === '@kit.NetworkKit') return {connection: {getAddressesByName: async host => typeof globalThis.__veraResolve === 'function' ? globalThis.__veraResolve(host) :
      (await require('node:dns').promises.lookup(host, {all: true})).map(a => ({address: a.address}))}, http: {RequestMethod: {POST: 'POST', GET: 'GET'}, HttpProtocol: {HTTP1_1: 'http1.1'}, HttpDataType: {STRING: 0, OBJECT: 1}, createHttp() { if (typeof globalThis.__veraHttp === 'function') return globalThis.__veraHttp(); return {on() {}, destroy() {}, request() { return Promise.reject(Object.assign(Error('network is not available in the host harness'), {code: 2300028})) }} }}}
    // Any other platform module is only touched when a network or file call is made, which host checks never do.
    if (name === 'liblocaljev.so') return {default:{status: async () => globalThis.__veraLocalJev ? globalThis.__veraLocalJev.status() : JSON.stringify({ready:false,reason:'host_adapter_not_configured'}),
      experimentalDecisions: body => { if (!globalThis.__veraLocalJev) throw Error('Local host adapter not configured'); return globalThis.__veraLocalJev.experimentalDecisions(body) }}}
    if (name.startsWith('@kit.') || name === 'libllama.so') return {}
    if (name.startsWith('.')) return loadSource(path.resolve(path.dirname(file), name + '.ets'))
    throw Error('Unsupported host dependency: ' + name)
  }
  new Function('require', 'module', 'exports', compiled.outputText)(localRequire, mod, mod.exports)
  return mod.exports
}
function loadVera(name) { return loadSource(path.join(sourceRoot, 'vera', name + '.ets')) }
/** Host-only InferenceServer over a closure. Keeps the existing checks on the same seam as the real server. */
class FakeInferenceServer {
  constructor(execute) { this.execute = execute }
  async complete(prompt, options, cancellation) {
    const {InferenceExecutionError, InferenceUnsupportedError, InferenceSuffix} = loadVera('harness/model/Inference')
    const {throwIfCancelled} = loadVera('OperationCancellation')
    throwIfCancelled(cancellation)
    if (prompt && typeof prompt.validate === 'function') prompt.validate()
    else if (!prompt || Object.keys(prompt).indexOf('kind') >= 0 || Object.keys(prompt).indexOf('text') >= 0 || !Array.isArray(prompt.messages)) {
      throw new InferenceUnsupportedError('Expected ordered messages and optional assistant prefill')
    }
    if (!Number.isInteger(options.maxOutputTokens) || options.maxOutputTokens < 1) throw new Error('Invalid inference output allowance')
    try {
      const answer = await this.execute(prompt, options, cancellation)
      throwIfCancelled(cancellation)
      if (answer && answer.invocation === undefined) {
        const suffix = new InferenceSuffix()
        suffix.text = answer.text === undefined ? null : answer.text
        suffix.finishReason = answer.finishReason || ''
        suffix.toolCalls = answer.toolCalls || []
        if (answer.model !== undefined) suffix.invocation.model = answer.model
        if (answer.inputTokens !== undefined) suffix.invocation.usage.inputTokens = answer.inputTokens
        if (answer.outputTokens !== undefined) suffix.invocation.usage.outputTokens = answer.outputTokens
        if (answer.cacheHitTokens !== undefined) suffix.invocation.usage.cachedTokens = answer.cacheHitTokens
        if (answer.usage !== undefined) {
          const usage = answer.usage
          if (typeof usage.prompt_tokens === 'number') suffix.invocation.usage.inputTokens = usage.prompt_tokens
          if (typeof usage.completion_tokens === 'number') suffix.invocation.usage.outputTokens = usage.completion_tokens
          if (typeof usage.prompt_cache_hit_tokens === 'number') suffix.invocation.usage.cachedTokens = usage.prompt_cache_hit_tokens
        }
        return suffix
      }
      return answer
    } catch (e) {
      throwIfCancelled(cancellation)
      if ((e && e.name === 'OperationCancelledError') || e instanceof InferenceExecutionError || e instanceof InferenceUnsupportedError) throw e
      throw new InferenceExecutionError(e.message)
    }
  }
}

function requirePlainChatCompletion(prompt, options) {
  const {InferenceUnsupportedError} = loadVera('harness/model/Inference')
  if (prompt && typeof prompt.validate === 'function') prompt.validate()
  else if (!prompt || Object.keys(prompt).indexOf('kind') >= 0 || Object.keys(prompt).indexOf('text') >= 0 || !Array.isArray(prompt.messages)) {
    throw new InferenceUnsupportedError('Expected ordered messages and optional assistant prefill')
  }
  if (prompt.assistantPrefill !== null) throw new InferenceUnsupportedError('Configured chat endpoint does not support assistant prefill')
  if (options.modelAdapter !== null && options.modelAdapter !== undefined) throw new InferenceUnsupportedError('Configured chat endpoint does not support model adapter selection')
  if (options.grammar.length > 0 || options.topP !== null || options.seed !== null) throw new InferenceUnsupportedError('Configured chat endpoint does not support constrained decoding/sampler controls')
}

module.exports = {loadVera, loadSource, sourceRoot, FakeInferenceServer, requirePlainChatCompletion}
