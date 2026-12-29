'use strict'
const assert = require('node:assert/strict')
const {execFileSync, spawnSync} = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {setTimeout: delay} = require('node:timers/promises')
const {askCortex} = require('../vera-harness/host-writer')
const {askCortexSelector} = require('../vera-harness/cortex-selector')
const {loadVera} = require('../vera-harness/source-loader')
const {createHomeFixtures, checkWriterConfiguration, checkCliConfiguration} = require('./cortex-config-check')
const {checkArchives} = require('./cortex-archive-check')

const env = {VERA_WRITER: 'cortex', VERA_DEVAGENT_MODEL: 'cortex-light',
  DEVAGENT_BASE_URL: 'https://devagent.example/v1/', DEVAGENT_API_KEY: 'fixture-key'}
const endpoint = 'https://devagent.example/v1/chat/completions'
const project = path.resolve(__dirname, '../..')
const cutoff = 'DevAgent reply exceeded the completion token limit'
const unavailable = 'DevAgent HTTP 503'
const cutoffUsage = {prompt_tokens: 120, completion_tokens: 80, total_tokens: 200}
const filteredTitle = 'Filtered title that must not be stored'

function programVM(source) {
  const {compileVeraSource} = loadVera('VeraCompiler')
  const {VirtualMachine, deserializeVbc2} = loadVera('VeraInterpreter')
  const {UiHostEnvironment} = loadVera('VeraUi')
  return new VirtualMachine(deserializeVbc2(compileVeraSource(source).vbc2), new UiHostEnvironment())
}

async function checkWriterTransport() {
  const completion = {system: 'Plan', user: 'Test request', maxTokens: 700, json: true}
  const originalFetch = global.fetch
  try {
    global.fetch = async () => Response.json({choices: [{finish_reason: 'length', message: {content: 'partial'}}]})
    await assert.rejects(askCortex(env, {...completion, retryCodeOnLength: true}), /completion token limit/)
    await assert.rejects(askCortex(env, {...completion, json: false}), /completion token limit/)
    for (const status of [401, 503]) {
      let cancelled = 0
      global.fetch = async () => new Response(new ReadableStream({
        pull() { assert.fail('Do not read the error response body') },
        cancel() {
          cancelled++
          if (status === 503) throw Error('private cancellation failure')
        },
      }, {highWaterMark: 0}), {status})
      await assert.rejects(askCortex(env, completion), {message: `DevAgent HTTP ${status}`, status})
      assert.equal(cancelled, 1, `release the HTTP ${status} body`)
    }
    global.fetch = async () => new Response(null, {status: 429})
    await assert.rejects(askCortex(env, completion), {message: 'DevAgent HTTP 429', status: 429})

    for (const phase of ['cleanup', 'JSON read']) {
      const controller = new AbortController()
      const reason = Error(`Aborted during ${phase}`)
      const finish = async () => {
        await Promise.resolve()
        controller.abort(reason)
        return {choices: [{finish_reason: 'stop', message: {content: 'complete'}}]}
      }
      global.fetch = async () => phase === 'cleanup'
        ? {ok: false, status: 503, body: {cancel: finish}}
        : {ok: true, json: finish}
      await assert.rejects(askCortex(env, {...completion, signal: controller.signal}), error => error === reason)
    }
  } finally {
    global.fetch = originalFetch
  }
}

const picks = (answers, finish = 'stop') => async () => Response.json({choices: [{finish_reason: finish, message: {content: JSON.stringify({answers})}}]})

async function checkSelectorReplies() {
  const {CustomRequest, verifyRequest, undone} = loadVera('agent/AgentCustom')
  const verification = Object.assign(new CustomRequest(), {needs: ['a tap counter']})
  const {questions: does} = JSON.parse(verifyRequest(verification, ''))
  const questions = JSON.stringify({state: 'A timer.', questions: {
    view: {type: 'choice', criteria: {timer: 'Timer', list: 'List'}},
    live: {type: 'noul'},
    ...does,
  }})
  global.fetch = picks(['timer', false, null])
  const selected = JSON.parse(await askCortexSelector(env, questions))
  assert.equal(selected.calibrated, false)
  assert.equal(selected.answers.view.choice, 'timer')
  assert.equal(selected.answers.live.noul, 0)
  assert.deepEqual(undone(verification, JSON.stringify(selected)), verification.needs, 'abstention must not satisfy verification')
  global.fetch = picks(['unknown', true, 'yes'])
  await assert.rejects(askCortexSelector(env, questions), /Invalid Cortex selector option/)
  global.fetch = picks(['timer'])
  await assert.rejects(askCortexSelector(env, questions), /Incomplete Cortex selector reply/)
  global.fetch = picks(['timer', false, 'yes'], 'length')
  await assert.rejects(askCortexSelector(env, questions), /completion token limit/)
  global.fetch = async () => Response.json({choices: [{finish_reason: 'stop', message: {content: '{"answers":["timer"'}}]})
  await assert.rejects(askCortexSelector(env, questions), /Invalid Cortex selector JSON/)
}

function selectAnswers(request, byKey) {
  global.fetch = async (url, options) => {
    assert.equal(url, endpoint)
    const {questions} = JSON.parse(JSON.parse(options.body).messages[1].content)
    return picks(questions.map(({id}) => byKey[id] ?? null))()
  }
  return askCortexSelector(env, request)
}

async function checkComposition() {
  const {Composition, parseSketch, buildComposeRequest, readComposition} = loadVera('VeraCompose')
  const {AlignResult, buildAlignRequest, readAlignment, applyAlignment} = loadVera('agent/AgentAlign')
  const {BlockRequest, BlockCalls, fillSections} = loadVera('SectionFill')
  const playerScores = 'a table of the players and points I enter'
  const planetFacts = 'reference facts about the planets'
  const prompt = `Show ${playerScores} and ${planetFacts}.`
  const sketch = parseSketch(JSON.stringify({title: 'Tables', ready: [playerScores, planetFacts]}))
  const readyRequest = buildComposeRequest(prompt, sketch)
  const composed = readComposition(await selectAnswers(readyRequest, {
    'ready.0': 'data_table', 'ready.1': 'key_facts', 'whose.1': 'written',
  }), sketch)
  assert.deepEqual(composed.readyKinds, ['', 'key_facts'])
  assert.deepEqual(composed.blocks, ['key_facts'], 'do not substitute static rows for the player scores')
  assert.deepEqual(composed.custom, [playerScores])

  const needs = [playerScores, planetFacts, 'a form for entering scores', 'a breakdown of the entered scores', 'a round timer']
  const kinds = ['data_table', 'key_facts', 'record_log', 'breakdown_table', 'timer']
  const aligned = new Composition(sketch)
  aligned.custom = needs.slice()
  const result = new AlignResult()
  const alignRequest = buildAlignRequest(prompt, needs, kinds)
  readAlignment(await selectAnswers(alignRequest, {
    ...Object.fromEntries(kinds.map((kind, i) => [`need.${i}`, kind])), 'whose.1': 'written',
  }), needs, result, kinds)
  applyAlignment(aligned, result)
  assert.deepEqual(aligned.blocks, ['key_facts', 'record_log', 'breakdown_table', 'timer'])
  assert.deepEqual(result.taken, needs.slice(1))
  assert.deepEqual(aligned.custom, [playerScores], 'leave the score table for real implementation')

  const entryNeeds = needs.slice(2)
  const entryKinds = kinds.slice(2)
  const entries = new Composition(sketch)
  entries.custom = entryNeeds.slice()
  const entryAlignment = new AlignResult()
  const entryRequest = buildAlignRequest(prompt, entryNeeds, entryKinds)
  readAlignment(await selectAnswers(entryRequest, {'need.0': 'record_log', 'need.1': 'breakdown_table', 'need.2': 'timer',
    real_data: null}), entryNeeds, entryAlignment, entryKinds)
  applyAlignment(entries, entryAlignment)
  assert.deepEqual(entries.blocks, entryKinds)
  assert.equal(entries.realData, false, 'entry sections and readers need no search')

  const realPrices = 'a table of actual local grocery prices'
  const pricePrompt = `Show ${realPrices}.`
  const priceSketch = parseSketch(JSON.stringify({title: 'Grocery prices', ready: [realPrices]}))
  const priceNeeds = [realPrices]
  const priceKinds = ['data_table']
  const alignPrices = body => {
    const comp = new Composition(priceSketch)
    comp.custom = priceNeeds.slice()
    const result = new AlignResult()
    readAlignment(body, priceNeeds, result, priceKinds)
    applyAlignment(comp, result)
    return comp
  }
  for (const [key, request, read] of [
    ['ready.0', buildComposeRequest(pricePrompt, priceSketch), body => readComposition(body, priceSketch)],
    ['need.0', buildAlignRequest(pricePrompt, priceNeeds, priceKinds), alignPrices],
  ]) {
    const answers = {[key]: 'data_table', 'whose.0': 'written'}
    const comp = read(await selectAnswers(request, {...answers, real_data: null}))
    assert.deepEqual(comp.blocks, priceKinds, key)
    const blocks = Object.assign(new BlockRequest(), {kinds: comp.blocks, prompt: pricePrompt, realData: comp.realData})
    const calls = new BlockCalls()
    calls.content = async () => assert.fail(`${key}: do not write price rows without a search`)
    assert.match((await fillSections(blocks, calls)).failed, /real data and no search/, key)
    assert.equal(read(await selectAnswers(request, {...answers, real_data: 'false'})).realData, false, key)
  }

  const {composeNeeds} = loadVera('NeedsChoose')
  const {needsOf} = require('../vera-harness/needs-lib')
  const breakdown = 'a breakdown of the expenses I enter by category'
  const taxFacts = 'reference facts about local sales tax rates'
  for (const withFacts of [false, true]) {
    const logPrompt = `Log my expenses and show ${breakdown}${withFacts ? ` and ${taxFacts}` : ''}.`
    const plan = JSON.stringify(needsOf({title: 'Expenses',
      list: {label: 'Expenses', text: 'Category', number: 'Amount', measure: 'money', unit: '$'},
      ready: withFacts ? [breakdown, taxFacts] : [breakdown]}))
    const answers = {'list.part': 'record_log', 'ready.0': 'data_table', 'whose.0': 'written', real_data: null}
    if (withFacts) Object.assign(answers, {'ready.1': 'key_facts', 'whose.1': 'written'})
    const {composition: comp, note} = await composeNeeds(logPrompt, async () => plan, body => selectAnswers(body, answers))
    assert.ok(comp, note)
    assert.deepEqual(comp.blocks, withFacts ? ['breakdown_table', 'key_facts', 'record_log'] : ['breakdown_table', 'record_log'])
    const request = Object.assign(new BlockRequest(), {kinds: comp.blocks, prompt: logPrompt, realData: comp.realData})
    const calls = new BlockCalls()
    if (withFacts) calls.content = async () => assert.fail('Do not write tax facts without a search')
    const fill = await fillSections(request, calls)
    if (withFacts) assert.match(fill.failed, /real data and no search/)
    else assert.equal(fill.failed, '', 'the expense breakdown reads the log and needs no search')
  }

  // Older Jev replies may omit ownership and grounding answers entirely.
  const choice = {choice: 'key_facts', confidence: 1}
  const legacyReady = readComposition(JSON.stringify({answers: {'ready.1': choice}}), sketch)
  assert.deepEqual(legacyReady.blocks, ['key_facts'])
  assert.equal(legacyReady.realData, false)
  const legacy = new AlignResult()
  readAlignment(JSON.stringify({answers: {'need.0': choice}}), [planetFacts], legacy, kinds)
  assert.equal(legacy.asked[0].kind, 'key_facts')
  assert.equal(legacy.realData, false)
}

async function checkTimerUnits() {
  const {parseSketch, buildComposeRequest, readComposition, assembleProgram} = loadVera('VeraCompose')
  const {composeNeeds} = loadVera('NeedsChoose')
  const {needsOf} = require('../vera-harness/needs-lib')
  const {encodeRuntimeValue} = loadVera('VeraInterpreter')
  const {decodeVeraUi} = loadVera('VeraUi')
  const find = (node, kind, label) => node.kind === kind && node.label === label ? node :
    node.children.map(child => find(child, kind, label)).find(Boolean)
  const count = {kind: 'count', measure: 'seconds', value: 30, min: 1, max: 180}
  const choiceLength = options => ({kind: 'choice', measure: 'number', value: 0, options})
  const boundary = limit => choiceLength([{label: 'Short', value: 5}, {label: 'Long', value: limit}])
  const smallSeconds = {...choiceLength([{label: 'Short', value: 10}, {label: 'Long', value: 30}]), unit: 'seconds'}
  const largeMinutes = {...choiceLength([{label: 'Short', value: 180}, {label: 'Long', value: 240}]), unit: 'minutes'}
  const minuteLabels = {...choiceLength([{label: '1 minute', value: 60}, {label: '5 minutes', value: 300}]), unit: 'minutes', value: 1}
  const fractionalLabels = {...minuteLabels, options: [{label: '1.5 min', value: 90}, {label: '5 min', value: 300}]}
  const embeddedMinutes = {...choiceLength([{label: 'Short (5 min)', value: 300}, {label: 'Long (10 min)', value: 600}]), unit: 'minutes'}
  const dashSeparatedMinutes = {...choiceLength([{label: 'Short — 5 min', value: 300}, {label: 'Long — 10 min', value: 600}]), unit: 'minutes'}
  const hyphenatedMinutes = {...choiceLength([{label: '5-minute timer', value: 300}, {label: '10-minute timer', value: 600}]),
    unit: 'minutes'}
  const mixedLabels = {...embeddedMinutes, options: [{label: 'Quick (30 s)', value: 30}, ...embeddedMinutes.options]}
  const fractionalMixedLabels = {...embeddedMinutes, options: [{label: 'Quick (1.25 seconds)', value: 1.25},
    {label: 'Long (.25 HR)', value: 900}]}
  const withShortLabel = label => ({...embeddedMinutes, options: [{label, value: 300}, embeddedMinutes.options[1]]})
  const secondsCount = {...choiceLength([{label: '10 seconds', value: 10}, {label: '30 seconds', value: 30}]), unit: 'seconds', measure: 'count'}
  const unmarkedSeconds = choiceLength([{label: '30 seconds', value: 30}, {label: '60 seconds', value: 60}])
  const mixedMinuteMeasure = {...choiceLength([{label: 'Short (1 s)', value: 1}, {label: 'Long (1 min)', value: 60}]), measure: 'minutes'}
  const storedMinute = {...mixedMinuteMeasure, value: 1}
  const startMinute = {prompt: 'Start at 1 minute', index: 0, figure: '1:00'}
  const extraMinute = {id: 'extraMinute', label: 'Extra minute', measure: 'minutes', value: 1}
  for (const [name, input, unit, seconds, start, figureText, written] of [
    ['planned seconds', count, null, 30],
    ['planned minutes', {...count, measure: 'minutes', value: 121}, null, 7260],
    ['planned hours', {...count, measure: 'number', unit: 'hours', value: 2}, null, 7200],
    ['selector override', count, 'minutes', 1800],
    ['not a length', count, 'neither', 300],
    ['choice explicitly in seconds', smallSeconds, null, 10],
    ['choice in s', {...smallSeconds, unit: 's'}, null, 10],
    ['choice in sec with whitespace and mixed case', {...smallSeconds, unit: ' Sec '}, null, 10],
    ['choice explicitly in large minutes', largeMinutes, null, 10800],
    ['choice in min', {...largeMinutes, unit: 'min'}, null, 10800],
    ['choice in mins with whitespace and mixed case', {...largeMinutes, unit: ' MinS '}, null, 10800],
    ['choice labelled in minutes but stored in seconds', minuteLabels, null, 300],
    ['minute measure with options stored in seconds', {...minuteLabels, measure: 'minutes'}, null, 300],
    ['whole-minute selection alongside fractional label stored in seconds', fractionalLabels, null, 300],
    ['fractional-minute selection with mixed-case unit and label', {...fractionalLabels, unit: ' MinS ', value: 0,
      options: [{label: ' 1.5 MIN ', value: 90}, fractionalLabels.options[1]]}, null, 90],
    ['fractional-minute labels with minute measure stored in seconds', {...fractionalLabels, measure: 'minutes'}, null, 300],
    ['fractional-minute labels stored in minutes', {...fractionalLabels, value: 0,
      options: [{label: '1.5 min', value: 1.5}, {label: '5 min', value: 5}]}, null, 90],
    ['short embedded duration stored in seconds', embeddedMinutes, null, 300],
    ['long embedded duration stored in seconds', {...embeddedMinutes, value: 1}, null, 600],
    ['short duration after a title dash is stored in seconds', dashSeparatedMinutes, null, 300],
    ['long duration after a title dash is stored in seconds', {...dashSeparatedMinutes, value: 1}, null, 600],
    ['a spaced em dash between numbers still marks a range', withShortLabel('Short (3 — 5 min)'), null, 18000],
    ['a title dash cannot hide the start of a range', withShortLabel('Short — 5 min — 10'), null, 18000],
    ['a title dash cannot hide a minus sign', withShortLabel('Short — −5 min'), null, 18000],
    ['an em dash attached to the number is not a title separator', withShortLabel('Short —5 min'), null, 18000],
    ['short hyphenated duration stored in seconds', hyphenatedMinutes, null, 300],
    ['long hyphenated duration stored in seconds', {...hyphenatedMinutes, value: 1}, null, 600],
    ['explicit minutes override hyphenated duration inference', hyphenatedMinutes, 'minutes', 18000],
    ['omitted unit answer does not infer seconds from embedded hyphenated labels',
      {...withShortLabel('Short (5-minute timer)'), measure: 'minutes'}, undefined, 18000],
    ['hyphenated label cannot match a range endpoint', withShortLabel('3-5-minute timer'), null, 18000],
    ['hyphenated label cannot match the start of a range', withShortLabel('5-minute to 10'), null, 18000],
    ['hyphenated negative duration is not positive', withShortLabel('-5-minute timer'), null, 18000],
    ['hyphenated negative duration with a spaced minus is not positive', withShortLabel('Short (− 5-minute timer)'), null, 18000],
    ['ambiguous hyphenated label on an unselected option keeps minutes',
      {...withShortLabel('5-minute or 10-minute timer'), value: 1}, null, 36000],
    ['seconds option alongside minute labels', mixedLabels, null, 30],
    ['short minute option alongside seconds label', {...mixedLabels, value: 1}, null, 300],
    ['long minute option alongside seconds label', {...mixedLabels, value: 2}, null, 600],
    ['fractional seconds alongside fractional hours', fractionalMixedLabels, null, 1.25],
    ['fractional hour option stored in seconds', {...fractionalMixedLabels, value: 1}, null, 900],
    ['mismatched seconds label on an unselected option keeps minutes', {...mixedLabels, value: 2,
      options: [{label: 'Quick (31 s)', value: 30}, ...embeddedMinutes.options]}, null, 36000],
    ['embedded fractional minutes stored in seconds', {...embeddedMinutes,
      options: [{label: 'Quick (1.5 MIN)', value: 90}, {label: 'Faster: .5 min', value: 30}]}, null, 90],
    ['embedded durations stored in minutes', {...embeddedMinutes, value: 1,
      options: [{label: 'Short (5 min)', value: 5}, {label: 'Long (10 min)', value: 10}]}, null, 600],
    ['embedded label cannot match a suffix of a decimal', withShortLabel('Short (1.5 min)'), null, 18000],
    ['embedded label cannot match a suffix after a decimal comma', withShortLabel('Short (1,5 min)'), null, 18000],
    ['embedded label cannot match a suffix of an integer', withShortLabel('Short (15 min)'), null, 18000],
    ['embedded label cannot match a suffix of a fraction', withShortLabel('Short (1/5 min)'), null, 18000],
    ['embedded label cannot match a range endpoint', withShortLabel('Short (3 – 5 min)'), null, 18000],
    ['embedded label cannot match the start of a range', withShortLabel('Short (5 min to 10)'), null, 18000],
    ['embedded label with multiple minute durations is ambiguous', withShortLabel('5 min work / 10 min rest'), null, 18000],
    ['an ambiguous unselected option prevents inferring seconds', {...withShortLabel('Short (1 hr 5 min)'), value: 1}, null, 36000],
    ['explicit minutes override embedded duration inference', embeddedMinutes, 'minutes', 18000],
    ['omitted unit answer keeps the legacy sketch parsing of embedded labels', {...embeddedMinutes, measure: 'minutes'}, undefined, 18000],
    ['omitted unit answer keeps the legacy sketch parsing of leading labels', {...minuteLabels, measure: 'minutes'}, undefined, 300],
    ['count choice explicitly in seconds', secondsCount, null, 10],
    ['choice with seconds labels and no unit', unmarkedSeconds, null, 30],
    ['second option with seconds labels and no unit', {...unmarkedSeconds, value: 1}, null, 60],
    ['requested minute uses the raw seconds for the choice, figure and clock', mixedMinuteMeasure, null, 60, {...startMinute, index: 1}],
    ['no option at the requested length keeps the planned choice', mixedMinuteMeasure, null, 1,
      {prompt: 'Start at 60 minutes', index: 0, figure: '0:01'}],
    ['omitted unit keeps the minute measure and its initial choice', mixedMinuteMeasure, undefined, 60, startMinute],
    ['explicit minutes keeps the minute measure and its initial choice', mixedMinuteMeasure, 'minutes', 60, startMinute],
    ['adding a minute to a choice resolved as 60 seconds', storedMinute, null, 60, null, '2:00'],
    ['explicit minutes preserves addition in minutes', storedMinute, 'minutes', 3600, null, '1:01:00'],
    ['converting after mixed-unit addition does not fix it', storedMinute, null, 60, null, null,
      {formula: '(len + extraMinute) * 60', result: 3660}],
    ['converting after mixed-unit subtraction does not fix it', storedMinute, null, 60, null, null,
      {formula: '(len - extraMinute) * 60', result: 3540, pick: 'subtract:len:extraMinute',
        means: 'the selected duration less one minute'}],
    ['explicit conversion before adding gives two minutes', storedMinute, null, 60, null, '2:00',
      {formula: 'len + extraMinute * 60', result: 120}],
    ['written addition in resolved seconds gives two minutes', storedMinute, null, 60, null, '2:00',
      {formula: 'len + extraMinute', result: 120, pick: 'unavailable',
        operand: {...extraMinute, measure: 'seconds', value: 60}}],
    ['written percentage rounds down in resolved seconds', storedMinute, null, 60, null, '0:19',
      {formula: 'floor(len * rate / 100)', result: 19, pick: 'percent_of:len:rate',
        operand: {id: 'rate', label: 'Rate', measure: 'percent', value: 33},
        label: 'Partial duration', means: '33 percent of the selected duration, rounded down to whole seconds'}],
    ['selector overrides explicit choice unit', {...smallSeconds, unit: 's'}, 'minutes', 600],
    ['legacy omission preserves numeric choice', largeMinutes, undefined, 180],
    ['legacy omission does not infer a choice unit from s', {...smallSeconds, unit: 's'}, undefined, 10],
    ['choice with minute labels', choiceLength([{label: '5 min', value: 5}, {label: '10 min', value: 10}]), null, 300],
    // The selected option stays at 5; the largest option determines the unit.
    ['choice with maximum 120', boundary(120), null, 300],
    ['choice with maximum 121', boundary(121), null, 5],
  ]) {
    const sketch = {title: 'Timer', inputs: [{id: 'len', label: 'Length', ...input}],
      countdown: {label: 'Timer', length: 'len'}}
    const hasFigure = figureText !== undefined
    const figureLabel = written?.label ?? 'Total duration'
    if (hasFigure) {
      const operand = written?.operand ?? extraMinute
      sketch.constants = [operand]
      sketch.values = [{id: 'combined', label: figureLabel, means: written?.means ?? 'the selected duration plus one minute',
        format: 'seconds'}]
      if (written) Object.assign(sketch.values[0], {formula: written.formula,
        example: {given: {len: 60, [operand.id]: operand.value}, result: written.result}})
    }
    const choose = request => {
      const questions = Object.keys(JSON.parse(request).questions)
      assert.ok(questions.includes('countdown.length'), name)
      if (input.unit !== 'hours') assert.ok(questions.includes('unit.len'), name)
      const choices = {'countdown.length': 'len'}
      if (start) choices['expr.chosen'] = 'copy:len:'
      if (hasFigure) choices['expr.combined'] = written?.pick ?? 'add:len:extraMinute'
      if (written) {
        assert.ok(questions.includes('written.combined'), name)
        choices['written.combined'] = 'right'
      }
      if (unit !== undefined) return selectAnswers(request, {...choices, 'unit.len': unit})
      return JSON.stringify({answers: Object.fromEntries(Object.entries(choices).map(([key, choice]) => [key, {choice}]))})
    }
    let comp, source
    if (start) {
      sketch.values = [{id: 'chosen', label: 'Selected duration', means: 'the length selected', format: 'seconds'}]
      const built = await composeNeeds(start.prompt, async () => JSON.stringify(needsOf(sketch)), choose)
      assert.ok(built.source, `${name}: ${built.note}`)
      comp = built.composition
      source = built.source
    } else {
      const timer = parseSketch(JSON.stringify(sketch))
      comp = readComposition(await choose(buildComposeRequest('Set a countdown', timer)), timer)
      source = assembleProgram(comp)
    }
    assert.equal(comp.countdownFrom === 'len', unit !== 'neither', name)
    const vm = programVM(source)
    const state = vm.execute('init')
    assert.deepEqual(encodeRuntimeValue(vm.execute('countdownSeconds', [state])), ['n', seconds], name)
    if (start || hasFigure) {
      const [view] = decodeVeraUi(vm.execute('view', [state]))
      if (start) {
        assert.equal(find(view, 'select', 'Length')?.eventValue, start.index, name)
        assert.equal(find(view, 'stat', 'Selected duration')?.text, start.figure, name)
      } else {
        const stat = find(view, 'stat', figureLabel)
        if (figureText === null || (unit === null && written === undefined && stat === undefined)) {
          assert.equal(stat, undefined, name)
          assert.ok(comp.custom.some(need => need.startsWith(`the figure "${figureLabel}":`)), `${name}: missing formula fallback`)
        } else {
          assert.equal(stat?.text, figureText, name)
        }
      }
    }
  }
}

function writeProviderFixture(dir, homeRequests) {
  const harness = path.join(project, 'tools/vera-harness')
  const fixture = path.join(harness, 'compose/tip')
  const plan = require('../vera-harness/needs-lib').asPlan(fs.readFileSync(path.join(fixture, 'sketch.json'), 'utf8'))
  const jev = fs.readFileSync(path.join(fixture, 'jev-answer.json'), 'utf8')
  const counter = JSON.parse(plan)
  counter.needs.push({type: 'other', what: 'a tap counter'})
  const counterPlan = JSON.stringify(counter)
  const section = `<classes>
</classes>
<fields>
c_count: number = 0
</fields>
<functions>
function c_bump(state: AppState, value: number): AppState {
  return {c_count: state.c_count + 1__PASSTHROUGH__};
}
</functions>
<view>
sections.push(ui.Section("content", "", "", [ui.Button("primary", "Count " + ui.numberToString(state.c_count), "c_bump", 0, true)]));
</view>`
  const preload = path.join(dir, 'providers.cjs')
  const data = {homeRequests, plan, counterPlan, section, jev, cutoffUsage, filteredTitle,
    fallback: {url: endpoint, key: env.DEVAGENT_API_KEY, model: env.VERA_DEVAGENT_MODEL},
    archiveModule: path.join(__dirname, 'cortex-archive-check.js')}
  // Run the same offline provider in CLI and Playground child processes.
  fs.writeFileSync(preload, `(${installProviderFixture})(${JSON.stringify(data)})\n`)
  return preload
}

function installProviderFixture({homeRequests, fallback, plan, counterPlan, section, jev, cutoffUsage, filteredTitle, archiveModule}) {
  const assert = require('node:assert/strict')
  const fixture = process.env.VERA_CORTEX_FIXTURE
  const expected = homeRequests[process.env.VERA_CORTEX_HOME_CASE] || fallback
  const recorded = JSON.parse(jev).answers
  const completion = (content, finish = 'stop') => Response.json({choices: [{finish_reason: finish, message: {content}}]})
  const archive = require(archiveModule).archiveReplies(fixture, completion)
  if (archive?.rewrite) process.umask(0o022)
  let codeCalls = 0, planCalls = 0
  const failedPlanning = fixture === 'plan-http' || fixture === 'plan-config'
  const localUnavailable = fixture === 'local-unavailable'
  const requests = []
  if (failedPlanning || localUnavailable) process.on('exit', () => {
    assert.deepEqual(requests, fixture === 'plan-http' || localUnavailable ? [expected.url] : [])
  })
  const [catalogueTask, catalogueFinish] = (fixture || '').split(':')
  const catalogue = catalogueTask === 'content' || catalogueTask === 'catalogue-hole'
  const catalogueAsks = []
  const noRequests = fixture === 'no-requests'
  let requested = false
  if (noRequests) process.on('exit', () => assert.equal(requested, false, 'Unexpected provider request'))
  if (catalogue) process.on('exit', () => {
    assert.deepEqual(catalogueAsks, catalogueTask === 'content' ? ['content'] : ['content', 'catalogue-hole'])
  })
  const stoppedSection = () => {
    assert.ok(++codeCalls <= 2, 'The second section should be usable')
    return codeCalls === 1 ? section.slice(0, section.indexOf('</view>')) : section
  }
  global.fetch = async (url, options) => {
    requested = true
    assert.ok(!noRequests, 'Unexpected provider request')
    if (failedPlanning || localUnavailable) requests.push(url)
    if (failedPlanning) return new Response('private response body', {status: 401})
    if (url === 'http://llama.example/tokenize') return Response.json({tokens: [1]})
    if (url === 'http://llama.example/completion') {
      if (archive?.rewrite) {
        const user = /<\|im_start\|>user\n([\s\S]*?)<\|im_end\|>/.exec(JSON.parse(options.body).prompt)?.[1]
        assert.ok(user, 'Expected a user message in the local rewrite prompt')
        return archive.rewrite(user, content => Response.json({content, stop_type: 'stop'}))
      }
      assert.equal(fixture, 'local')
      assert.equal(JSON.parse(options.body).temperature, 0.3)
      return Response.json({content: stoppedSection(), stop_type: 'stop'})
    }
    if (url === 'http://127.0.0.1:1234/v1/chat/completions') {
      const body = JSON.parse(options.body)
      assert.equal(body.model, 'local-test')
      if (archive?.rewrite) return archive.rewrite(body.messages[1].content, content =>
        Response.json({model: body.model, choices: [{finish_reason: 'stop', message: {content}}]}))
      assert.equal(fixture, 'coder')
      assert.equal(body.temperature, 0.3)
      return Response.json({model: body.model, choices: [{finish_reason: 'stop', message: {content: stoppedSection()}}]})
    }
    if (url === 'https://api.deepseek.com/chat/completions') {
      const body = JSON.parse(options.body)
      const planning = Object.hasOwn(body, 'response_format')
      assert.equal(options.headers.Authorization, 'Bearer fixture-deepseek')
      if (archive?.rewrite) return archive.rewrite(body.messages[1].content, completion,
        status => Response.json({error: 'unavailable'}, {status}))
      assert.ok(fixture === 'deepseek' || (planning && ['local', 'coder'].includes(fixture)))
      assert.equal(body.temperature, planning ? 0 : 0.3)
      return completion(planning ? counterPlan : stoppedSection())
    }
    if (url === 'https://api.typesafe.ai/v1/systemone') {
      assert.equal(options.headers.Authorization, 'Bearer fixture-jev')
      return archive?.judge?.(JSON.parse(options.body)) ?? new Response(jev)
    }
    assert.equal(url, expected.url)
    const body = JSON.parse(options.body)
    assert.equal(options.headers.Authorization, 'Bearer ' + expected.key)
    assert.equal(options.redirect, 'error')
    assert.equal(body.model, expected.model)
    assert.equal(body.messages[0].role, 'developer')
    assert.ok(body.max_completion_tokens > 0)
    for (const key of ['max_tokens', 'thinking', 'temperature', 'response_format']) assert.ok(!Object.hasOwn(body, key), key)
    assert.equal(body.reasoning_effort, 'low')
    if (body.messages[0].content.includes('decision backend')) {
      const {state, questions} = JSON.parse(body.messages[1].content)
      if (archive?.verify) return archive.verify(state, questions)
      const answers = questions.map(q => {
        if (catalogue) {
          if (q.id === 'clock.part') return 'timer'
          if (q.id === 'countdown.length') return 'brewTime'
          if (q.id === 'section1.timer.finish_action') return true
          return null
        }
        if (q.id.startsWith('does.')) return state.includes('function c_bump(') ? 'yes' : null
        return q.type === 'noul' ? null : recorded[q.id]?.choice ?? null
      })
      return completion(JSON.stringify({answers}))
    }
    if (body.messages[0].content.endsWith('Return only a JSON object.')) {
      if (catalogue) return completion(JSON.stringify({title: 'Tea Timer',
        constants: [{id: 'brewTime', label: 'Brew time', value: 240, measure: 'seconds'}],
        needs: [{type: 'countdown', label: 'Brewing time left', length: 'brewTime'}]}))
      if (archive?.plan) return archive.plan(body.messages[0].content, body.messages[1].content, plan, counterPlan)
      if (fixture === 'plan-cutoff') return completion(plan, 'length')
      if (fixture === 'plan-retry') {
        assert.ok(++planCalls <= 2, 'The second plan should be usable')
        // A transport-successful but malformed reply makes the real planner ask again.
        return completion(planCalls === 1 ? '{"title":' : plan)
      }
      return completion(fixture && !localUnavailable ? counterPlan : plan)
    }
    if (catalogue) {
      let task, reply
      if (body.messages[0].content.startsWith('Write the display text for a screen')) {
        task = 'content'
        assert.match(body.messages[0].content, /section1_presets/)
        reply = {title: 'Tea Timer', section1_presets: [['Tea', 240]]}
      } else {
        task = 'catalogue-hole'
        // Content numbers catalogue sections alone; holes count the composed screen's parts first.
        const hole = /^Functions to write:\n"(whenFinished\d+)": function \1\(pick: number\): number/.exec(body.messages[1].content)
        assert.ok(hole, 'Expected the timer finish-action hole')
        reply = {holes: {[hole[1]]: 'return 999;'}}
      }
      catalogueAsks.push(task)
      if (task !== catalogueTask) return completion(JSON.stringify(reply))
      if (catalogueFinish === 'null') return Response.json(null)
      if (catalogueFinish === 'content_filter') reply.title = filteredTitle
      const content = catalogueFinish === 'stop' ? '  ' : JSON.stringify(reply)
      const completionTokens = body.max_completion_tokens
      return Response.json({choices: [{finish_reason: catalogueFinish, message: {content}}], usage: {
        prompt_tokens: 120, completion_tokens: completionTokens, total_tokens: 120 + completionTokens,
        completion_tokens_details: {reasoning_tokens: 4096},
      }})
    }
    if (archive?.rewrite) return archive.rewrite(body.messages[1].content)
    if (archive) return archive.write(body.messages[1].content, section)
    if (fixture === 'stop') return completion(stoppedSection())
    const failedRetry = fixture === 'retry-http'
    assert.ok(fixture === 'retry' || failedRetry)
    // Even a compilable section with closing tags is not safe to serve on a length stop.
    if (++codeCalls === 1) {
      const content = section.replace('state.c_count + 1', 'state.c_count + 2')
      if (failedRetry) return Response.json({choices: [{finish_reason: 'length', message: {content}}],
        usage: cutoffUsage})
      return completion(content, 'length')
    }
    assert.equal(codeCalls, 2)
    return failedRetry ? new Response('private response body', {status: 503}) : completion(section)
  }
}

function createCli(dir, emptyHome, preload) {
  const offlineEnv = {ARKESTR_API_KEY: '', DEEPSEEK_API_KEY: '', EXA_API_KEY: '', VERA_CODER_PROVIDER: '', VERA_CODER_MODE: '',
    VERA_LAYA_CLI: path.join(dir, 'no-local-selector'), VERA_LAYA_MANIFEST: path.join(dir, 'no-local-manifest.json')}
  const fixtureEnv = {...offlineEnv, ...env, HOME: emptyHome, TYPESAFE_API_KEY: '', VERA_SELECTOR: 'cortex',
    VERA_HOST_ENV_RESOLVED: '', VERA_CORTEX_FIXTURE: '', VERA_CORTEX_HOME_CASE: '', NODE_OPTIONS: `--require="${preload}"`}
  const runEnv = {...process.env, ...fixtureEnv, TYPESAFE_API_KEY: 'fixture-jev', VERA_SELECTOR: ''}
  const cli = path.join(project, 'tools/vera-harness/agent-run.js')
  const options = overrides => ({cwd: project, env: {...runEnv, ...overrides}, timeout: 20000})
  const runCli = (overrides, ...args) => execFileSync(process.execPath, [cli, ...args], options(overrides))
  const spawnCli = (overrides, ...args) => spawnSync(process.execPath, [cli, ...args], {...options(overrides), encoding: 'utf8'})
  return {runCli, spawnCli, fixtureEnv}
}

function checkSharedPlanning({dir, runCli}) {
  const planFile = path.join(dir, 'plan.json')
  const out = path.join(dir, 'cli')
  runCli({}, '-s', 'cloud', '-o', out, '--capture-plan', planFile, 'tip')
  const artifact = JSON.parse(fs.readFileSync(planFile, 'utf8'))
  assert.equal(artifact.valid, true)
  assert.equal(artifact.provider, 'DevAgent')
  assert.equal(artifact.model, 'cortex-light')
  assert.equal(artifact.planningCalls, 1)
  runCli({}, '-s', 'cloud', '-r', '-o', out, '--shared-plan', planFile, 'tip')
  const result = JSON.parse(fs.readFileSync(path.join(out, 'tip/result.json'), 'utf8'))
  assert.equal(result.served, true, JSON.stringify(result))
  assert.equal(result.planningCalls, 0)
  const base = fs.readFileSync(path.join(out, 'tip/program.vera'), 'utf8')
  assert.ok(base.trim())
  const cortexOut = path.join(dir, 'cli-cortex')
  runCli({TYPESAFE_API_KEY: '', VERA_CORTEX_FIXTURE: 'plan-retry'}, '-r', '-s', 'cortex', '-o', cortexOut, 'tip')
  const cortexResult = JSON.parse(fs.readFileSync(path.join(cortexOut, 'tip/result.json'), 'utf8'))
  assert.equal(cortexResult.served, true, JSON.stringify(cortexResult))
  assert.equal(cortexResult.planningCalls, 2, 'both the malformed plan and its replacement count')
  return {prompt: artifact.prompt, base}
}

function checkSectionWriters({dir, runCli, spawnCli, homes}, counterInput) {
  const {SECTION_TOKENS, SCREEN_TOKENS} = loadVera('agent/AgentCustom')
  const {decodeRuntimeValue} = loadVera('VeraInterpreter')
  const {legacyEnv, emptyHome} = homes
  const noTemperatureOut = path.join(dir, 'cli-reject-temperature')
  const noTemperature = spawnCli({VERA_CORTEX_FIXTURE: 'no-requests'}, '-s', 'cortex', '-o', noTemperatureOut, '-t', '0', 'tip')
  assert.equal(noTemperature.status, 1, noTemperature.stderr)
  assert.match(noTemperature.stderr, /-t is not supported by the Cortex writer/)
  assert.doesNotMatch(noTemperature.stderr, /Unexpected provider request/)
  assert.equal(fs.existsSync(noTemperatureOut), false)

  const localArgs = ['--local', 'http://llama.example', '--local-requests', 'v1', '-t', '0.3']
  const coderArgs = ['--coder', 'local', '--coder-base', 'http://127.0.0.1:1234/v1', '--coder-model', 'local-test', '-t', '0.3']
  for (const [mode, overrides, args, selectorArgs = ['-s', 'cortex']] of [
    ['retry', {}, []],
    ['stop', {}, []],
    ['local', {}, localArgs],
    ['coder', {}, coderArgs],
    ['deepseek', {VERA_WRITER: 'deepseek', ARKESTR_API_KEY: 'fixture-deepseek'}, ['-t', '0.3']],
    ['legacy-cloud', {...legacyEnv, HOME: emptyHome, VERA_CORTEX_FIXTURE: 'deepseek'}, ['-t', '0.3'], []],
    ['legacy-llama', {...legacyEnv, VERA_CORTEX_FIXTURE: 'local'}, localArgs, ['-s', 'cloud']],
    ['legacy-coder', {...legacyEnv, VERA_CORTEX_FIXTURE: 'coder', VERA_CODER_PROVIDER: 'cloud'}, coderArgs, ['-s', 'cloud']],
  ]) {
    const output = path.join(dir, 'cli-' + mode)
    runCli({VERA_CORTEX_FIXTURE: mode, ...overrides}, ...selectorArgs, '-i', counterInput, '-o', output, ...args)
    const read = file => fs.readFileSync(path.join(output, 'request', file), 'utf8')
    const built = JSON.parse(read('result.json'))
    assert.equal(built.transportFailure, selectorArgs.length ? '' : undefined, JSON.stringify(built))
    if (mode === 'legacy-cloud') assert.equal(fs.existsSync(path.join(output, 'request/selector-events.jsonl')), false)
    assert.equal(built.served, true, JSON.stringify(built))
    assert.equal(built.custom.failed, '', JSON.stringify(built))
    const vm = programVM(read('program.vera'))
    const next = vm.execute('c_bump', [vm.execute('init'), decodeRuntimeValue(['n', 0])])
    assert.equal(next.fields.get('c_count').value, 1)
    const asks = read('asks.jsonl').trim().split('\n').map(line => JSON.parse(line)).filter(entry => entry.kind === 'ask')
    assert.equal(built.custom.attempts, 2, mode)
    // The typed writer reports stop for every backend; only an actual cutoff needs extra room.
    const secondBudget = mode === 'retry' ? SCREEN_TOKENS : SECTION_TOKENS
    assert.deepEqual(asks.map(entry => [entry.finish, entry.budget]),
      [[mode === 'retry' ? 'length' : 'stop', SECTION_TOKENS], ['stop', secondBudget]], mode)
    if (mode === 'retry') assert.equal(asks[0].reply, null, 'the cutoff must not be logged as usable code')
    if (mode === 'retry' || mode === 'stop') {
      assert.ok(asks.every(entry => !Object.hasOwn(entry, 'temperature') && !entry.error), mode)
    } else {
      assert.deepEqual(asks.map(entry => entry.temperature), [0.3, 0.3], mode)
    }
  }
}

function checkExhaustedRetry({dir, runCli}, counterInput) {
  const {SECTION_TOKENS, SCREEN_TOKENS} = loadVera('agent/AgentCustom')
  const retryFailureOut = path.join(dir, 'cli-retry-http')
  runCli({VERA_CORTEX_FIXTURE: 'retry-http'}, '-s', 'cortex', '-i', counterInput, '-o', retryFailureOut)
  const failedRequest = path.join(retryFailureOut, 'request')
  const failedRetry = JSON.parse(fs.readFileSync(path.join(failedRequest, 'result.json'), 'utf8'))
  assert.equal(failedRetry.error, unavailable)
  assert.equal(failedRetry.transportFailure, unavailable)
  assert.equal(fs.existsSync(path.join(failedRequest, 'program.vera')), false)
  const failedAsks = fs.readFileSync(path.join(failedRequest, 'asks.jsonl'), 'utf8').trim().split('\n')
    .map(line => JSON.parse(line)).filter(entry => entry.kind === 'ask')
  assert.deepEqual(failedAsks.map(({label, task, budget, finish, reply, error}) => [label, task, budget, finish, reply, error]), [
    ['request', 'section', SECTION_TOKENS, 'length', null, undefined],
    ['request', 'section', SCREEN_TOKENS, undefined, undefined, unavailable],
  ])
  assert.deepEqual(failedAsks[0].usage, cutoffUsage)
  // Capturing just a plan, unlike a new generation, does not own the writer's journal.
  const journal = path.join(failedRequest, 'asks.jsonl')
  const lastGeneration = fs.readFileSync(journal, 'utf8')
  runCli({VERA_CORTEX_FIXTURE: 'plan-http'}, '--capture-plan', path.join(dir, 'failed-retry-plan.json'), '-i', counterInput, '-o', retryFailureOut)
  assert.equal(fs.readFileSync(journal, 'utf8'), lastGeneration)
  // A planning refusal clears this run's journal without truncating another archive's hard link.
  const savedGeneration = path.join(dir, 'saved-generation.jsonl')
  fs.chmodSync(journal, 0o660)
  fs.linkSync(journal, savedGeneration)
  runCli({VERA_CORTEX_FIXTURE: 'plan-http'}, '-s', 'cortex', '-i', counterInput, '-o', retryFailureOut)
  assert.equal(JSON.parse(fs.readFileSync(path.join(failedRequest, 'result.json'), 'utf8')).error, 'DevAgent HTTP 401')
  assert.equal(fs.readFileSync(journal, 'utf8'), '')
  assert.equal(fs.readFileSync(savedGeneration, 'utf8'), lastGeneration)
  assert.equal(fs.statSync(journal).mode & 0o777, 0o660)
}

function checkCatalogueReplies({dir, runCli}) {
  const catalogueInput = path.join(dir, 'catalogue.json')
  fs.writeFileSync(catalogueInput, JSON.stringify({prompt: 'Make a four-minute tea timer that vibrates when it ends.'}))
  for (const [task, budget, finish] of [
    ['content', 380, 'length'], ['catalogue-hole', 500, 'length'],
    ['content', 380, 'content_filter'], ['catalogue-hole', 500, 'stop'], ['content', 380, null],
  ]) {
    const fixture = task + ':' + finish
    const output = path.join(dir, 'cli-cutoff-' + task + '-' + finish)
    runCli({VERA_CORTEX_FIXTURE: fixture}, '-r', '-s', 'cortex', '-i', catalogueInput, '-o', output)
    const request = path.join(output, 'request')
    const result = JSON.parse(fs.readFileSync(path.join(request, 'result.json'), 'utf8'))
    const error = finish === 'length' ? cutoff : 'DevAgent returned no complete text'
    assert.equal(result.error, error, fixture)
    assert.equal(result.transportFailure, error, fixture)
    assert.equal(fs.existsSync(path.join(request, 'program.vera')), false, fixture)
    const journal = fs.readFileSync(path.join(request, 'asks.jsonl'), 'utf8')
    const asks = journal.trim().split('\n').map(line => JSON.parse(line)).filter(entry => entry.kind === 'ask')
    assert.deepEqual(asks.map(entry => entry.task), task === 'content' ? ['content'] : ['content', 'catalogue-hole'])
    if (task === 'catalogue-hole') {
      assert.equal(asks[0].finish, 'stop', 'Content must complete before asking for the hole')
      assert.equal(asks[0].error, undefined)
    }
    const last = asks.at(-1)
    assert.deepEqual([last.label, last.budget, last.error], ['request', budget, error], fixture)
    if (finish === null) {
      assert.equal(last.finish, undefined, fixture)
      assert.equal(last.usage, undefined, fixture)
    } else {
      assert.deepEqual([last.provider, last.model, last.finish], ['DevAgent', 'cortex-light', finish], fixture)
      assert.deepEqual(last.usage, {prompt_tokens: 120, completion_tokens: budget + 4096, total_tokens: 120 + budget + 4096,
        completion_tokens_details: {reasoning_tokens: 4096}}, fixture)
    }
    assert.equal(Object.hasOwn(last, 'reply'), false, fixture)
    if (finish === 'content_filter') assert.ok(!journal.includes(filteredTitle), fixture)
  }
}

async function checkPlayground({dir, fixtureEnv, homes, originalFetch, setProcessEnv}, appPrompt) {
  const {fileOnly, configuredHome, malformedHomes, emptyHome, homeRequests: {file: fileRequest}} = homes
  const prompt = 'Make a reading log with a total page count and a field for the book title.'
  let promptRequests = 0
  global.fetch = async (url, options) => {
    promptRequests++
    assert.equal(url, fileRequest.url)
    assert.equal(options.headers.Authorization, 'Bearer ' + fileRequest.key)
    const {model, messages} = JSON.parse(options.body)
    assert.equal(model, fileRequest.model)
    const request = JSON.parse(messages.at(-1).content)
    const result = 'candidate' in request ? {duplicate: false, matching_id: null, reason: 'Different task'} : {prompt}
    return Response.json({choices: [{finish_reason: 'stop', message: {content: JSON.stringify(result)}}]})
  }
  const playgroundOutput = path.join(dir, 'playground')
  const playgroundPreload = path.join(__dirname, 'cortex-playground-fixture.cjs')
  const playgroundEnv = {...fixtureEnv, VERA_PLAYGROUND_CRASH: '', NODE_OPTIONS: fixtureEnv.NODE_OPTIONS + ` --require="${playgroundPreload}"`}
  let app
  const closeApp = async () => {
    if (!app) return
    app.close()
    await new Promise(resolve => app.server.close(resolve))
    app = undefined
  }
  const openPlayground = async ({output = playgroundOutput, ...options}, model, expectedCortexOnly = true) => {
    const {createPlayground} = require('./server')
    app = createPlayground({output, ...options})
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${app.server.address().port}`
    const state = () => originalFetch(url + '/api/state').then(reply => reply.json())
    const {token, writer, cortexOnly} = await state()
    assert.deepEqual(writer, model === null ? null : {provider: 'DevAgent', model})
    assert.equal(cortexOnly, expectedCortexOnly)
    const post = async (route, body) => {
      const response = await originalFetch(url + route, {method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-Playground-Token': token}, body: JSON.stringify(body)})
      assert.equal(response.status, 202, JSON.stringify(await response.json()))
    }
    return {state, post, output}
  }
  try {
    setProcessEnv({...playgroundEnv, ...fileOnly, HOME: configuredHome, VERA_CORTEX_HOME_CASE: 'file',
      NODE_OPTIONS: fixtureEnv.NODE_OPTIONS})
    let api = await openPlayground({}, fileRequest.model)
    const randomPrompt = async () => {
      await api.post('/api/random', {})
      let generated
      for (let i = 0; i < 100; i++) {
        generated = (await api.state()).promptGeneration
        if (['complete', 'retrying', 'failed'].includes(generated?.status)) break
        await delay(10)
      }
      return generated
    }
    const assertGenerated = generated => {
      assert.equal(generated?.status, 'complete', JSON.stringify(generated))
      assert.equal(generated.provider, 'DevAgent')
      assert.equal(generated.model, fileRequest.model)
      assert.equal(generated.prompt, prompt)
    }
    assertGenerated(await randomPrompt())
    assert.equal((await api.state()).history.length, 0, 'random prompt generation must not run the pipeline')

    const runPlayground = async planningCalls => {
      const previousId = (await api.state()).history[0]?.id
      await api.post('/api/run', {prompt: appPrompt})
      let completed
      const deadline = Date.now() + 20000
      do {
        completed = (await api.state()).history[0]
        if (completed?.finishedAt && completed.id !== previousId) break
        await delay(25)
      } while (Date.now() < deadline)
      assert.ok(completed?.finishedAt && completed.id !== previousId, JSON.stringify(completed))
      const runDir = path.join(api.output, completed.id)
      const read = file => fs.readFileSync(path.join(runDir, 'cloud', file), 'utf8')
      const savedRun = JSON.parse(fs.readFileSync(path.join(runDir, 'comparison.json'), 'utf8'))
      const cloud = completed.paths.cloud
      assert.equal(cloud.planningCalls, planningCalls)
      assert.equal(savedRun.paths.cloud.planningCalls, planningCalls)
      const assertSelectorCalls = expected => {
        assert.equal(cloud.selectorCalls, expected)
        assert.equal(savedRun.paths.cloud.selectorCalls, expected)
      }
      return {cloud, plan: completed.plan, read, cloudDir: path.join(runDir, 'cloud'), assertSelectorCalls}
    }

    const success = await runPlayground(1)
    assert.equal(success.cloud.status, 'complete', JSON.stringify(success.cloud))
    assert.equal(success.cloud.served, true)
    assert.equal(JSON.parse(success.read('result.json')).planningCalls, 1)
    const events = success.read('selector-events.jsonl').trim().split('\n').map(JSON.parse)
    assert.ok(events.length > 0)
    success.assertSelectorCalls(events.length)
    for (const event of events) {
      assert.equal(event.selector, 'cortex')
      assert.equal(event.error, '')
      assert.equal(event.response.model, fileRequest.model)
      assert.equal(event.response.calibrated, false)
    }
    assert.deepEqual(success.cloud.selectorSource, {provider: 'DevAgent', models: [fileRequest.model]})
    for (const name of Object.keys(fileOnly)) assert.equal(process.env[name], undefined, name)

    for (const [role, error] of [
      ['writer', 'VERA_WRITER must be deepseek or cortex'],
      ['selector', 'VERA_SELECTOR must be cloud, local or cortex'],
      ['model', 'VERA_DEVAGENT_MODEL must be cortex or cortex-light'],
    ]) {
      await closeApp()
      setProcessEnv({...playgroundEnv, ...fileOnly, HOME: malformedHomes[role], ARKESTR_API_KEY: 'fixture-deepseek',
        TYPESAFE_API_KEY: 'fixture-jev', VERA_CORTEX_FIXTURE: 'no-requests'})
      const cortexOnly = role !== 'selector'
      api = await openPlayground({output: path.join(dir, 'playground-malformed-' + role)}, cortexOnly ? null : fileRequest.model, cortexOnly)
      const before = promptRequests
      const failed = await runPlayground(cortexOnly ? 0 : undefined)
      assert.equal(failed.cloud.status, 'failed', role)
      assert.equal(failed.cloud.error, error, role)
      assert.equal(fs.existsSync(path.join(failed.cloudDir, 'playground-child.log')), false, role)
      if (cortexOnly) failed.assertSelectorCalls(0)
      else assert.deepEqual(failed.plan, {status: 'failed', error, planningCalls: 0})
      assert.equal(promptRequests, before, role)
      const generated = await randomPrompt()
      if (role === 'selector') {
        assertGenerated(generated)
        assert.equal(promptRequests, before + 2, 'generation and novelty use the valid writer independently of the selector')
      } else {
        assert.equal(generated?.status, 'failed', role)
        assert.equal(generated.error, error, role)
        assert.equal(promptRequests, before, role)
      }
    }

    await closeApp()
    setProcessEnv({...playgroundEnv, HOME: emptyHome, VERA_CORTEX_HOME_CASE: '', NODE_OPTIONS: ''})
    let playgroundCredentials = {...playgroundEnv, VERA_PLAYGROUND_CRASH: '1'}
    api = await openPlayground({credentials: () => playgroundCredentials}, env.VERA_DEVAGENT_MODEL)
    const crashed = await runPlayground(null)
    assert.equal(crashed.cloud.status, 'failed')
    assert.equal(crashed.cloud.error, 'Host process failed or exceeded its limit')
    assert.equal(crashed.read('playground-child.log'), 'started\nplan\nselector\n')
    assert.equal(Object.hasOwn(JSON.parse(crashed.read('result.json')), 'planningCalls'), false)
    assert.equal(fs.existsSync(path.join(crashed.cloudDir, 'selector-events.jsonl')), false)
    crashed.assertSelectorCalls(null)

    const partialPreload = path.join(dir, 'playground-crash-after-selector.cjs')
    fs.writeFileSync(partialPreload, `const fs = require('node:fs');
      const append = fs.appendFileSync;
      fs.appendFileSync = (file, ...args) => {
        append(file, ...args);
        if (require('node:path').basename(file) === 'selector-events.jsonl') process.exit(1);
      };`)
    playgroundCredentials = {...playgroundEnv, NODE_OPTIONS: playgroundEnv.NODE_OPTIONS + ` --require="${partialPreload}"`}
    const partial = await runPlayground(null)
    assert.equal(partial.cloud.error, 'Host process failed or exceeded its limit')
    const event = JSON.parse(partial.read('selector-events.jsonl'))
    assert.equal(event.selector, 'cortex')
    assert.equal(event.error, '')
    partial.assertSelectorCalls(1)
    assert.equal(partial.cloud.selectorMs, event.ms)

    playgroundCredentials = {...playgroundEnv, VERA_CORTEX_FIXTURE: 'plan-http'}
    const planFailed = await runPlayground(1)
    assert.equal(planFailed.cloud.error, 'DevAgent HTTP 401')
    assert.equal(planFailed.read('playground-child.log'), 'started\n')
    assert.equal(JSON.parse(planFailed.read('result.json')).planningCalls, 1)
    planFailed.assertSelectorCalls(0)

    playgroundCredentials = {...playgroundEnv, DEVAGENT_API_KEY: ''}
    const misconfigured = await runPlayground(0)
    assert.equal(misconfigured.cloud.status, 'failed')
    assert.equal(misconfigured.cloud.error, 'Missing DEVAGENT_API_KEY')
    assert.equal(fs.existsSync(path.join(misconfigured.cloudDir, 'playground-child.log')), false)
    misconfigured.assertSelectorCalls(0)
  } finally { await closeApp() }
}

async function main() {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'vera-cortex fixtures-')))
  const originalFetch = global.fetch
  const savedEnv = new Map()
  const setProcessEnv = values => {
    for (const [name, value] of Object.entries(values)) {
      if (!savedEnv.has(name)) savedEnv.set(name, process.env[name])
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
  try {
    const homes = createHomeFixtures(dir, env)
    setProcessEnv({HOME: homes.emptyHome})
    await checkWriterConfiguration(env)
    await checkWriterTransport()
    await checkSelectorReplies()
    await checkComposition()
    await checkTimerUnits()

    const preload = writeProviderFixture(dir, homes.homeRequests)
    const cli = {dir, env, homes, ...createCli(dir, homes.emptyHome, preload)}
    checkCliConfiguration(cli)
    const {prompt, base} = checkSharedPlanning(cli)
    checkArchives(cli, base)

    const counterInput = path.join(dir, 'counter.json')
    fs.writeFileSync(counterInput, JSON.stringify({prompt: 'Tip calculator with a separate tap counter.'}))
    checkSectionWriters(cli, counterInput)
    checkExhaustedRetry(cli, counterInput)
    checkCatalogueReplies(cli)
    await checkPlayground({...cli, originalFetch, setProcessEnv}, prompt)
    console.log('Cortex: configuration, selector, timer units, CLI, archives and Playground passed')
  } finally {
    global.fetch = originalFetch
    setProcessEnv(Object.fromEntries(savedEnv))
    fs.rmSync(dir, {recursive: true, force: true})
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
