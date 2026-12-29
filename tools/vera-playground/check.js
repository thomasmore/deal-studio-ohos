// Black-box workflows with isolated providers. No live service participates.
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const cp = require('node:child_process')
const http = require('node:http')
const {createPlayground} = require('./server')
const {withTempDir} = require('../vera-harness/temp')

async function until(state, condition, timeoutMessage = 'state timeout') {
  for (let i = 0; i < 100; i++) {
    const current = await state()
    if (condition(current)) return current
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw Error(timeoutMessage)
}

async function check(dir, retained) {
  const seen = []
  let release
  let fail = false
  const app = createPlayground({output: dir, credentials: () => ({}), capturePlan: async () => ({status: 'complete', sha256: 'fixture', planningCalls: 1, ms: 1}), runPath: async (kind, prompt, target) => {
    seen.push({kind, prompt})
    if (release === undefined) await new Promise(resolve => { release = resolve })
    fs.mkdirSync(target, {recursive: true})
    fs.writeFileSync(path.join(target, 'program.vera'), '// retained test artifact')
    if (fail) return {status: 'failed', error: 'DeepSeek HTTP 503', critical: true}
    return {status: kind === 'local' ? 'uncertain' : 'complete', selectorMs: 7, totalMs: 20,
      note: kind === 'local' ? 'uncalibrated_model' : 'fixture', critical: false}
  }})
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${app.server.address().port}`
  const state = async () => (await fetch(base + '/api/state')).json()
  const initial = await state()
  const post = (endpoint, body) => fetch(base + endpoint, {method: 'POST', headers: {
    'Content-Type': 'application/json', 'X-Playground-Token': initial.token}, body: JSON.stringify(body)})
  try {
    assert.equal(seen.length, 0, 'load must make no provider calls')
    assert.equal((await fetch(base + '/api/run', {method: 'POST', body: '{}'})).status, 403)
    assert.equal(await new Promise(resolve => { http.get(base + '/api/state', {headers: {Host: 'foreign.example'}}, res => { res.resume(); resolve(res.statusCode) }) }), 403)
    assert.equal((await post('/api/run', {prompt: ''})).status, 400)
    assert.equal((await post('/api/run', {prompt: 'An exact app request'})).status, 202)
    assert.equal((await post('/api/run', {prompt: 'overlap'})).status, 409)
    await until(state, () => typeof release === 'function')
    await post('/api/stop', {})
    release()
    const stopped = await until(state, s => !s.busy)
    assert.equal(stopped.auto, false)
    assert.deepEqual(seen.map(r => r.prompt), ['An exact app request', 'An exact app request'])
    assert.equal(stopped.history.length, 1)
    assert.equal(stopped.history[0].paths.local.status, 'uncertain')
    assert.equal((await fetch(base + `/artifacts/${stopped.history[0].id}/cloud/program.vera`)).status, 200)
    assert.equal((await fetch(base + `/artifacts/${stopped.history[0].id}/cloud/unknown.txt`)).status, 404)
    // Fresh automatic prompt generation and its retries have their own provider-isolated E2E workflow.
    const beforeFailure = (await state()).history.length
    fail = true
    assert.equal((await post('/api/run', {prompt:'A failed app request'})).status, 202)
    const failed = await until(state, s => !s.busy)
    assert.equal(failed.auto, false, 'failed paths retain their failure state')
    assert.equal(failed.history.length, beforeFailure + 1)
    assert.ok(failed.history[0].paths.cloud.error)
    assert.ok(fs.existsSync(path.join(dir, stopped.history[0].id, 'comparison.json')))
    const exact = '汉'.repeat(8000)
    const bytes = Buffer.from(JSON.stringify({prompt: exact}))
    const split = bytes.indexOf(Buffer.from('汉')) + 1
    const unicodeStatus = await new Promise(resolve => {
      const request = http.request(base + '/api/run', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Playground-Token': initial.token}}, res => { res.resume(); resolve(res.statusCode) })
      request.write(bytes.subarray(0, split))
      setImmediate(() => request.end(bytes.subarray(split)))
    })
    assert.equal(unicodeStatus, 202, 'a valid 8000-character CJK request must not hit the byte limit')
    const unicode = await until(state, s => !s.busy)
    assert.equal(unicode.history[0].prompt, exact, 'UTF-8 split across chunks must remain exact')
    const history = failed.history
    const report = {revision: cp.execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim(),
      command: 'node tools/vera-playground/check.js', inputs: 'isolated runner, exact prompt, manual comparison, stop, transport failure',
      expected: 'no initial calls, no overlap, same prompt, stop before another pair, preserve artifacts, critical failure halts',
      observed: {status: 'pass', comparisons: history.length, calls: seen.length, exactCjk: unicode.history[0].prompt === exact}, artifactRoot: retained ? dir : null,
      scopedStatus: cp.execFileSync('git', ['status', '--porcelain', '--', 'tools/vera-playground', 'tools/vera-harness/agent-run.js'], {encoding: 'utf8'}),
      sourceHashes: Object.fromEntries(['server.js','check.js','pipeline-check.js','public/app.js','public/index.html','public/style.css','README.md'].map(file => [file, require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, file))).digest('hex')]))}
    const reportFile = retained ? path.join(dir, 'report.json') : null
    if (reportFile) fs.writeFileSync(reportFile, JSON.stringify(report, null, 2))
    console.log(JSON.stringify({status: 'pass', artifact: reportFile}))
  } finally { app.close(); await new Promise(resolve => app.server.close(resolve)) }
}
const hostEnvReadError = /Cannot read service credentials from ~\/\.env/

async function checkUnreadableHome(dir) {
  await checkOfflinePlayer(dir)
  Object.assign(process.env, {VERA_WRITER: 'deepseek', VERA_SELECTOR: 'cloud', TYPESAFE_API_KEY: 'fixture-selector'})
  const app = createPlayground({output: path.join(dir, 'explicit'), capturePlan: async (_prompt, _target, env) => {
    assert.equal(env.ARKESTR_API_KEY, 'fixture-writer')
    assert.equal(env.TYPESAFE_API_KEY, 'fixture-selector')
    return {status: 'complete', planningCalls: 1}
  }, runPath: async (_kind, _prompt, _target, _env, plan) => ({status: plan.status})})
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${app.server.address().port}`
  const state = async () => (await fetch(base + '/api/state')).json()
  try {
    const {token} = await state()
    const run = async prompt => {
      const response = await fetch(base + '/api/run', {method: 'POST', headers: {
        'Content-Type': 'application/json', 'X-Playground-Token': token}, body: JSON.stringify({prompt})})
      assert.equal(response.status, 202)
      return settledState(state)
    }
    const missingWriterKey = await run('A legacy request without an exported writer key')
    assert.match(missingWriterKey.history[0].plan.error, hostEnvReadError)
    assert.equal(missingWriterKey.history[0].plan.planningCalls, 0)

    // Passing the alias by process environment makes the file unnecessary.
    process.env.DEEPSEEK_API_KEY = 'fixture-writer'
    const {history} = await run('An explicit legacy request')
    assert.equal(history[0].plan.status, 'complete')
    assert.equal(history[0].paths.cloud.status, 'complete')
    assert.equal(history[0].paths.local.status, 'complete')
  } finally { app.close(); await new Promise(resolve => app.server.close(resolve)) }
}

function settledState(state) {
  return until(state, current => !current.busy, 'Generation did not settle')
}

async function checkOfflinePlayer(dir) {
  const output = path.join(dir, 'output')
  const savedId = '1700000000000-00000001'
  const savedDir = path.join(output, savedId)
  fs.mkdirSync(savedDir, {recursive: true})
  fs.writeFileSync(path.join(savedDir, 'comparison.json'), JSON.stringify({
    id: savedId, prompt: 'A previously saved request', paths: {cloud: {status: 'complete'}, local: {status: 'complete'}},
  }))
  const app = createPlayground({output})
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${app.server.address().port}`
  const state = async () => {
    const response = await fetch(base + '/api/state')
    assert.equal(response.status, 200)
    return response.json()
  }
  try {
    const initial = await state()
    assert.equal(initial.history[0].prompt, 'A previously saved request')
    assert.equal(initial.localSelector.available, false)
    assert.equal(initial.busy, false)
    assert.doesNotMatch(initial.notice, /credentials/)
    const runner = await fetch(base + '/runner')
    assert.equal(runner.status, 200)
    assert.match(await runner.text(), /<title>VERA player<\/title>/)
    const player = await fetch(base + '/api/player')
    assert.equal(player.status, 200)
    const {token: playerToken} = await player.json()
    const post = (endpoint, body, token = initial.token) => fetch(base + endpoint, {method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-Playground-Token': token}, body: JSON.stringify(body)})
    const started = await post('/api/player/start', {example: 'counter'}, playerToken)
    const frame = await started.json()
    assert.equal(started.status, 200, frame.error)
    assert.match(JSON.stringify(frame.tree), /"numberValue":7/)

    assert.equal((await post('/api/run', {prompt: 'A new app request'})).status, 202)
    const manual = (await settledState(state)).history[0]
    assert.equal(manual.plan.planningCalls, 0)
    assert.equal(manual.paths.cloud.status, 'failed')
    assert.match(manual.paths.cloud.error, hostEnvReadError)
    assert.match(manual.paths.local.error, hostEnvReadError)

    assert.equal((await post('/api/run', {auto: true})).status, 202)
    const automatic = await settledState(state)
    assert.equal(automatic.auto, false)
    assert.equal(automatic.promptGeneration.status, 'failed')
    assert.match(automatic.promptGeneration.error, hostEnvReadError)
    assert.equal(automatic.history[0].plan.planningCalls, 0)
    assert.ok(automatic.history.some(row => row.id === savedId))
    assert.equal((await post('/api/player/frame', {session: frame.session}, playerToken)).status, 200)
  } finally { app.close(); await new Promise(resolve => app.server.close(resolve)) }
}

async function checkModelConfiguration(dir) {
  const nativeFetch = global.fetch
  let providerCalls = 0, builds = 0
  global.fetch = async () => { providerCalls++; throw Error('Unexpected provider request') }
  const open = async (exercise, options) => {
    const app = createPlayground({output: path.join(dir, 'models'), runPath: async () => {
      builds++
      return {status: 'complete', served: true}
    }, ...options})
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${app.server.address().port}`
    const state = () => nativeFetch(base + '/api/state').then(response => response.json())
    try {
      const initial = await state()
      const post = async (endpoint, body) => {
        const response = await nativeFetch(base + endpoint, {method: 'POST', headers: {
          'Content-Type': 'application/json', 'X-Playground-Token': initial.token}, body: JSON.stringify(body)})
        assert.equal(response.status, 202)
        return settledState(state)
      }
      await exercise({base, initial, post})
    } finally { app.close(); await new Promise(resolve => app.server.close(resolve)) }
  }
  const cortex = {VERA_WRITER: 'cortex', VERA_SELECTOR: 'cortex', VERA_DEVAGENT_MODEL: 'cortex-light',
    DEVAGENT_API_KEY: 'fixture-key', DEVAGENT_BASE_URL: 'https://fixture.invalid/v1'}
  const planWriter = {provider: 'DevAgent', model: 'cortex-light'}
  let legacyId, splitId
  try {
    Object.assign(process.env, cortex)
    await open(async ({post}) => {
      const {history: [row]} = await post('/api/run', {prompt: 'A Cortex-only request'})
      assert.deepEqual(row.writer, planWriter)
      assert.equal(row.codeWriter, undefined)
      legacyId = row.id
    })
    const invalid = 'private-invalid-value'
    for (const [settings, error, randomUsesSetting] of [
      [{VERA_WRITER: invalid, VERA_SELECTOR: 'cloud'}, 'VERA_WRITER must be deepseek or cortex', true],
      [{VERA_DEVAGENT_MODEL: invalid}, 'VERA_DEVAGENT_MODEL must be cortex or cortex-light', true],
      [{VERA_WRITER: 'deepseek', VERA_DEVAGENT_MODEL: invalid}, 'VERA_DEVAGENT_MODEL must be cortex or cortex-light', false],
      [{VERA_CODER_PROVIDER: 'local', VERA_CODER_BASE: 'http://127.0.0.1:9'}, 'VERA_CODER_MODEL is required for the local code writer', false],
    ]) {
      Object.assign(process.env, cortex, settings)
      await open(async ({base, initial, post}) => {
        assert.equal((await nativeFetch(base + '/runner')).status, 200)
        assert.ok(initial.history.some(row => row.id === legacyId && row.paths.cloud.status === 'complete'))
        assert.doesNotMatch(JSON.stringify(initial), /private-invalid-value/)
        const manual = await post('/api/run', {prompt: 'A request with an invalid model setting'})
        const row = manual.history[0]
        assert.equal(row.paths.cloud.status, 'failed')
        assert.equal(row.paths.cloud.error, error)
        assert.equal((row.plan || row.paths.cloud).planningCalls, 0)
        const requests = [['/api/run', {auto: true}]]
        if (randomUsesSetting) requests.unshift(['/api/random', {}])
        for (const [endpoint, body] of requests) {
          const result = await post(endpoint, body)
          assert.equal(result.auto, false)
          assert.equal(result.canStop, false)
          assert.equal(result.promptGeneration.status, 'failed')
          assert.equal(result.promptGeneration.error, error)
          assert.equal(result.promptGeneration.attemptCount, 0)
          assert.equal(result.promptGeneration.nextRetryAt, null)
          assert.doesNotMatch(JSON.stringify(result), /private-invalid-value/)
        }
      })
    }
    assert.equal(builds, 1, 'invalid configuration must not start another pipeline')
    assert.equal(providerCalls, 0, 'invalid configuration must not dispatch or retry a provider request')

    const localWriter = {provider: 'local', model: 'fixture-code-model'}
    Object.assign(process.env, cortex, {VERA_CODER_PROVIDER: 'local', VERA_CODER_BASE: 'http://127.0.0.1:9/private-base',
      VERA_CODER_MODEL: localWriter.model})
    await open(async ({initial, post}) => {
      assert.deepEqual(initial.writer, planWriter)
      assert.deepEqual(initial.codeWriter, localWriter)
      const {history: [row]} = await post('/api/run', {prompt: 'A request with separate planning and code models'})
      assert.equal(row.paths.cloud.status, 'complete')
      assert.deepEqual(row.writer, planWriter)
      assert.deepEqual(row.codeWriter, localWriter)
      assert.doesNotMatch(JSON.stringify([initial, row]), /private-base|fixture-key/)
      splitId = row.id
    })
    Object.assign(process.env, {VERA_CODER_MODEL: 'another-code-model', VERA_DEVAGENT_MODEL: 'cortex'})
    await open(async ({initial}) => {
      assert.equal(initial.codeWriter.model, 'another-code-model')
      const split = initial.history.find(row => row.id === splitId)
      assert.deepEqual(split.writer, planWriter)
      assert.deepEqual(split.codeWriter, localWriter)
      const legacy = initial.history.find(row => row.id === legacyId)
      assert.deepEqual(legacy.writer, planWriter)
      assert.equal(legacy.codeWriter, undefined)
    })

    const draft = 'Keep a record of garden seeds with sowing dates and germination counts.'
    let allowRandom = false
    global.fetch = async url => {
      providerCalls++
      assert.equal(allowRandom, true, 'Auto configuration errors must not make a provider request')
      assert.equal(url, 'https://api.deepseek.com/chat/completions')
      return Response.json({choices: [{message: {content: JSON.stringify({prompt: draft})}}]})
    }
    const mixed = {...cortex, VERA_WRITER: 'deepseek', DEEPSEEK_API_KEY: 'fixture-writer', VERA_CODER_PROVIDER: 'cloud'}
    const buildsBeforePreflight = builds
    let plans = 0
    for (const [settings, error, exerciseRandom] of [
      [{DEVAGENT_API_KEY: ''}, 'Missing DEVAGENT_API_KEY', true],
      [{DEVAGENT_BASE_URL: 'http://fixture.invalid/v1'}, 'DEVAGENT_BASE_URL must be an HTTPS API base ending in /v1', false],
      [{DEEPSEEK_API_KEY: ''}, 'Missing DEEPSEEK_API_KEY or ARKESTR_API_KEY', false],
      [{VERA_SELECTOR: 'cloud', TYPESAFE_API_KEY: ''}, 'Missing TYPESAFE_API_KEY', false],
    ]) {
      Object.assign(process.env, mixed, settings)
      await open(async ({post}) => {
        const before = providerCalls
        const auto = await post('/api/run', {auto: true})
        assert.equal(auto.auto, false)
        assert.equal(auto.canStop, false)
        assert.equal(auto.promptGeneration.status, 'failed')
        assert.equal(auto.promptGeneration.error, error)
        assert.equal(auto.promptGeneration.attemptCount, 0)
        assert.equal(auto.promptGeneration.nextRetryAt, null)
        assert.equal(auto.history[0].prompt, '', 'no draft can be consumed before preflight succeeds')
        assert.equal(auto.history[0].paths.cloud.status, 'interrupted')
        assert.equal(providerCalls, before)
        if (exerciseRandom) {
          allowRandom = true
          const random = await post('/api/random', {})
          allowRandom = false
          assert.equal(random.promptGeneration.status, 'complete')
          assert.equal(random.promptGeneration.prompt, draft, 'Random only needs the DeepSeek writer')
          assert.equal(providerCalls, before + 1)
        }
      }, {output: path.join(dir, 'preflight'), capturePlan: async () => { plans++; return {status: 'complete'} }})
    }
    assert.equal(plans, 0, 'preflight failures must not plan a comparison')
    assert.equal(builds, buildsBeforePreflight, 'preflight failures must not start a build')
  } finally { global.fetch = nativeFetch }
}

async function main() {
  const keep = process.argv.includes('--keep')
  await withTempDir('vera-playground-home-check-', async dir => {
    const home = path.join(dir, 'home')
    fs.mkdirSync(path.join(home, '.env'), {recursive: true})
    const env = {HOME: home, USERPROFILE: home, VERA_LAYA_MANIFEST: path.join(dir, 'no-model.json')}
    if (process.env.VERA_TYPESCRIPT_PATH) env.VERA_TYPESCRIPT_PATH = process.env.VERA_TYPESCRIPT_PATH
    cp.execFileSync(process.execPath, [__filename, '--unreadable-home', dir], {env, stdio: 'inherit', timeout: 30000})
    const modelsHome = fs.mkdtempSync(path.join(dir, 'models-home-'))
    cp.execFileSync(process.execPath, [__filename, '--model-configuration', dir], {
      env: {...env, HOME: modelsHome, USERPROFILE: modelsHome}, stdio: 'inherit', timeout: 30000})
  })
  const modes = {VERA_SELECTOR: '', VERA_WRITER: 'deepseek', VERA_CODER_PROVIDER: 'cloud', VERA_CODER_MODE: 'production'}
  const previous = Object.entries(modes).map(([name]) => [name, process.env[name]])
  try {
    Object.assign(process.env, modes)
    await withTempDir('vera-playground-check-', dir => check(dir, keep), {keep})
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}
const run = process.argv[2] === '--unreadable-home' ? () => checkUnreadableHome(process.argv[3]) :
  process.argv[2] === '--model-configuration' ? () => checkModelConfiguration(process.argv[3]) : main
run().catch(error => { console.error(error); process.exitCode = 1 })
