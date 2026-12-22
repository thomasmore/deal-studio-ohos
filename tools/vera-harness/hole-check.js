// Holes: the model writes function bodies, the compiler settles them. A fake model stands in for DeepSeek.
// A good timer body queues a host effect in the VM; a body with a type error is repaired from the
// {hole, message} report; hopeless bodies and no answer fall back to the default; the line map points at the hole.
'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const {blockDefaults} = loadVera('VeraTemplateContent')
const {composeProgram} = loadVera('VeraSectionCompose')
const {compileVeraSource} = loadVera('VeraCompiler')
const core = loadVera('VeraHoles')
const {holesOf, holeValues, holeSpans, mapDiagnostics} = core
const {parseFunctionHoleResponse} = loadVera('codewriter/pipelines/function/FunctionBodyFormat')
const {functionHoleFixtureWriter} = require('./function-hole-fixture')
const parseHoleAnswer = (raw, holes) => core.acceptHoleBodies(
  parseFunctionHoleResponse(raw, core.holeRequest('', holes).holes), core.holeRequest('', holes).holes)
// Existing cases exercise the cloud adapter plus provider-neutral core.
const fillHoles = (prompt, kinds, ask, ...args) => core.fillHoles(prompt, kinds, functionHoleFixtureWriter(ask), ...args)
const {VirtualMachine, deserializeVbc2} = loadVera('VeraInterpreter')
const {UiHostEnvironment, decodeVeraUi} = loadVera('VeraUi')
const {buildFromMaps, act, num, bool, texts} = require('./template-fixture')

const kinds = ['checklist', 'timer']
const globals = new Map([['__THEME__', 'clean'], ['__HEADER_STYLE__', 'default'], ['__BANNER_SECTION__', 'hide'], ['__TITLE__', 'Check']])
const base = kinds.map(blockDefaults)
base[1].set('__FINISH_ACTION_IDX__', 'true')
base[1].set('__PRESETS_IDX__', '{name: "Tea", seconds: 2}')
const values = bodies => holeValues(kinds, bodies).map((extra, i) => new Map([...base[i], ...extra]))
const build = bodies => composeProgram(kinds, globals, values(bodies))

const holes = holesOf(kinds)
assert.deepEqual(holes.map(h => h.key), ['whenFinished2'])

// Default and filled bodies share the countdown's runtime behavior; only the filled body queues an effect.
const runTimer = bodies => {
  const h = buildFromMaps(kinds, values(bodies))
  const {st} = act(h, 'toggleRunning2', h.vm.execute('init'), bool(true))
  const early = act(h, 'onTick2', st, num(1999))
  assert.deepEqual(early.effects, [])
  const done = act(h, 'onTick2', early.st, num(1))
  assert.ok(texts(h, done.st).includes('Time is up'))
  assert.deepEqual(act(h, 'onTick2', done.st, num(1000)).effects, [], 'a stopped timer does not finish again')
  return done.effects
}
assert.deepEqual(runTimer(new Map()), [], 'the default body has no phone effect')
const answer = body => JSON.stringify({holes: {whenFinished2: body}})
const vibrate = 'sdk.call("SensorServiceKit.vibrator.vibrate", ["duration", "1500"], "onFinishedAnswerIDX");\nreturn 0;'
const badBody = 'return "wrong type";'

;(async () => {
  // 1. a good body is used and changes behaviour
  let asked = []
  let fill = await fillHoles('tea timer', kinds, async (s, u) => { asked.push(u); return answer(vibrate) }, build)
  assert.equal(asked.length, 1); assert.match(fill.note, /holes=filled\(1\)/); assert.equal(fill.repairs, 0)
  const effects = runTimer(fill.bodies)
  assert.deepEqual(effects.map(e => [e.rawTarget, e.resultHandler, Object.fromEntries(e.values)]),
    [['SensorServiceKit.vibrator.vibrate', 'onFinishedAnswer2', {duration: '1500'}]])

  // 2. a type error is reported as {hole, message} and repaired
  asked = []
  fill = await fillHoles('tea timer', kinds, async (s, u) => { asked.push(u); return asked.length === 1 ? answer(badBody) : answer(vibrate) }, build)
  assert.equal(asked.length, 2); assert.equal(fill.repairs, 1); assert.match(fill.note, /repaired=1/)
  assert.match(asked[1], /"hole": "whenFinished2"/); assert.match(asked[1], /Compiler errors/); assert.match(asked[1], /wrong type/)

  // 3. never fixed: two repairs, then the default
  asked = []
  fill = await fillHoles('tea timer', kinds, async (s, u) => { asked.push(u); return answer(badBody) }, build)
  assert.equal(asked.length, 3); assert.equal(fill.bodies.size, 0); assert.match(fill.note, /holes=default/)
  assert.doesNotThrow(() => compileVeraSource(build(fill.bodies)))

  // 4. no answer, unusable answer, a body with a function header
  fill = await fillHoles('tea timer', kinds, async () => null, build)
  assert.match(fill.note, /no answer/)
  fill = await fillHoles('tea timer', kinds, async () => 'sorry', build)
  assert.match(fill.note, /unusable/)
  fill = await fillHoles('tea timer', kinds, async () => answer('function x(): number { return 0; }'), build)
  assert.match(fill.note, /unusable/)

  // 5. no holes in the chosen kinds: nothing asked
  fill = await fillHoles('x', ['checklist'], async () => { throw Error('must not ask') }, build)
  assert.equal(fill.note, '')

  // 6. line map: a broken body is found by the markers, a broken block outside them is not
  const diagnostics = src => {
    let diags
    assert.throws(() => compileVeraSource(src), e => { diags = e.diagnostics; return Array.isArray(diags) })
    return diags
  }
  const bad = build(new Map([['whenFinished2', badBody]]))
  let mapped = mapDiagnostics(holeSpans(bad), diagnostics(bad))
  assert.ok(mapped.inside.length > 0 && mapped.inside.every(e => e.hole === 'whenFinished2')); assert.equal(mapped.outside, 0)
  const src = build(new Map()).replace('pick2: 0', 'pick2: missingValue')
  mapped = mapDiagnostics(holeSpans(src), diagnostics(src))
  assert.equal(mapped.inside.length, 0); assert.ok(mapped.outside > 0)
  fill = await fillHoles('x', kinds, async () => answer(vibrate), () => src)
  assert.match(fill.note, /outside the holes/)

  // answers: fenced, indented, with a marker or without a return are cleaned or refused
  assert.equal(parseHoleAnswer(answer('```\nreturn 0;\n```'), holes).get('whenFinished2'), '  return 0;')
  assert.equal(parseHoleAnswer(answer('return 0; //@hole x end'), holes).size, 0)
  assert.equal(parseHoleAnswer(answer('let x = 1;'), holes).size, 0)
  // The notices of a screen are one banner, each its own line, under the title: three stacked banners took half of Timetable.
  {
    const {ScreenPlan, PlanComponent, FILL_REPORTED, assemblePlan} = loadVera('ScreenPlan')
    const {noticeBlock} = loadVera('agent/AgentHole')
    const plan = new ScreenPlan()
    plan.globals = new Map([['__THEME__', 'clean'], ['__HEADER_STYLE__', 'default'], ['__TITLE__', 'Timetable']])
    for (const why of ['It cannot set a repeating alarm.', 'It cannot read the photo.']) {
      plan.components.push(new PlanComponent(FILL_REPORTED, noticeBlock(true, why), new Map()))
    }
    const src = assemblePlan(plan, true)
    assert.equal((src.match(/ui\.InsetBanner\(/g) || []).length, 1, 'one banner')
    const vm = new VirtualMachine(deserializeVbc2(compileVeraSource(src).vbc2), new UiHostEnvironment())
    const walk = (n, f) => { f(n); (n.children || []).forEach(x => walk(x, f)) }
    const banners = []; walk(decodeVeraUi(vm.execute('view', [vm.execute('init')]))[0], n => { if (n.kind === 'banner') banners.push(n) })
    assert.equal(banners.length, 1)
    assert.equal(banners[0].text, 'Not available on this phone')
    assert.equal(banners[0].label, '- It cannot set a repeating alarm.\n- It cannot read the photo.')
  }
  console.log('hole-check ok')
})().catch(e => { console.error(e); process.exit(1) })
