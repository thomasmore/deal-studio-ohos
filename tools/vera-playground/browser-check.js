'use strict'

// Real Chromium input, the local HTTP server and the real VM. No model or phone.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const {runBrowserSmoke, openProgram, rendered, button} = require('./browser-smoke')

const program = `import * as ui from "std/ui"
import * as gfx from "std/gfx"
import * as time from "std/time"
import * as strings from "std/strings"
@jsonable class AppState { note: string; picked: number; lifts: number; trace: string; contact: number; }
function init(): AppState { return {note: "", picked: 17, lifts: 0, trace: "Idle", contact: -1}; }
function edit(state: AppState, note: string): AppState {
  state.note = note;
  if (note === "bad") { state.picked = time.atLocalTime(0, 1440); }
  return state;
}
function pick(state: AppState, v: number): AppState { state.picked = v; return state; }
function touch(state: AppState, p: gfx.Pointer): AppState {
  if (p.phase === "down" && state.note === "trap") { state.picked = time.atLocalTime(0, 1440); }
  if (p.phase === "up") { state.lifts = state.lifts + 1; }
  if (state.note === "drag") {
    if (p.phase === "down" && p.x > 70 && p.x < 80 && p.y > 20 && p.y < 28) { state.trace = "Rotated down"; }
    if (p.phase === "move" && p.x > 100 && p.y < 0) { state.trace = "Outside move"; }
    if (p.phase === "up" && p.x > 100 && p.y < 0) { state.trace = "Outside up"; }
  }
  if (state.note === "multi") {
    if (p.phase === "down") {
      if (state.contact >= 0) { state.picked = time.atLocalTime(0, 1440); }
      state.contact = p.id;
      state.trace = "Touch began";
    }
    if (p.phase === "cancel" && p.id === state.contact) {
      state.contact = -1;
      state.trace = "Touch cancelled";
    }
  }
  return state;
}
function draw(state: AppState): gfx.Shape[] {
  return [gfx.moving("swing", 0, 50, 2, [gfx.circle(50, 24, 5, "#ff3300")])];
}
function pressed(state: AppState): gfx.Shape[] { return [gfx.circle(50, 16, 8, "#33ff00")]; }
function view(state: AppState): ui.View {
  let options: string[] = ["Red", "Green"];
  if (state.picked > 17) { options = ["Short", "Long"]; }
  let angle: number = 0;
  let drawing: string = "draw";
  if (state.note === "drag") { angle = 180; }
  if (state.trace === "Rotated down" || state.trace === "Outside move") { drawing = "pressed"; }
  return ui.Column("default", [
    ui.Text("body", state.note + ":" + ui.numberToString(state.picked) + ":" + ui.numberToString(state.lifts)),
    ui.TextField("default", "Note " + ui.numberToString(strings.length(state.note)), state.note, "edit"),
    ui.Button("primary", "Save", "pick", 0, state.note !== ""),
    ui.Slider("default", "Picked " + ui.numberToString(state.picked), state.picked, 0, 36, "pick"),
    ui.Select("default", "Options", options, 0, "pick"),
    ui.Transform("default", [0, 0, angle], 0, 0, [ui.Surface("clear", 100, 32, drawing, "", "touch")]),
    ui.Layers("default", 100, 32, [ui.Surface("clear", 100, 32, "draw", "", "")]),
    ui.Text("body", state.trace)
  ]);
}`

const {inputURL, recordInputs, withHeldResponse} = require('./browser-fixture')
const {exerciseForm, formScopesProgram} = require('./browser-forms')
const exerciseFigures = require('./browser-figures').exerciseFigures.bind(null, {
  exerciseSurfaceKeyboard, exerciseTabs,
})

const older = '1700000000000-00000001', cancelled = '1700000000001-00000002', newer = '1700000000002-00000003'
const randomDraft = {id: '1700000000003-00000004', createdAt: new Date(1700000000003).toISOString(),
  mode: 'manual', status: 'complete', prompt: 'Unused Random request', attemptCount: 1}
const earlierPrompt = 'Earlier comparison'
const stateURL = '**/api/state*'

async function save(output, id, prompt, selector, sources, promptGeneration) {
  const paths = {cloud: {status: 'interrupted'}, local: {status: 'skipped'}}
  for (const [kind, source] of Object.entries(sources)) {
    paths[kind] = {status: 'complete', served: true, note: kind === 'cloud' ? prompt : 'Local result'}
    const dir = path.join(output, id, kind)
    await fs.mkdir(dir, {recursive: true})
    await fs.writeFile(path.join(dir, 'program.vera'), source)
  }
  await fs.mkdir(path.join(output, id), {recursive: true})
  await fs.writeFile(path.join(output, id, 'comparison.json'), JSON.stringify({
    id, prompt, startedAt: new Date(Number(id.slice(0, 13))), selector, paths, promptGeneration,
  }))
}


async function editNote(page, field, note, state) {
  await field.fill(note)
  await field.press('Enter')
  await rendered(page, `${note}:${state}`)
}

async function exercise(page) {
  const field = page.getByRole('textbox', {name: /^Note /}), slider = page.getByRole('slider')
  const picture = page.locator('.vera-surface[data-interactive] canvas')
  const select = button(page, 'Options')
  const {inputs, stop} = recordInputs(page)
  const cdp = await page.context().newCDPSession(page)
  try {
    assert.ok(await button(page, 'Save').isDisabled())
    // The label changes in a real VM frame while Chromium is composing in the same editor.
    await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 'first', async (held, release) => {
      await field.fill('first')
      await field.press('Enter')
      await held()
      await field.selectText()
      await cdp.send('Input.imeSetComposition', {text: 'に', selectionStart: 1, selectionEnd: 1})
      await page.clock.fastForward(500)
      assert.deepEqual(inputs, ['first'])
      release()
      await page.getByRole('textbox', {name: 'Note 5'}).waitFor()
      assert.equal(await field.inputValue(), 'に')
      assert.ok(await field.evaluate(el => el === document.activeElement))
      await cdp.send('Input.insertText', {text: '日本'})
    })
    await page.clock.runFor(450)
    await rendered(page, '日本:17:0')
    await page.getByRole('textbox', {name: 'Note 2'}).waitFor()
    await page.keyboard.type('!')
    await page.clock.runFor(450)
    await rendered(page, '日本!:17:0')
    assert.ok(await button(page, 'Save').isEnabled())
    assert.deepEqual(inputs.splice(0), ['first', '日本', '日本!'])

    // More slider samples and a selection are queued before the real old-list response arrives.
    await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 18, async held => {
      await slider.press('ArrowRight')
      await held()
      await slider.press('ArrowRight')
      await slider.press('ArrowRight')
      await select.click()
      await page.getByRole('option', {name: 'Green', exact: true}).click()
      await button(page, 'Save').click()
    })
    await rendered(page, '日本!:20:0')
    assert.equal(await slider.inputValue(), '20')
    assert.deepEqual(inputs.splice(0), [18, 20], 'an undelivered selection and its dependent Save must both be cancelled')
    await select.click()
    const selected = page.getByRole('option', {name: 'Short', exact: true, selected: true})
    await selected.click()
    await rendered(page, '日本!:0:0')
    assert.deepEqual(inputs.splice(0), [0], 'choosing the selected option must call the VM')

    // Replace the options after pointerdown, not after a complete click queued in flight.
    await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 36, async (held, release) => {
      await slider.press('End')
      await held()
      await select.click()
      await page.getByRole('option', {name: 'Green', exact: true}).hover()
      await page.mouse.down()
      release()
      await rendered(page, '日本!:36:0')
      await page.mouse.up()
    })
    await slider.press('Home')
    await rendered(page, '日本!:0:0')
    assert.deepEqual(inputs.splice(0), [36, 0], 'pointer release must not select from the replacement list')

    // Deliver the rejection while the correction is still inside its debounce window.
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000))
    try {
      await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 'bad', async (held, release) => {
        await field.fill('bad')
        await field.press('Enter')
        await held()
        await field.fill('good')
        release()
        await page.locator('#notice').filter({hasText: 'Program error'}).waitFor()
        assert.equal(await field.inputValue(), 'good')
        assert.deepEqual(inputs, ['bad'])
      })
      await page.clock.runFor(450)
      await rendered(page, 'good:0:0')
      assert.deepEqual(inputs.splice(0), ['bad', 'good'], 'rollback must not cancel the newer edit')
    } finally { await page.clock.resume() }

    // Hold through a failed blur, then a failed down. The next edit is a barrier for a stray up.
    for (const note of ['bad', 'trap']) {
      await picture.hover()
      await field.fill(note)
      if (note === 'trap') {
        await field.press('Enter')
        await rendered(page, 'trap:0:0')
      }
      await page.mouse.down()
      await page.locator('#notice').filter({hasText: 'Program error'}).waitFor()
      await page.mouse.up()
      await editNote(page, field, `after ${note}`, '0:0')
    }
    await picture.click()
    await rendered(page, 'after trap:0:1')
    assert.deepEqual(inputs.splice(0).filter(value => value?.phase).map(value => value.phase), ['down', 'down', 'up'])

    const layer = page.locator('.vera-layers canvas')
    const before = await layer.evaluate(el => el.toDataURL())
    await layer.click()
    await page.waitForFunction(pixels => document.querySelector('.vera-layers canvas').toDataURL() !== pixels, before)
    assert.deepEqual(inputs, [], 'decorative drawing animates without sending VM input')

    await editNote(page, field, 'drag', '0:1')
    await picture.scrollIntoViewIfNeeded()
    let box = await picture.boundingBox()
    await page.mouse.move(box.x + box.width / 4, box.y + box.height / 4)
    await page.mouse.down()
    await rendered(page, 'Rotated down')
    await page.waitForFunction(() => {
      const canvas = document.querySelector('.vera-surface[data-interactive] canvas')
      const [red, green] = canvas.getContext('2d').getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data
      return green > 200 && red < 100 // The new draw function paints green at the center.
    })
    await page.mouse.move(box.x - 20, box.y + box.height + 20)
    await rendered(page, 'Outside move')
    await page.mouse.up()
    await rendered(page, 'Outside up')
    await rendered(page, 'drag:0:2')

    await editNote(page, field, 'multi', '0:2')
    inputs.length = 0
    await picture.scrollIntoViewIfNeeded()
    box = await picture.boundingBox()
    const touchPoint = (id, x, y = 0.5) => ({id, x: box.x + box.width * x, y: box.y + box.height * y})
    const a = touchPoint(1, 1 / 3), b = touchPoint(2, 2 / 3)
    const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', {type, touchPoints})
    await cdp.send('Emulation.setTouchEmulationEnabled', {enabled: true, maxTouchPoints: 2})
    for (const loss of [null, 'request', 'response']) {
      await touch('touchStart', [a])
      await rendered(page, 'Touch began')
      let lostTurn
      const interruptCleanup = async route => {
        const {turn, value} = route.request().postDataJSON()
        if (lostTurn !== undefined || value?.phase !== 'cancel') return route.fallback()
        lostTurn = turn
        if (loss === 'response') await route.fetch({timeout: 10000})
        await route.abort()
      }
      if (loss) await page.route(inputURL, interruptCleanup)
      try {
        // Second down traps; the confirmed first down must be cancelled.
        const [trap, snapshot] = await Promise.all([
          page.waitForResponse(res => res.url().endsWith('/api/player/input') && res.request().postDataJSON().value?.phase === 'down'),
          loss ? page.waitForResponse(res => res.url().endsWith('/api/player/frame') && res.ok()) : null,
          touch('touchStart', [a, b]),
        ])
        assert.equal((await trap.json()).rolledBack, true)
        if (snapshot) assert.equal((await snapshot.json()).receipt?.turn === lostTurn, loss === 'response')
        await rendered(page, 'Touch cancelled')
      } finally {
        if (loss) await page.unroute(inputURL, interruptCleanup)
      }
      await touch('touchCancel', [])
      const phases = inputs.splice(0)
      assert.deepEqual(phases.map(value => value.phase), loss === 'request' ? ['down', 'down', 'cancel', 'cancel'] : ['down', 'down', 'cancel'])
      const [first, second, cancel, retry] = phases
      assert.notEqual(first.id, second.id)
      assert.equal(cancel.id, first.id)
      if (loss === 'request') assert.deepEqual(retry, cancel)
      await touch('touchStart', [a])
      await rendered(page, 'Touch began')
      await touch('touchCancel', [])
      await rendered(page, 'Touch cancelled')
      assert.deepEqual(inputs.splice(0).map(value => value.phase), ['down', 'cancel'])
    }

    await editNote(page, field, 'sweep', '0:2')
    inputs.length = 0
    await picture.scrollIntoViewIfNeeded()
    box = await picture.boundingBox()
    const startA = touchPoint(1, 1 / 3), startB = touchPoint(2, 2 / 3)
    const earlyA = touchPoint(1, 1 / 4)
    const lastA = touchPoint(1, 1 / 5, 1 / 4), lastB = touchPoint(2, 4 / 5, 3 / 4)
    const assertPoint = (value, id, point) => {
      assert.equal(value?.id, id)
      assert.ok(Math.abs(value.x - (point.x - box.x) * 100 / box.width) < 1 &&
        Math.abs(value.y - (point.y - box.y) * 32 / box.height) < 1,
      `wrong ${value.phase} coordinates for contact ${id}: (${value.x}, ${value.y})`)
    }
    const observed = await picture.evaluateHandle(canvas => {
      const moves = []
      let next
      const track = event => {
        moves.push(event.pointerId)
        if (next && event.pointerType === 'touch' && event.isPrimary === next.primary &&
          Math.abs(event.clientX - next.x) < 1 && Math.abs(event.clientY - next.y) < 1) next.resolve()
      }
      canvas.addEventListener('pointermove', track)
      return {
        moves,
        expect(point) { next = {...point, ...Promise.withResolvers()} },
        delivered: () => next.promise,
        stop() {
          canvas.removeEventListener('pointermove', track)
          next?.resolve()
        },
      }
    })
    try {
      await withHeldResponse(page, inputURL, req => req.postDataJSON().value?.phase === 'down', async (held, release) => {
        await touch('touchStart', [startA])
        await held()
        await touch('touchMove', [earlyA])
        await touch('touchStart', [earlyA, startB])
        let first, second = startB
        for (let i = 1; i <= 8; i++) {
          first = touchPoint(1, 1 / 3, 0.5 + i / 40)
          await touch('touchMove', [first, second])
          second = touchPoint(2, 2 / 3, 0.5 - i / 40)
          await touch('touchMove', [first, second])
        }
        await touch('touchMove', [first, lastB])
        await touch('touchMove', [lastA, lastB])
        await touch('touchEnd', [])
        assert.deepEqual(inputs.map(value => value.phase), ['down'])
        release()
        await rendered(page, 'sweep:0:4') // Both releases ran in the VM.
      })
      const domMoves = await observed.evaluate(({moves}) => moves)
      assert.ok(domMoves.filter((id, i) => i > 0 && id !== domMoves[i - 1]).length >= 8,
        'Chromium must deliver an interleaved burst while the response is held')
      assert.deepEqual(inputs.map(value => value.phase), ['down', 'move', 'down', 'move', 'move', 'up', 'up'],
        'keep only one move per contact within each run, without crossing the second down')
      const [downA, early, downB, ...burstTail] = inputs
      assert.notEqual(downA.id, downB.id)
      const moves = burstTail.slice(0, 2), ups = burstTail.slice(2)
      assert.deepEqual(moves.map(value => value.id), [downA.id, downB.id].sort(
        (a, b) => domMoves.lastIndexOf(a) - domMoves.lastIndexOf(b)))
      assertPoint(early, downA.id, earlyA)
      for (const [id, point] of [[downA.id, lastA], [downB.id, lastB]]) {
        assertPoint(moves.find(value => value.id === id), id, point)
        assertPoint(ups.find(value => value.id === id), id, point)
      }

      inputs.length = 0
      await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000))
      const points = [startA, startB]
      const move = async (contact, point) => {
        points[contact] = point
        // A starts alone and remains the primary touch. Arm the observer before CDP dispatch.
        await observed.evaluate(({expect}, expected) => expect(expected),
          {x: point.x, y: point.y, primary: contact === 0})
        let timer
        try {
          // CDP can return before the DOM event; the deadline must run outside the paused page.
          await Promise.race([
            Promise.all([touch('touchMove', points), observed.evaluate(({delivered}) => delivered())]),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error(
                `Chromium did not deliver touch move for contact ${point.id} at (${point.x}, ${point.y})`)), 5000)
            }),
          ])
        } finally { clearTimeout(timer) }
      }
      const moveBoth = async i => {
        // In each slot A moves first, then B, so arrival order alone always favors A.
        await move(0, touchPoint(1, 1 / 3, 0.5 + i / 30))
        await move(1, touchPoint(2, 2 / 3, 0.5 - i / 30))
      }
      const nextMove = () => page.waitForRequest(req => req.url().endsWith('/api/player/input') &&
        req.postDataJSON().value?.phase === 'move')
      let ids, pending, beforeAction
      try {
        await withHeldResponse(page, inputURL, req => req.postDataJSON().value?.phase === 'down', async (held, release) => {
          await touch('touchStart', [startA])
          await held()
          await touch('touchStart', points)
          await moveBoth(1)
          const sent = nextMove()
          release()
          await sent
        })
        assert.deepEqual(inputs.map(value => value.phase), ['down', 'down', 'move'])
        ids = inputs.slice(0, 2).map(value => value.id)
        assert.notEqual(ids[0], ids[1])
        assertPoint(inputs[2], ids[0], points[0])
        for (let i = 2; i <= 4; i++) {
          await moveBoth(i)
          const sent = nextMove()
          await page.clock.runFor(34)
          const {value} = (await sent).postDataJSON()
          const contact = value.id === ids[0] ? 0 : 1
          assertPoint(value, ids[contact], points[contact])
        }
        assert.deepEqual(inputs.slice(2).map(value => value.id).sort(), [...ids, ...ids].sort(),
          'both contacts must receive intermediate moves while the A-then-B stream is still active')

        // A discrete action separates the last pending sample from newer samples of the same contact.
        pending = inputs.at(-1).id === ids[0] ? 1 : 0
        beforeAction = points[pending]
        await button(page, 'Save').press('Enter')
        await moveBoth(5)
        await touch('touchEnd', [])
      } finally { await page.clock.resume() }
      await rendered(page, 'sweep:0:6')
      const actionTail = inputs.slice(6)
      assert.deepEqual(actionTail.map(value => value?.phase ?? value), ['move', 0, 'move', 'move', 'up', 'up'])
      assertPoint(actionTail[0], ids[pending], beforeAction)
      for (const [i, id] of ids.entries()) assertPoint(actionTail[2 + i], id, points[i])
    } finally {
      try { await observed.evaluate(({stop}) => stop()) }
      finally { await observed.dispose() }
    }
    await cdp.send('Emulation.setTouchEmulationEnabled', {enabled: false})
  } finally {
    stop()
    await cdp.detach()
  }
  await exerciseFrameRecovery(page)
}

async function exerciseFrameRecovery(parent) {
  const page = await parent.context().newPage()
  const frameURL = '**/api/player/frame'
  const {inputs, stop} = recordInputs(page)
  async function withLostInputResponse(matches, trigger, exercise) {
    const fetched = Promise.withResolvers(), drop = Promise.withResolvers()
    let delivery
    const handler = route => {
      if (delivery || !matches(route.request().postDataJSON().value)) return route.fallback()
      delivery = (async () => {
        try {
          await route.fetch({timeout: 10000})
          fetched.resolve()
        } catch (error) { fetched.reject(error) }
        await drop.promise
        await route.abort()
      })()
      return delivery
    }
    await page.route(inputURL, handler)
    try {
      let timer
      try {
        await Promise.all([
          Promise.race([fetched.promise, new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('No matching input response to drop')), 10000)
          })]),
          trigger(),
        ])
      } finally { clearTimeout(timer) }
      await exercise(drop.resolve)
    } finally {
      drop.resolve()
      await page.unroute(inputURL, handler)
      await delivery
    }
  }
  try {
    await page.goto(new URL('/runner', parent.url()).href)
    await openProgram(page, 'recovery.vera', `import * as ui from "std/ui"
@jsonable class AppState { count: number; ticks: number; }
function init(): AppState { return {count: 0, ticks: 0}; }
function add(state: AppState, value: number): AppState { state.count = state.count + value; return state; }
function tick(state: AppState, elapsed: number): AppState { state.ticks = state.ticks + 1; return state; }
function view(state: AppState): ui.View {
  if (state.count === 0) {
    return ui.Screen("before", [
      ui.Button("primary", "Navigate", "add", 1, true),
      ui.Button("secondary", "Old action", "add", 100, true)
    ]);
  }
  return ui.Screen("after", [
    ui.Text("body", "Count " + ui.numberToString(state.count)),
    ui.Text("body", "Recovery tick " + ui.numberToString(state.ticks)),
    ui.Button("primary", "Add", "add", 10, true),
    ui.Ticker("default", "once", 50, state.ticks === 0, "tick")
  ]);
}`)
    await page.route(frameURL, route => route.abort(), {times: 1})
    await withLostInputResponse(value => value === 1, () => button(page, 'Navigate').click(), async drop => {
      await button(page, 'Old action').click()
      drop()
    })
    await rendered(page, 'Count 1')
    await rendered(page, 'Recovery tick 1')
    await button(page, 'Add').click()
    await rendered(page, 'Count 11')
    assert.deepEqual(inputs.splice(0), [1, 10], 'do not replay the lost action or send the queued action from the old screen')

    // Lose the write before it reaches the server; a fresh press should still work.
    let lostTurn
    await page.route(inputURL, route => {
      lostTurn = route.request().postDataJSON().turn
      return route.abort()
    }, {times: 1})
    const [snapshot] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/player/frame') && res.ok()),
      button(page, 'Add').click(),
    ])
    assert.ok(Number.isSafeInteger(lostTurn) && lostTurn > 0, 'The lost input must carry a valid turn')
    assert.equal(snapshot.request().postDataJSON().turn, lostTurn, 'Recovery must request a snapshot for the lost input turn')
    await rendered(page, 'Running: recovery.vera')
    await button(page, 'Add').click()
    await rendered(page, 'Count 21')
    assert.deepEqual(inputs, [10, 10])

    let frameReads = 0
    const observeFrame = request => { if (request.url().endsWith('/api/player/frame')) frameReads++ }
    page.on('request', observeFrame)
    await page.route(inputURL, route => route.fulfill({
      status: 410, json: {error: 'Program worker stopped; check Node.js and TypeScript.'},
    }), {times: 1})
    await button(page, 'Add').click()
    await rendered(page, 'Program worker stopped; check Node.js and TypeScript. Select Reset to start again.')
    await button(page, 'Add').waitFor({state: 'detached'})
    await page.locator('#reset').click()
    await button(page, 'Navigate').waitFor()
    page.off('request', observeFrame)
    assert.equal(frameReads, 0, 'The browser must not request recovery after a 410')

    await exerciseLostEditResponse(page, inputs, withLostInputResponse)
    await exerciseSliderGestures(page, inputs, withLostInputResponse)
    await exerciseLostDraft(page, inputs, withLostInputResponse, frameURL)
  } finally {
    stop()
    await page.close()
  }
}

async function exerciseLostEditResponse(page, inputs, withLostInputResponse) {
  const field = page.getByRole('textbox', {name: /^Note /})
  const slider = page.getByRole('slider')
  const save = button(page, 'Save')
  const unconfirmed = 'The correction was not confirmed. Change it or press Escape to restore the accepted value.'
  const source = program
    .replace('  if (note === "bad")', '  if (note === "replace entry") { state.note = "Default entry"; }\n$&')
    .replace('function pick(', 'function editNext(state: AppState, note: string): AppState { return edit(state, note); }\n$&')
    .replace('  return ui.Column("default", [', `  let screen: string = "original";
  let editAction: string = "edit";
  if (state.note === "switch screen") { screen = "next"; }
  if (state.note === "rebind editor") { editAction = "editNext"; }
  return ui.Screen(screen, [`)
    .replace('state.note, "edit")', 'state.note, editAction)')
  for (const [scenario, sent, continuation, accepted, draft] of [
    ['rollback', 'bad', null, 'accepted', 'bad'],
    ['rollback-correction', 'bad', 'corrected', 'accepted', 'corrected'],
    ['accepted-correction', 'first', 'first continued', 'first', 'first continued'],
    ['replacement', 'replace entry', 'stale continuation', 'Default entry', null],
    ['screen-change', 'switch screen', 'stale continuation', 'switch screen', null],
    ['binding-change', 'rebind editor', 'stale continuation', 'rebind editor', null],
  ]) {
    inputs.length = 0
    const name = `lost-${scenario}.vera`
    const writes = ['accepted', sent]
    await openProgram(page, name, draft ? program : source)
    await editNote(page, field, 'accepted', '17:0')
    await withLostInputResponse(value => value === sent, async () => {
      await field.fill(sent)
      await field.press('Enter')
    }, async drop => {
      if (continuation) {
        await field.fill(continuation)
        await field.press('Enter') // Queue the newer revision before dropping the first response.
      }
      await slider.press('ArrowRight') // This write and the following Save are still queued.
      await save.click()
      assert.deepEqual(inputs, writes)
      drop()
      if (draft) {
        const notice = page.locator('#notice').filter({hasText: continuation ? unconfirmed : /^Program error:/})
        await notice.waitFor()
        if (continuation) await page.locator('#status.error').filter({hasText: unconfirmed}).waitFor()
        const issue = await field.getAttribute('aria-describedby')
        assert.equal(await page.locator(`#${issue}`).textContent(), await notice.textContent())
      } else {
        await rendered(page, `${accepted}:17:0`)
        await rendered(page, `Running: ${name}`)
      }
      assert.equal(await field.inputValue(), draft ?? accepted, scenario)
      assert.equal(await field.getAttribute('aria-invalid'), draft ? 'true' : null, scenario)
    })
    if (draft) await save.click()
    await slider.press('End') // A successful write drains any action that escaped recovery.
    await rendered(page, `${accepted}:36:0`)
    assert.deepEqual(inputs, [...writes, 36], 'do not replay edits, flush queued writes, or save an unconfirmed draft')
    if (draft && !continuation) {
      await editNote(page, field, 'corrected', '36:0')
      await save.click()
      await rendered(page, 'corrected:0:0')
      assert.deepEqual(inputs, [...writes, 36, 'corrected', 0])
    } else {
      if (draft) {
        assert.equal(await field.inputValue(), draft)
        await field.press('Escape')
        assert.equal(await field.inputValue(), accepted)
        assert.equal(await field.getAttribute('aria-invalid'), null)
      }
      await save.click()
      await rendered(page, `${accepted}:0:0`)
      assert.deepEqual(inputs, [...writes, 36, 0], 'Save uses the accepted value')
    }
  }

  const draftMessage = 'The edit was not confirmed. Change it or press Escape to restore the accepted value.'
  const screenChange = source.replace('state.note === "switch screen"', 'state.picked === 18')
  const shellScreenChange = screenChange
    .replace('return ui.Screen(screen, [', 'return ui.Column("default", [')
    .replace('ui.Text("body", state.trace)', 'ui.Screen(screen, [ui.Text("body", "Active screen: " + screen)])')
  for (const [scenario, fixture, accepted, keepDraft] of [
    ['enter', program, 'accepted', true],
    ['blur', program, 'accepted', true],
    ['replacement', program.replace('state.picked = v; return state;',
      'state.picked = v; if (v === 18) { state.note = "Default entry"; } return state;'), 'Default entry', false],
    ['screen-change', screenChange, 'accepted', false],
    ['shell-screen-change', shellScreenChange, 'accepted', true],
    ['binding-change', source.replace('state.note === "rebind editor"', 'state.picked === 18'), 'accepted', false],
  ]) {
    inputs.length = 0
    const name = `lost-slider-${scenario}.vera`
    await openProgram(page, name, fixture)
    await editNote(page, field, 'accepted', '17:0')
    if (scenario === 'shell-screen-change') await rendered(page, 'Active screen: original')
    await withLostInputResponse(value => value === 18, () => slider.press('ArrowRight'), async drop => {
      await field.fill('older draft')
      await field.press('Enter')
      await field.fill('queued draft')
      if (scenario !== 'blur') await field.press('Enter')
      await save.click() // Blur commits the latest draft in the blur case; Save also queues behind it.
      assert.deepEqual(inputs, ['accepted', 18])
      drop()
      await rendered(page, `${accepted}:18:0`)
      if (scenario === 'shell-screen-change') await rendered(page, 'Active screen: next')
      if (keepDraft) {
        await page.locator('#status.error').filter({hasText: draftMessage}).waitFor()
        const issue = await field.getAttribute('aria-describedby')
        assert.equal(await page.locator(`#${issue}`).textContent(), draftMessage)
      } else await rendered(page, `Running: ${name}`)
      assert.equal(await field.inputValue(), keepDraft ? 'queued draft' : accepted, scenario)
      assert.equal(await field.getAttribute('aria-invalid'), keepDraft ? 'true' : null, scenario)
    })
    if (keepDraft) await save.click()
    await slider.press('End') // Drain any edits or actions that slipped through recovery.
    await rendered(page, `${accepted}:36:0`)
    assert.deepEqual(inputs, ['accepted', 18, 36], 'neither the queued edits nor Save may be sent')
    if (scenario === 'enter') {
      await editNote(page, field, 'corrected after reconnect', '36:0')
      assert.deepEqual(inputs, ['accepted', 18, 36, 'corrected after reconnect'])
    } else if (keepDraft) {
      assert.equal(await field.inputValue(), 'queued draft')
      await field.press('Escape')
      assert.equal(await field.inputValue(), accepted)
      assert.equal(await field.getAttribute('aria-invalid'), null)
      await save.click()
      await rendered(page, 'accepted:0:0')
      assert.deepEqual(inputs, ['accepted', 18, 36, 0], 'Escape restores the accepted value without submitting')
    }
  }
}

async function exerciseLostDraft(page, inputs, withLostInputResponse, frameURL) {
  const field = page.getByRole('textbox', {name: /^Note /})
  const save = button(page, 'Save')
  const undo = page.locator('#notifications button').filter({hasText: /^Undo$/})
  const oversized = 'x'.repeat(4097)
  const message = 'The edit was not confirmed'
  const issue = page.locator('.vera-draft-issue').filter({hasText: message})
  const source = program
    .replace('function view(', 'function undo(state: AppState, v: number): AppState { state.picked = 1; return state; }\n$&')
    .replace('    ui.Slider(', '    ui.When(state.picked === 17, ui.Snackbar("default", "Pick changed", "Undo", "undo")),\n$&')
  for (const scenario of ['resume', 'newer', 'reset']) {
    inputs.length = 0
    const name = `lost-draft-${scenario}.vera`
    await openProgram(page, name, source)
    await editNote(page, field, 'accepted', '17:0')
    await withHeldResponse(page, frameURL, () => true, async (held, release) => {
      await withLostInputResponse(value => value === oversized, async () => {
        await field.fill(oversized)
        await field.press('Enter')
      }, async drop => {
        if (scenario === 'newer') {
          await field.fill('newer draft')
          await field.press('Enter') // Queued but not sent while the response is held.
        }
        await save.click() // Also queued, and must not escape recovery.
        assert.deepEqual(inputs, ['accepted', oversized])
        drop()
        await held()
        assert.equal(await undo.evaluate(el => {
          el.focus()
          return document.activeElement === el
        }), false, 'Undo must not take focus while the recovery frame is held')
        if (scenario === 'reset') {
          await page.click('#reset')
          await rendered(page, `Running: ${name}`)
        }
        const snapshot = page.waitForResponse(res => res.url().endsWith('/api/player/frame') && res.ok())
        release()
        await snapshot
      })
    })
    if (scenario !== 'reset') {
      await page.locator('#status.error').filter({hasText: message}).waitFor()
      await issue.waitFor()
      assert.equal(await field.inputValue(), scenario === 'newer' ? 'newer draft' : oversized)
      assert.equal(await field.getAttribute('aria-invalid'), 'true')
      await save.click()
    }
    await undo.click() // Must work after either reconnecting or replacing the program.
    await rendered(page, scenario === 'reset' ? ':1:0' : 'accepted:1:0')
    assert.deepEqual(inputs, ['accepted', oversized, 0], 'do not resend edits or save an unconfirmed draft')
    if (scenario !== 'reset') {
      await field.press('Escape')
      assert.equal(await field.inputValue(), 'accepted')
      assert.equal(await issue.isVisible(), false)
      await save.click()
      await rendered(page, 'accepted:0:0')
      assert.deepEqual(inputs, ['accepted', oversized, 0, 0], 'Save uses the accepted value after Escape')
    }
  }
}

async function exerciseSliderGestures(page, inputs, withLostInputResponse) {
  const units = page.getByRole('slider', {name: 'Units', exact: true})
  const left = page.getByRole('textbox', {name: 'Left', exact: true})
  const check = button(page, 'Check')
  const source = formScopesProgram
    .replace('    ui.Text("body", state.result),', '$&\n    ui.Text("body", "Committed units: " + ui.numberToString(state.units)),')
    .replace('function view(state: AppState): ui.View {', `$&
  let maxUnits: number = 10;
  if (state.result === "Checked: Unsaved") { maxUnits = 11; }`)
    .replace('state.units, 1, 10, "setUnits"', 'state.units, 1, maxUnits, "setUnits"')
  const committed = value => rendered(page, `Committed units: ${value}`)
  const limit = page.getByRole('textbox', {name: 'Limit', exact: true})
  const oversized = 'x'.repeat(4097)
  const rejectLimit = async () => {
    await limit.fill('8')
    await limit.press('Enter')
  }
  const recovered = () => page.locator('#notice').filter({hasText: 'Program error'}).waitFor()
  async function moveThumb(toEnd) {
    const {x, y, width, height} = await units.boundingBox()
    await page.mouse.move(x + (toEnd ? width - 1 : 1), y + height / 2)
  }

  inputs.length = 0
  for (const gesture of ['repeat', 'drag']) {
    const drag = gesture === 'drag'
    const samples = drag ? [1, 10, 1] : [6, 7, 8]
    const step = async (expected, index = 0) => {
      if (drag) await moveThumb(index === 0)
      else await page.keyboard.down('ArrowRight') // Repeats without a keyup.
      assert.equal(await units.inputValue(), String(expected))
    }
    const hold = async exercise => {
      await units.scrollIntoViewIfNeeded()
      if (drag) {
        await moveThumb(false)
        await page.mouse.down()
      } else {
        await units.focus()
        await page.keyboard.down('ArrowRight')
      }
      try {
        assert.equal(await units.inputValue(), String(samples[0]))
        await exercise()
      } finally {
        if (drag) await page.mouse.up()
        else await page.keyboard.up('ArrowRight')
      }
    }
    await openProgram(page, `slider-${gesture}-rejected-field.vera`, source)
    await withHeldResponse(page, inputURL, req => req.postDataJSON().value === oversized, async (held, release) => {
      await left.fill(oversized)
      await left.press('Enter')
      await held()
      await hold(async () => {
        assert.deepEqual(inputs, [oversized])
        release()
        await committed(samples[0])
        assert.equal(await left.getAttribute('aria-invalid'), 'true')
        for (const [index, value] of samples.slice(1).entries()) {
          await step(value, index)
          await committed(value)
        }
      })
    })
    assert.deepEqual(inputs.splice(0), [oversized, ...samples], `a rejection in Left must not interrupt a ${gesture} on Units`)

    await openProgram(page, `slider-${gesture}-rebind.vera`, source)
    await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 4, async (held, release) => {
      await check.click()
      await held()
      await hold(async () => {
        assert.deepEqual(inputs, [4])
        release()
        await rendered(page, 'Checked: Unsaved')
        assert.equal(await units.getAttribute('max'), '11')
        await step(5)
      })
    })
    await units.press('End')
    await committed(11)
    assert.deepEqual(inputs.splice(0), [4, 11], `neither the queued sample nor a ${gesture} may cross a rebind`)

    await openProgram(page, `slider-${gesture}-recovery.vera`, source)
    await withLostInputResponse(value => value === 8, rejectLimit, async drop => {
      await hold(async () => {
        assert.deepEqual(inputs, [8])
        drop()
        await recovered()
        if (!drag) await units.focus()
        await step(5)
      })
    })
    await units.press('End')
    await committed(10)
    assert.deepEqual(inputs.splice(0), [8, 10], `recovery must retire the held ${gesture} and its queued sample`)
  }

  await openProgram(page, 'checkbox-press-recovery.vera', source)
  const express = page.getByRole('checkbox', {name: 'Express'})
  await withLostInputResponse(value => value === 8, rejectLimit, async drop => {
    await express.hover()
    await page.mouse.down()
    try {
      drop()
      await recovered()
      await express.hover()
    } finally { await page.mouse.up() }
  })
  assert.equal(await express.isChecked(), false)
  await express.check()
  await button(page, 'Save mixed').click()
  await rendered(page, 'Saved mixed: previous mixed x5 express')
  assert.deepEqual(inputs.splice(0), [8, true, 3], 'only a fresh checkbox press may toggle after recovery')
}


async function exerciseSurfaceKeyboard(page) {
  await openProgram(page, 'surface-keyboard.vera', `import * as ui from "std/ui"
import * as gfx from "std/gfx"
@jsonable class AppState { taps: number; trigger: number; restyled: boolean; }
function init(): AppState { return {taps: 0, trigger: 0, restyled: false}; }
function tap(state: AppState, p: gfx.Pointer): AppState {
  if (p.phase === "down") { state.trigger = 1; }
  if (p.phase === "up") { state.taps = state.taps + 1; }
  return state;
}
function clear(state: AppState, value: number): AppState { state.taps = value; state.restyled = true; return state; }
function draw(state: AppState): gfx.Shape[] {
  let preset: string = "fade";
  if (state.restyled) { preset = "flash"; }
  let parts: gfx.Shape[] = [gfx.moving(preset, state.trigger, 30, 20, [gfx.circle(30, 20, 5, "#ff3300")])];
  if (state.trigger > 0) { parts.push(gfx.moving("fade", 0, 90, 20, [gfx.circle(90, 20, 5, "#0033ff")])); }
  return parts;
}
function view(state: AppState): ui.View {
  return ui.Column("default", [ui.Text("body", "Surface taps " + ui.numberToString(state.taps)),
    ui.Surface("clear", 120, 40, "draw", "", "tap"), ui.Surface("clear", 120, 40, "draw", "", ""),
    ui.Button("secondary", "Clear taps", "clear", 0, true)]);
}`)
  const surface = button(page, 'Drawing surface'), clear = button(page, 'Clear taps')
  await page.getByRole('img', {name: 'Drawing surface', exact: true}).waitFor()
  await clear.focus()
  await page.keyboard.press('Shift+Tab')
  assert.ok(await surface.evaluate(el => {
    const style = getComputedStyle(el)
    return el === document.activeElement && el.matches(':focus-visible') && style.outlineStyle !== 'none' &&
      parseFloat(style.outlineWidth) > 0 && parseFloat(style.outlineOffset) < 0
  }), 'Tab must skip the decorative image and show a focus ring inside the interactive Surface')

  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000))
  const {inputs, stop} = recordInputs(page)
  const bitmap = () => surface.evaluate(canvas => canvas.toDataURL())
  const alphas = () => surface.evaluate(canvas => {
    const ctx = canvas.getContext('2d')
    return [.25, .75].map(x => ctx.getImageData(Math.floor(canvas.width * x), Math.floor(canvas.height / 2), 1, 1).data[3])
  })
  try {
    await page.clock.runFor(32)
    let rest = await bitmap()
    const assertReplay = async activation => {
      await page.clock.runFor(120)
      assert.notEqual(await bitmap(), rest, `${activation} must replay gfx.moving without a trigger change`)
      await page.clock.runFor(400)
      assert.equal(await bitmap(), rest, 'the drawing must return to rest before the next activation')
    }
    await page.keyboard.down('Space')
    await page.keyboard.press('Tab')
    assert.ok(await clear.evaluate(el => el === document.activeElement), 'the decorative Surface must not take focus')
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.up('Space') // Returning to the Surface must not revive the abandoned press.
    await page.clock.runFor(120)
    assert.equal(await bitmap(), rest, 'a Space press abandoned on blur must not animate')

    await withHeldResponse(page, inputURL, req => req.postDataJSON().value?.phase === 'down', async (held, release) => {
      await page.keyboard.down('Enter')
      await held()
      await page.keyboard.down('Enter')
      await page.keyboard.up('Enter')
      assert.deepEqual(inputs.map(value => value.phase), ['down'], 'Enter sends its down before the release can run')
      await page.clock.runFor(120)
      assert.equal(await bitmap(), rest, 'the interactive drawing must not start a separate animation before the down ACK')
      await page.clock.runFor(400)
      release()
      await rendered(page, 'Surface taps 1')
    })
    await page.clock.runFor(120)
    const [existing, added] = await alphas()
    assert.ok(existing > 0 && existing < 255, 'the existing part must fade on the accepted down')
    assert.ok(added > 0 && added < 255, 'the new moving part must fade on the accepted down even with a constant trigger')
    await page.clock.runFor(400)
    assert.deepEqual(await alphas(), [255, 255], 'both parts must return to rest after one replay')
    rest = await bitmap()
    await page.keyboard.down('Space')
    await page.keyboard.down('Space')
    await page.clock.runFor(120)
    assert.equal(await bitmap(), rest, 'Space must wait for release before playing')
    await page.keyboard.up('Space')
    await rendered(page, 'Surface taps 2')
    await assertReplay('Space')
    const box = await surface.boundingBox()
    await page.mouse.click(box.x + 5, box.y + 5)
    await rendered(page, 'Surface taps 3')
    await assertReplay('Physical press')
    await surface.evaluate(el => el.click()) // An assistive-technology click has no physical pointer.
    await rendered(page, 'Surface taps 4')
    await assertReplay('Accessible click')
    await clear.press('Enter')
    await rendered(page, 'Surface taps 0')
    await page.clock.runFor(120)
    assert.equal(await bitmap(), rest, 'changing the preset without changing its trigger must not start motion')

    const events = inputs.filter(value => value?.phase)
    assert.deepEqual(events.map(value => value.phase), ['down', 'up', 'down', 'up', 'down', 'up', 'down', 'up'],
      'each activation must send one pair, without repeats, a release after blur, or an extra click pair')
    for (const i of [0, 2, 6]) {
      const [down, up] = [events[i], events[i + 1]]
      assert.deepEqual(up, {...down, phase: 'up'})
      assert.deepEqual([down.x, down.y], [60, 20], 'non-pointer activation must use the center in Surface units')
      assert.notEqual(down.id, events[4].id, 'synthetic and physical pointers must not share an ID')
    }
    assert.equal(events[4].id, events[5].id)
    try {
      await page.emulateMedia({reducedMotion: 'reduce'})
      await surface.press('Enter')
      await rendered(page, 'Surface taps 1')
      await page.clock.runFor(120)
      assert.equal(await bitmap(), rest, 'reduced motion must preserve the action without playing the drawing')
    } finally { await page.emulateMedia({reducedMotion: 'no-preference'}) }
  } finally {
    stop()
    await page.clock.resume()
  }
  await exerciseSurfaceForm(page)
}

async function exerciseSurfaceForm(page) {
  await openProgram(page, 'surface-form.vera', `import * as ui from "std/ui"
import * as gfx from "std/gfx"
import * as time from "std/time"
@jsonable class AppState { note: string; presses: number; }
function init(): AppState { return {note: "initial", presses: 0}; }
function edit(state: AppState, note: string): AppState {
  if (note === "bad") { state.presses = time.atLocalTime(0, 1440); }
  state.note = note;
  return state;
}
function reset(state: AppState, value: number): AppState { state.note = "reset"; return state; }
function touch(state: AppState, p: gfx.Pointer): AppState {
  if (p.phase === "down") { state.presses = state.presses + 1; }
  return state;
}
function draw(state: AppState): gfx.Shape[] { return [gfx.circle(50, 20, 10, "accent")]; }
function view(state: AppState): ui.View {
  return ui.Column("default", [
    ui.Text("body", "Surface note: " + state.note),
    ui.Text("body", "Surface presses: " + ui.numberToString(state.presses)),
    ui.Section("content", "", "", [ui.TextField("default", "Stake", state.note, "edit"),
      ui.Surface("clear", 100, 40, "draw", "", "touch")]),
    ui.Section("content", "", "", [ui.TextField("default", "Other note", state.note, "edit"),
      ui.Button("secondary", "Reset stake", "reset", 0, true)])
  ]);
}`)
  const field = page.getByRole('textbox', {name: 'Stake', exact: true})
  const other = page.getByRole('textbox', {name: 'Other note', exact: true})
  const surface = button(page, 'Drawing surface')
  const {inputs, stop} = recordInputs(page)
  const cdp = await page.context().newCDPSession(page)
  const submit = async (text, editor = field) => {
    await editor.fill(text)
    await editor.press('Enter')
  }
  const edit = async text => {
    await submit(text)
    await rendered(page, `Surface note: ${text}`)
  }
  try {
    await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 'bad', async (held, release) => {
      await submit('bad')
      await held()
      await surface.focus()
      await page.keyboard.down('Space')
      release()
      await page.locator('#notice').filter({hasText: 'Program error'}).waitFor()
      await page.keyboard.up('Space')
    })
    await edit('after rollback')
    assert.deepEqual(inputs.splice(0), ['bad', 'after rollback'], 'rollback must cancel a held Surface Space press')

    const oversized = 'x'.repeat(4097)
    await submit(oversized)
    await page.locator('.vera-draft-issue').filter({hasText: '4096 characters'}).waitFor()
    await surface.click()
    await edit('after rejection')
    assert.deepEqual(inputs.splice(0), [oversized, 'after rejection'], 'a rejected field must block a dependent Surface down')

    await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 0, async (held, release) => {
      await button(page, 'Reset stake').click()
      await held()
      await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000))
      try {
        await field.selectText()
        await cdp.send('Input.imeSetComposition', {text: '次', selectionStart: 1, selectionEnd: 1})
        release()
        await rendered(page, 'Surface note: reset')
        assert.equal(await field.inputValue(), '次', 'the cancelled composition must still be visible at pointerdown')
        await surface.click({force: true})
        await page.clock.runFor(32)
      } finally { await page.clock.resume() }
    })
    await edit('after IME')
    assert.deepEqual(inputs.splice(0), [0, 'after IME'], 'an IME reset must not submit a Surface down on the replacement value')

    let presses = 0
    for (const releasedBeforeRollback of [false, true]) {
      await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 'bad', async (held, release) => {
        await submit('bad', other)
        await held()
        await surface.scrollIntoViewIfNeeded()
        const {x, y, width, height} = await surface.boundingBox()
        await page.mouse.move(x + width / 2, y + height / 2)
        await page.mouse.down()
        try {
          if (releasedBeforeRollback) await page.mouse.up()
          assert.deepEqual(inputs, ['bad'], 'the Surface press must wait behind the unrelated edit')
          release()
          await page.locator('.vera-draft-issue').filter({hasText: 'Program error'}).waitFor()
        } finally {
          if (!releasedBeforeRollback) await page.mouse.up()
        }
      })
      // Acknowledging a later edit drains the queued pointer events.
      await edit(releasedBeforeRollback ? 'after queued tap' : 'after held press')
      const events = inputs.splice(0).filter(value => value?.phase)
      if (releasedBeforeRollback || events.length) {
        const [down, terminal] = events
        assert.equal(events.length, 2, 'an unrelated rollback must not orphan a Surface down or drop a completed tap')
        assert.equal(down.phase, 'down')
        assert.equal(terminal.id, down.id)
        assert.ok(terminal.phase === 'up' || (!releasedBeforeRollback && terminal.phase === 'cancel'))
        presses++
      }
      await rendered(page, `Surface presses: ${presses}`)
    }

    await surface.click()
    await rendered(page, `Surface presses: ${presses + 1}`)
    await edit('after next tap')
    const [down, up, ...extra] = inputs.filter(value => value?.phase)
    assert.deepEqual([down?.phase, up?.phase, ...extra], ['down', 'up'], 'the next tap must send a complete pair')
    assert.equal(down.id, up.id)
  } finally {
    stop()
    await cdp.detach()
  }
}

async function exerciseTabs(page) {
  await openProgram(page, 'tab-panels.vera', `import * as ui from "std/ui"
import * as math from "std/math"
@jsonable class AppState { selected: number; }
function init(): AppState { return {selected: 0}; }
function pick(state: AppState, index: number): AppState { state.selected = index; return state; }
function view(state: AppState): ui.View {
  let selected: number = state.selected;
  if (selected === 2) { selected = math.pow(10, 400); }
  if (selected === 3) { selected = math.sqrt(-1); }
  return ui.Column("default", [
    ui.Tabs("default", ["First", "Second"], selected, "pick", [
      ui.Text("body", "First pane content"), ui.Text("body", "Second pane content")]),
    ui.Button("primary", "Select infinity", "pick", 2, true),
    ui.Button("primary", "Select NaN", "pick", 3, true)
  ]);
}`)
  const tabs = page.getByRole('tab')
  async function checkPanel(name) {
    const pane = page.getByRole('tabpanel', {name, exact: true})
    await pane.getByText(`${name} pane content`, {exact: true}).waitFor()
    assert.deepEqual(await page.getByRole('tab', {selected: true}).allTextContents(), [name])
    assert.deepEqual(await tabs.evaluateAll(items => items.map(tab => {
      const panel = document.getElementById(tab.getAttribute('aria-controls'))
      return panel?.getAttribute('role') === 'tabpanel' &&
        (tab.getAttribute('aria-selected') !== 'true' || panel.getAttribute('aria-labelledby') === tab.id)
    })), [true, true], 'both tabs must control an existing panel, and the active tab must name its panel')
  }
  await checkPanel('First')
  await tabs.first().press('ArrowRight')
  await checkPanel('Second')
  await tabs.first().click()
  await checkPanel('First')
  for (const [action, panel] of [['Select infinity', 'Second'], ['Select NaN', 'First']]) {
    await button(page, action).click()
    await checkPanel(panel)
  }

  const longPanel = `let i: number = 0;
  while (i < 36) { content.push(ui.Text("body", "Row " + ui.numberToString(i))); i = i + 1; }`
  const scrollDown = async pane => assert.ok(await pane.evaluate(el => {
    el.scrollTop = 220
    return el.scrollTop
  }), 'the test pane must have scrollable content')

  for (const mode of ['caption', 'reorder', 'banner', 'ambiguous', 'new-screen']) {
    const tabbed = mode !== 'banner', reorder = mode === 'reorder'
    const keepDraft = mode === 'caption' || reorder || !tabbed
    await openProgram(page, `draft-${mode}.vera`, `import * as ui from "std/ui"
@jsonable class AppState { note: string; changed: boolean; }
function init(): AppState { return {note: "", changed: false}; }
function pick(s: AppState, index: number): AppState { return s; }
function edit(s: AppState, note: string): AppState {
  s.note = note;
  if (note === "Show") { s.changed = true; }
  if (note === "Hide") { s.changed = false; }
  return s;
}
function view(s: AppState): ui.View {
  let content: ui.View[] = [ui.TextField("default", "Note", s.note, "edit")];
  ${longPanel}
  let id: string = "draft";
  ${mode === 'new-screen' ? `if (s.changed) { id = "other-draft"; content.push(ui.Text("body", "Other draft")); }` : ''}
  let draft: ui.View = ui.Screen(id, content);
  ${tabbed ? `let caption: string = "Draft";
  let other: ui.View = ui.Column("default", []);
  ${mode === 'caption' || mode === 'ambiguous' ? `if (s.changed) { caption = "Draft *"; }` : ''}
  ${mode === 'ambiguous' ? `if (!s.changed) { other = ui.Screen("draft", []); }` : ''}
  ${reorder ? `if (s.changed) { return ui.Tabs("default", ["Other", caption], 1, "pick", [other, draft]); }` : ''}
  return ui.Tabs("default", [caption, "Other"], 0, "pick", [draft, other]);`
    : `let panels: ui.View[] = [];
  if (s.changed) { panels.push(ui.InsetBanner("default", "Draft notice", "Keep editing", "", "", "info")); }
  panels.push(draft);
  return ui.Scroll("default", panels);`}
}`)
    const pane = tabbed ? page.getByRole('tabpanel') : page.locator('.vera-scroll')
    const field = pane.getByRole('textbox', {name: 'Note', exact: true})
    for (const value of keepDraft ? ['Show', 'Hide'] : ['Show']) {
      const draft = `${value} continued`
      await withHeldResponse(page, inputURL, req => req.postDataJSON().value === value, async held => {
        await field.fill(value)
        await field.press('Enter')
        await held()
        await field.fill(draft)
        await scrollDown(pane)
      })
      if (mode === 'new-screen') await pane.getByText('Other draft', {exact: true}).waitFor()
      else if (reorder) {
        await tabs.nth(value === 'Show' ? 1 : 0)
          .and(page.getByRole('tab', {name: 'Draft', exact: true, selected: true})).waitFor()
      } else if (tabbed) await page.getByRole('tabpanel', {name: value === 'Show' ? 'Draft *' : 'Draft', exact: true}).waitFor()
      else await pane.getByText('Draft notice', {exact: true}).waitFor({state: value === 'Show' ? 'visible' : 'hidden'})
      assert.deepEqual(await field.evaluate(el => [el.value, el === document.activeElement]),
        keepDraft ? [draft, true] : [value, false], `${mode}: only a matched Screen can keep the unfinished edit and focus`)
      assert.equal(await pane.evaluate(el => el.scrollTop > 0), keepDraft, `${mode}: only a matched Screen keeps its scroll`)
    }
  }

  await openProgram(page, 'tab-replacement.vera', `import * as ui from "std/ui"
@jsonable class AppState { removed: boolean; }
function init(): AppState { return {removed: false}; }
function pick(s: AppState, index: number): AppState { return s; }
function remove(s: AppState, index: number): AppState { s.removed = true; return s; }
function pane(name: string): ui.View {
  let content: ui.View[] = [
    ui.Text("body", name),
    ui.Select("default", "Options", ["One", "Two"], 0, "pick"),
    ui.Button("primary", "Remove first tab", "remove", 0, true)
  ];
  ${longPanel}
  return ui.Column("default", content);
}
function view(s: AppState): ui.View {
  if (s.removed) { return ui.Tabs("default", ["Second"], 0, "pick", [pane("Second content")]); }
  return ui.Tabs("default", ["First", "Second"], 0, "pick", [pane("First content"), pane("Second content")]);
}`)
  const panel = page.getByRole('tabpanel'), list = panel.getByRole('listbox', {name: 'Options'})
  await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 0, async held => {
    await button(page, 'Remove first tab').click()
    await held()
    await button(page, 'Options').press('ArrowDown')
    await list.waitFor()
    await scrollDown(panel)
  })
  await panel.getByText('Second content', {exact: true}).waitFor()
  assert.equal(await list.isVisible(), false, 'the replacement pane must not inherit the open Select')
  assert.equal(await panel.evaluate(el => el.scrollTop), 0, 'the replacement pane must start at the top')
}

async function exerciseHistory(page, base) {
  await exerciseHistoryPrompt(page, base)
  const lab = page.locator('#decisions'), cloud = page.locator('#cloud-runner'), local = page.locator('#local-runner')
  await page.goto(base + '?run=missing')
  await lab.getByText('Newest program').waitFor()
  assert.equal(await page.inputValue('#history'), newer)
  assert.equal(await local.isVisible(), false)
  await page.selectOption('#history', older)
  await lab.getByText(earlierPrompt).waitFor()
  assert.ok(await cloud.isVisible() && await local.isVisible())
  await page.fill('#prompt', 'Edited locally')
  await withHeldResponse(page, stateURL, req => new URL(req.url()).searchParams.get('selected') === cancelled, async held => {
    await page.selectOption('#history', cancelled)
    await held()
    assert.equal(new URL(page.url()).searchParams.get('run'), cancelled)
    assert.equal(await cloud.isVisible(), false, 'do not offer playback from the previous history row')
    assert.equal(await local.isVisible(), false)
  })
  await page.locator('#notes').getByText(/Request generation: cancelled/).waitFor()
  await page.selectOption('#history', older)
  await lab.getByText(earlierPrompt).waitFor()
  assert.equal(await page.inputValue('#prompt'), earlierPrompt, 'returning through a promptless row restores the saved request')

  await page.click('#player')
  await page.waitForURL(url => url.pathname === '/runner')
  const back = page.getByRole('link', {name: 'Back to the lab'})
  await rendered(page, 'Ready')
  assert.ok(await page.locator('#reset').isDisabled(), 'opening the general player link must not start a saved program')
  await exerciseUploadLimit(page)
  await back.click()
  await lab.getByText(earlierPrompt).waitFor()
  assert.equal(new URL(page.url()).searchParams.get('run'), older)
  assert.equal(await page.inputValue('#history'), older)
  assert.equal(await page.inputValue('#prompt'), earlierPrompt)
}

async function exerciseHistoryPrompt(page, base) {
  const response = await page.request.get(base + 'api/state')
  assert.ok(response.ok())
  let snapshot = {...await response.json(), promptGeneration: null}
  let otherSnapshot = snapshot
  let runTime = Number(newer.slice(0, 13)) + 1
  const withRun = (prompt, notice, busy = false) => {
    const startedAt = runTime++
    const row = {...snapshot.history[0], id: `${startedAt}-00000001`, startedAt: new Date(startedAt).toISOString(), prompt,
      finishedAt: busy ? undefined : new Date(startedAt + 1).toISOString(),
      promptGeneration: null, paths: {cloud: {status: busy ? 'running' : 'complete', note: prompt}, local: {status: 'skipped'}}}
    return {...snapshot, busy, notice, history: [row, ...snapshot.history]}
  }
  const readState = route => route.fulfill({json: snapshot})
  const prompt = page.locator('#prompt')
  const poll = async () => {
    await page.clock.fastForward(1000)
    await rendered(page, snapshot.notice)
  }
  await page.route(stateURL, readState)
  try {
    await page.goto(base)
    await page.locator('#decisions').getByText('Newest program').waitFor()
    const other = await page.context().newPage()
    const remotePrompt = 'Request from another tab'
    try {
      await other.route(stateURL, route => route.fulfill({json: otherSnapshot}))
      // Submit from a second tab without letting the request reach the generator.
      await other.route('**/api/run', async route => {
        otherSnapshot = withRun(route.request().postDataJSON().prompt, 'Second tab is generating', true)
        await route.fulfill({status: 202, json: {ok: true}})
      })
      await other.goto(base)
      await other.fill('#prompt', remotePrompt)
      await other.click('#run')
      await rendered(other, 'Second tab is generating')
    } finally { await other.close() }

    await page.bringToFront()
    await prompt.focus()
    assert.ok(await prompt.evaluate(el => el === document.activeElement))
    // Deliver the busy poll only after Request has gained focus, before it gets disabled.
    snapshot = otherSnapshot
    await poll()
    assert.equal(await prompt.inputValue(), 'Newest program')
    assert.ok(await prompt.isDisabled())
    await prompt.blur()
    const [running, ...history] = snapshot.history
    const finished = {...running, paths: {...running.paths, cloud: {...running.paths.cloud, status: 'complete'}}}
    snapshot = {...snapshot, busy: false, notice: 'Second tab finished', history: [finished, ...history]}
    await poll()
    assert.equal(await prompt.inputValue(), remotePrompt)

    await prompt.fill('Unsaved edit')
    await prompt.blur()
    snapshot = withRun('New request while editing', 'New results while editing')
    await poll()
    assert.equal(await prompt.inputValue(), 'Unsaved edit')

    const runURL = '**/api/run', ownPrompt = 'Manually submitted in the first tab'
    const release = Promise.withResolvers()
    const submitManual = async route => {
      const submitted = route.request().postDataJSON().prompt
      const own = submitted === ownPrompt
      snapshot = withRun(submitted, own ? 'First manual run finished' : 'Second manual run finished')
      if (own) await release.promise
      await route.fulfill({status: 202, json: {ok: true}})
    }
    const second = await page.context().newPage()
    await page.route(runURL, submitManual)
    try {
      await prompt.fill(ownPrompt)
      await page.click('#run')
      await rendered(page, 'First manual run finished')
      await second.route(stateURL, readState)
      await second.route(runURL, submitManual)
      await second.goto(base)
      await second.fill('#prompt', remotePrompt)
      await second.click('#run')
      await rendered(second, 'Second manual run finished')
      await page.bringToFront()
      await poll()
      assert.equal(await page.inputValue('#history'), snapshot.history[0].id)
      assert.equal(await prompt.inputValue(), ownPrompt, 'keep the submitted text while its response is pending')
      release.resolve()
      await page.locator('#run:enabled').waitFor()
      assert.equal(await prompt.inputValue(), remotePrompt, 'a delayed acknowledgment must not bind our text to the other tab’s run')
    } finally {
      release.resolve()
      await page.unroute(runURL, submitManual)
      await second.close()
    }

    snapshot = {...snapshot, notice: 'Random draft ready',
      promptGeneration: {...randomDraft, createdAt: new Date(runTime).toISOString()}}
    await page.reload()
    await rendered(page, snapshot.notice)
    assert.equal(await prompt.inputValue(), randomDraft.prompt)
    snapshot = withRun('New request while drafting', 'New results while drafting')
    await poll()
    assert.equal(await prompt.inputValue(), randomDraft.prompt)

    // The state API only includes full details for the selected run.
    const autoHistory = await Promise.all([cancelled, older].map(async id => {
      const response = await page.request.get(base + 'api/state?selected=' + id)
      assert.ok(response.ok())
      const row = (await response.json()).history.find(row => row.id === id)
      assert.ok(row, `Missing history fixture: ${id}`)
      return row
    }))
    // Selecting the latest, promptless Auto run follows history without restoring any text.
    snapshot = {...snapshot, promptGeneration: null, history: autoHistory}
    await page.goto(base + '?run=' + older)
    await page.locator('#decisions').getByText(earlierPrompt).waitFor()
    await page.selectOption('#history', cancelled)
    await page.locator('#notes').getByText(/Request generation: cancelled/).waitFor()
    assert.equal(new URL(page.url()).searchParams.has('run'), false)
    assert.equal(await prompt.inputValue(), '')

    const randomURL = '**/api/random'
    const readyRandom = promptGeneration => ({...snapshot, busy: false, notice: 'Random draft ready', promptGeneration})
    // The first state response after Random already includes a newer manual run.
    let nextRandomState = promptGeneration => ({...withRun(remotePrompt, 'Another tab finished before the Random poll'), promptGeneration})
    const acceptRandom = async route => {
      const createdAt = runTime++
      const generation = {...randomDraft, id: `${createdAt}-00000004`, createdAt: new Date(createdAt).toISOString()}
      snapshot = nextRandomState(generation)
      await route.fulfill({status: 202, json: {ok: true, promptGenerationId: generation.id}})
    }
    await page.route(randomURL, acceptRandom)
    try {
      await page.click('#random')
      await rendered(page, 'Another tab finished before the Random poll')
      assert.equal(await page.inputValue('#history'), snapshot.history[0].id)
      assert.equal(await prompt.inputValue(), randomDraft.prompt, 'the first completed poll must load our Random draft, not the newer run')

      const laterPrompt = 'Yet another request after Random'
      snapshot = withRun(laterPrompt, 'Another tab finished after the Random poll')
      await poll()
      assert.equal(await page.inputValue('#history'), snapshot.history[0].id)
      assert.equal(await prompt.inputValue(), randomDraft.prompt, 'following a new run must not replace the accepted Random draft')
      await page.reload()
      await rendered(page, snapshot.notice)
      assert.equal(await prompt.inputValue(), laterPrompt, 'opening history must not restore an older draft')
      await page.locator('#notes').getByText(/An unused generated request is saved/).waitFor()
      const draftLink = page.locator('#notes').getByRole('link', {name: /Draft request and novelty provenance/})
      assert.equal(await draftLink.getAttribute('href'), `/prompts/${snapshot.promptGeneration.id}.json`)

      const error = 'Cannot read service credentials from ~/.env. Check that it is a readable file.'
      nextRandomState = generation => ({...snapshot, busy: false, canStop: false, notice: error,
        promptGeneration: {...generation, status: 'failed', prompt: undefined, error, afterRunId: snapshot.history[0].id}})
      await page.click('#random')
      await page.locator('#errors').getByText('Prompt generation: ' + error, {exact: true}).waitFor()
      const notes = page.locator('#notes')
      await notes.getByText('Request generation: failed · 1 attempt(s). Novelty checks are heuristic.', {exact: true}).waitFor()
      const failureLink = notes.getByRole('link', {name: /Draft request and novelty provenance/})
      assert.equal(await failureLink.getAttribute('href'), `/prompts/${snapshot.promptGeneration.id}.json`)
      assert.equal(await page.inputValue('#history'), snapshot.history[0].id)
      assert.equal(await prompt.inputValue(), laterPrompt)
      assert.ok(await page.locator('#stop').isDisabled())

      // A newer run in another tab supersedes the failure even while this tab is pinned.
      await page.selectOption('#history', older)
      await page.locator('#decisions').getByText(earlierPrompt).waitFor()
      await page.locator('#errors').getByText('Prompt generation: ' + error, {exact: true}).waitFor()
      snapshot = withRun('Manual request after Random failed', 'Manual request is running', true)
      await poll()
      assert.equal(await page.inputValue('#history'), older)
      assert.equal(await page.locator('#errors').getByText(error, {exact: false}).count(), 0)
      assert.equal(await notes.getByText('Request generation: failed', {exact: false}).count(), 0)
      assert.equal(await failureLink.count(), 0)
      snapshot = {...snapshot, busy: false, notice: 'Manual request finished', history: [
        {...snapshot.history[0], finishedAt: new Date(runTime).toISOString(), paths: {cloud: {status: 'complete'}, local: {status: 'skipped'}}},
        ...snapshot.history.slice(1)]}
      await page.selectOption('#history', snapshot.history[0].id)
      await rendered(page, snapshot.notice)
      assert.equal(await page.locator('#errors').getByText(error, {exact: false}).count(), 0)
      assert.equal(await notes.getByText('Request generation: failed', {exact: false}).count(), 0)

      nextRandomState = generation => ({...snapshot, busy: true, notice: 'Random is generating',
        promptGeneration: {...generation, status: 'generating', prompt: undefined}})
      await page.click('#random')
      await rendered(page, 'Random is generating')
      await page.selectOption('#history', older)
      await page.locator('#decisions').getByText(earlierPrompt).waitFor()
      snapshot = readyRandom({...snapshot.promptGeneration, status: 'complete', prompt: randomDraft.prompt})
      await page.clock.fastForward(1000)
      await page.locator('#run:enabled').waitFor()
      assert.equal(await prompt.inputValue(), earlierPrompt, 'a manual history choice must cancel the pending draft fill')
      await prompt.fill('Edit after choosing history')
      await prompt.blur()
      snapshot = withRun(remotePrompt, 'Another tab finished after the history choice')
      await poll()
      assert.equal(await prompt.inputValue(), 'Edit after choosing history')

      nextRandomState = readyRandom
      snapshot = {...snapshot, history: [], promptGeneration: null, notice: 'Empty lab'}
      await page.reload()
      await rendered(page, snapshot.notice)
      await page.click('#random')
      await rendered(page, 'Random draft ready')
      const provenance = page.getByRole('link', {name: /Draft request and novelty provenance/})
      await provenance.focus()
      const link = await provenance.elementHandle()
      // Change status only to signal that the heartbeat with identical Notes data was rendered.
      snapshot = {...snapshot, notice: 'Empty lab heartbeat received'}
      await poll()
      assert.ok(await link.evaluate(el => el === document.activeElement), 'an unchanged draft provenance link must keep focus')

      const foreignId = `${runTime}-00000005`
      nextRandomState = generation => readyRandom({...generation, id: foreignId, prompt: 'Random generated in another tab'})
      await page.click('#random')
      await page.locator(`#notes a[href="/prompts/${foreignId}.json"]`).waitFor()
      assert.equal(await prompt.inputValue(), randomDraft.prompt, 'a different generation must not fill the editor')
    } finally { await page.unroute(randomURL, acceptRandom) }
  } finally { await page.unroute(stateURL, readState) }
}

async function exerciseUploadLimit(page) {
  const prefix = program + '\n// '
  const padding = 256 * 1024 - Buffer.byteLength(prefix)
  const boundary = prefix + 'é'.repeat(Math.floor(padding / 2)) + ' '.repeat(padding % 2)
  await openProgram(page, 'boundary.vera', boundary)
  await rendered(page, ':17:0')

  await page.click('[data-example=counter]')
  await rendered(page, '7')
  await button(page, 'Add').click()
  await rendered(page, '8')
  await page.locator('#file').setInputFiles({name: 'oversized.vera', mimeType: 'text/plain', buffer: Buffer.from(boundary + ' ')})
  await page.locator('#status.error').filter({hasText: /^Program source exceeds 256 KiB$/}).waitFor()
  await rendered(page, '8')
  await button(page, 'Add').click()
  await rendered(page, '9')
  await page.click('#reset')
  await rendered(page, 'Running: Counter')
  await rendered(page, '7')
}

async function overrideLabState(page, patch) {
  const handler = async route => {
    const response = await route.fetch()
    await route.fulfill({response, json: {...await response.json(), ...patch}})
  }
  await page.route(stateURL, handler)
  return () => page.unrouteAll({behavior: 'wait'})
}

async function exerciseAuto(page) {
  const response = await page.request.get(new URL('/api/state?selected=' + older, page.url()).href)
  assert.ok(response.ok())
  const {history} = await response.json()
  const writer = {provider: 'DevAgent', model: 'writer'}
  const codeWriter = {model: 'model-' + 'x'.repeat(160)}
  const restore = await overrideLabState(page, {auto: true, busy: true, canStop: true, writer, codeWriter,
    history: history.map(row => row.id === older ? {...row, writer, codeWriter} : row)})
  const viewport = page.viewportSize()
  try {
    await page.clock.fastForward(1000)
    await rendered(page, 'Auto mode on')
    await page.setViewportSize({...viewport, width: 1400})
    for (const [label, neighbour] of [['#writer', '.auto-controls'], ['#cloud-subtitle', '.cloud .panel-header dl']]) {
      assert.ok(await page.locator(label).evaluate((node, neighbour) => {
        const range = document.createRange()
        range.selectNodeContents(node)
        const lines = [...range.getClientRects()]
        const left = document.querySelector(neighbour).getBoundingClientRect().left
        return lines.length > 1 && lines.every(line => line.right <= left)
      }, neighbour), `${label} must wrap a long model ID without overlapping its neighbour`)
    }
    const labURL = page.url()
    for (const [link, result] of [['#cloud-runner', ':17:0'], ['#local-runner', ':11:0'], ['#player', '7']]) {
      const [player] = await Promise.all([page.context().waitForEvent('page'), page.locator(link).click()])
      try {
        if (result === '7') await player.click('[data-example=counter]')
        await rendered(player, result)
        assert.equal(page.url(), labURL)
        const heartbeat = page.waitForResponse(res => res.url().includes('/api/state?selected=' + older))
        await page.clock.fastForward(1000)
        assert.ok((await heartbeat).ok())
      } finally { await player.close() }
    }
  } finally {
    await page.setViewportSize(viewport)
    await restore()
    await page.clock.fastForward(1000)
  }
  await rendered(page, 'Auto mode off')
}

async function exerciseAutoPrompt(page, base) {
  const autoRow = (offset, prompt, status) => {
    const ms = Number(randomDraft.id.slice(0, 13)) + offset
    return {id: `${ms}-00000001`, startedAt: new Date(ms).toISOString(), selector: 'cortex', prompt,
      finishedAt: status === 'generating' ? undefined : new Date(ms + 1).toISOString(),
      promptGeneration: {id: `${ms}-00000002`, mode: 'auto', status, attemptCount: 1},
      paths: {cloud: {status: {complete: 'complete', generating: 'pending', cancelled: 'interrupted', failed: 'interrupted'}[status]}, local: {status: 'skipped'}}}
  }
  const foreign = autoRow(1, 'Auto request accepted in another tab', 'complete')
  const waiting = autoRow(2, '', 'generating'), stopped = autoRow(2, '', 'cancelled')
  const accepted = autoRow(3, 'Our fast accepted Auto request', 'complete'), next = autoRow(4, '', 'generating')
  const response = await page.request.get(base + 'api/state')
  assert.ok(response.ok())
  const {history} = await response.json()
  const patch = {history, promptGeneration: randomDraft, notice: 'Draft before Auto'}
  const restore = await overrideLabState(page, patch)
  const stopAuto = route => {
    Object.assign(patch, {auto: false, busy: false, canStop: false, history: [stopped, foreign, ...history],
      promptGeneration: stopped.promptGeneration, notice: 'Own Auto stopped before accepting a request'})
    return route.fulfill({json: {ok: true}})
  }
  try {
    await page.route('**/api/run', route => {
      const first = patch.history === history
      // The tab did not poll between the foreign Auto finishing and its own POST.
      Object.assign(patch, {auto: true, busy: true, canStop: true,
        history: first ? [waiting, foreign, ...history] : [next, accepted, ...patch.history],
        promptGeneration: first ? waiting.promptGeneration : next.promptGeneration,
        notice: first ? 'Own Auto is waiting for a request' : 'Own Auto advanced to the next request'})
      return route.fulfill({status: 202, json: {ok: true, autoRunId: first ? waiting.id : accepted.id}})
    })
    await page.route('**/api/stop', stopAuto)
    await page.goto(base)
    await rendered(page, patch.notice)
    assert.equal(await page.inputValue('#prompt'), randomDraft.prompt)

    await page.click('#auto')
    await rendered(page, 'Own Auto is waiting for a request')
    await page.locator('#stop:enabled').waitFor()
    assert.equal(await page.inputValue('#prompt'), randomDraft.prompt, 'unseen foreign Auto must not take over the draft')
    await page.click('#stop')
    await rendered(page, 'Own Auto stopped before accepting a request')
    assert.equal(await page.inputValue('#prompt'), randomDraft.prompt, 'stopping promptless Auto must preserve the draft')
    assert.equal(await page.getAttribute('#player', 'target'), '_blank', 'the preserved draft must still keep the lab open')

    await page.click('#auto')
    await rendered(page, 'Own Auto advanced to the next request')
    await page.locator('#stop:enabled').waitFor()
    assert.equal(await page.inputValue('#prompt'), accepted.prompt, 'follow the accepted first run even if a newer one is empty')

    const replacing = autoRow(5, '', 'generating')
    const replacement = autoRow(5, 'Replacement Auto request from the second tab', 'complete')
    replacement.paths.cloud.note = replacement.prompt
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000))
    const other = await page.context().newPage()
    try {
      await overrideLabState(other, patch)
      await other.route('**/api/stop', stopAuto)
      await other.route('**/api/run', route => {
        Object.assign(patch, {auto: true, busy: true, canStop: true, history: [replacing, ...patch.history],
          promptGeneration: replacing.promptGeneration, notice: 'Replacement Auto is waiting for a request'})
        return route.fulfill({status: 202, json: {ok: true, autoRunId: replacing.id}})
      })
      const firstAccepted = autoRow(2, 'First tab accepted a request before the stop', 'complete')
      const pendingAfterReplacement = autoRow(6, '', 'generating')
      const cases = [
        ['history', history[0].prompt], ['edit', 'Unsaved edit before Auto'], ['draft', randomDraft.prompt],
        ['history', history[0].prompt, firstAccepted],
        ['history', history[0].prompt, stopped, pendingAfterReplacement],
      ]
      for (const [editor, initialPrompt, settled, latest = replacement] of cases) {
        Object.assign(patch, {auto: false, busy: false, canStop: false, history,
          promptGeneration: editor === 'draft' ? randomDraft : null, notice: 'Before the first tab starts Auto'})
        await page.goto(base)
        await rendered(page, patch.notice)
        if (editor === 'edit') await page.fill('#prompt', initialPrompt)
        assert.equal(await page.inputValue('#prompt'), initialPrompt)
        await page.locator('#auto:enabled').press('Enter')
        await rendered(page, 'Own Auto is waiting for a request')
        await other.goto(base)
        await other.locator('#stop:enabled').press('Enter')
        await rendered(other, 'Own Auto stopped before accepting a request')
        await other.locator('#auto:enabled').press('Enter')
        await rendered(other, 'Replacement Auto is waiting for a request')

        if (!settled) {
          // See the cancellation while the replacement is still promptless.
          await page.clock.runFor(1000)
          await rendered(page, patch.notice)
          assert.equal(await page.inputValue('#history'), replacement.id)
          assert.equal(await page.inputValue('#prompt'), initialPrompt, `keep ${editor} while the replacement has no request`)
        }
        // Otherwise settle the first Auto and follow the replacement request in the same poll.
        const latestIsPending = latest !== replacement
        Object.assign(patch, {busy: latestIsPending, history: [
          ...(latestIsPending ? [latest] : []), replacement, settled || stopped, foreign, ...history],
          promptGeneration: latest.promptGeneration, notice: 'Replacement Auto request finished'})
        await page.clock.runFor(1000)
        await rendered(page, patch.notice)
        if (!latestIsPending) await page.locator('#decisions').getByText(replacement.prompt, {exact: true}).waitFor()
        assert.equal(await page.inputValue('#history'), latest.id)
        assert.equal(await page.inputValue('#prompt'), editor === 'history' ? replacement.prompt : initialPrompt,
          editor === 'history' ? 'the editor must follow the replacement run once its request arrives' : `the replacement request must not overwrite the ${editor}`)
      }

      const refusal = 'VERA_CODER_PROVIDER must be cloud or local'
      const independent = 'The previous host process stopped.'
      const errors = page.locator('#errors p')
      for (const [cortexOnly, localError] of [[false, refusal], [true], [false, independent]]) {
        const failed = autoRow(7, '', 'failed')
        failed.promptGeneration.error = refusal
        failed.paths.cloud.error = refusal
        if (!cortexOnly) {
          failed.selector = 'cloud'
          failed.plan = {status: 'not-started', planningCalls: 0, error: refusal}
          failed.paths.local = {status: 'interrupted', error: localError}
        }
        Object.assign(patch, {cortexOnly, auto: false, busy: false, canStop: false, history: [failed, ...history],
          promptGeneration: failed.promptGeneration, notice: `Auto request rejected (${cortexOnly ? 'Cortex' : localError})`})
        await page.clock.runFor(1000)
        await rendered(page, patch.notice)
        const reasons = await errors.allTextContents()
        assert.equal(reasons.filter(reason => reason.includes(refusal)).length, 1)
        assert.ok(reasons.includes('Prompt generation: ' + refusal))
        assert.equal(reasons.some(reason => reason.endsWith(independent)), localError === independent)
      }
    } finally {
      await other.close()
      await page.clock.resume()
    }
  } finally { await restore() }
}

async function main() {
  async function prepare(output) {
    await save(output, older, earlierPrompt, 'cloud', {cloud: program, local: program.replace('picked: 17', 'picked: 11')})
    await save(output, cancelled, '', 'cortex', {}, {id: cancelled, mode: 'auto', status: 'cancelled', attemptCount: 1})
    await save(output, newer, 'Newest program', 'cortex', {cloud: program})
    const prompts = path.join(output, 'prompt-generations')
    await fs.mkdir(prompts)
    await fs.writeFile(path.join(prompts, randomDraft.id + '.json'), JSON.stringify({...randomDraft, attempts: []}))
  }

  async function exerciseDeep({context, base, start}) {
    const page = await context.newPage()
    await page.clock.install()
    await exerciseHistory(page, base)
    await exerciseAuto(page)
    await exerciseAutoPrompt(page, base)

    // Start from a lab with an unused Random draft, without contacting a writer.
    const draftState = {promptGeneration: randomDraft}
    const restore = await overrideLabState(page, draftState)
    await page.goto(base)
    await page.locator('#decisions').getByText('Newest program').waitFor()
    assert.equal(await page.inputValue('#prompt'), randomDraft.prompt)
    // After stopping a second Random, only the open editor still holds the first draft.
    draftState.promptGeneration = {mode: 'manual', status: 'cancelled', id: cancelled, attemptCount: 1}
    draftState.notice = 'Second Random stopped'
    await page.clock.fastForward(1000)
    await page.locator('#status').filter({hasText: draftState.notice}).waitFor()
    const [player] = await Promise.all([page.context().waitForEvent('page'), page.click('#cloud-runner')])
    try {
      await rendered(player, ':17:0')
      assert.equal(page.url(), base)
      assert.equal(await page.inputValue('#prompt'), randomDraft.prompt)
    } finally { await player.close() }
    draftState.promptGeneration = randomDraft
    delete draftState.notice
    await page.selectOption('#history', older)
    await page.locator('#decisions').getByText(earlierPrompt).waitFor()
    await page.click('#cloud-runner')
    await rendered(page, ':17:0')
    await rendered(page, 'Running: Cloud result')
    await exercise(page)
    await start('cortex')
    await page.click('#reset')
    await rendered(page, ':17:0')
    await page.click('.vera-surface[data-interactive] canvas')
    await rendered(page, ':17:1')

    // On return the explicitly pinned run wins, but the unused draft is still offered.
    await page.click('.runner-back-link')
    await page.locator('#decisions').getByText(earlierPrompt).waitFor()
    const draftLink = page.getByRole('link', {name: /Draft request and novelty provenance/})
    await draftLink.waitFor()
    assert.equal(await draftLink.getAttribute('href'), `/prompts/${randomDraft.id}.json`)
    const provenance = await page.request.get(new URL(await draftLink.getAttribute('href'), base).href)
    assert.equal((await provenance.json()).prompt, randomDraft.prompt)
    assert.equal(await page.inputValue('#history'), older)
    assert.equal(await page.inputValue('#prompt'), earlierPrompt)
    assert.equal(await page.textContent('#run-label'), 'Generate program')
    await restore()

    await page.click('#local-runner')
    await rendered(page, ':11:0')
    await rendered(page, 'Running: Local result')
    await start('cortex')
    await page.click('.vera-surface[data-interactive] canvas')
    await page.locator('#status.error').filter({hasText: 'session ended'}).waitFor()
    await page.click('[data-example=counter]')
    await button(page, 'Add').click()
    await rendered(page, '8')
    await exerciseForm(page)
    await exerciseFigures(page)

    await page.click('.runner-back-link')
    await page.locator('#decisions').getByText(earlierPrompt).waitFor()
    assert.equal(await page.inputValue('#history'), older)
    await page.selectOption('#history', newer)
    await page.locator('#decisions').getByText('Newest program').waitFor()
    assert.equal(new URL(page.url()).searchParams.has('run'), false)
  }

  await runBrowserSmoke({prepare, exercise: exerciseDeep})
  console.log('Browser: saved Cloud/Local VM, history, Auto, text and control races, timer, gestures, Snackbar and figures passed')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
