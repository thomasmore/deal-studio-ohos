// NeedsChoose.ets: the plan of needs and Jev's choice of a section or a part for each need, through runAgent with a host that
// answers from recorded plans (tools/vera-harness/compose/). The choices Jev gives are put in by hand. No network.
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {loadVera} = require('./codeask-test-loader')
const {needsOf} = require('./needs-lib')
const {AgentHost, defaultBlockFill} = loadVera('agent/AgentHost')
const {AgentRequest, runAgent} = loadVera('agent/VeraAgent')
const c = loadVera('VeraCompose')
const nc = loadVera('NeedsChoose')
const np = loadVera('NeedsPlan')
const {OperationController} = loadVera('OperationCancellation')
const route = loadVera('agent/VeraBuildRoute')
const {settings} = loadVera('SettingsStore')
const {serviceNotes} = loadVera('ServiceHealth')
const {toolCalls} = loadVera('ToolLog')
const ts = process.env.VERA_TYPESCRIPT_PATH ? require(process.env.VERA_TYPESCRIPT_PATH) : require('typescript')
const {sourceRoot} = require('./codeask-test-loader')

const fixture = (label, file) => fs.readFileSync(path.join(__dirname, 'compose', label, file), 'utf8')
const says = (choice, confidence = 0.9) => ({type: 'choice', choice, confidence})

function networkSource(name, dependencies = {}) {
  const file = path.join(sourceRoot, 'vera', name + '.ets')
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: name + '.ts', reportDiagnostics: true,
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020}
  })
  assert.equal((compiled.diagnostics || []).filter(d => d.category === ts.DiagnosticCategory.Error).length, 0)
  const mod = {exports: {}}
  new Function('require', 'module', 'exports', compiled.outputText)(name => {
    if (name === '@kit.NetworkKit') return {http: {
      RequestMethod: {POST: 'POST'}, HttpDataType: {STRING: 'STRING'},
      createHttp() { return globalThis.__veraHttp() }
    }}
    if (Object.hasOwn(dependencies, name)) return dependencies[name]
    assert.ok(name.startsWith('.'), 'unexpected network dependency: ' + name)
    return loadVera(path.relative(path.join(sourceRoot, 'vera'), path.resolve(path.dirname(file), name)))
  }, mod, mod.exports)
  return mod.exports
}

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return {promise, resolve, reject}
}

const drain = () => new Promise(resolve => setImmediate(resolve))
const observe = promise => promise.then(value => ({value}), error => ({error}))

async function settled(promise) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('cancelled operation remained pending')), 500)
    })])
  } finally {
    clearTimeout(timer)
  }
}

async function rejectedCancellation(promise) {
  const result = await settled(promise)
  assert.equal(result.error?.name, 'OperationCancelledError')
  assert.equal(result.error.message, 'Operation cancelled')
  return result
}

async function patched(changes, run) {
  const originals = changes.map(([object, key]) => Object.getOwnPropertyDescriptor(object, key))
  changes.forEach(([object, key, value]) => { object[key] = value })
  try {
    return await run()
  } finally {
    changes.forEach(([object, key], i) => {
      if (originals[i]) Object.defineProperty(object, key, originals[i])
      else delete object[key]
    })
  }
}

async function networkCancellationChecks() {
  const search = networkSource('VeraWebSearch')
  const proxy = networkSource('harness/model/decision/JevProxy', {})
  const {askSelector} = networkSource('harness/model/DecisionModel', {'../../VeraWebSearch': search, './decision/JevProxy': proxy})
  const body = count => JSON.stringify({state: 'packing checklist', questions: Object.fromEntries(
    Array.from({length: count}, (_, i) => ['ready.' + i, {type: 'choice', criteria: {checklist: 'packing', note: 'prose'}}]))})
  const exaResponse = {responseCode: 200, result: JSON.stringify({results: [{title: 'Packing', url: 'https://example.test/packing', text: 'Bring water'}]})}
  const jevResponse = {responseCode: 200, result: '{"answers":{"ready.0":{"choice":"checklist","confidence":1}}}'}
  const cloudResponse = {responseCode: 200, result: JSON.stringify({choices: [{message: {content: 'A'}}]})}
  let count = 0
  const test = async (label, run) => {
    try { await run(); count++ } catch (error) { error.message = label + ': ' + error.message; throw error }
  }
  await patched([
    [settings, 'getExaKey', () => 'test-exa-key'],
    [settings, 'getApiKey', () => 'test-cloud-key'],
    [settings, 'getBaseUrl', () => 'https://cloud.example.test/v1'],
    [settings, 'getModel', () => 'test-model'],
    [settings, 'getCloudModel', () => 'test-model'],
    [settings, 'isDeepSeek', () => false]
  ], async () => {
    for (const mode of ['exa', 'http', 'proxy']) {
      const invoke = cancellation => mode === 'exa'
        ? search.webSearch('packing checklist', 400, cancellation)
        : askSelector(body(mode === 'proxy' ? 6 : 1), 'test-selector-key', cancellation)
      const response = mode === 'exa' ? exaResponse : mode === 'http' ? jevResponse : cloudResponse
      await patched([[settings, 'useJevProxy', () => mode === 'proxy']], async () => {
        await test(mode + ' successful control', async () => {
          let requests = 0, destroyed = 0
          await patched([[globalThis, '__veraHttp', () => {
            let receive = () => {}
            return {
              on(event, callback) { if (event === 'dataReceive') receive = callback }, off() {},
              request() { requests++; return Promise.resolve(response) },
              requestInStream() {
                requests++
                const data = 'data: ' + JSON.stringify({choices: [{delta: {content: 'A'}, finish_reason: 'stop'}],
                  usage: {prompt_tokens: 3, completion_tokens: 1}}) + '\n\ndata: [DONE]\n\n'
                const bytes = Buffer.from(data)
                receive(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))
                return Promise.resolve(200)
              },
              destroy() { destroyed++ }
            }
          }]], async () => {
            const result = await invoke(new OperationController())
            if (mode === 'exa') assert.match(result, /Bring water/)
            else assert.equal(JSON.parse(result).answers['ready.0'].choice, 'checklist')
          })
          assert.equal(requests, mode === 'proxy' ? 6 : 1)
          assert.equal(destroyed, requests)
        })
        await test(mode + ' pre-cancelled', async () => {
          const cancellation = new OperationController()
          cancellation.cancel()
          await patched([[globalThis, '__veraHttp', () => assert.fail('pre-cancelled request created a transport')]], async () => {
            await rejectedCancellation(observe(invoke(cancellation)))
          })
        })
        for (const late of ['resolve', 'reject']) {
          await test(mode + ' hung transport with late ' + late, async () => {
            const clients = []
            const cancellation = new OperationController()
            const notes = serviceNotes(), tools = toolCalls()
            await patched([[globalThis, '__veraHttp', () => {
              const response = deferred()
              const client = {response, destroyed: 0, url: '', options: null,
                on() {}, off() {},
                request(url, options) { client.url = url; client.options = options; return response.promise },
                requestInStream(url, options) { client.url = url; client.options = options; return response.promise },
                destroy() { client.destroyed++ }
              }
              clients.push(client)
              return client
            }]], async () => {
              const pending = observe(invoke(cancellation))
              await drain()
              assert.equal(clients.length, mode === 'proxy' ? 4 : 1)
              for (const client of clients) {
                assert.equal(client.destroyed, 0)
                assert.equal(client.options.method, 'POST')
                if (mode === 'exa') {
                  assert.equal(client.url, search.EXA_URL)
                  assert.equal(JSON.parse(client.options.extraData).query, 'packing checklist')
                } else if (mode === 'proxy') {
                  assert.equal(client.url, 'https://cloud.example.test/v1/chat/completions')
                  assert.equal(JSON.parse(client.options.extraData).model, 'test-model')
                } else {
                  assert.equal(client.options.extraData, body(1))
                  assert.equal(client.options.header.Authorization, 'Bearer test-selector-key')
                }
              }
              cancellation.cancel()
              const result = await rejectedCancellation(pending)
              assert.ok(clients.every(client => client.destroyed === 1))
              assert.deepEqual(serviceNotes(), notes)
              assert.deepEqual(toolCalls(), tools)
              for (const client of clients) {
                if (late === 'resolve') client.response.resolve(response)
                else client.response.reject(Error('late transport failure'))
              }
              await drain()
              cancellation.cancel()
              assert.strictEqual(await pending, result)
              assert.equal(clients.length, mode === 'proxy' ? 4 : 1, 'no queued questions after cancellation')
              assert.ok(clients.every(client => client.destroyed === 1), 'late callbacks do not repeat cleanup')
              assert.deepEqual(serviceNotes(), notes, 'late callback cannot publish service health')
              assert.deepEqual(toolCalls(), tools, 'late callback cannot publish tool results')
            })
          })
        }
      })
    }
    for (const backoff of [500, 1000, 2000]) {
      await test('proxy cancellation during ' + backoff + 'ms backoff', async () => {
        const cancellation = new OperationController()
        const timers = []
        let requests = 0, destroyed = 0
        const notes = serviceNotes()
        await patched([
          [settings, 'useJevProxy', () => true],
          [globalThis, '__veraHttp', () => ({
            on() {}, off() {},
            request() { requests++; return Promise.resolve({responseCode: 429, result: 'rate limited'}) },
            requestInStream() { requests++; return Promise.resolve(429) },
            destroy() { destroyed++ }
          })],
          [globalThis, 'setTimeout', (callback, ms) => { const timer = {callback, ms, cleared: false}; timers.push(timer); return timer }],
          [globalThis, 'clearTimeout', timer => { timer.cleared = true }]
        ], async () => {
          const pending = observe(askSelector(body(1), 'test-selector-key', cancellation))
          for (const ms of [500, 1000, 2000]) {
            await drain()
            const timer = timers[timers.length - 1]
            assert.equal(timer.ms, ms)
            if (ms === backoff) break
            timer.callback()
          }
          const timer = timers[timers.length - 1]
          const before = requests
          assert.equal(before, [500, 1000, 2000].indexOf(backoff) + 1)
          cancellation.cancel()
          await drain()
          const result = await Promise.race([pending, Promise.resolve({error: Error('backoff cancellation remained pending')})])
          assert.equal(result.error?.name, 'OperationCancelledError')
          assert.equal(timer.cleared, true, 'backoff timer is cleared')
          for (const timer of timers) timer.callback()
          await drain()
          assert.equal(requests, before, 'even an already queued timer cannot retry after cancellation')
          assert.equal(destroyed, requests)
          assert.deepEqual(serviceNotes(), notes)
        })
      })
    }
  })
  return count
}

async function agentCancellationChecks() {
  let count = 0
  const sketch = JSON.parse(fixture('sections-beach', 'sketch.json'))
  sketch.questions = [{id: 'q', ask: 'Which beach?', options: ['nearby', 'far away'], default: 0}]
  const plan = JSON.stringify(needsOf(sketch))
  assert.ok(np.parseNeedsPlan(plan))
  assert.ok(np.sketchFrom(np.parseNeedsPlan(plan)).questions.length > 0)
  for (const routed of [false, true]) {
    for (const answer of [plan, null, 'invalid plan', Error('late plan failure')]) {
      const cancellation = new OperationController()
      const reply = deferred()
      const host = new AgentHost()
      const seen = {plans: 0, jev: 0, sections: 0, questions: 0, fallback: 0, lookup: 0, holes: 0, previews: 0, status: []}
      let stream
      host.cancellation = cancellation
      host.askPlan = (system, user, onText) => { seen.plans++; stream = onText; return reply.promise }
      host.askJev = async () => { seen.jev++; return '' }
      host.fillBlocks = async request => { seen.sections++; return defaultBlockFill(request) }
      host.ask = async () => { seen.questions++; return 0 }
      host.askCode = async () => { seen.fallback++; return null }
      host.lookup = async () => { seen.lookup++; return '' }
      host.onHole = () => { seen.holes++ }
      host.preview = () => { seen.previews++ }
      host.status = text => { seen.status.push(text) }
      const request = Object.assign(new AgentRequest(), {prompt: 'beach packing checklist'})
      const pending = observe(routed ? route.buildScreen(Object.assign(new route.RouteRequest(), {agent: request}), host) : runAgent(request, host))
      await drain()
      assert.equal(seen.plans, 1)
      const before = structuredClone(seen)
      cancellation.cancel()
      stream(plan)
      if (answer instanceof Error) reply.reject(answer)
      else reply.resolve(answer)
      if (routed) {
        const result = await settled(pending)
        assert.equal(result.value?.kind, route.OUTCOME_CANCELLED)
        assert.equal(result.value.agent, null)
        assert.equal(result.value.reason, '')
      } else if (answer instanceof Error) {
        assert.strictEqual((await settled(pending)).error, answer)
      } else await rejectedCancellation(pending)
      stream(plan)
      await drain()
      assert.deepEqual(seen, before, 'cancelled plan cannot retry, preview, choose sections, ask questions or enter fallback')
      assert.equal(seen.jev + seen.sections + seen.questions + seen.fallback + seen.lookup + seen.holes + seen.previews, 0)
      count++
    }
  }
  return count
}

async function appHostOwnershipChecks() {
  const {ModelGateway, ModelSettings} = loadVera('harness/model/ModelGateway')
  const {appBlockCalls} = loadVera('SectionFillApp')
  const {appAgentHost} = loadVera('agent/AgentAppHost')
  const newGateway = () => new ModelGateway(new ModelSettings(settings))
  const {BlockRequest} = loadVera('SectionFill')
  let requests = 0, destroyed = 0, beforeReply = () => {}
  await patched([
    [settings, 'hasApiKey', () => true],
    [settings, 'getApiKey', () => 'test-cloud-key'],
    [settings, 'hasExaKey', () => false],
    [settings, 'getBaseUrl', () => 'https://cloud.example.test/v1'],
    [settings, 'getModel', () => 'test-model'],
    [settings, 'getCloudModel', () => 'test-model'],
    [settings, 'isDeepSeek', () => false],
    [globalThis, '__veraHttp', () => {
      let listener
      return {
        on(event, callback) { assert.equal(event, 'dataReceive'); listener = callback },
        off() {},
        destroy() { destroyed++ },
        async requestInStream(url, options) {
          requests++
          assert.equal(url, 'https://cloud.example.test/v1/chat/completions')
          assert.equal(JSON.parse(options.extraData).model, 'test-model')
          beforeReply()
          const bytes = Buffer.from('data: ' + JSON.stringify({
            choices: [{delta: {content: '{"title":"Ownership"}'}, finish_reason: 'stop'}],
            usage: {prompt_tokens: 17, completion_tokens: 3, prompt_cache_hit_tokens: 5}
          }) + '\n\ndata: [DONE]\n\n')
          listener(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
          return 200
        }
      }
    }]
  ], async () => {
    const originalController = new OperationController(), otherOwner = new OperationController()
    const gateway = newGateway()
    const host = appAgentHost(() => {}, () => {}, () => false, '', '', originalController, gateway)
    const otherHost = appAgentHost(() => {}, () => {}, () => false, '', '', otherOwner, newGateway())
    const calls = appBlockCalls(false, () => {}, () => false, originalController, undefined, gateway)
    const streamed = []
    assert.strictEqual(calls.cancellation, originalController)
    assert.equal(await host.askPlan('system', 'plan', text => streamed.push(text), false), '{"title":"Ownership"}')
    assert.deepEqual(streamed, ['{"title":"Ownership"}'])
    const {SectionWriterRequest} = loadVera('codewriter/routing/CodeRequestRouter')
    const {FunctionBodiesRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {SectionInitialRequest} = loadVera('codewriter/routing/CodeRequestRouter');const {SurfaceRequest} = loadVera('codewriter/routing/CodeRequestRouter')
    const codeTask = Object.assign(new SectionWriterRequest(), {language: 'system', prompt: 'code'})
    const codeRequest = Object.assign(new SectionInitialRequest(100), {section: codeTask})
    assert.equal((await host.handleCodeRequest(codeRequest)).text, '{"title":"Ownership"}')
    assert.equal(typeof host.handleCodeRequest, 'function', 'production host uses one typed callback')
    const filled = await host.fillBlocks(Object.assign(new BlockRequest(), {kinds: ['checklist'], prompt: 'packing checklist'}))
    assert.equal(filled.globals.get('__TITLE__'), 'Ownership')
    assert.equal(await calls.content('system', 'content', 100), '{"title":"Ownership"}')
    const {HoleRequest, HoleTask} = loadVera('codewriter/routing/CodeRequestRouter')
    const task = new HoleRequest('hole', [new HoleTask('testHole', 'function testHole(): boolean', 'Test ownership.', false)])
    const holeRequest = Object.assign(new FunctionBodiesRequest(500), {functionHoles: task})
    assert.equal((await calls.handleCodeRequest(holeRequest)).holeBodies.size, 0, 'cloud JSON without holes yields an empty body map')
    await otherHost.handleCodeRequest(codeRequest)
    assert.ok(host.invocations.length >= 3, 'host carries its own returned model invocations')
    assert.ok(calls.invocations.length >= 1, 'block calls carry their own returned model invocations')
    assert.equal(otherHost.invocations.length, 1, 'another host has independent invocations')
    assert.equal(otherHost.invocations[0].usage.inputTokens, 17)
    const sum = list => list.reduce((n, invocation) => n + Math.max(0, invocation.usage.inputTokens), 0)
    assert.ok(sum(host.invocations) > 0 && sum(calls.invocations) > 0)
    for (const withController of [false, true]) {
      for (const late of [false, true]) {
        let cancelled = !late
        const seen = []
        const cancellation = withController ? new OperationController() : undefined
        const guardedGateway = newGateway()
        const guardedHost = appAgentHost(text => seen.push(text), text => seen.push(text), () => cancelled, '', '', cancellation, guardedGateway)
        const guardedCalls = appBlockCalls(false, text => seen.push(text), () => cancelled, cancellation, undefined, guardedGateway)
        for (const invoke of [
          () => guardedHost.askPlan('system', 'plan', text => seen.push(text), false),
          () => guardedHost.handleCodeRequest(codeRequest),
          () => guardedHost.handleCodeRequest(new SurfaceRequest(100)),
          () => guardedCalls.content('system', 'content', 100),
          () => guardedCalls.handleCodeRequest(holeRequest)
        ]) {
          cancelled = !late
          beforeReply = () => { cancelled = true }
          const before = requests
          await rejectedCancellation(observe(invoke()))
          assert.equal(requests, before + (late ? 1 : 0))
          guardedHost.status('late status')
          guardedHost.preview('late preview')
          guardedCalls.status('late block status')
          assert.deepEqual(seen, [], 'predicate cancellation guards callbacks with or without a controller')
        }
      }
    }
  })
  assert.equal(destroyed, requests)
  return 17
}

;(async () => {
  const cancellationChecks = await networkCancellationChecks() + await agentCancellationChecks() + await appHostOwnershipChecks()
  console.log('needs-choose-check cancellation: ' + cancellationChecks + ' passed')
  // A request that names one length starts the input that holds a length on it.
  {
    const mk = (kind, measure, extra) => c.parseSketch(JSON.stringify({title: 'T', inputs: [Object.assign({id: 'len', label: 'Length', kind, measure}, extra)]}))
    assert.deepEqual(nc.requestedSeconds('10 minute meditation timer, 2 hours later, 10 min'), [600, 7200])
    assert.deepEqual(nc.requestedSeconds('a 90-second plank'), [90])
    const choice = mk('choice', 'seconds', {options: [{label: '5 minutes', value: 300}, {label: '10 minutes', value: 600}, {label: '15 minutes', value: 900}], value: 2})
    assert.equal(nc.startOnRequested(choice, '10 minute meditation timer'), 'Length starts on 10 minutes')
    assert.equal(choice.inputs[0].value, 1)
    assert.equal(nc.startOnRequested(choice, '10 minute meditation timer'), '', 'already there: nothing to say')
    assert.equal(nc.startOnRequested(choice, 'a 7 minute timer'), '', 'not among the options: left as the plan has it')
    assert.equal(nc.startOnRequested(choice, '5 minutes then 10 minutes'), '', 'two lengths: no way to tell')
    const amount = mk('amount', 'minutes', {min: 1, max: 60, value: 20})
    assert.equal(nc.startOnRequested(amount, 'pomodoro timer 25 minutes'), 'Length starts at 25')
    assert.equal(amount.inputs[0].value, 25)
    assert.equal(nc.startOnRequested(mk('amount', 'minutes', {min: 1, max: 20, value: 5}), '25 minutes'), '', 'out of range')
    assert.equal(nc.startOnRequested(mk('amount', 'money', {value: 5}), '25 minutes'), '', 'not a length')
  }
  // A quoted need outside the request is removed before the single composition batch.
  {
    const host = new AgentHost(), calls = []
    const prompt = 'a beach packing checklist'
    host.askPlan = async () => JSON.stringify({title: 'Beach', needs: [
      {type: 'content', what: 'a beach packing checklist', from: prompt},
      {type: 'content', what: 'a short note about the weather', from: 'local weather forecast'}
    ]})
    host.askJev = async body => {
      const q = JSON.parse(body).questions
      calls.push(q)
      if (calls.length === 2) {
        assert.deepEqual(Object.keys(q), ['does.0'])
        assert.match(q['does.0'].instructions, /beach packing checklist/)
        return JSON.stringify({answers: {'does.0': {probabilities: {yes: 1, no: 0}}}})
      }
      assert.equal(calls.length, 1)
      assert.ok(q['functional.need.0']?.criteria.checklist)
      assert.ok(q['functional.data.0']?.criteria.written)
      return JSON.stringify({answers: {theme: says('clean', 1), 'functional.need.0': says('checklist'),
        'functional.data.0': says('written'), real_data: says('false')}})
    }
    host.fillBlocks = async request => {
      assert.deepEqual(request.kinds, ['checklist'])
      assert.equal(request.realData, false)
      return defaultBlockFill(request)
    }
    host.askCode = async () => assert.fail('the verified checklist needs no writer')
    const r = await runAgent(Object.assign(new AgentRequest(), {prompt}), host)
    assert.equal(r.errors, '', r.note)
    assert.ok(r.vbc2, r.note)
    assert.deepEqual(r.blocks, ['checklist'])
    assert.equal(calls.length, 2)
    assert.ok('theme' in calls[0])
    assert.doesNotMatch(JSON.stringify(calls), /weather/)
    assert.deepEqual(r.screen.open(), [])
    assert.match(r.note, /not in the request, so not built: a short note about the weather/)
    assert.deepEqual(r.composed.dropped, ['not in the request: a short note about the weather'])
  }
  console.log('needs-choose-check ok')
})().catch(e => { console.error(e); process.exit(1) })
