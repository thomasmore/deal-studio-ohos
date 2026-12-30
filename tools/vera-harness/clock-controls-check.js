// Real clock part, synthetic user controls. Only use actions offered by the rendered screen.
'use strict'
const assert = require('node:assert/strict')
const {test} = require('node:test')
const {loadVera} = require('./source-loader')
const {UI} = require('./record-ui')
const c = loadVera('VeraCompose')
const custom = loadVera('agent/AgentCustom')
const {compileVeraSource} = loadVera('VeraCompiler')
const {smokeRun} = loadVera('VeraSmoke')
const {clockControlObservations} = loadVera('VeraReachability')

const comp = c.readComposition('{"answers":{}}', c.parseSketch(JSON.stringify({
  title:'Time sharing', stopwatch:{label:'Elapsed'}, other:['Take turns and track the time spent on each side']
})))
const reply = (guard, handlerGuard = 'value === state.c_side') => `<classes></classes>
<fields>
c_side: number = 0
c_started: boolean = false
c_first: number = 0
c_mark: number = 0
</fields>
<functions>
function c_move(state: AppState, value: number): AppState {
  if (!(${handlerGuard})) { return state; }
  let first: number = state.c_first;
  if (state.c_side === 0) { first = first + state.elapsedMs - state.c_mark; }
  return {c_side: 1 - state.c_side, c_started: true, c_first: first, c_mark: state.elapsedMs__PASSTHROUGH__};
}
</functions>
<view>
let first: number = state.c_first;
if (state.c_side === 0) { first = first + state.elapsedMs - state.c_mark; }
if (state.elapsedMs === 0) { first = 0; }
let ready: boolean = state.running && (${guard});
sections.push(ui.Section("content", "Activity", "", [
  ui.Text("body", ui.numberToString(first)), ui.Text("body", ui.numberToString(state.elapsedMs - first)),
  ui.Button("primary", "North", "c_move", 0, ready && state.c_side === 0),
  ui.Button("primary", "South", "c_move", 1, ready && state.c_side === 1)
]));
</view>`
const source = answer => c.assembleProgram(comp, [], custom.parseSection(answer))
const working = reply('state.c_started || state.elapsedMs >= 0')
const blocked = reply('state.c_started')
const ineffective = reply('state.c_started || state.elapsedMs >= 0', 'value !== state.c_side')
const press = (ui, action, payload) => ui.tap(ui.nodes.find(n =>
  n.enabled && n.action === action && (payload === undefined || n.eventValue === payload)))
const tick = ui => {
  const ticker = ui.nodes.find(n => n.kind === 'ticker' && n.checked)
  if (ticker) ui.send(ticker, ticker.minimum)
}
const readings = ui => ui.nodes.filter(n => n.kind === 'text').map(n => Number(n.text))
function running(answer = working) {
  const ui = new UI(source(answer))
  assert.deepEqual(readings(ui), [0,0])
  press(ui,'onStart')
  tick(ui)
  assert.deepEqual(readings(ui), [200,0])
  return ui
}

test('switches in both directions, only the selected side advances', () => {
  const ui = running()
  press(ui,'c_move',0)
  tick(ui)
  assert.deepEqual(readings(ui), [200,200])
  press(ui,'c_move',1)
  tick(ui)
  assert.deepEqual(readings(ui), [400,200])
})
test('pause and resume are observable without a successful switch', () => {
  const ui = running()
  press(ui,'onStop')
  tick(ui)
  assert.deepEqual(readings(ui), [200,0])
  press(ui,'onStart')
  tick(ui)
  assert.deepEqual(readings(ui), [400,0])
})
test('reset stops the ticker independently of the switches', () => {
  const ui = running()
  press(ui,'onReset')
  tick(ui)
  assert.deepEqual(readings(ui), [0,0])
  assert.ok(ui.nodes.some(n => n.action === 'onStart' && n.enabled))
})
test('blindly exercising handlers misses both broken gates', () => {
  for (const bad of [blocked, ineffective]) {
    assert.equal(smokeRun(compileVeraSource(source(bad))), '')
    const ui = running(bad)
    const offered = ui.nodes.filter(n => n.enabled && n.action === 'c_move')
    if (bad === blocked) assert.equal(offered.length, 0)
    else {
      assert.equal(offered.length, 1)
      ui.tap(offered[0])
      tick(ui)
      assert.deepEqual(readings(ui), [400,0])
    }
  }
})

test('clock evidence follows actual tap arguments, enabled states and subsequent UI changes', () => {
  const observed = answer => clockControlObservations(compileVeraSource(source(answer)).vbc2)
  assert.deepEqual(observed(blocked), ['onStart: c_move(0) disabled, c_move(1) disabled'])
  assert.deepEqual(observed(ineffective), ['onStart: c_move(0) left state unchanged, c_move(1) disabled'])
  const stuckAfterSwitch = reply('!state.c_started || state.c_side === 0')
  assert.deepEqual(observed(stuckAfterSwitch), [
    'onStart: c_move(0) changed state, c_move(1) disabled',
    'onStart -> c_move(0): c_move(0) disabled, c_move(1) disabled'
  ])
  assert.deepEqual(observed(working), [
    'onStart: c_move(0) changed state, c_move(1) disabled',
    'onStart -> c_move(0): c_move(0) disabled, c_move(1) changed state'
  ])
})

test('an effectful tap is not observed and does not affect the other taps', () => {
  const effectful = working.replace('<functions>', `<functions>
function c_external(state: AppState, value: number): AppState {
  state.c_side = 1 - state.c_side;
  sdk.call("fixture/phone/Ability/action", [], "c_answer", "foreground");
  return state;
}
function c_answer(state: AppState, result: string): AppState { return state; }
`).replace('  ui.Button("primary", "North"', `  ui.Button("primary", "External", "c_external", 0, true),
  ui.Button("primary", "North"`)
  const bytecode = compileVeraSource('import * as sdk from "std/sdk"\n' + source(effectful)).vbc2
  assert.deepEqual(clockControlObservations(bytecode), [
    'onStart: c_external(0) not observed, c_move(0) changed state, c_move(1) disabled',
    'onStart -> c_move(0): c_external(0) not observed, c_move(0) disabled, c_move(1) changed state'
  ])
})

const surfaceScene = `<classes></classes>
<fields>
c_armed: boolean = false
c_moving: boolean = false
c_distance: number = 0
</fields>
<functions>
function c_touch(state: AppState, p: gfx.Pointer): AppState {
  if (p.phase === "down") { return {c_armed: true__PASSTHROUGH__}; }
  if (p.phase === "up" && state.c_armed) {
    return {c_armed: false, c_moving: p.y < 60__PASSTHROUGH__};
  }
  return state;
}
function c_frame(state: AppState, elapsedMs: number): AppState {
  if (!state.c_moving) { return state; }
  return {c_distance: state.c_distance + elapsedMs__PASSTHROUGH__};
}
function c_draw(state: AppState): gfx.Shape[] {
  return [gfx.circle(state.c_distance, 20, 10, "#223344")];
}
</functions>
<view>
sections.push(ui.Surface("default", 320, 120, "c_draw", "c_frame", "c_touch"));
</view>`

test('a surface with a separate frame loop responds to real touches independently of Start', () => {
  const bytecode = compileVeraSource(source(surfaceScene)).vbc2
  const stopped = 'c_frame(16) left state unchanged, c_touch(80,30) changed state, c_touch(240,90) left state unchanged'
  assert.deepEqual(clockControlObservations(bytecode), [
    'idle: ' + stopped,
    'onStart: ' + stopped,
    'onStart -> c_touch(80,30): c_frame(16) changed state, c_touch(80,30) left state unchanged, c_touch(240,90) changed state'
  ])
})

test('a failed frame probe leaves taps on the last successfully rendered state', () => {
  const failingFrame = surfaceScene.replace('  if (!state.c_moving) { return state; }', '  state.c_moving = true;')
  const scenes = [
    failingFrame.replace('state.c_distance + elapsedMs', '1 / (elapsedMs - 16)'),
    failingFrame.replace('<view>', `<view>
if (state.c_distance === 16) { sections.push(ui.Text("body", ui.numberToString(1 / (state.c_distance - 16)))); }
`)
  ]
  const taps = 'c_frame(16) not observed, c_touch(80,30) changed state, c_touch(240,90) left state unchanged'
  for (const scene of scenes) {
    const bytecode = compileVeraSource(source(scene)).vbc2
    assert.deepEqual(clockControlObservations(bytecode), [
      'idle: ' + taps,
      'onStart: ' + taps,
      'onStart -> c_touch(80,30): c_frame(16) not observed, c_touch(80,30) left state unchanged, c_touch(240,90) changed state'
    ])
  }
})

test('a failed follow-up render preserves the tap and leaves the sibling branch observable', () => {
  const scene = surfaceScene.replace('c_moving: p.y < 60', 'c_moving: p.y < 60, c_distance: p.y')
    .replace('<view>', `<view>
if (state.running && state.c_moving) { sections.push(ui.Text("body", ui.numberToString(1 / (state.c_distance - 30)))); }
`)
  const bytecode = compileVeraSource(source(scene)).vbc2
  const taps = 'c_frame(16) left state unchanged, c_touch(80,30) changed state, c_touch(240,90) changed state'
  assert.deepEqual(clockControlObservations(bytecode), [
    'idle: ' + taps,
    'onStart: ' + taps,
    'onStart -> c_touch(80,30): not observed',
    'onStart -> c_touch(240,90): c_frame(16) left state unchanged, c_touch(80,30) changed state, c_touch(240,90) left state unchanged'
  ])
})

test('a later unlock is an observation at the default time, and a clock without written controls adds no evidence', () => {
  const delayed = reply('state.c_started || state.elapsedMs >= 1000')
  const ui = running(delayed)
  assert.ok(!ui.nodes.some(n => n.action === 'c_move' && n.enabled))
  for (let i = 0; i < 4; i++) tick(ui)
  assert.ok(ui.nodes.some(n => n.action === 'c_move' && n.enabled))
  const bare = c.assembleProgram(comp, [])
  assert.deepEqual(clockControlObservations(compileVeraSource(bare).vbc2), [])
  const request = new custom.CustomRequest()
  request.needs = comp.custom
  assert.doesNotMatch(JSON.parse(custom.verifyRequest(request, delayed)).state, /Observed at default settings/)
})

test('the existing selector and edit loop see the evidence, then verify the repaired controls afresh', async () => {
  const bodies = [], writes = []
  const request = Object.assign(new custom.CustomRequest(), {
    needs:comp.custom, prompt:'A timer for two tasks', ownsClock:true, parts:c.partsContract(comp).lines,
    compose:spec=>c.assembleProgram(comp, [], spec),
    verify:async body=>{
      const {state,questions} = JSON.parse(body)
      bodies.push(state)
      assert.deepEqual(Object.keys(questions), ['does.0'])
      const yes = state.includes('c_move(1) changed state') ? 1 : 0
      return JSON.stringify({answers:{'does.0':{probabilities:{yes,no:1-yes}}}})
    }
  })
  const result = await custom.writeSection(request, 'language', async generation=>{
    writes.push(generation)
    return {text:writes.length === 1 ? blocked : working, finishReason:'stop'}
  })
  assert.equal(writes.length, 2)
  assert.match(bodies[0], /onStart: c_move\(0\) disabled, c_move\(1\) disabled/)
  assert.match(writes[1].problem, /onStart: c_move\(0\) disabled/)
  assert.match(bodies[1], /c_move\(1\) changed state/)
  assert.equal(result.failed, '')
  assert.ok(result.section)
  assert.deepEqual(result.missed, [])
})

test('a computed countdown length stays visible without hiding the running clock', () => {
  const sketch = c.parseSketch(JSON.stringify({
    title: 'Brew timer',
    inputs: [{ id: 'blend', label: 'Blend', kind: 'choice', measure: 'number', value: 0,
      options: [{ label: 'Green', value: 2 }, { label: 'Black', value: 4 }] }],
    constants: [{ id: 'scale', label: 'Seconds per minute', value: 60, measure: 'seconds' }],
    values: [{ id: 'brewSeconds', label: 'Brew duration', means: 'Steeping duration in seconds',
      format: 'seconds', unit: 'seconds', formula: 'blend * scale', example: { given: { blend: 2 }, result: 120 } }],
    countdown: { label: 'Tea timer', length: 'brewSeconds' }
  }))
  const pick = choice => ({ type: 'choice', choice, confidence: 1 })
  const timer = c.readComposition(JSON.stringify({ answers: {
    'written.brewSeconds': pick('right'), 'show.brewSeconds': pick('hero'),
    'countdown.length': pick('brewSeconds'), 'unit.brewSeconds': pick('seconds')
  }}), sketch)
  assert.equal(timer.countdownFrom, 'brewSeconds')
  const ui = new UI(c.assembleProgram(timer))
  const time = () => ui.nodes.find(n => n.kind === 'hero').text
  assert.equal(time(), '2:00')
  ui.send(ui.nodes.find(n => n.kind === 'select'), 1)
  assert.equal(time(), '4:00')
  press(ui, 'onStart')
  for (let i = 0; i < 10; i++) tick(ui)
  assert.equal(time(), '3:58')
  assert.ok(ui.nodes.some(n => n.kind === 'stat' && n.text === '4:00'))
  press(ui, 'onStop')
  tick(ui)
  assert.equal(time(), '3:58')
  press(ui, 'onReset')
  assert.equal(time(), '4:00')
})
