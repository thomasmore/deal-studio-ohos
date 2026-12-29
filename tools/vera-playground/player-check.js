'use strict'

const assert = require('node:assert/strict')
const {once} = require('node:events')
const fs = require('node:fs/promises')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const {performance} = require('node:perf_hooks')
const {mock} = require('node:test')
const {setTimeout: delay} = require('node:timers/promises')
const {Worker} = require('node:worker_threads')
const {decodeGfxOps} = require('../vera-harness/source-loader').loadVera('GfxPaint')
const {createPlayground} = require('./server')

function find(node, predicate) {
  if (!node) return null
  if (predicate(node)) return node
  for (const child of node.children) {
    const result = find(child, predicate)
    if (result) return result
  }
  return null
}

async function withClockedWorker(check, wallTime) {
  const worker = new Worker(`
    const {parentPort, workerData} = require('node:worker_threads')
    if (workerData != null) {
      global.Date = class extends Date {
        constructor(...args) { super(...(args.length ? args : [workerData])) }
        static now() { return workerData }
      }
    }
    let now
    Object.defineProperty(require('node:perf_hooks').performance, 'now', {value: () => now})
    parentPort.on('message', ({at}) => { now = at })
    require(${JSON.stringify(require.resolve('./player-worker'))})
  `, {eval: true, execArgv: [], workerData: wallTime})
  try {
    await check(async (at, data) => {
      const reply = once(worker, 'message', {signal: AbortSignal.timeout(10_000)})
      worker.postMessage({id: 1, at, ...data})
      const [{error, result}] = await reply
      assert.equal(error, undefined)
      return result
    })
  } finally { await worker.terminate() }
}

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'vera-player-'))
  // Drive the sweep and both clocks independently of the VM workers.
  let monotonicNow = performance.now(), wallNow = Date.now()
  const monotonic = mock.method(performance, 'now', () => monotonicNow)
  const wall = mock.method(Date, 'now', () => wallNow)
  mock.timers.enable({apis: ['setInterval']})
  const idleFor = ms => {
    monotonicNow += ms
    mock.timers.tick(ms)
  }
  const app = createPlayground({output, credentials: () => ({}), runPath: () => assert.fail('Playing does not generate anything')})
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${app.server.address().port}/api/player`
  const {token} = await fetch(base).then(res => res.json())
  async function post(route, body, status = 200, key = token) {
    const response = await fetch(`${base}/${route}`, {method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-Playground-Token': key,
    }, body: JSON.stringify(body)})
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result).slice(0, 1000))
    return result
  }
  function input(session, tree, predicate, value, status) {
    const node = find(tree, predicate)
    assert.ok(node?.webKey, 'Expected a live control')
    return post('input', {session, key: node.webKey, value}, status)
  }
  const button = text => n => n.kind === 'button' && n.text === text
  const kind = name => n => n.kind === name
  async function abortStart(partial) {
    const body = JSON.stringify({example: 'counter'})
    const client = http.request(`${base}/start`, {method: 'POST', agent: false, signal: AbortSignal.timeout(10_000), headers: {
      'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-Playground-Token': token,
    }})
    const disconnected = new Promise((resolve, reject) => {
      client.once('close', resolve)
      client.once('error', error => { if (error.code !== 'ECONNRESET') reject(error) })
      client.once('response', response => {
        response.resume()
        reject(Error('Abandoned start returned a response'))
      })
    })
    const serverClosed = new Promise(resolve => {
      app.server.prependOnceListener('request', (req, res) => {
        res.once('close', resolve)
        if (partial) req.once('data', () => client.destroy())
      })
    })
    let workerExit
    const postMessage = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (...args) {
      // Disconnect with real VM work submitted, before its first reply.
      workerExit = once(this, 'exit', {signal: AbortSignal.timeout(10_000)})
      const result = postMessage.apply(this, args)
      client.destroy()
      return result
    }
    try {
      if (partial) client.write(body.slice(0, -1))
      else client.end(body)
      await disconnected
      await serverClosed
      if (partial) assert.equal(workerExit, undefined, 'Incomplete request must not start a worker')
      else {
        assert.ok(workerExit, 'Expected a worker for the complete request')
        await workerExit
      }
    } finally {
      Worker.prototype.postMessage = postMessage
      client.destroy()
    }
  }
  try {
    await post('start', {example: 'counter'}, 403, 'foreign')
    await post('start', {run: '../other', path: 'cloud'}, 400)
    await post('start', {source: 'function BAD('}, 422)
    const counter = await post('start', {example: 'counter'})
    const source = await fs.readFile(path.join(__dirname, '../vera-harness/examples/visual-counter.vera'), 'utf8')
    const another = await post('start', {source: source.replace('"clean", ""', '"soft", "#cc8800"')})
    assert.equal(another.theme.background, '#FAF7F2')
    assert.equal(another.theme.primary.toLowerCase(), '#cc8800')
    const count = tree => find(tree, kind('numbertext')).numberValue
    assert.equal(count(counter.tree), 7)
    await abortStart(true)
    await abortStart(false)
    await input(counter.session, counter.tree, button('Add'), 100, 409)
    const send = Worker.prototype.postMessage
    const badClone = mock.method(Worker.prototype, 'postMessage', function (data) {
      send.call(this, {...data, unclonable() {}})
    })
    try {
      await input(counter.session, counter.tree, button('Add'), 1, 500)
    } finally { badClone.mock.restore() }
    const add = {session: counter.session, key: find(counter.tree, button('Add')).webKey, value: 1}
    const added = await post('input', {...add, turn: 1})
    assert.equal(count(added.tree), 8)
    assert.equal(added.theme.background, counter.theme.background)
    assert.notEqual(added.theme.background, another.theme.background)
    // Reading the frame settles a missing write without retiring its live control.
    const counterSnapshot = await post('frame', {session: counter.session, turn: 2})
    assert.deepEqual(counterSnapshot.tree, added.tree)
    assert.equal(counterSnapshot.receipt?.turn, 1)
    assert.deepEqual(await post('input', {...add, turn: 2}, 409), {error: 'This input turn ended'})
    const subtracted = await post('input', {
      session: counter.session, key: find(added.tree, button('Subtract')).webKey, value: -1, turn: 3,
    })
    assert.equal(count(subtracted.tree), 7, 'Only the fresh write should execute')
    assert.equal(count((await post('input', {session: another.session})).tree), 7)
    idleFor(4 * 60_000)
    wallNow += 4 * 60_000
    await post('keepalive', {session: counter.session})
    wallNow += 10 * 60_000
    idleFor(30_000)
    wallNow -= 20 * 60_000
    idleFor(90_000)
    assert.equal(count((await input(counter.session, subtracted.tree, button('Add'), 1)).tree), 8,
      'A forward wall-clock jump must not expire a live session')
    await post('input', {session: another.session}, 410) // A backward jump must not keep an idle session alive.

    const expiring = await post('start', {example: 'counter'})
    let submitted
    const dispatch = new Promise(resolve => { submitted = resolve })
    const unresponsive = mock.method(Worker.prototype, 'postMessage', () => submitted())
    try {
      const stopping = post('input', {session: counter.session}, 410)
      await Promise.race([dispatch, stopping])
      await post('close', {session: counter.session})
      assert.deepEqual(await stopping, {error: 'Program stopped.'})

      const schedule = globalThis.setTimeout
      const deadline = mock.method(globalThis, 'setTimeout', (callback, ms, ...args) =>
        schedule(callback, ms === 3000 ? 1 : ms, ...args))
      try {
        assert.deepEqual(await post('input', {session: expiring.session}, 410), {error: 'Program took too long.'})
      } finally { deadline.mock.restore() }
    } finally { unresponsive.mock.restore() }
    await post('keepalive', {session: counter.session}, 410)
    await post('input', {session: counter.session}, 410)
    await post('frame', {session: expiring.session}, 410)

    const stopped = await post('start', {example: 'counter'})
    let termination
    const stopOnInput = mock.method(Worker.prototype, 'postMessage', function () {
      termination = this.terminate()
    })
    try {
      assert.deepEqual(await input(stopped.session, stopped.tree, button('Add'), 1, 410),
        {error: 'Program worker stopped; check Node.js and TypeScript.'})
    } finally {
      stopOnInput.mock.restore()
      await termination
    }
    await post('frame', {session: stopped.session}, 410)

    const drawing = await post('start', {example: 'drawing'})
    const surface = kind('surface')
    const shapes = tree => decodeGfxOps(find(tree, surface).drawing)
    const marked = await input(drawing.session, drawing.tree, surface, {phase: 'down', id: 1, x: 144, y: 120})
    const dot = shapes(marked.tree).find(op => op.kind === 'circle')
    assert.deepEqual([dot.x, dot.y], [144, 120])
    const outside = await input(drawing.session, marked.tree, surface, {phase: 'move', id: 1, x: -120, y: 375})
    assert.deepEqual(shapes(outside.tree).filter(op => op.kind === 'circle').map(op => [op.x, op.y]), [[144, 120], [-120, 375]])
    const cleared = await input(drawing.session, outside.tree, button('Clear drawing'), 0)
    assert.deepEqual(shapes(cleared.tree).map(op => op.kind), ['rect'])
    await post('close', {session: drawing.session})

    const drawingSource = await fs.readFile(path.join(__dirname, '../vera-harness/examples/web-drawing.vera'), 'utf8')
    const resizing = await post('start', {source: drawingSource
      .replace('pointer.phase === "move"', 'pointer.phase === "up"')
      .replace('  return ui.AppTheme(', `  let width: number = 480;
  let height: number = 300;
  if (state.marks.length() > 0) { width = 960; height = 600; }
  return ui.AppTheme(`)
      .replace('ui.Surface("clear", 480, 300,', 'ui.Surface("clear", width, height,')})
    // Both events were captured against the original surface, before the down reply.
    const center = {id: 1, x: 240, y: 150}
    const pressed = await input(resizing.session, resizing.tree, surface, {phase: 'down', ...center})
    const doubled = find(pressed.tree, surface)
    assert.deepEqual([doubled.minimum, doubled.maximum], [960, 600])
    const released = await input(resizing.session, resizing.tree, surface, {phase: 'up', ...center})
    assert.deepEqual(shapes(released.tree).filter(op => op.kind === 'circle').map(op => [op.x, op.y]), [[240, 150], [240, 150]])
    await post('close', {session: resizing.session})

    const clock = await post('start', {example: 'countdown'})
    assert.equal(clock.animated, false)
    const running = await input(clock.session, clock.tree, button('Start'), 0)
    assert.equal(running.animated, true)
    await delay(1050)
    assert.ok(count((await post('input', {session: clock.session})).tree) < count(clock.tree))
    await post('close', {session: clock.session})

    const phaseInterval = 250
    const timers = await post('start', {source: `import * as ui from "std/ui"
import * as gfx from "std/gfx"
import * as math from "std/math"
import * as time from "std/time"
@jsonable class AppState { screen: string; mode: number; count: number; first: boolean; second: boolean; }
function init(): AppState { return {screen: "before", mode: 0, count: 0, first: false, second: false}; }
function arm(state: AppState, mode: number): AppState {
  return {screen: "before", mode: mode, count: 0, first: true, second: true};
}
function inspect(state: AppState, v: number): AppState { return state; }
function tickFirst(state: AppState, ms: number): AppState {
  state.count = state.count + 1;
  state.first = false;
  if (state.mode === 1) { state.screen = "after"; }
  if (state.mode === 2) { state.second = false; }
  if (state.mode === 9) { state.first = true; }
  return state;
}
function tickSecond(state: AppState, ms: number): AppState {
  state.count = state.count + 10;
  state.second = false;
  if (state.mode === 4) { state.count = time.atLocalTime(0, 1440); }
  return state;
}
function retarget(state: AppState, v: number): AppState { state.mode = 8; return state; }
function recordElapsed(state: AppState, ms: number): AppState {
  if (ms === math.floor(ms)) { state.count = ms; }
  return state;
}
function onFrame(state: AppState, ms: number): AppState {
  if (state.mode === 5) { state.count = state.count + ms; state.first = false; return state; }
  state.count = state.count + 100;
  if (state.mode === 3) { state.first = false; }
  return state;
}
function draw(state: AppState): gfx.Shape[] { return [gfx.rect(0, 0, 100, 100, "#121c30")]; }
function view(state: AppState): ui.View {
  let interval: number = 50;
  let action: string = "tickFirst";
  if (state.mode === 6 || state.mode === 8) { interval = ${phaseInterval}; }
  if (state.mode === 7 || (state.mode === 10 && state.count > 0)) { interval = 16; }
  if (state.mode === 8) { action = "recordElapsed"; }
  if (state.mode === 9 && math.floor(state.count / 100) % 2 === 1) { action = "tickSecond"; }
  let secondAction: string = "tickSecond";
  if (state.mode === 4 && state.count === 0) { secondAction = "tickFirst"; }
  let children: ui.View[] = [ui.NumberText("metric", state.count, "", "", 1),
    ui.Button("primary", "Navigate", "arm", 1, true), ui.Button("primary", "Stop ticker", "arm", 2, true),
    ui.Button("primary", "Frame stops ticker", "arm", 3, true), ui.Button("primary", "Trap", "arm", 4, true),
    ui.Button("primary", "Inspect", "inspect", 0, true), ui.Button("primary", "Twin frames", "arm", 5, true),
    ui.Button("primary", "Start phase test", "arm", 6, true), ui.Button("primary", "Fast ticker", "arm", 7, true),
    ui.Button("primary", "Retarget", "retarget", 0, true),
    ui.Button("primary", "Alternate on frame", "arm", 9, true), ui.Button("primary", "Restart on frame", "arm", 10, true),
    ui.Ticker("default", "first", interval, state.first && state.mode !== 5, action),
    ui.Ticker("default", "second", 50, state.second && state.mode < 5, secondAction)];
  if (state.first && (state.mode === 3 || state.mode === 4 || state.mode === 5 || state.mode >= 9)) {
    children.push(ui.Surface("default", 100, 100, "draw", "onFrame", ""));
    if (state.mode === 5) { children.push(ui.Surface("default", 100, 100, "draw", "onFrame", "")); }
  }
  return ui.Screen(state.screen, children);
}`})
    const pulse = async () => {
      await delay(65) // Both 50 ms tickers are due on this pulse.
      return post('input', {session: timers.session})
    }
    await delay(120) // Idle longer than the old frame delta cap.
    await input(timers.session, timers.tree, button('Twin frames'), 5)
    const twins = await post('input', {session: timers.session})
    assert.deepEqual([count(twins.tree), twins.animated], [2 * 16, false], 'Each surface gets the initial 16 ms frame')
    let timerTree = twins.tree
    for (const [mode, label, screen, value] of [
      [1, 'Navigate', 'after', 1], [2, 'Stop ticker', 'before', 1],
      // Stop the first due ticker to catch reconciliation deferred until after it runs.
      [3, 'Frame stops ticker', 'before', 110],
    ]) {
      await input(timers.session, timerTree, button(label), mode)
      const ticked = await pulse()
      assert.deepEqual([ticked.tree.screenId, count(ticked.tree), ticked.animated], [screen, value, mode === 1], label)
      timerTree = ticked.tree
      if (mode === 1) {
        // The new screen has the same second ticker, but its own interval.
        const next = await pulse()
        assert.equal(count(next.tree), 11)
        timerTree = next.tree
      }
    }
    const armed = await input(timers.session, timerTree, button('Trap'), 4)
    // The frame rebinds the second due ticker to a handler that traps after the first tick.
    const trapped = await pulse()
    assert.equal(trapped.rolledBack, true)
    assert.match(trapped.notice, /atLocalTime expects/)
    assert.deepEqual(trapped.tree, armed.tree)
    // Re-render from VM state rather than relying on the cached frame after the trap.
    const inspected = await input(timers.session, trapped.tree, button('Inspect'), 0)
    assert.deepEqual(inspected.tree, armed.tree)
    const fast = await input(timers.session, inspected.tree, button('Fast ticker'), 7)
    assert.ok(Number.isInteger(fast.tickerInMs) && fast.tickerInMs >= 0 && fast.tickerInMs <= 16)
    const phase = await input(timers.session, fast.tree, button('Start phase test'), 6)
    await delay(phaseInterval * 1.5)
    const rebound = await input(timers.session, phase.tree, button('Retarget'), 0)
    assert.equal(rebound.tickerInMs, 0, 'Changing the handler must keep the overdue tick')
    const reticked = await post('input', {session: timers.session})
    const elapsed = count(reticked.tree)
    assert.ok(Number.isInteger(elapsed) && elapsed >= phaseInterval, 'The replacement handler gets integral elapsed time')
    // Compare the deadline to VM-reported elapsed, not to the HTTP round-trip time.
    assert.ok(Number.isInteger(reticked.tickerInMs) && reticked.tickerInMs <= phaseInterval - elapsed % phaseInterval + 1,
      'Late ticks must not move the phase (allow one ms for rounding)')
    await input(timers.session, reticked.tree, button('Alternate on frame'), 9)
    const alternate = await pulse()
    assert.equal(count(alternate.tree), 110, 'The due tick goes to the handler selected by this frame')
    const alternateAgain = await pulse()
    assert.equal(count(alternateAgain.tree), 211, 'The next due tick follows the next handler change')
    await input(timers.session, alternateAgain.tree, button('Restart on frame'), 10)
    const restarted = await pulse()
    assert.equal(count(restarted.tree), 100, 'The old due tick must not run on the restarted timer')
    const restartedTick = await pulse()
    assert.deepEqual([count(restartedTick.tree), restartedTick.animated], [201, false])
    await post('close', {session: timers.session})

    // Drive the real worker at exact fractional timestamps without depending on OS scheduling.
    await withClockedWorker(async send => {
      const pulseAt = (at, event = {}) => send(at, {event})
      const totals = ({tree}) => tree.children.filter(kind('numbertext')).map(node => node.numberValue)
      await send(100, {source: `import * as ui from "std/ui"
import * as gfx from "std/gfx"
@jsonable class AppState { frames: number; elapsed: number; ticks: number; }
function init(): AppState { return {frames: 0, elapsed: 0, ticks: 0}; }
function onFrame(state: AppState, ms: number): AppState { state.frames = state.frames + ms; return state; }
function tick(state: AppState, ms: number): AppState {
  state.elapsed = state.elapsed + ms;
  state.ticks = state.ticks + 1;
  return state;
}
function draw(state: AppState): gfx.Shape[] { return [gfx.rect(0, 0, 20, 20, "#121c30")]; }
function view(state: AppState): ui.View {
  return ui.Screen("timing", [ui.NumberText("metric", state.frames, "", "", 1),
    ui.NumberText("metric", state.elapsed, "", "", 1), ui.NumberText("metric", state.ticks, "", "", 1),
    ui.Surface("default", 20, 20, "draw", "onFrame", ""), ui.Ticker("default", "clock", 16.4, true, "tick")]);
}`})
      assert.deepEqual(totals(await pulseAt(100)), [16, 0, 0])
      assert.deepEqual(totals(await pulseAt(115.9)), [16, 0, 0], 'Only raw time counts toward the minimum frame interval')
      assert.deepEqual(totals(await pulseAt(116.2)), [32, 0, 0], 'Rounding elapsed must not bring a fractional deadline forward')
      assert.deepEqual(totals(await pulseAt(116.41)), [32, 16, 1])
      let sampled
      for (let i = 2; i <= 20; i++) sampled = await pulseAt(100 + i * 16.4 + 0.01)
      assert.deepEqual(totals(sampled), [16 + 328, 328, 20], 'Surface and Ticker elapsed must not drift')
      const snapshot = await send(528.6, {snapshot: true})
      assert.deepEqual(snapshot.tree, sampled.tree, 'Reading the snapshot must not run the overdue frame or tick')
      assert.equal(snapshot.tickerInMs, 0)
      const skipped = await pulseAt(528.6, {frameOnly: true})
      assert.deepEqual(totals(skipped), [16 + 328 + 100, 328, 20], 'Clamp a long frame without running the overdue tick')
      assert.equal(skipped.tickerInMs, 0)
      const caughtUp = [16 + 328 + 100, 429, 21]
      assert.deepEqual(totals(await pulseAt(528.6)), caughtUp, 'Deliver the overdue tick once with its full elapsed time')
      assert.deepEqual(totals(await pulseAt(528.6)), caughtUp, 'Do not deliver the same frame or tick twice')
    })

    const goodInterval = 600
    for (const [badInterval, badFirst, surfaceFails, replaceHandler = false] of [
      [40, true, false], [goodInterval, true, false], [goodInterval, false, false], [goodInterval, true, true],
      [47, true, false, true],
    ]) {
      await withClockedWorker(async send => {
        const startedAt = 100
        const badSource = surfaceFails ? 'ui.Surface("default", 20, 20, "draw", "fail", "")'
          : `ui.Ticker("default", "bad", ${badInterval}, true, ${replaceHandler ? 'badAction' : '"fail"'})`
        const goodTicks = replaceHandler ? 1 : 2
        const goodTicker = `ui.Ticker("default", "good", ${goodInterval}, state.elapsed < ${goodTicks * goodInterval}, "tick")`
        const sources = badFirst ? [badSource, goodTicker] : [goodTicker, badSource]
        const started = await send(startedAt, {source: `import * as ui from "std/ui"
import * as gfx from "std/gfx"
import * as time from "std/time"
@jsonable class AppState { elapsed: number; }
function init(): AppState { return {elapsed: 0}; }
function fail(state: AppState, ms: number): AppState {
  state.elapsed = 9999;
  state.elapsed = time.atLocalTime(0, 1440);
  return state;
}
function tick(state: AppState, ms: number): AppState { state.elapsed = state.elapsed + ms; return state; }
function draw(state: AppState): gfx.Shape[] { return [gfx.rect(0, 0, 20, 20, "#121c30")]; }
function view(state: AppState): ui.View {
  ${replaceHandler ? 'let badAction: string = "fail"; if (state.elapsed > 0) { badAction = "tick"; }' : ''}
  return ui.Screen("timer-failure", [ui.NumberText("metric", state.elapsed, "", "", 1), ${sources.join(', ')}]);
}`})
        const failedAt = startedAt + badInterval, goodAt = startedAt + goodInterval
        const failed = await send(failedAt, {event: {}, turn: 1})
        assert.equal(failed.rolledBack, true)
        assert.match(failed.notice, /atLocalTime expects/)
        assert.deepEqual(failed.tree, started.tree, 'A failed batch must not publish the earlier tick')
        const snapshot = await send(failedAt, {snapshot: true})
        assert.deepEqual(snapshot.receipt, {turn: 1, rolledBack: true, notice: failed.notice})
        assert.deepEqual([snapshot.animated, snapshot.tickerInMs, snapshot.slowTickerInMs],
          [true, goodAt - failedAt, goodAt - failedAt], 'The healthy timer must still be scheduled after rollback')

        let result = await send(goodAt, {event: {}})
        if (badInterval === goodInterval) result = await send(goodAt, {event: {}})
        assert.equal(count(result.tree), goodInterval, 'The healthy timer fires once with its full elapsed time')
        if (replaceHandler) {
          assert.deepEqual([result.tickerInMs, result.slowTickerInMs], [0, null],
            'The healthy timer stops and leaves the replacement handler with an overdue tick')
          const recovered = await send(goodAt, {event: {}})
          assert.equal(count(recovered.tree), 2 * goodInterval, 'The replacement handler gets the original elapsed time')
          assert.equal(recovered.tickerInMs, badInterval - goodInterval % badInterval,
            'The replacement handler keeps the original timer phase')
          return
        }
        assert.deepEqual([result.hasSurfaceFrame, result.tickerInMs, result.slowTickerInMs], [false, goodInterval, goodInterval])
        const secondTick = await send(goodAt + goodInterval, {event: {}})
        assert.equal(secondTick.rolledBack, undefined)
        assert.equal(count(secondTick.tree), 2 * goodInterval, 'Only the healthy timer keeps firing')
        assert.deepEqual([secondTick.animated, secondTick.tickerInMs, secondTick.slowTickerInMs], [false, null, null],
          'The failed source must not schedule another wake')
        const quiet = await send(goodAt + 2 * goodInterval, {event: {}})
        assert.equal(quiet.rolledBack, undefined)
        assert.equal(count(quiet.tree), 2 * goodInterval)
      })
    }

    const frameRecovery = `import * as ui from "std/ui"
import * as gfx from "std/gfx"
import * as time from "std/time"
@jsonable class AppState { mode: number; count: number; ticking: boolean; }
function init(): AppState { return {mode: 0, count: 0, ticking: true}; }
function advance(state: AppState, ms: number): AppState { state.count = state.count + ms; return state; }
function onFrame(state: AppState, ms: number): AppState {
  if (state.mode === 0) { state.count = time.atLocalTime(0, 1440); }
  return advance(state, ms);
}
function rebind(state: AppState, v: number): AppState { state.mode = 2; return state; }
function tick(state: AppState, ms: number): AppState {
  if (state.mode === 0) { state.mode = 1; }
  state.ticking = false;
  state.count = state.count + 1000;
  return state;
}
function draw(state: AppState): gfx.Shape[] { return [gfx.rect(0, 0, 20, 20, "#121c30")]; }
function view(state: AppState): ui.View {
  let screen: string = "before";
  let handler: string = "onFrame";
  if (state.mode === 1) { screen = "after"; }
  if (state.mode === 2) { handler = "advance"; }
  return ui.Screen(screen, [ui.NumberText("metric", state.count, "", "", 1),
    ui.Surface("default", 20, 20, "draw", handler, ""), ui.Button("primary", "Rebind", "rebind", 0, true),
    ui.Ticker("default", "good", ${goodInterval}, state.ticking, "tick")]);
}`
    for (const navigateOnTick of [true, false]) {
      await withClockedWorker(async send => {
        const dueAt = 100 + goodInterval
        const started = await send(100, {source: frameRecovery})
        const failed = await send(navigateOnTick ? 116 : dueAt, {event: {}})
        assert.equal(failed.rolledBack, true)
        assert.match(failed.notice, /atLocalTime expects/)
        assert.equal(count(failed.tree), 0)
        if (navigateOnTick) {
          assert.equal(failed.hasSurfaceFrame, false)
          const quiet = await send(132, {event: {}})
          assert.equal(quiet.rolledBack, undefined, 'Do not keep calling the failed Surface while it remains bound')
          const navigated = await send(dueAt, {event: {}})
          assert.deepEqual([navigated.tree.screenId, count(navigated.tree), navigated.animated,
            navigated.hasSurfaceFrame, navigated.tickerInMs], ['after', 1000, true, true, null],
            'The timer stops on navigation without carrying the frame pause to the new Surface')
        } else {
          const rebound = await send(dueAt, {event: {key: find(started.tree, button('Rebind')).webKey, value: 0}})
          assert.equal(find(rebound.tree, kind('surface')).webKey, find(started.tree, kind('surface')).webKey,
            'Only the frame handler changed, not the pointer binding')
          const retriedTick = await send(dueAt, {event: {}})
          assert.deepEqual([count(retriedTick.tree), retriedTick.tickerInMs], [1000, null],
            'Retry the due ticker without prioritizing a stale frame retry over it')
        }
        const firstFrame = await send(dueAt, {event: {}})
        assert.deepEqual([count(firstFrame.tree), firstFrame.hasSurfaceFrame, firstFrame.tickerInMs], [1016, true, null],
          'The replacement animation starts immediately')
        const nextFrame = await send(dueAt + 16, {event: {}})
        assert.equal(count(nextFrame.tree), 1032, 'Only the new animation keeps running')
      })
    }

    const reading = `import * as ui from "std/ui"
@jsonable class AppState { note: string; screen: boolean; dialog: boolean; }
function init(): AppState { return {note: "", screen: false, dialog: false}; }
function edit(state: AppState, note: string): AppState { state.note = note; return state; }
function save(state: AppState, v: number): AppState { state.screen = true; return state; }
function clear(state: AppState, v: number): AppState { state.note = ""; return state; }
function back(state: AppState, v: number): AppState { state.screen = false; return state; }
function openDialog(state: AppState, v: number): AppState { state.dialog = true; return state; }
function dismiss(state: AppState, v: number): AppState { state.dialog = false; return state; }
function openItem(state: AppState, id: number): AppState { return {note: "Entry " + ui.numberToString(id), screen: true, dialog: false}; }
function view(state: AppState): ui.View {
  if (state.screen) {
    let children: ui.View[] = [ui.Text("body", state.note), ui.BackHandler("back"), ui.Button("primary", "Open dialog", "openDialog", 0, true)];
    if (state.dialog) { children.push(ui.BackHandler("dismiss")); }
    return ui.Screen("saved", children);
  }
  return ui.Screen("draft", [ui.TextField("default", "Note: " + state.note, state.note, "edit"), ui.Button("primary", "Save", "save", 0, true),
    ui.When(state.note !== "", ui.Button("secondary", "Clear", "clear", 0, true)),
    ui.Timeline("default", "History", [ui.TimelineItem("default", "Read", "", "", "openItem", 42, true)])]);
}`
    const run = '1234567890123-abcdef01'
    const localNote = 'Локальная версия'
    for (const [kind, program] of [['cloud', reading], ['local', reading.replace('note: ""', `note: "${localNote}"`)]]) {
      const directory = path.join(output, run, kind)
      await fs.mkdir(directory, {recursive: true})
      await fs.writeFile(path.join(directory, 'program.vera'), program)
    }
    const draft = await post('start', {run, path: 'cloud'})
    const local = await post('start', {run, path: 'local'})
    assert.equal(find(draft.tree, kind('field')).value, '')
    assert.equal(find(local.tree, kind('field')).value, localNote)
    assert.equal(find(draft.tree, button('Clear')), null)
    const note = 'Тест браузера'
    const typing = await input(draft.session, draft.tree, kind('field'), 'Тест')
    assert.equal(find(typing.tree, kind('field')).label, 'Note: Тест')
    assert.equal(find(typing.tree, button('Save')).webKey, find(draft.tree, button('Save')).webKey)
    const clearedNote = await input(draft.session, typing.tree, button('Clear'), 0)
    assert.equal(find(clearedNote.tree, kind('field')).value, '')
    assert.equal(find(clearedNote.tree, button('Clear')), null)
    assert.equal(find(clearedNote.tree, button('Save')).webKey, find(draft.tree, button('Save')).webKey)
    const edit = {session: draft.session, key: find(draft.tree, kind('field')).webKey}
    const edited = await post('input', {...edit, value: note, turn: 1})
    assert.equal(find(edited.tree, kind('field')).value, note)
    const rejectedEdit = await post('input', {...edit, value: 'x'.repeat(4097), turn: 2}, 409)
    assert.match(rejectedEdit.error, /4096 characters/)
    const draftSnapshot = await post('frame', {session: draft.session, turn: 2})
    assert.deepEqual(draftSnapshot.tree, edited.tree)
    assert.equal(draftSnapshot.receipt, undefined, 'A rejected write must not leave a receipt')
    // Save was captured before the text edit revealed a different action.
    const saved = await input(draft.session, draft.tree, button('Save'), 0)
    assert.equal(saved.tree.screenId, 'saved')
    assert.equal(find(saved.tree, kind('text')).text, note)
    await input(draft.session, edited.tree, kind('field'), 'stale edit', 409)
    const dialog = await input(draft.session, saved.tree, button('Open dialog'), 0)
    const backHandler = kind('backhandler')
    assert.equal(find(dialog.tree, backHandler).webKey, undefined)
    await input(draft.session, saved.tree, backHandler, 0, 409)
    const dismissed = await input(draft.session, dialog.tree, n => backHandler(n) && n.action === 'dismiss', 0)
    assert.equal(dismissed.tree.screenId, 'saved')
    await input(draft.session, saved.tree, backHandler, 0, 409)
    const back = await input(draft.session, dismissed.tree, backHandler, 0)
    assert.equal(find(back.tree, kind('field')).value, note)
    await input(draft.session, edited.tree, kind('field'), 'stale edit after return', 409)
    const reopened = await input(draft.session, back.tree, kind('field'), 'new draft')
    assert.equal(find(reopened.tree, kind('field')).value, 'new draft')
    const item = await input(draft.session, reopened.tree, kind('timelineitem'), 42)
    assert.equal(find(item.tree, kind('text')).text, 'Entry 42')
    const unchanged = await post('input', {session: local.session})
    assert.equal(find(unchanged.tree, kind('field')).value, localNote)
    await post('close', {session: draft.session})
    await post('close', {session: local.session})

    {
      const {session, tree} = await post('start', {source: `import * as ui from "std/ui"
@jsonable class AppState { first: number; }
function init(): AppState { return {first: 0}; }
function dismiss(s: AppState, index: number): AppState { return {first: s.first + index + 1}; }
function reset(s: AppState, v: number): AppState { return init(); }
function view(s: AppState): ui.View {
  let children: ui.View[] = [ui.NumberText("metric", s.first, "", "", 1)];
  let i: number = s.first;
  while (i < 2) {
    let index: number = i - s.first;
    children.push(ui.Button("secondary", "Dismiss " + ui.numberToString(index + 1), "dismiss", index, true));
    i = i + 1;
  }
  children.push(ui.Button("secondary", "Reset", "reset", 0, true));
  return ui.Column("default", children);
}`})
      const dismiss = button('Dismiss 1'), first = kind('numbertext')
      const remaining = await input(session, tree, dismiss, 0)
      assert.equal(find(remaining.tree, first).numberValue, 1)
      // Only Reset vacated a slot, but the next Dismiss took the old caption and payload.
      await input(session, tree, dismiss, 0, 409)
      const dismissed = await input(session, remaining.tree, dismiss, 0)
      assert.equal(find(dismissed.tree, first).numberValue, 2)
      await post('close', {session})
    }

    const longTitle = 'x'.repeat(50 * 1024)
    const controls = await post('start', {source: `import * as ui from "std/ui"
import * as math from "std/math"
@jsonable class AppState { position: number; selected: number; tab: number; removed: number; changed: boolean; }
function init(): AppState { return {position: 0, selected: 0, tab: 0, removed: 0, changed: false}; }
function slide(state: AppState, value: number): AppState { state.position = value; return state; }
function selectOption(state: AppState, value: number): AppState { state.selected = value; return state; }
function pickTab(state: AppState, value: number): AppState { state.tab = value; return state; }
function change(state: AppState, v: number): AppState { state.changed = true; return state; }
function remove(state: AppState, index: number): AppState { state.removed = state.removed + 1; return state; }
function view(state: AppState): ui.View {
  let max: number = 10;
  let step: number = 1;
  let options: string[] = ["A", "B"];
  if (state.changed) { max = 8; step = 5; options = ["C", "D"]; }
  let rows: ui.View[] = [];
  let numbers: ui.View[] = [];
  let moments: ui.View[] = [];
  let labels: string[] = ["First", "Second"];
  let i: number = state.removed;
  while (i < 2) {
    rows.push(ui.ListItem("default", "Entry", labels[i], "", "remove", 0, true, ""));
    rows.push(ui.ListItem("default", "Value", "Same", labels[i], "remove", 0, true, ""));
    numbers.push(ui.NumberListItem("default", "Amount", "Same", i + 1, "$", "", 1, "remove", 0, true, "", 0));
    moments.push(ui.TimelineItem("default", "Read", "Same", labels[i], "remove", 0, true, ""));
    i = i + 1;
  }
  let caption: string = ui.numberToString(state.selected);
  let actionText: string = "Remove";
  if (state.removed > 0) { actionText = "Confirm"; }
  return ui.Column("default", [ui.Slider("default", "Position " + ui.numberToString(state.position), state.position, 0, max, "slide"),
    ui.NumberField("default", "Number " + caption, state.position, 0, 10, "slide", step),
    ui.TimeField("default", "Time " + caption, state.position, "slide"),
    ui.DateField("default", "Date " + caption, state.position, "slide"),
    ui.Select("default", "Choice", options, state.selected, "selectOption"),
    ui.Tabs("default", options, state.tab, "pickTab", [ui.Text("body", options[0]), ui.Text("body", options[1])]),
    ui.Button("primary", "${longTitle}", "change", 0, true),
    ui.ListGroup("default", "", rows), ui.ListGroup("default", "", numbers), ui.Timeline("default", "", moments),
    ui.Snackbar("default", "Undo available", actionText, "selectOption"),
    ui.InsetBanner("default", "Notice", "An action is available", actionText, "selectOption", "info"),
    ui.EmptyState("default", "Empty", "An action is available", actionText, "selectOption", "pin"),
    ui.NumberText("metric", math.sqrt(-1), "$", "", 1)]);
}`})
    const {session: controlSession, tree: original} = controls
    const slider = kind('slider'), select = kind('select'), tabs = kind('tabs')
    const numberField = kind('numberfield'), listItem = kind('listitem')
    assert.equal(find(original, kind('numbertext')).display, '$NaN')
    const slid = await input(controlSession, original, slider, 2)
    assert.equal(find(slid.tree, slider).label, 'Position 2')
    const slidAgain = await input(controlSession, original, slider, 4)
    assert.equal(find(slidAgain.tree, slider).eventValue, 4)
    const plus = await input(controlSession, slidAgain.tree, numberField, 5)
    assert.equal(find(plus.tree, numberField).numberValue, 5)
    const queuedPlus = await input(controlSession, slidAgain.tree, numberField, 6)
    assert.equal(find(queuedPlus.tree, numberField).numberValue, 6)
    const changed = await input(controlSession, queuedPlus.tree, button(longTitle), 0)
    assert.equal(find(changed.tree, slider).maximum, 8)
    assert.equal(find(changed.tree, numberField).step, 5)
    // The values and indices still fit. Only the bindings are stale.
    await input(controlSession, queuedPlus.tree, slider, 6, 409)
    await input(controlSession, queuedPlus.tree, numberField, 7, 409)
    await input(controlSession, queuedPlus.tree, select, 1, 409)
    await input(controlSession, queuedPlus.tree, tabs, 1, 409)
    const minus = await input(controlSession, changed.tree, numberField, 1)
    assert.equal(find(minus.tree, numberField).numberValue, 1)
    const resized = await input(controlSession, minus.tree, slider, 6)
    assert.equal(find(resized.tree, slider).eventValue, 6)
    const selected = await input(controlSession, resized.tree, select, 1)
    const choice = find(selected.tree, select)
    assert.deepEqual([choice.eventValue, choice.options[choice.eventValue]], [1, 'D'])
    // The selection changes only the editors' captions, not their values or handlers.
    let editorTree
    for (const [editor, caption, value] of [[numberField, 'Number', 7], [kind('timefield'), 'Time', 8], [kind('datefield'), 'Date', 7]]) {
      const before = find(resized.tree, editor), after = find(selected.tree, editor)
      assert.deepEqual([before.label, after.label], [`${caption} 0`, `${caption} 1`])
      assert.equal(after.numberValue, before.numberValue)
      assert.equal(after.webKey, before.webKey, `${caption} caption must not replace the editor`)
      const committed = await input(controlSession, resized.tree, editor, value)
      assert.equal(find(committed.tree, editor).numberValue, value)
      editorTree = committed.tree
    }
    const tabbed = await input(controlSession, editorTree, tabs, 1)
    assert.equal(find(tabbed.tree, tabs).eventValue, 1)
    assert.equal(find(tabbed.tree, kind('text')).text, 'D')
    assert.equal(find(tabbed.tree, listItem).label, 'First')
    const removed = await input(controlSession, tabbed.tree, listItem, 0)
    assert.equal(find(removed.tree, listItem).label, 'Second')
    await input(controlSession, tabbed.tree, listItem, 0, 409)
    for (const [row, prop, first, second] of [
      [n => listItem(n) && n.text === 'Value', 'value', 'First', 'Second'],
      [kind('timelineitem'), 'value', 'First', 'Second'],
      [kind('numberlistitem'), 'display', '$1', '$2'],
      ...['snackbar', 'banner', 'emptystate'].map(name => [kind(name), 'value', 'Remove', 'Confirm']),
    ]) {
      assert.deepEqual([find(tabbed.tree, row)[prop], find(removed.tree, row)[prop]], [first, second])
      await input(controlSession, tabbed.tree, row, 0, 409)
    }
    const emptied = await input(controlSession, removed.tree, listItem, 0)
    assert.equal(find(emptied.tree, listItem), null)
    const confirmed = await input(controlSession, removed.tree, kind('snackbar'), 0)
    assert.equal(find(confirmed.tree, select).eventValue, 0)
    await post('close', {session: controlSession})

    for (const trailing of [false, true]) {
      const checklist = await post('start', {source: `import * as ui from "std/ui"
@jsonable class Item { label: string; detail: string; done: boolean; }
@jsonable class AppState { items: Item[]; }
function init(): AppState { return {items: [
  {label: "First", detail: "One", done: false}, {label: "Second", detail: "Two", done: false}]}; }
function toggle(state: AppState, index: number): AppState {
  let items: Item[] = [];
  let i: number = 0;
  while (i < state.items.length()) {
    let item: Item = state.items[i];
    if (i === index) { items.push({label: item.label, detail: item.detail, done: !item.done}); }
    else { items.push(item); }
    i = i + 1;
  }
  return {items: items};
}
function view(state: AppState): ui.View {
  let rows: ui.View[] = [];
  let done: number = 0;
  let i: number = 0;
  while (i < state.items.length()) {
    let item: Item = state.items[i];
    let icon: string = "";
    let subtitle: string = item.detail;
    let value: string = "";
    if (item.done) {
      if (${trailing}) { value = "Done"; }
      else { icon = "check"; subtitle = subtitle + " - done"; }
      done = done + 1;
    }
    rows.push(ui.ListItem("default", item.label, subtitle, value, "toggle", i, true, icon));
    i = i + 1;
  }
  return ui.Section("content", "", "", [ui.ListGroup("default", ui.numberToString(done) + " of " +
    ui.numberToString(state.items.length()) + " done - tap one to tick it", rows)]);
}`})
      const {session: listSession, tree: unchecked} = checklist
      const firstItem = n => listItem(n) && n.text === 'First'
      const secondItem = n => listItem(n) && n.text === 'Second'
      const firstChecked = await input(listSession, unchecked, firstItem, 0)
      assert.match(find(firstChecked.tree, kind('listgroup')).text, /^1 of 2 done/)
      assert.equal(find(firstChecked.tree, secondItem).webKey, find(unchecked, secondItem).webKey)
      await input(listSession, unchecked, firstItem, 0, 409)
      // The second tap was captured before the first reply changed the summary.
      const bothChecked = await input(listSession, unchecked, secondItem, 1)
      assert.match(find(bothChecked.tree, kind('listgroup')).text, /^2 of 2 done/)
      const [property, done] = trailing ? ['value', 'Done'] : ['icon', 'check']
      assert.deepEqual([firstItem, secondItem].map(row => find(bothChecked.tree, row)[property]), [done, done])
      for (const [i, row] of [firstItem, secondItem].entries()) await input(listSession, unchecked, row, i, 409)
      const firstUnmarked = await input(listSession, bothChecked.tree, firstItem, 0)
      assert.equal(find(firstUnmarked.tree, firstItem)[trailing ? 'value' : 'label'],
        find(unchecked, firstItem)[trailing ? 'value' : 'label'])
      await input(listSession, unchecked, firstItem, 0, 409)
      await post('close', {session: listSession})
    }

    const tabRemoval = await post('start', {source: `import * as ui from "std/ui"
@jsonable class AppState { first: number; selected: number; }
function init(): AppState { return {first: 0, selected: 0}; }
function pick(state: AppState, index: number): AppState { state.selected = index; return state; }
function remove(state: AppState, index: number): AppState { state.first = state.first + index + 1; return state; }
function view(state: AppState): ui.View {
  let names: string[] = ["A", "B"];
  let labels: string[] = [];
  let panels: ui.View[] = [];
  let i: number = state.first;
  while (i < names.length()) {
    labels.push(names[i]);
    panels.push(ui.Column("default", [ui.Text("body", names[i]), ui.Button("primary", "Delete", "remove", i - state.first, true)]));
    i = i + 1;
  }
  if (labels.length() === 0) { return ui.Text("body", "All deleted"); }
  return ui.Tabs("default", labels, state.selected, "pick", panels);
}`})
    const deleteTab = button('Delete')
    const replaced = await input(tabRemoval.session, tabRemoval.tree, deleteTab, 0)
    assert.deepEqual(replaced.tree.options, ['B'])
    assert.equal(find(replaced.tree, kind('text')).text, 'B')
    await input(tabRemoval.session, tabRemoval.tree, deleteTab, 0, 409)
    await input(tabRemoval.session, tabRemoval.tree, tabs, 0, 409)
    const allDeleted = await input(tabRemoval.session, replaced.tree, deleteTab, 0)
    assert.equal(allDeleted.tree.text, 'All deleted')
    await post('close', {session: tabRemoval.session})

    {
      const {session, tree} = await post('start', {source: `import * as ui from "std/ui"
@jsonable class AppState { selected: number; note: string; }
function init(): AppState { return {selected: 0, note: ""}; }
function pick(s: AppState, index: number): AppState { s.selected = index; return s; }
function edit(s: AppState, note: string): AppState { s.note = note; return s; }
function view(s: AppState): ui.View {
  let options: string[] = ["Editor"];
  let panels: ui.View[] = [ui.Column("default", [ui.TextField("default", "Note", s.note, "edit")])];
  if (s.note !== "") {
    let caption: string = "Preview " + ui.numberToString(s.note.length());
    if (s.note === "Ambiguous") { caption = "Editor"; }
    options.push(caption);
    panels.push(ui.Column("default", [ui.TextField("default", "Note", s.note, "edit")]));
  }
  return ui.Tabs("default", options, s.selected, "pick", panels);
}`})
      const field = kind('field')
      assert.deepEqual(tree.options, ['Editor'])
      const typed = await input(session, tree, field, 'A')
      assert.deepEqual(typed.tree.options, ['Editor', 'Preview 1'])
      assert.equal(find(typed.tree, field).webKey, find(tree, field).webKey)
      await input(session, tree, tabs, 0, 409)
      const typedAgain = await input(session, tree, field, 'AB')
      assert.equal(find(typedAgain.tree, field).value, 'AB')
      assert.deepEqual(typedAgain.tree.options, ['Editor', 'Preview 2'])
      await input(session, typed.tree, tabs, 1, 409)
      const switched = await input(session, typedAgain.tree, tabs, 1)
      assert.equal(switched.tree.children[0], null)
      assert.notEqual(find(switched.tree, field).webKey, find(tree, field).webKey)
      await input(session, tree, field, 'stale edit', 409)
      const switchedEdit = await input(session, switched.tree, field, 'ABC')
      assert.equal(find(switchedEdit.tree, field).value, 'ABC')
      const returned = await input(session, switchedEdit.tree, tabs, 0)
      assert.notEqual(find(returned.tree, field).webKey, find(tree, field).webKey)
      await input(session, tree, field, 'stale edit after return', 409)
      const ambiguous = await input(session, returned.tree, field, 'Ambiguous')
      assert.deepEqual(ambiguous.tree.options, ['Editor', 'Editor'])
      await input(session, returned.tree, field, 'stale edit with duplicate caption', 409)
      await post('close', {session})
    }

    const paneInterval = 50, paneScreen = 'panes', paneTickerId = 'shared'
    // Neither the raw id nor its serialized screen/id pair aliases the scoped ticker.
    const panes = await post('start', {source: `import * as ui from "std/ui"
@jsonable class AppState { tab: number; first: number; second: number; reference: number; hiddenTicks: number; }
function init(): AppState { return {tab: 0, first: 0, second: 0, reference: 0, hiddenTicks: 0}; }
function pick(state: AppState, index: number): AppState { state.tab = index; return state; }
function tickFirst(state: AppState, ms: number): AppState { state.first = state.first + ms; return state; }
function tickHidden(state: AppState, ms: number): AppState {
  state.hiddenTicks = state.hiddenTicks + 1;
  return tickFirst(state, ms);
}
function tickSecond(state: AppState, ms: number): AppState { state.second = state.second + ms; return state; }
function tickReference(state: AppState, ms: number): AppState { state.reference = state.reference + ms; return state; }
function view(state: AppState): ui.View {
  let firstAction: string = "tickFirst";
  if (state.tab !== 0) { firstAction = "tickHidden"; }
  return ui.Column("default", [ui.NumberText("metric", state.first, "", "", 1),
    ui.NumberText("metric", state.second, "", "", 1), ui.NumberText("metric", state.reference, "", "", 1),
    ui.NumberText("metric", state.hiddenTicks, "", "", 1),
    ui.Ticker("default", ${JSON.stringify(paneTickerId)}, ${paneInterval}, true, "tickReference"),
    ui.Ticker("default", ${JSON.stringify(JSON.stringify([paneScreen, paneTickerId]))}, ${paneInterval}, true, "tickReference"),
    ui.Screen(${JSON.stringify(paneScreen)}, [ui.Tabs("default", ["First", "Second"], state.tab, "pick", [
      ui.Column("default", [ui.Ticker("default", ${JSON.stringify(paneTickerId)}, ${paneInterval}, true, firstAction)]),
      ui.Column("default", [ui.Ticker("default", "second", ${paneInterval}, true, "tickSecond")])])])]);
}`})
    const {session: paneSession, tree: firstPane} = panes
    const readings = result => result.tree.children.slice(0, 4).map(n => n.numberValue)
    const pulsePanes = () => post('input', {session: paneSession})
    assert.equal(find(firstPane, tabs).children[1], null)
    await delay(panes.tickerInMs + 1)
    const whileFirst = await pulsePanes()
    const firstReadings = readings(whileFirst), [paneElapsed] = firstReadings
    assert.ok(paneElapsed >= paneInterval)
    assert.deepEqual(firstReadings, [paneElapsed, paneElapsed, 2 * paneElapsed, 0],
      'The initially hidden ticker runs, and both top-level ids stay distinct from the scoped ticker')
    await delay(paneInterval + 1)
    const secondPane = await input(paneSession, whileFirst.tree, tabs, 1)
    assert.equal(secondPane.tickerInMs, 0, 'Switching panes must keep the overdue tick')
    assert.equal(find(secondPane.tree, tabs).children[0], null)
    const afterSwitch = await pulsePanes()
    const switchedReadings = readings(afterSwitch), [later] = switchedReadings
    assert.ok(later >= paneElapsed + paneInterval)
    assert.deepEqual(switchedReadings, [later, later, 2 * later, 1],
      'The hidden ticker uses its new handler without losing elapsed time')
    assert.equal(find(afterSwitch.tree, tabs).webKey, find(whileFirst.tree, tabs).webKey)
    await delay(paneInterval + 1)
    const firstAgain = await input(paneSession, afterSwitch.tree, tabs, 0)
    const afterReturn = await pulsePanes()
    const returnedReadings = readings(afterReturn), [resumed] = returnedReadings
    assert.ok(resumed >= later + paneInterval)
    assert.equal(find(firstAgain.tree, tabs).children[1], null)
    assert.deepEqual(returnedReadings, [resumed, resumed, 2 * resumed, 1],
      'Returning preserves elapsed time and restores the original handler')
    await post('close', {session: paneSession})

    const paneControls = await post('start', {source: `import * as ui from "std/ui"
import * as gfx from "std/gfx"
import * as time from "std/time"
@jsonable class AppState { tab: number; frames: number; note: string; }
function init(): AppState { return {tab: 0, frames: 0, note: ""}; }
function pick(state: AppState, index: number): AppState { state.tab = index; return state; }
function onFrame(state: AppState, ms: number): AppState { state.frames = state.frames + 1; return state; }
function touch(state: AppState, point: gfx.Pointer): AppState { state.note = "Touched"; return state; }
function edit(state: AppState, text: string): AppState { state.note = text; return state; }
function draw(state: AppState): gfx.Shape[] {
  let width: number = 20;
  if (state.tab !== 0) { width = time.atLocalTime(0, 1440); }
  return [gfx.rect(0, 0, width, 20, "#121c30")];
}
function view(state: AppState): ui.View {
  return ui.Screen("controls", [ui.NumberText("metric", state.frames, "", "", 1),
    ui.Tabs("default", ["First", "Second"], state.tab, "pick", [
      ui.Column("default", [ui.TextField("default", "Note", state.note, "edit"), ui.BackHandler("onFrame"),
        ui.Surface("default", 20, 20, "draw", "onFrame", "touch")]),
      ui.Column("default", [ui.Text("body", "Second")])])]);
}`})
    const controlsSession = paneControls.session
    const visibleControls = await post('input', {session: controlsSession})
    assert.equal(count(visibleControls.tree), 1)
    const hiddenPane = await input(controlsSession, visibleControls.tree, tabs, 1)
    assert.equal(find(hiddenPane.tree, tabs).children[0], null, 'A hidden surface must not draw')
    const hiddenControls = [[kind('field'), 'stale edit'], [backHandler, 0], [surface, {phase: 'down', id: 1, x: 1, y: 1}]]
    for (const [control, value] of hiddenControls) await input(controlsSession, visibleControls.tree, control, value, 409)
    const hiddenPulse = await post('input', {session: controlsSession})
    assert.deepEqual([count(hiddenPulse.tree), hiddenPulse.animated], [1, false], 'Hidden surfaces do not advance frames')
    const controlsAgain = await input(controlsSession, hiddenPulse.tree, tabs, 0)
    assert.equal(find(controlsAgain.tree, kind('field')).value, '')
    for (const [control, value] of hiddenControls) await input(controlsSession, visibleControls.tree, control, value, 409)
    const paneEdited = await input(controlsSession, controlsAgain.tree, kind('field'), 'fresh edit')
    assert.equal(find(paneEdited.tree, kind('field')).value, 'fresh edit')
    await post('close', {session: controlsSession})

    const paneBudget = children => `import * as ui from "std/ui"
import * as gfx from "std/gfx"
@jsonable class AppState { selected: number; }
function init(): AppState { return {selected: 0}; }
function pick(state: AppState, index: number): AppState { return {selected: index}; }
function draw(state: AppState): gfx.Shape[] { return [gfx.rect(0, 0, 20, 20, "#121c30")]; }
function view(state: AppState): ui.View {
  let panel: ui.View[] = [];
  let i: number = 0;
  while (i < ${children}) {
    if (i < 9) { panel.push(ui.Surface("default", 20, 20, "draw", "", "")); }
    else { panel.push(ui.Text("body", "Extra")); }
    i = i + 1;
  }
  return ui.Tabs("default", ["First", "Second"], state.selected, "pick", [ui.Column("default", []), ui.Column("default", panel)]);
}`
    // Tabs and its two pane roots leave room for 547 descendants under the 550-node cap.
    const withinNodeBudget = await post('start', {source: paneBudget(547)})
    assert.equal(find(withinNodeBudget.tree, tabs).children[1], null)
    const tooManySurfaces = await input(withinNodeBudget.session, withinNodeBudget.tree, tabs, 1)
    assert.equal(tooManySurfaces.rolledBack, true)
    assert.match(tooManySurfaces.notice, /exceeds 8 drawing surfaces/)
    assert.deepEqual(tooManySurfaces.tree, withinNodeBudget.tree)
    await post('close', {session: withinNodeBudget.session})
    const tooManyNodes = await post('start', {source: paneBudget(548)}, 422)
    assert.equal(tooManyNodes.error, 'Browser view exceeds 550 nodes')

    const matrix = await post('start', {source: `import * as ui from "std/ui"
@jsonable class AppState { count: number; }
function init(): AppState { return {count: 0}; }
function add(state: AppState, amount: number): AppState {
  state.count = state.count + amount;
  return state;
}
function view(state: AppState): ui.View {
  if (state.count >= 1024) {
    let cell: ui.View = ui.Text("body", "Cell");
    let cells: ui.View[] = [];
    while (cells.length() < 1024) { cells.push(cell); }
    let row: ui.View = ui.Row("default", cells);
    let rows: ui.View[] = [];
    while (rows.length() < 1024) { rows.push(row); }
    return ui.Column("default", rows);
  }
  return ui.Column("default", [ui.NumberText("metric", state.count, "", "", 1),
    ui.Button("primary", "Expand", "add", 1024, true), ui.Button("secondary", "Add one", "add", 1, true)]);
}`})
    const matrixRollback = await input(matrix.session, matrix.tree, button('Expand'), 1024)
    assert.equal(matrixRollback.rolledBack, true)
    assert.equal(matrixRollback.notice, 'Program error: Browser view exceeds 550 nodes')
    assert.deepEqual(matrixRollback.tree, matrix.tree)
    const matrixRecovered = await input(matrix.session, matrix.tree, button('Add one'), 1)
    assert.equal(count(matrixRecovered.tree), 1)
    await post('close', {session: matrix.session})

    {
      // Six copies cross the decode limit safely. The hidden copies don't count on the wire.
      const {session, tree} = await post('start', {source: `import * as ui from "std/ui"
import * as strings from "std/strings"
@jsonable class AppState { count: number; }
function init(): AppState { return {count: 0}; }
function add(s: AppState, amount: number): AppState { s.count = s.count + amount; return s; }
function view(s: AppState): ui.View {
  let children: ui.View[] = [ui.NumberText("metric", s.count, "", "", 1),
    ui.Button("primary", "Expand options", "add", 10, true), ui.Button("secondary", "Add one", "add", 1, true)];
  if (s.count === 0 || s.count === 10) {
    let text: string = "x";
    let i: number = 0;
    while (i < 17) { text = text + text; i = i + 1; }
    let choice: ui.View = ui.Select("default", "Options", strings.split(text, ""), 0, "add");
    children.push(choice);
    children.push(choice);
    if (s.count === 10) {
      children.push(ui.Tabs("default", ["Shown", "Hidden"], 0, "add", [ui.Text("body", "Shown"),
        ui.Column("default", [choice, choice, choice, choice])]));
    }
  }
  return ui.Column("default", children);
}`})
      assert.deepEqual(tree.children.filter(select).map(n => n.options.length), [131072, 131072])
      const rejected = await input(session, tree, button('Expand options'), 10)
      assert.equal(rejected.rolledBack, true)
      assert.equal(rejected.notice, 'Program error: Browser view exceeds 750000 array entries')
      assert.deepEqual(rejected.tree, tree)
      const recovered = await input(session, tree, button('Add one'), 1)
      assert.equal(count(recovered.tree), 1)
      assert.equal(find(recovered.tree, select), null)
      await post('close', {session})
    }

    {
      // Keep the source small and exercise JSON escapes and UTF-8 without a destructive allocation.
      const label = JSON.stringify('é🙂"\\\n'.repeat(48))
      const budgeted = await post('start', {source: `import * as ui from "std/ui"
import * as gfx from "std/gfx"
import * as math from "std/math"
@jsonable class AppState { count: number; }
function init(): AppState { return {count: 0}; }
function add(state: AppState, amount: number): AppState {
  state.count = state.count + amount;
  return state;
}
function draw(state: AppState): gfx.Shape[] {
  if (state.count === 20) {
    let text: gfx.Shape = gfx.text(1, 2, 12, "left", "ink", ${label}, false);
    let ops: gfx.Shape[] = [];
    while (ops.length() < 900) { ops.push(text); }
    return [gfx.group(0, 0, 0, 1, 1, ops)];
  }
  if (state.count === 30) {
    let points: number[] = [];
    let coordinate: number = math.sqrt(-1);
    while (points.length() < 100) { points.push(coordinate); }
    let polygon: gfx.Shape = gfx.polygon(points, "ink");
    let ops: gfx.Shape[] = [];
    while (ops.length() < 550) { ops.push(polygon); }
    return ops;
  }
  if (state.count >= 40) {
    let colors: string[] = [];
    let stops: number = 32;
    if (state.count === 70) { stops = 64; }
    while (colors.length() < stops) { colors.push("white"); }
    if (state.count === 70) {
      let tile: gfx.Shape = gfx.rect(0, 0, 1, 1, gfx.radial(10, 10, 10, colors));
      return [gfx.repeat(20, 1, 1, 0, [gfx.repeat(1, 20, 0, 1, [tile])])];
    }
    let tile: gfx.Shape = gfx.rect(0, 0, 1, 1, gfx.linear(0, 0, 20, 20, colors));
    let sheet: gfx.Shape = gfx.repeat(20, 20, 1, 1, [gfx.drift("left", "slow", [tile])]);
    if (state.count === 50) { return [gfx.drift("left", "slow", [sheet])]; }
    return [sheet];
  }
  return [gfx.group(0, 0, 0, 1, 1, [gfx.polygon([math.sqrt(-1), 0, 1, 0, 0, 1], "ink")])];
}
function view(state: AppState): ui.View {
  let children: ui.View[] = [ui.NumberText("metric", state.count, "", "", 1),
    ui.Button("primary", "Expand options", "add", 10, true),
    ui.Button("primary", "Expand drawings", "add", 20, true),
    ui.Button("primary", "Expand coordinates", "add", 30, true),
    ui.Button("primary", "Repeat gradient", "add", 40, true),
    ui.Button("primary", "Drift repeated drawing", "add", 50, true),
    ui.Button("primary", "Repeat across surfaces", "add", 60, true),
    ui.Button("primary", "Nest gradient repeats", "add", 70, true),
    ui.Button("secondary", "Add one", "add", 1, true), ui.Surface("default", 20, 20, "draw", "", "")];
  if (state.count === 10) {
    let options: string[] = [];
    let option: string = ${label};
    while (options.length() < 3072) { options.push(option); }
    children.push(ui.Select("default", "Options", options, 0, "add"));
  }
  if (state.count === 20 || state.count === 60) { children.push(ui.Surface("default", 20, 20, "draw", "", "")); }
  return ui.Column("default", children);
}`})
      const paintLimit = 'Browser drawing exceeds the paint work limit'
      for (const [label, amount, error] of [
        ['Expand options', 10, 'Browser view exceeds 1.5 MB'],
        // Each surface fits alone; the referenced text in their nested ops exceeds 1 MB together.
        ['Expand drawings', 20, 'Browser drawing exceeds 1 MB'],
        // Packed null coordinates fit, but the exception list also counts against the drawing budget.
        ['Expand coordinates', 30, 'Browser drawing exceeds 1 MB'],
        // These drawings fit on the wire and in the VM's shape limit, but do too much canvas work.
        ['Drift repeated drawing', 50, paintLimit],
        ['Repeat across surfaces', 60, paintLimit],
        ['Nest gradient repeats', 70, paintLimit],
      ]) {
        const rejected = await input(budgeted.session, budgeted.tree, button(label), amount)
        assert.equal(rejected.rolledBack, true)
        assert.equal(rejected.notice, `Program error: ${error}`)
        assert.deepEqual(rejected.tree, budgeted.tree)
      }
      const recovered = await input(budgeted.session, budgeted.tree, button('Add one'), 1)
      assert.equal(count(recovered.tree), 1)
      const drawn = find(recovered.tree, surface)
      assert.equal(drawn.drawing, '[{"k":"group","r":1,"z":1,"o":[{"k":"polygon","c":"ink","p":[null,0,1,0,0,1]}]}]')
      assert.equal(drawn.drawingNonFinite, '[[1,0,"NaN"]]')
      // Inside a repeat, the drift does not tile; the same gradient sheet fits on one surface.
      const repeated = await input(budgeted.session, recovered.tree, button('Repeat gradient'), 40)
      assert.equal(count(repeated.tree), 41)
      const [sheet] = decodeGfxOps(find(repeated.tree, surface).drawing)
      assert.deepEqual([sheet.kind, sheet.w, sheet.h], ['repeat', 20, 20])
      await post('close', {session: budgeted.session})
    }

    const pairedSource = (entries = '1, 2', decimals = 0, amountAction = '') => `import * as ui from "std/ui"
@jsonable class AppState { entries: number[]; ticks: number; }
function init(): AppState { return {entries: [${entries}], ticks: 0}; }
function tick(state: AppState, ms: number): AppState { state.ticks = state.ticks + 1; return state; }
function remove(state: AppState, index: number): AppState {
  let kept: number[] = [];
  let i: number = 0;
  while (i < state.entries.length()) {
    if (i !== index) { kept.push(state.entries[i]); }
    i = i + 1;
  }
  state.entries = kept;
  return state;
}
function view(state: AppState): ui.View {
  let rows: ui.View[] = [];
  let amounts: ui.View[] = [];
  let moments: ui.View[] = [];
  let i: number = 0;
  while (i < state.entries.length()) {
    let entry: number = state.entries[i];
    let label: string = ui.numberToString(entry);
    rows.push(ui.ListItem("default", "Entry " + label, "", "", "", 0, false, ""));
    rows.push(ui.ActionBar("end", [ui.Button("secondary", "Remove entry", "remove", i, true)]));
    amounts.push(ui.NumberListItem("default", "Amount", "", entry + state.ticks / 100, "$", "", 1, "${amountAction}", 0, ${Boolean(amountAction)}, "", ${decimals}));
    amounts.push(ui.SectionHeader("default", "Details", "", ""));
    amounts.push(ui.ActionBar("end", [ui.Button("secondary", "Remove amount", "remove", i, true)]));
    moments.push(ui.TimelineItem("default", "Moment", "", label, "", 0, false, ""));
    moments.push(ui.ActionBar("end", [ui.Button("secondary", "Remove moment", "remove", i, true)]));
    i = i + 1;
  }
  if (state.ticks > 0) { amounts.push(ui.SectionHeader("default", "Updated", "", "")); }
  return ui.Column("default", [ui.NumberText("metric", state.ticks, "", "", 1),
    ui.Ticker("default", "tick", 16, true, "tick"),
    ui.ListGroup("default", "", rows), ui.ListGroup("default", "Updates: " + ui.numberToString(state.ticks), amounts),
    ui.Timeline("default", "", moments)]);
}`
    const paired = await post('start', {source: pairedSource()})
    const pairedSession = paired.session
    const actions = ['Remove entry', 'Remove amount', 'Remove moment'].map(button)
    await delay(paired.tickerInMs + 1)
    const pairedTick = await post('input', {session: pairedSession})
    assert.equal(count(pairedTick.tree), 1)
    assert.equal(find(pairedTick.tree, kind('numberlistitem')).display, '$1')
    for (const action of actions) assert.equal(find(pairedTick.tree, action).webKey, find(paired.tree, action).webKey)
    // The press started before the tick. Its amount is still displayed as $1.
    const remaining = await input(pairedSession, paired.tree, actions[1], 0)
    for (const action of actions) {
      assert.notEqual(find(remaining.tree, action).webKey, find(paired.tree, action).webKey)
      await input(pairedSession, paired.tree, action, 0, 409)
    }
    const afterStale = await post('input', {session: pairedSession})
    assert.equal(find(afterStale.tree, listItem).text, 'Entry 2')
    const removedLast = await input(pairedSession, afterStale.tree, actions[0], 0)
    assert.equal(find(removedLast.tree, listItem), null)
    await post('close', {session: pairedSession})

    const amountRow = kind('numberlistitem'), amountAction = actions[1]
    const rounded = await post('start', {source: pairedSource('1.01, 1.02', 0, 'remove')})
    const shifted = await input(rounded.session, rounded.tree, amountAction, 0)
    assert.deepEqual([find(rounded.tree, amountRow).display, find(shifted.tree, amountRow).display], ['$1', '$1'])
    for (const control of [amountRow, amountAction]) await input(rounded.session, rounded.tree, control, 0, 409)
    const removedRounded = await input(rounded.session, shifted.tree, amountRow, 0)
    assert.equal(find(removedRounded.tree, amountRow), null)
    await post('close', {session: rounded.session})

    const precise = await post('start', {source: pairedSource('1.01, 1.02', 2, 'tick')})
    await delay(precise.tickerInMs + 1)
    const pulsed = await post('input', {session: precise.session})
    assert.deepEqual([find(precise.tree, amountRow).display, find(pulsed.tree, amountRow).display], ['$1.01', '$1.02'])
    for (const control of [amountRow, amountAction]) assert.equal(find(pulsed.tree, control).webKey, find(precise.tree, control).webKey)
    // The old row key still works. That discrete change must invalidate both keys, though.
    const bumped = await input(precise.session, precise.tree, amountRow, 0)
    assert.equal(find(bumped.tree, amountRow).display, '$1.03')
    for (const control of [amountRow, amountAction]) await input(precise.session, pulsed.tree, control, 0, 409)
    await post('close', {session: precise.session})

    const orderAction = 'ui.ActionBar("end", [ui.Button("secondary", "Remove amount", "remove", i, true)])'
    const orderView = (wrapper, titleOnSection = false, siblingAction = false, heading) => `function order(title: string, total: number, i: number): ui.View {
  let group: ui.View = ui.ListGroup("default", ${titleOnSection ? '""' : 'title'}, [
    ui.NumberListItem("default", "Amount", "", total, "$", "", 1, "remove", i, true, "", 0)${siblingAction ? '' : `,
    ${orderAction}`}]);
  return ${wrapper === 'Section' ? `ui.Section("content", ${heading ?? (titleOnSection ? 'title, ""' : '"", ""')}, [group${siblingAction ? `, ${orderAction}` : ''}])` :
    wrapper === 'Card' ? 'ui.Card("surface", [ui.Column("default", [group])])' : 'group'};
}`
    const ordersSource = (changesTotal, titleA, titleB, nested, wrapper) => `import * as ui from "std/ui"
@jsonable class AppState { ticks: number; removed: boolean; }
function init(): AppState { return {ticks: 0, removed: false}; }
function expire(s: AppState, ms: number): AppState { s.ticks = s.ticks + 1; return s; }
function remove(s: AppState, i: number): AppState { s.removed = true; return s; }
${orderView(wrapper)}
function view(s: AppState): ui.View {
  let expired: boolean = s.ticks >= ${titleA === titleB ? 2 : 1};
  let increment: number = 0;
  if (!expired && s.ticks > 0) { increment = 1; }
  let orders: ui.View[] = [ui.Ticker("default", "expires", 16, !expired, "expire")];
  if (!expired) { orders.push(order(${JSON.stringify(titleA)}, 10 + increment, 0)); }
  if (!s.removed) {
    let title: string = ${JSON.stringify(titleB)};
    let total: number = 20 + increment;
    if (${changesTotal} && expired) { title = "Order B: $10"; total = 10.1; }
    orders.push(order(title, total, orders.length() - 1));
  }
  return ${nested ? 'ui.ListGroup("default", "Orders", orders)' : 'ui.Column("default", orders)'};
}`
    const orderGroups = tree => tree.children.map(child => find(child, kind('listgroup'))).filter(Boolean)
    for (const [changesTotal, titleA, titleB, nested, wrapper] of [
      [false, 'Order A', 'Order B'], [true, 'Order A', 'Order B'],
      [false, 'Order', 'Order'], [false, '', '', true],
      [false, 'Order', 'Order', false, 'Section'], [true, 'Order A', 'Order B', false, 'Card'],
    ]) {
      const groups = await post('start', {source: ordersSource(changesTotal, titleA, titleB, nested, wrapper)})
      const originals = orderGroups(groups.tree), controls = [amountRow, amountAction]
      let beforeExpiry = groups
      if (titleA === titleB) {
        // A tick can change both amounts without shifting either group.
        await delay(groups.tickerInMs + 1)
        beforeExpiry = await post('input', {session: groups.session})
        const updated = orderGroups(beforeExpiry.tree)
        assert.deepEqual(updated.map(group => find(group, amountRow).display), ['$11', '$21'])
        assert.deepEqual(updated.map(group => controls.map(control => find(group, control).webKey)),
          originals.map(group => controls.map(control => find(group, control).webKey)))
      }
      await delay(beforeExpiry.tickerInMs + 1)
      const expired = await post('input', {session: groups.session})
      const survivors = orderGroups(expired.tree)
      assert.equal(survivors.length, 1)
      const [survivor] = survivors
      assert.equal(survivor.text, changesTotal ? 'Order B: $10' : titleB)
      assert.equal(find(survivor, amountRow).display, changesTotal ? '$10' : '$20')
      for (const control of controls) {
        // Both keys were captured before the first order expired and the second moved into its slot.
        for (const [i, order] of originals.entries()) {
          const stale = await input(groups.session, order, control, i, 409)
          assert.match(stale.error, /no longer active/)
        }
      }
      const removedOrder = await input(groups.session, expired.tree, amountAction, 0)
      assert.equal(find(removedOrder.tree, amountRow), null)
      await post('close', {session: groups.session})
    }

    for (const [layout, headingKind, titleStyle] of [
      ['groups', 'sectionheader'], ['blocks', 'sectionheader'], ['section', 'sectionheader'], ['rows', 'listitem'],
      ['cards', 'text', 'title'], ['cards', 'text', 'heading'], ['heroes', 'hero'], ['headers', 'header'],
    ]) {
      const sectionHeader = 'ui.SectionHeader("default", s.orders[i], "", "")'
      const row = `ui.ListItem("default", ${layout === 'rows' ? 's.orders[i]' : '"Pending"'}, "", "", "", 0, false, "")`
      const action = 'ui.ActionBar("end", [ui.Button("secondary", "Remove order", "remove", i, true)])'
      const flatHeaders = layout === 'blocks' || layout === 'section'
      const flat = flatHeaders || layout === 'rows'
      const editors = `ui.Column("default", [ui.TextField("default", "Note", s.note, "edit"),
        ui.Checkbox("default", "Marked", s.marked, "mark"), ui.Surface("default", 20, 20, "draw", "", "touch")])`
      let nodes
      if (flatHeaders) nodes = [sectionHeader, ...(layout === 'blocks' ? [row] : []), editors, action]
      else if (layout === 'rows') nodes = [row, action]
      else if (layout === 'cards') nodes = [`ui.Card("surface", [ui.Text("${titleStyle}", s.orders[i]), ${action}])`]
      else if (layout === 'heroes') nodes = [`ui.Hero("plain", "", s.orders[i], "", [${action}])`]
      else if (layout === 'headers') {
        nodes = [`ui.Card("surface", [ui.Column("default", [ui.Header("default", s.orders[i], "", "", ""), ${action}])])`]
      } else nodes = [`ui.ListGroup("default", "", [${sectionHeader}, ${row}, ${action}])`]
      const content = layout === 'section' ? '[ui.Section("content", "", "", orders)]'
        : flat ? '[ui.ListGroup("default", "", orders)]' : 'orders'
      const {session, tree} = await post('start', {source: `import * as ui from "std/ui"
${flatHeaders ? 'import * as gfx from "std/gfx"\n' : ''}@jsonable class AppState { orders: string[]; note: string; marked: boolean; }
function init(): AppState { return {orders: ["Order A", "Order B", "Order C"], note: "", marked: false}; }
${flatHeaders ? `function edit(s: AppState, note: string): AppState { s.note = note; return s; }
function mark(s: AppState, checked: boolean): AppState { s.marked = checked; return s; }
function touch(s: AppState, point: gfx.Pointer): AppState { s.marked = true; return s; }
function draw(s: AppState): gfx.Shape[] { return [gfx.rect(0, 0, 20, 20, "#121c30")]; }
` : ''}function swap(s: AppState, v: number): AppState { s.orders = [s.orders[1], s.orders[0], s.orders[2]]; return s; }
function remove(s: AppState, index: number): AppState {
  let kept: string[] = [];
  let i: number = 0;
  while (i < s.orders.length()) {
    if (i !== index) { kept.push(s.orders[i]); }
    i = i + 1;
  }
  s.orders = kept;
  return s;
}
function view(s: AppState): ui.View {
  let orders: ui.View[] = [];
  let i: number = 0;
  while (i < s.orders.length()) {
    ${nodes.map(node => `orders.push(${node});`).join('\n    ')}
    i = i + 1;
  }
  return ui.Column("default", [ui.Button("primary", "Swap orders", "swap", 0, s.orders.length() === 3),
    ui.Column("default", ${content})]);
}`})
      const heading = kind(headingKind), remove = button('Remove order')
      const editorsToCheck = flatHeaders ? [[kind('field'), 'stale edit'], [kind('checkbox'), true],
        [surface, {phase: 'down', id: 1, x: 1, y: 1}]] : []
      const controls = [[remove], ...editorsToCheck]
      function blocks(tree) {
        const orders = tree.children[1].children
        if (!flat) return orders.map(order => [order])
        const children = orders[0].children
        return children.filter(heading).map((_, i) => children.slice(i * nodes.length, (i + 1) * nodes.length))
      }
      const inBlock = (block, control) => block.map(node => find(node, control)).find(Boolean)
      const describe = blocks => blocks.map(block => inBlock(block, heading).text)
      async function rejectHeld(block) {
        for (const [control, value] of controls) {
          const held = inBlock(block, control)
          const stale = await input(session, held, control, value ?? held.eventValue, 409)
          assert.match(stale.error, /no longer active/)
        }
      }
      const originals = blocks(tree)
      assert.deepEqual(describe(originals), ['Order A', 'Order B', 'Order C'])
      const moved = blocks((await input(session, tree, button('Swap orders'), 0)).tree)
      assert.deepEqual(describe(moved), ['Order B', 'Order A', 'Order C'])
      for (const block of originals.slice(0, 2)) await rejectHeld(block)
      for (const [control] of controls) assert.equal(inBlock(moved[2], control).webKey, inBlock(originals[2], control).webKey)
      const removed = blocks((await input(session, inBlock(moved[1], remove), remove, 1)).tree)
      assert.deepEqual(describe(removed), ['Order B', 'Order C'])
      await rejectHeld(moved[1])
      for (const [control] of editorsToCheck) {
        assert.equal(inBlock(removed[0], control).webKey, inBlock(moved[0], control).webKey)
      }
      await post('close', {session})
    }

    for (const previewKind of ['section', 'listgroup', 'timeline']) {
      const grouped = previewKind !== 'section', timeline = previewKind === 'timeline'
      const save = 'ui.Button("primary", "Save", "save", 0, true)'
      const draft = `ui.TextField("default", "Note", s.note, "edit"), ui.ListGroup("default", "Items", [
      ui.ListItem("default", "First item", "", "", "", 0, false, "")${grouped ? `, ui.ActionBar("end", [${save}])` : ''}]),
    ${grouped ? '' : `${save}, `}ui.Text("body", "Saved: " + s.saved)`
      const previewView = grouped
        ? `ui.${timeline ? 'Timeline' : 'ListGroup'}("default", "Preview", [
      ui.${timeline ? 'TimelineItem' : 'ListItem'}("default", s.note, "", "", "", 0, false, "")])`
        : 'ui.Section("content", "Preview", "", [ui.Text("body", s.note)])'
      const {session, tree} = await post('start', {source: `import * as ui from "std/ui"
@jsonable class AppState { note: string; saved: string; }
function init(): AppState { return {note: "", saved: ""}; }
function edit(s: AppState, note: string): AppState { s.note = note; return s; }
function save(s: AppState, v: number): AppState { s.saved = s.note; return s; }
function view(s: AppState): ui.View {
  return ui.Column("default", [${grouped ? draft : `ui.Section("content", "Draft", "", [${draft}])`},
    ui.When(s.note !== "", ${previewView})]);
}`})
      const field = kind('field'), preview = n => n.kind === previewKind && n.text === 'Preview'
      const previewText = kind(grouped ? timeline ? 'timelineitem' : 'listitem' : 'text')
      assert.equal(find(tree, preview), null)
      const typed = await input(session, tree, field, 'First edit')
      assert.equal(find(find(typed.tree, preview), previewText).text, 'First edit')
      assert.equal(find(typed.tree, field).webKey, find(tree, field).webKey)
      // The Save press was captured before blurring the editor revealed Preview.
      const saved = await input(session, tree, button('Save'), 0)
      assert.equal(find(saved.tree, kind('text')).text, 'Saved: First edit')
      const typedAgain = await input(session, tree, field, 'Still editing')
      assert.equal(find(find(typedAgain.tree, preview), previewText).text, 'Still editing')
      const cleared = await input(session, typedAgain.tree, field, '')
      assert.equal(find(cleared.tree, preview), null)
      assert.equal(find(cleared.tree, kind('text')).text, 'Saved: First edit')
      // The Save press was captured before blurring the editor hid Preview.
      const savedEmpty = await input(session, typedAgain.tree, button('Save'), 0)
      assert.equal(find(savedEmpty.tree, kind('text')).text, 'Saved: ')
      await post('close', {session})
    }

    {
      const {composeProgram, globals, values} = require('../vera-harness/template-fixture')
      const source = composeProgram(['quick_log'], globals, [values('quick_log', {__BUTTON_IDX__: 'Log coffee'})])
      await withClockedWorker(async send => {
        const {tree} = await send(0, {source})
        const add = button('Log coffee'), key = find(tree, add).webKey
        assert.equal(find(tree, kind('listgroup')), null)
        for (const count of [1, 2]) {
          // Both taps use the binding captured before the history section appeared.
          const logged = await send(count, {event: {key, value: 0}})
          const history = find(logged.tree, kind('listgroup'))
          assert.equal(history.children.filter(listItem).length, count)
        }
      }, Date.UTC(2026, 0, 1, 12))
    }

    for (const [titleOnSection, siblingAction, nextTitles, removeIndex, wrapped, sharedHeading] of [
      [false, false, ['Order B', 'Order A'], 1],
      [true, false, ['Order B', 'Order A'], 1],
      [true, true, ['Order B', 'Order A'], 1],
      [true, true, ['Order B'], 0],
      [false, true, ['Order C', 'Order A', 'Order B'], 0, true],
      [true, true, ['Order B', 'Order A'], 1, false, 'subtitle'],
      [true, true, ['Order B'], 0, false, 'subtitle'],
      [true, true, ['Order B'], 0, false, 'title only'],
    ]) {
      const order = 'order(s.titles[i], total, i)'
      const advanceAt = sharedHeading ? 2 : 1
      const heading = sharedHeading && `"Order", ${sharedHeading === 'subtitle' ? 'title' : '""'}`
      const {session, tree, tickerInMs} = await post('start', {source: `import * as ui from "std/ui"
@jsonable class AppState { titles: string[]; ticks: number; draft: string; }
function init(): AppState { return {titles: ["Order A", "Order B"], ticks: 0, draft: ""}; }
function advance(s: AppState, ms: number): AppState {
  s.ticks = s.ticks + 1;
  if (s.ticks === ${advanceAt}) { s.titles = ${JSON.stringify(nextTitles)}; }
  return s;
}
function edit(s: AppState, value: string): AppState { s.draft = value; return s; }
function remove(s: AppState, i: number): AppState {
  let kept: string[] = [];
  let j: number = 0;
  while (j < s.titles.length()) {
    if (j !== i) { kept.push(s.titles[j]); }
    j = j + 1;
  }
  s.titles = kept;
  return s;
}
${orderView('Section', titleOnSection, siblingAction, heading)}
function view(s: AppState): ui.View {
  let orders: ui.View[] = [ui.Ticker("default", "advance", 16, s.ticks < ${advanceAt}, "advance"),
    ui.Section("content", "Draft", "", [ui.TextField("default", "Note", s.draft, "edit")])];
  let i: number = 0;
  while (i < s.titles.length()) {
    let total: number = 10;
    if (s.titles[i] === "Order B") { total = 20; }
    if (s.ticks < ${advanceAt}) { total = total + s.ticks; }
    orders.push(${wrapped ? `ui.Card("surface", [ui.Column("default", [${order}])])` : order});
    i = i + 1;
  }
  return ui.Column("default", orders);
}`})
      const orders = tree => tree.children.map(child => find(child, n => n.kind === 'section' && n.text !== 'Draft')).filter(Boolean)
      const describe = order => [(titleOnSection ? order : find(order, kind('listgroup'))).text,
        order.label, find(order, amountRow).display]
      const expected = (names, increment = 0) => names.map(name => [sharedHeading ? 'Order' : name,
        sharedHeading === 'subtitle' ? name : '', `$${(name === 'Order B' ? 20 : 10) + increment}`])
      const originals = orders(tree), initialTitles = ['Order A', 'Order B']
      assert.deepEqual(originals.map(describe), expected(initialTitles))
      let beforeAdvance = {tickerInMs}
      if (sharedHeading) {
        await delay(tickerInMs + 1)
        beforeAdvance = await post('input', {session})
        const updated = orders(beforeAdvance.tree)
        assert.deepEqual(updated.map(describe), expected(initialTitles, 1))
        for (const [i, order] of updated.entries()) for (const control of [amountRow, amountAction]) {
          assert.equal(find(order, control).webKey, find(originals[i], control).webKey)
        }
      }
      await delay(beforeAdvance.tickerInMs + 1)
      const advanced = orders((await post('input', {session})).tree)
      assert.deepEqual(advanced.map(describe), expected(nextTitles))
      for (const [i, order] of originals.entries()) for (const control of [amountRow, amountAction]) {
        // Reusing an old index can target the wrong order after the tick.
        const stale = await input(session, order, control, i, 409)
        assert.match(stale.error, /no longer active/)
      }
      const edited = await input(session, tree, kind('field'), 'Still editing')
      assert.equal(find(edited.tree, kind('field')).value, 'Still editing')
      assert.deepEqual(orders(edited.tree).map(describe), expected(nextTitles))
      const removed = await input(session, advanced[removeIndex], amountAction, removeIndex)
      assert.deepEqual(orders(removed.tree).map(describe), expected(nextTitles.filter((_, i) => i !== removeIndex)))
      await post('close', {session})
    }

    {
      const {session, tree} = await post('start', {source: `import * as ui from "std/ui"
import * as math from "std/math"
@jsonable class AppState { argument: string; }
function init(): AppState { return {argument: ""}; }
function remember(s: AppState, value: number): AppState { s.argument = ui.numberToString(value); return s; }
function view(s: AppState): ui.View {
  return ui.Column("default", [ui.Text("body", s.argument),
    ui.Button("primary", "NaN", "remember", math.sqrt(-1), true),
    ui.Button("primary", "Infinity", "remember", math.pow(10, 1000), true),
    ui.Button("primary", "-Infinity", "remember", math.pow(-10, 1001), true),
    ui.Button("primary", "Finite", "remember", 7, true),
    ui.NumberText("metric", 7, "", "", 1.5), ui.NumberText("metric", 7, "", "", 1000)]);
}`})
      assert.deepEqual(tree.children.filter(kind('numbertext')).map(n => n.display), ['07', '0'.repeat(255) + '7'])
      await input(session, tree, button('NaN'), 0, 409)
      await input(session, tree, button('Finite'), null, 409)
      await input(session, tree, button('Finite'), '7', 409)
      for (const [label, wire, expected] of [['NaN', null, 'NaN'], ['Infinity', null, 'Infinity'],
        ['-Infinity', null, '-Infinity'], ['Finite', 7, '7']]) {
        const control = button(label)
        const value = find(tree, control).eventValue
        assert.equal(value, wire)
        const accepted = await input(session, tree, control, value)
        assert.equal(find(accepted.tree, kind('text')).text, expected)
      }
      await post('close', {session})
    }

    const sdkSource = await fs.readFile(path.join(__dirname, '../vera-harness/examples/widget-source.vera'), 'utf8')
    const sdk = await post('start', {source: sdkSource.replace('  sdk.call(', '  state.value = "uncommitted";\n  sdk.call(')
      .replace('function view(', 'function inspect(state: AppState, v: number): AppState { state.asOf = "Inspected"; return state; }\nfunction view(')
      .replace('"refresh", 0, true)]); }', '"refresh", 0, true), ui.Button("primary", "Inspect", "inspect", 0, true)]); }')})
    const denied = await input(sdk.session, sdk.tree, button('Refresh'), 0)
    assert.equal(denied.rolledBack, true)
    assert.match(denied.notice, /Phone functions are not available/)
    assert.equal(find(denied.tree, kind('text')).text, '2455.62')
    const redrawn = await input(sdk.session, denied.tree, button('Inspect'), 0)
    assert.ok(find(redrawn.tree, n => n.kind === 'text' && n.text === 'Inspected'), 'Inspect must produce a fresh frame')
    assert.equal(find(redrawn.tree, kind('text')).text, '2455.62')
    await post('close', {session: sdk.session})
    console.log('Player: isolated sessions, aborts, actions, drawing, timers, web keys, saved program and screen navigation passed')
  } finally {
    app.close()
    await new Promise(resolve => app.server.close(resolve))
    mock.timers.reset()
    monotonic.mock.restore()
    wall.mock.restore()
    await fs.rm(output, {recursive: true, force: true})
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
