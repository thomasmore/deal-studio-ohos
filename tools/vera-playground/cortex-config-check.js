'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {askCortex} = require('../vera-harness/host-writer')

function createHomeFixtures(dir, env) {
  const emptyHome = path.join(dir, 'empty-home')
  const configuredHome = path.join(dir, 'configured-home')
  const defaultModelHome = path.join(dir, 'default-model-home')
  fs.mkdirSync(emptyHome)
  const fileOnly = Object.fromEntries([...Object.keys(env), 'VERA_SELECTOR'].map(name => [name, undefined]))
  const writeCortexHome = (home, {
    writer = '"cortex" # planning and writing', selector = "'cortex'", model = 'cortex # not the default',
    key = '  "home-fixture#key" # the first hash belongs to the key',
  } = {}) => {
    fs.mkdirSync(home)
    fs.writeFileSync(path.join(home, '.env'), [
      '# Cortex configuration for offline requests',
      'export VERA_WRITER=' + writer,
      'VERA_SELECTOR=' + selector,
      'VERA_DEVAGENT_MODEL=' + model,
      "export DEVAGENT_BASE_URL='https://home-devagent.example/offline/v1/' # custom endpoint",
      'DEVAGENT_API_KEY=' + key,
      '',
    ].join('\n'))
  }
  writeCortexHome(configuredHome)
  writeCortexHome(defaultModelHome, {model: ' # use the default', key: '#literal#key # the first two hashes belong to the key'})
  const malformedHomes = {}
  for (const [role, value] of Object.entries({
    writer: '"cortex # private-fixture-writer',
    selector: '"cortex" private-fixture-selector',
    model: "'cortex # private-fixture-model",
  })) {
    const home = path.join(dir, 'malformed-' + role)
    writeCortexHome(home, {[role]: value})
    malformedHomes[role] = home
  }
  const fileRequest = {url: 'https://home-devagent.example/offline/v1/chat/completions', key: 'home-fixture#key', model: 'cortex'}
  const mixedRequest = {...fileRequest, key: 'process-fixture-key', model: 'cortex-light'}
  const defaultRequest = {...fileRequest, key: '#literal#key', model: 'cortex-light'}
  const homeRequests = {file: fileRequest, mixed: mixedRequest, default: defaultRequest}
  const selectorHomes = {}
  for (const value of ['cloud', 'local', 'unknown']) {
    const home = path.join(dir, 'selector-home-' + value)
    fs.mkdirSync(home)
    fs.writeFileSync(path.join(home, '.env'), `VERA_SELECTOR=${value}\n`)
    selectorHomes[value] = home
  }
  // A directory cannot be read as ~/.env, even when the suite runs as root.
  const unreadableHome = path.join(dir, 'unreadable-home')
  fs.mkdirSync(path.join(unreadableHome, '.env'), {recursive: true})
  const legacyEnv = {...fileOnly, VERA_WRITER: 'deepseek', ARKESTR_API_KEY: 'fixture-deepseek', HOME: unreadableHome}
  return {emptyHome, configuredHome, defaultModelHome, fileOnly, homeRequests, selectorHomes, malformedHomes, legacyEnv}
}

async function checkWriterConfiguration(env) {
  const {fetch} = global
  try {
    const completion = {system: 'Plan', user: 'Test request', maxTokens: 700, json: true}
    global.fetch = () => assert.fail('Invalid configuration must not send a request')
    await assert.rejects(askCortex({...env, DEVAGENT_API_KEY: ''}, completion), /Missing DEVAGENT_API_KEY/)
    await assert.rejects(askCortex({...env, DEVAGENT_BASE_URL: 'http://devagent.example/v1'}, completion), /HTTPS API base/)
    await assert.rejects(askCortex({...env, VERA_DEVAGENT_MODEL: 'unknown'}, completion), /must be cortex or cortex-light/)
  } finally { global.fetch = fetch }
}

function checkSelectorConfiguration({dir, runCli, spawnCli, env, homes}) {
  const {fileOnly, configuredHome, defaultModelHome, selectorHomes, malformedHomes, homeRequests} = homes
  const {mixed: mixedRequest} = homeRequests
  const homeEnv = {...fileOnly, HOME: configuredHome, VERA_CORTEX_HOME_CASE: 'file'}
  for (const [name, overrides, selector, selectorArgs = []] of [
    ['file-cortex', {...homeEnv, TYPESAFE_API_KEY: ''}, 'cortex'],
    ['file-default-model', {...homeEnv, HOME: defaultModelHome, VERA_CORTEX_HOME_CASE: 'default', TYPESAFE_API_KEY: ''}, 'cortex'],
    ['mixed', {...homeEnv, VERA_CORTEX_HOME_CASE: 'mixed', VERA_DEVAGENT_MODEL: mixedRequest.model,
      DEVAGENT_API_KEY: mixedRequest.key, DEVAGENT_BASE_URL: ''}, 'cloud', ['-s', 'cloud']],
    ['env-cortex', {VERA_SELECTOR: 'cortex', TYPESAFE_API_KEY: ''}, 'cortex'],
    ['file-cloud', {HOME: selectorHomes.cloud}, 'cloud'],
    ['env-cloud-over-file', {...homeEnv, VERA_SELECTOR: 'cloud'}, 'cloud'],
    ['file-local', {HOME: selectorHomes.local}, 'local'],
    ['env-local-over-file', {...homeEnv, VERA_SELECTOR: 'local'}, 'local'],
    ['flag-over-invalid-env', {VERA_SELECTOR: 'unknown', TYPESAFE_API_KEY: ''}, 'cortex', ['-s', 'cortex']],
    ['flag-over-malformed-selector', {...homeEnv, HOME: malformedHomes.selector}, 'cortex', ['-s', 'cortex']],
    ['env-over-malformed-writer', {...homeEnv, HOME: malformedHomes.writer, VERA_WRITER: 'cortex'}, 'cortex'],
    ['env-over-malformed-model', {...homeEnv, HOME: malformedHomes.model, VERA_DEVAGENT_MODEL: homeRequests.file.model}, 'cortex'],
  ]) {
    const output = path.join(dir, 'cli-selector-' + name)
    runCli({...overrides, ...(selector === 'local' ? {VERA_CORTEX_FIXTURE: 'local-unavailable'} : {})},
      '-r', '-o', output, ...selectorArgs, 'tip')
    const read = file => fs.readFileSync(path.join(output, 'tip', file), 'utf8')
    const result = JSON.parse(read('result.json'))
    const failure = selector === 'local' ? 'Local model unavailable' : ''
    assert.equal(result.planningCalls, 1, name)
    assert.equal(result.transportFailure, failure, name)
    if (!failure) assert.equal(result.served, true, JSON.stringify(result))
    const events = read('selector-events.jsonl').trim().split('\n').map(JSON.parse)
    for (const event of events) {
      assert.equal(event.selector, selector, name)
      assert.equal(event.error, failure, name)
      if (selector === 'cortex') assert.equal(event.response.model, homeRequests[overrides.VERA_CORTEX_HOME_CASE]?.model ?? env.VERA_DEVAGENT_MODEL)
    }
  }
  for (const [name, overrides, selectorArgs = [], error] of [
    ['invalid-file', {HOME: selectorHomes.unknown}],
    ['invalid-env', {...homeEnv, VERA_SELECTOR: 'unknown'}],
    ['invalid-flag', {VERA_SELECTOR: 'cortex'}, ['-s', 'unknown']],
    ['missing-flag-value', {VERA_SELECTOR: 'cortex'}, ['-s']],
    ['empty-flag-value', {VERA_SELECTOR: 'cortex'}, ['-s', '']],
    ['malformed-selector', {...homeEnv, HOME: malformedHomes.selector}],
    ['malformed-writer', {...homeEnv, HOME: malformedHomes.writer, ARKESTR_API_KEY: 'fixture-deepseek'}, [],
      /Error: VERA_WRITER must be deepseek or cortex/],
  ]) {
    const output = path.join(dir, 'cli-selector-' + name)
    const invalid = spawnCli({...overrides, VERA_CORTEX_FIXTURE: 'plan-config'}, '-r', '-o', output, 'tip', ...selectorArgs)
    assert.equal(invalid.status, 1, invalid.stderr)
    assert.match(invalid.stderr, error ?? (selectorArgs.length ? /Error: -s must be cloud, local or cortex/ :
      /Error: VERA_SELECTOR must be cloud, local or cortex/), name)
    assert.doesNotMatch(invalid.stderr, /AssertionError|private-fixture/, name)
    assert.equal(fs.existsSync(output), false, name)
  }

  const {legacyEnv} = homes
  for (const [name, HOME] of [['unreadable', legacyEnv.HOME], ['unused-model', malformedHomes.model]]) {
    const localPlan = path.join(dir, 'local-selector-' + name + '.json')
    runCli({...legacyEnv, HOME, TYPESAFE_API_KEY: '', VERA_CORTEX_FIXTURE: 'deepseek'},
      '-s', 'local', '-o', path.join(dir, 'cli-local-selector-' + name), '--capture-plan', localPlan, 'tip')
    const localArtifact = JSON.parse(fs.readFileSync(localPlan, 'utf8'))
    assert.equal(localArtifact.valid, true)
    assert.equal(localArtifact.provider, 'DeepSeek')
  }
}

function checkPlanningFailures({dir, runCli, homes: {configuredHome, malformedHomes}}) {
  const planCutoff = path.join(dir, 'cli-plan-cutoff')
  runCli({VERA_CORTEX_FIXTURE: 'plan-cutoff'}, '-s', 'cortex', '-o', planCutoff, 'tip')
  const refused = JSON.parse(fs.readFileSync(path.join(planCutoff, 'tip/result.json'), 'utf8'))
  assert.match(refused.transportFailure, /completion token limit/)
  assert.equal(refused.planningCalls, 1)
  assert.equal(fs.existsSync(path.join(planCutoff, 'tip/program.vera')), false)

  const failedCapture = path.join(dir, 'failed-plan.json')
  const httpError = 'DevAgent HTTP 401', missingKey = 'Missing DEVAGENT_API_KEY'
  for (const [name, error, args, overrides] of [
    ['http', httpError, ['-r']],
    ['http-local', httpError, ['-r', '--local', 'http://llama.example']],
    ['config', missingKey, ['-s', 'cortex']],
    ['capture-config', missingKey, ['--capture-plan', failedCapture]],
    ['capture-http', httpError, ['--capture-plan', failedCapture]],
    ['resolved-config', missingKey, ['-s', 'cortex'], {HOME: configuredHome, VERA_HOST_ENV_RESOLVED: '1', DEVAGENT_API_KEY: ''}],
    ['malformed-model', 'VERA_DEVAGENT_MODEL must be cortex or cortex-light', ['-s', 'cortex'],
      {HOME: malformedHomes.model, VERA_DEVAGENT_MODEL: undefined}],
  ]) {
    const output = path.join(dir, 'cli-' + name)
    const planningCalls = error === httpError ? 1 : 0
    runCli({VERA_CORTEX_FIXTURE: planningCalls ? 'plan-http' : 'plan-config',
      ...(error === missingKey ? {DEVAGENT_API_KEY: undefined} : {}), ...overrides}, '-o', output, ...args, 'tip')
    const failed = JSON.parse(fs.readFileSync(path.join(output, 'tip/result.json'), 'utf8'))
    assert.equal(failed.error, error, name)
    assert.equal(failed.transportFailure, failed.error, name)
    assert.equal(failed.planningCalls, planningCalls, name)
    assert.equal(fs.existsSync(path.join(output, 'tip/program.vera')), false, name)
  }
  assert.equal(fs.existsSync(failedCapture), false)
}

function checkCliConfiguration(cli) {
  checkSelectorConfiguration(cli)
  checkPlanningFailures(cli)
}

module.exports = {createHomeFixtures, checkWriterConfiguration, checkCliConfiguration}
