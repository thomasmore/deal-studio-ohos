'use strict'

const assert = require('node:assert/strict')
const {button, openProgram, rendered} = require('./browser-smoke')
const {inputURL, recordInputs, withHeldResponse} = require('./browser-fixture')

const formProgram = `import * as ui from "std/ui"
@jsonable class AppState { note: string; result: string; ticks: number; mode: number; stage: number; amount: number; marked: boolean; }
function init(): AppState { return {note: "", result: "Unsaved", ticks: 0, mode: 0, stage: 0, amount: 5, marked: false}; }
function edit(state: AppState, note: string): AppState {
  state.note = note;
  if (note === "replace entry") { state.note = "Default entry"; state.result = "Entry replaced"; }
  return state;
}
function setAmount(state: AppState, v: number): AppState { state.amount = v; return state; }
function save(state: AppState, v: number): AppState {
  state.result = "Saved: " + state.note;
  if (state.note === "") { state.result = "Saved empty"; }
  state.note = "";
  return state;
}
function arm(state: AppState, mode: number): AppState { state.mode = mode; return state; }
function check(state: AppState, v: number): AppState { state.result = "Checked: " + state.result; return state; }
function tick(state: AppState, ms: number): AppState {
  state.ticks = state.ticks + 1;
  if (state.mode < 3) { state.stage = state.mode; state.mode = 0; }
  return state;
}
function before(state: AppState, v: number): AppState { state.result = "Old action"; return state; }
function after(state: AppState, v: number): AppState {
  state.result = "New action";
  if (state.stage === 2) { state.result = "New back"; }
  return state;
}
function markBefore(state: AppState, value: boolean): AppState {
  state.marked = value;
  state.result = "Old mark: " + state.note;
  return state;
}
function markAfter(state: AppState, value: boolean): AppState {
  state.marked = value;
  state.result = "New mark: " + state.note;
  return state;
}
function view(state: AppState): ui.View {
  let action: string = "before";
  let mark: string = "markBefore";
  let back: string = "before";
  let screen: string = "original";
  let interval: number = 100;
  if (state.mode === 4) { interval = 1000; }
  if (state.stage === 1) { action = "after"; mark = "markAfter"; }
  if (state.stage === 2) { screen = "second"; back = "after"; }
  return ui.Screen(screen, [
    ui.BackHandler(back),
    ui.Text("body", state.result),
    ui.Text("body", "Tick " + ui.numberToString(state.ticks)),
    ui.Section("content", "", "", [
      ui.TextField("default", "Entry", state.note, "edit", "", true, "Entry required"),
      ui.Button("primary", "Save", "save", 0, true)
    ]),
    ui.Section("content", "", "", [
      ui.Row("compact", [
        ui.Button("secondary", "Action", action, 0, true),
        ui.Button("secondary", "Swap action", "arm", 1, true),
        ui.Button("secondary", "Swap screen", "arm", 2, true),
        ui.Button("secondary", "Start timer", "arm", 3, true),
        ui.Button("secondary", "Check", "check", 4, true),
        ui.Button("secondary", "Slow timer", "arm", 4, true)
      ]),
      ui.Ticker("default", "clock", interval, state.mode > 0, "tick")
    ]),
    ui.Text("body", "Amount: " + ui.numberToString(state.amount)),
    ui.NumberField("default", "Amount", state.amount, 0, 10, "setAmount"),
    ui.Checkbox("default", "Mark", state.marked, mark)
  ]);
}`

const formScopesProgram = `import * as ui from "std/ui"
import * as time from "std/time"
@jsonable class AppState {
  note: string; left: string; right: string; mixed: string; amount: number; result: string;
  units: number; express: boolean; shipping: number;
  day: number; minute: number; limit: number; count: number;
}
function init(): AppState {
  return {note: "previous entry", left: "previous left", right: "", mixed: "previous mixed", amount: 5, result: "Unsaved",
    units: 5, express: false, shipping: 0, day: 19782, minute: 540, limit: 5, count: 2};
}
function edit(state: AppState, value: string): AppState { state.note = value; return state; }
function editLeft(state: AppState, value: string): AppState { state.left = value; return state; }
function editRight(state: AppState, value: string): AppState { state.right = value; return state; }
function editMixed(state: AppState, value: string): AppState { state.mixed = value; return state; }
function setAmount(state: AppState, value: number): AppState { state.amount = value; return state; }
function save(state: AppState, v: number): AppState { state.result = "Saved: " + state.note; return state; }
function saveSide(state: AppState, v: number): AppState {
  if (v === 1) { state.result = "Saved left: " + state.left; }
  else { state.result = "Saved right: " + state.right; }
  return state;
}
function setUnits(state: AppState, v: number): AppState { state.units = v; return state; }
function setExpress(state: AppState, v: boolean): AppState { state.express = v; return state; }
function setShipping(state: AppState, v: number): AppState { state.shipping = v; return state; }
function saveMixed(state: AppState, v: number): AppState {
  state.result = "Saved mixed: " + state.mixed + " x" + ui.numberToString(state.units);
  if (state.express) { state.result = state.result + " express"; }
  if (state.shipping === 1) { state.result = state.result + " by air"; }
  return state;
}
function setDay(state: AppState, v: number): AppState {
  state.day = v;
  if (v === 19783) { state.day = time.atLocalTime(0, 1440); }
  return state;
}
function setMinute(state: AppState, v: number): AppState { state.minute = v; return state; }
function setLimit(state: AppState, v: number): AppState {
  state.limit = v;
  if (v === 8) { state.limit = time.atLocalTime(0, 1440); }
  return state;
}
function setCount(state: AppState, v: number): AppState { state.count = v; return state; }
function saveWindow(state: AppState, v: number): AppState {
  state.result = "Saved window: " + ui.dateToString(state.day) + " at " + ui.numberToString(state.minute);
  return state;
}
function saveCounts(state: AppState, v: number): AppState {
  state.result = "Saved counts: " + ui.numberToString(state.limit) + " / " + ui.numberToString(state.count);
  return state;
}
function check(state: AppState, v: number): AppState { state.result = "Checked: " + state.result; return state; }
function view(state: AppState): ui.View {
  let shippingLabel: string = "Shipping";
  if (state.shipping === 1) { shippingLabel = "Shipping by air"; }
  return ui.Screen("form scopes", [
    ui.Text("body", state.result),
    ui.Column("default", [
      ui.Card("surface", [ui.TextField("default", "Entry", state.note, "edit"),
        ui.Button("secondary", "Save entry", "save", 0, true)]),
      ui.Button("primary", "Save", "save", 0, true)
    ]),
    ui.Section("content", "", "", [
      ui.Row("compact", [ui.TextField("default", "Left", state.left, "editLeft"),
        ui.Button("primary", "Save left", "saveSide", 1, true)]),
      ui.Row("compact", [ui.TextField("default", "Right", state.right, "editRight"),
        ui.Button("primary", "Save right", "saveSide", 2, true)])
    ]),
    ui.Section("content", "", "", [
      ui.TextField("default", "Mixed", state.mixed, "editMixed"),
      ui.Slider("default", "Units", state.units, 1, 10, "setUnits"),
      ui.Checkbox("default", "Express", state.express, "setExpress"),
      ui.Select("default", shippingLabel, ["Road", "Air"], state.shipping, "setShipping"),
      ui.Row("compact", [ui.NumberField("default", "Quantity", state.amount, 0, 10, "setAmount"),
        ui.Button("primary", "Save mixed", "saveMixed", 3, true),
        ui.Button("secondary", "Save summary", "saveMixed", 3, true)])
    ]),
    ui.Section("content", "", "", [
      ui.DateField("default", "Window date", state.day, "setDay"),
      ui.Row("compact", [ui.TimeField("default", "Window time", state.minute, "setMinute"),
        ui.Button("primary", "Save window", "saveWindow", 5, true)])
    ]),
    ui.Section("content", "", "", [
      ui.NumberField("default", "Limit", state.limit, 0, 10, "setLimit"),
      ui.Row("compact", [ui.NumberField("default", "Count", state.count, 0, 10, "setCount"),
        ui.Button("primary", "Save counts", "saveCounts", 6, true)])
    ]),
    ui.Section("content", "", "", [ui.Button("secondary", "Check", "check", 4, true)])
  ]);
}`

async function exercisePatternValidation(page) {
  const name = 'pattern-validation.vera'
  const source = formProgram
    .replace('ui.Text("body", state.result),', '$& ui.Text("body", "Stored: " + state.note),')
    .replace('ui.TextField("default", "Entry", state.note, "edit", "", true, "Entry required"),', `
      ui.TextField("default", "Entry", state.note, "edit", "", true, "Entry required",
        0, "", -1, "", "^([a-zA-Z]+ ?)+$", "Use letters"),
      ui.TextField("default", "Pattern syntax", "", "edit", "", false, "", 0, "", -1, "", "["),
      ui.TextField("default", "Email", "", "edit", "", false, "", 0, "", -1, "", "", "", true),`)
  const field = page.getByRole('textbox', {name: 'Entry', exact: true})
  const syntax = page.getByRole('textbox', {name: 'Pattern syntax'})
  const email = page.getByRole('textbox', {name: 'Email'})
  const timeout = page.getByText('Pattern check timed out', {exact: true})
  const slow = 'a'.repeat(96) + '-'
  const commit = async value => {
    await field.fill(value)
    await field.press('Enter')
    await rendered(page, `Stored: ${value}`)
  }

  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000))
  try {
    await openProgram(page, name, source)
    const domain = `a@${'.'.repeat(50_000)}`
    await email.fill(domain + '@')
    await rendered(page, 'Enter a valid email address')
    await email.fill(domain + 'b')
    assert.equal(await email.getAttribute('aria-invalid'), null)
    await email.fill('')

    await commit('bad-')
    await rendered(page, 'Use letters')
    await commit(slow) // Advisory validation must not delay the VM commit.
    assert.equal(await timeout.isVisible(), false)
    await page.clock.runFor(250)
    await timeout.waitFor()

    await commit(slow + '-')
    await field.fill('')
    await rendered(page, 'Entry required')
    await page.clock.runFor(250)
    assert.equal(await timeout.isVisible(), false, 'a superseded check must not replace the required message')
    await rendered(page, 'Entry required')

    await commit('Alice')
    await syntax.fill('x') // Its result follows the valid check on the worker.
    await rendered(page, 'Invalid validation pattern')
    assert.equal(await field.getAttribute('aria-invalid'), null)
    await syntax.fill('')

    await commit(slow)
    await button(page, 'Save').press('Enter')
    await rendered(page, `Saved: ${slow}`)
    await page.clock.runFor(250)
    assert.equal(await field.inputValue(), '')
    assert.equal(await field.getAttribute('aria-invalid'), null, 'a programmatic clear must discard pending validation')

    for (const control of ['Reset', 'Stop']) {
      await field.fill(slow)
      await button(page, control).press('Enter')
      if (control === 'Stop') {
        await rendered(page, 'Stopped')
        await field.waitFor({state: 'detached'})
        await button(page, 'Reset').press('Enter')
      }
      await rendered(page, `Running: ${name}`)
      assert.equal(await field.inputValue(), '')
      await commit('fresh-')
      await rendered(page, 'Use letters') // No clock advance: the retired job cannot hold up the new one.
    }
  } finally { await page.clock.resume() }
}

async function exerciseFramesDuringEdit(page, inputs) {
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000))
  inputs.length = 0
  try {
    await openProgram(page, 'animated-edit.vera', `import * as ui from "std/ui"
import * as gfx from "std/gfx"
@jsonable class AppState { note: string; tick: string; frames: number; }
function init(): AppState { return {note: "", tick: "Tick pending", frames: 0}; }
function edit(state: AppState, note: string): AppState { state.note = note; return state; }
function onFrame(state: AppState, ms: number): AppState { state.frames = state.frames + 1; return state; }
function onTick(state: AppState, ms: number): AppState { state.tick = "Tick: " + state.note; return state; }
function draw(state: AppState): gfx.Shape[] { return [gfx.rect(state.frames % 10, 0, 10, 20, "#121c30")]; }
function view(state: AppState): ui.View {
  let pending: boolean = state.tick === "Tick pending";
  let children: ui.View[] = [ui.TextField("default", "Animated entry", state.note, "edit"),
    ui.Text("body", state.tick), ui.Text("body", "Frame " + ui.numberToString(state.frames)),
    ui.Ticker("default", "clock", 16, pending, "onTick")];
  if (pending) { children.push(ui.Surface("default", 20, 20, "draw", "onFrame", "")); }
  return ui.Screen("animated-edit", children);
}`)
    const field = page.getByRole('textbox', {name: 'Animated entry'})
    await field.fill('draft')
    await page.locator('#program canvas').waitFor()
    const advanceFrame = async frame => {
      const [response] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/api/player/input') &&
          res.request().postDataJSON().key === undefined, {timeout: 3000}),
        page.clock.runFor(40),
      ])
      assert.ok(response.ok())
      await rendered(page, `Frame ${frame}`)
      return response.json()
    }
    await advanceFrame(1)
    // The VM clock is real: give it the minimum frame interval while the browser debounce stays paused.
    await new Promise(resolve => setTimeout(resolve, 25))
    const overdue = await advanceFrame(2)
    assert.equal(overdue.tickerInMs, 0, 'The paused ticker is already due in the VM')
    assert.ok(await page.getByText('Tick pending', {exact: true}).isVisible())
    assert.equal(await field.inputValue(), 'draft')
    assert.deepEqual(inputs, [], 'Frames must paint before the pending edit reaches the VM')
  } finally { await page.clock.resume() }
  await rendered(page, 'Tick: draft')
  assert.deepEqual(inputs, ['draft'], 'The overdue tick must observe the debounced edit')
  await exercisePatternValidation(page)
}

async function exerciseNumberComposition(page, inputs) {
  const amount = page.getByRole('textbox', {name: 'Amount', exact: true})
  const increase = button(page, 'Increase Amount')
  const cdp = await page.context().newCDPSession(page)
  const compose = async () => {
    await amount.selectText()
    await cdp.send('Input.imeSetComposition', {text: '8', selectionStart: 1, selectionEnd: 1})
    assert.equal(await amount.inputValue(), '8')
  }
  inputs.length = 0
  try {
    const resetAmount = formProgram.replace('state.result = "Checked: " + state.result;', 'state.amount = 2; $&')
    for (const composing of [false, true]) {
      await openProgram(page, `number-step-${composing ? 'ime' : 'draft'}.vera`, resetAmount)
      await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 4, async (held, release) => {
        await button(page, 'Check').click()
        await held()
        if (composing) {
          await compose()
          release()
          await rendered(page, 'Amount: 2')
          assert.equal(await amount.inputValue(), '8', 'the reset composition is still visible at pointerdown')
          await increase.click()
        } else {
          await amount.fill('8')
          await increase.hover()
          await page.mouse.down()
          try {
            release()
            await rendered(page, 'Amount: 2')
          } finally { await page.mouse.up() }
        }
      })
      await button(page, 'Save').click() // Drain any step that slipped through on the reset base.
      await rendered(page, 'Saved empty')
      assert.deepEqual(inputs.splice(0), [4, 0], 'do not turn a step on a replaced draft into 2 + 1')
      assert.equal(await amount.inputValue(), '2')
    }

    for (const composing of [true, false]) {
      if (composing) {
        await compose()
        await increase.click()
      } else {
        await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 8, async (held, release) => {
          await amount.fill('8')
          await increase.hover()
          await page.mouse.down()
          try {
            await held() // Blur commits 8 before the held step completes.
            release()
            await rendered(page, 'Amount: 8')
          } finally { await page.mouse.up() }
        })
      }
      await rendered(page, 'Amount: 9')
      assert.equal(await amount.inputValue(), '9')
      assert.deepEqual(inputs.splice(0), [8, 9], 'step from a live composition or a confirmed ordinary edit')
    }
  } finally { await cdp.detach() }
}

async function exerciseForm(page) {
  const field = page.getByRole('textbox', {name: 'Entry'})
  const issue = page.getByText('Entry required', {exact: true})
  const save = button(page, 'Save')
  const check = button(page, 'Check')
  const {inputs, stop} = recordInputs(page)
  try {
    await openProgram(page, 'form.vera', formProgram)
    assert.equal(await issue.isVisible(), false)
    await save.click()
    await rendered(page, 'Saved empty')
    await issue.waitFor()
    assert.equal(await field.getAttribute('aria-invalid'), 'true')
    await field.fill('entry')
    await field.press('Enter')
    await issue.waitFor({state: 'hidden'})
    await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 0, async held => {
      await save.click()
      await held()
      await field.press('End')
      await page.keyboard.type('+')
      assert.equal(await field.inputValue(), 'entry+')
      await page.clock.fastForward(401)
    })
    await rendered(page, 'Saved: entry')
    assert.equal(await field.inputValue(), '')
    assert.equal(await issue.isVisible(), false, 'programmatic clear must reset validation')
    assert.equal(await field.getAttribute('aria-invalid'), null)
    await field.fill('fresh')
    await field.press('Enter')
    await save.click()
    await rendered(page, 'Saved: fresh')
    assert.deepEqual(inputs.splice(0), [0, 'entry', 0, 'fresh', 0])

    for (const holdPress of [false, true]) {
      await field.fill('first')
      await field.press('Enter')
      await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 0, async (held, release) => {
        await save.click()
        await held()
        if (holdPress) await save.hover()
        await field.fill('second')
        if (!holdPress) {
          await save.click() // Queue a second Save behind the new edit while the first frame is held.
        } else {
          await page.mouse.down()
          try {
            release()
            await rendered(page, 'Saved: first')
            assert.equal(await field.inputValue(), '')
          } finally { await page.mouse.up() }
        }
      })
      await check.click()
      await page.getByText(/^Checked: /).waitFor()
      assert.deepEqual(inputs.splice(0), ['first', 0, 4], `clearing Entry must cancel the new edit and its ${holdPress ? 'held' : 'queued'} Save`)
      assert.ok(await page.getByText('Checked: Saved: first', {exact: true}).isVisible())
      assert.equal(await field.inputValue(), '')
    }

    await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 'prefix', async held => {
      await field.fill('prefix')
      await field.press('Enter')
      await held()
      await field.fill('prefix continued')
      await save.click()
      assert.deepEqual(inputs, ['prefix'])
    })
    await rendered(page, 'Saved: prefix continued')
    assert.deepEqual(inputs.splice(0), ['prefix', 'prefix continued', 0], 'an exact ACK must preserve the newer edit and Save')

    for (const holdPress of [false, true]) {
      await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 'replace entry', async (held, release) => {
        await field.fill('replace entry')
        await field.press('Enter')
        await held()
        if (holdPress) await save.hover()
        await field.fill('stale continuation')
        if (!holdPress) await save.click()
        else {
          await page.mouse.down()
          try {
            release()
            await rendered(page, 'Entry replaced')
            assert.equal(await field.inputValue(), 'Default entry')
          } finally { await page.mouse.up() }
        }
      })
      await check.click()
      await rendered(page, 'Checked: Entry replaced')
      assert.deepEqual(inputs.splice(0), ['replace entry', 4], `replacement must cancel the newer edit and its ${holdPress ? 'held' : 'queued'} Save`)
      assert.equal(await field.inputValue(), 'Default entry')
      await save.click()
      await rendered(page, 'Saved: Default entry')
      assert.deepEqual(inputs.splice(0), [0])
    }

    // Activating the control blurs the editor and confirms the real Chromium composition.
    const confirmComposition = async (target, result, value) => {
      const cdp = await page.context().newCDPSession(page)
      const confirmed = await field.evaluateHandle(el => {
        const events = []
        // Chromium starts a trusted composition, but its automatic end on blur is untrusted.
        el.addEventListener('compositionstart', event => events.push(event.isTrusted), {once: true})
        el.addEventListener('compositionend', event => events.push(event.data), {once: true})
        return events
      })
      await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000))
      try {
        await field.focus()
        await cdp.send('Input.imeSetComposition', {text: '日本', selectionStart: 2, selectionEnd: 2})
        assert.equal(await field.inputValue(), '日本')
        assert.deepEqual(inputs, [])
        await target.click({force: true}) // Do not wait for animation frames on the paused clock.
        await page.clock.runFor(50)
        assert.deepEqual(await confirmed.jsonValue(), [true, '日本'])
        await rendered(page, result)
        assert.deepEqual(inputs.splice(0), ['日本', value], 'the composition must reach the VM before the action')
      } finally {
        await page.clock.resume()
        await confirmed.dispose()
        await cdp.detach()
      }
    }
    await confirmComposition(save, 'Saved: 日本', 0)

    // Freeze the first frame that changes the binding, press the old control, then paint it before up.
    for (const space of [false, true]) {
      if (space) await openProgram(page, 'form-keyboard.vera', formProgram)
      for (const [arm, target, tick, result, value] of [
        ['Swap action', button(page, 'Action'), 'Tick 1', 'New action', 1],
        ['Swap screen', page.locator('#back'), 'Tick 2', 'New back', 2],
      ]) {
        await withHeldResponse(page, inputURL, req => req.postDataJSON().key === undefined, async (held, release) => {
          await button(page, arm).click()
          await held()
          if (space) {
            await target.focus()
            await page.keyboard.down('Space')
          } else {
            await target.hover()
            await page.mouse.down()
          }
          release()
          await rendered(page, tick)
          if (space) await page.keyboard.up('Space')
          else await page.mouse.up()
        }, async response => (await response.json()).animated === false)
        // A fresh activation works; Check drains both activations if a stale one slipped through.
        if (space) await target.press('Space')
        else await target.click()
        await button(page, 'Check').click()
        await rendered(page, `Checked: ${result}`)
        assert.deepEqual(inputs.splice(0), [value, 0, 4], 'release must not activate a new binding')
      }
    }

    await button(page, 'Start timer').click()
    const tick = page.locator('#program').getByText(/^Tick \d+$/)
    const nextTick = async () => {
      // Observe a later painted VM frame, not just another heartbeat request.
      const previous = await tick.textContent()
      await tick.filter({hasNotText: new RegExp(`^${previous}$`)}).waitFor()
    }
    await page.locator('#program').getByText(/^Tick (?:[3-9]|\d{2,})$/).waitFor()
    for (const [length, status, message] of [
      [4097, 409, '4096 characters'],
      [50000, 413, 'Player request is too large'],
    ]) {
      const [rejected] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/api/player/input') && res.request().postDataJSON().value?.length === length),
        field.fill('x'.repeat(length)).then(() => field.press('Enter')),
      ])
      assert.equal(rejected.status(), status)
      await page.locator('#status.error').filter({hasText: message}).waitFor()
      await nextTick()
    }

    const amount = page.getByRole('textbox', {name: 'Amount'})
    for (const [draft, before, committed, slow] of [['99', 5, 10, false], ['-9', 10, 0, true]]) {
      if (slow) {
        await button(page, 'Slow timer').click()
        await nextTick()
      }
      inputs.length = 0
      await amount.fill(draft)
      await nextTick() // The first frame could already be in flight when the draft started.
      await nextTick()
      assert.ok(await amount.evaluate(el => el === document.activeElement))
      assert.equal(await amount.inputValue(), draft)
      assert.ok(await page.getByText(`Amount: ${before}`, {exact: true}).isVisible())
      assert.deepEqual(inputs, [], 'ticks must not commit an unfinished number')
      await amount.press('Enter')
      await rendered(page, `Amount: ${committed}`)
      assert.deepEqual(inputs, [committed])
    }

    await exerciseFramesDuringEdit(page, inputs)
    await exerciseNumberComposition(page, inputs)

    const oversized = 'x'.repeat(4097)
    const draftRejection = editor => page.locator('.vera-field').filter({has: editor})
      .locator('.vera-draft-issue').filter({hasText: '4096 characters'})
    const withRejectedText = (exercise, editor = field) => withHeldResponse(page, inputURL,
      req => req.postDataJSON().value === oversized, async (held, release) => {
        await editor.fill(oversized)
        await exercise(held, async () => {
          release()
          await draftRejection(editor).waitFor()
        })
      }, response => response.status() === 409)

    inputs.length = 0
    await openProgram(page, 'form-amount-rollback.vera', formProgram)
    const entryRejection = draftRejection(field)
    const committedAmount = page.getByText('Amount: 8', {exact: true})
    const increaseAmount = button(page, 'Increase Amount')
    await field.fill('old')
    await field.press('Enter')
    await withRejectedText(async (held, rejected) => {
      await field.press('Enter')
      await held()
      await amount.fill('8')
      await amount.press('Enter')
      assert.deepEqual(inputs, ['old', oversized], 'Amount must be queued behind Entry')
      await rejected()
    })
    assert.equal(await amount.inputValue(), '8')
    await amount.press('Enter') // Retry without retyping the independent edit.
    await committedAmount.waitFor()
    assert.ok(await entryRejection.isVisible(), 'the successful Amount edit must not clear the Entry error')
    assert.equal(await field.getAttribute('aria-invalid'), 'true')
    await save.click()
    await increaseAmount.click() // A painted step drains any Save that slipped through.
    await rendered(page, 'Amount: 9')
    assert.ok(await page.getByText('Unsaved', {exact: true}).isVisible())
    assert.equal(await field.inputValue(), oversized)
    assert.ok(await entryRejection.isVisible(), 'the Entry error must persist until correction')
    assert.deepEqual(inputs.splice(0), ['old', oversized, 8, 9], 'Save must not submit the stale Entry; the stepper must use the committed Amount')
    await field.fill('corrected')
    await field.press('Enter')
    await save.click()
    await rendered(page, 'Saved: corrected')
    assert.equal(await entryRejection.isVisible(), false)
    assert.deepEqual(inputs.splice(0), ['corrected', 0])

    const trapOnEight = 'import * as time from "std/time"\n' + formProgram.replace('state.amount = v;',
      'state.amount = v; if (v === 8) { state.amount = time.atLocalTime(0, 1440); }')
    await openProgram(page, 'form-number-rollback.vera', trapOnEight)
    await rendered(page, 'Amount: 5')
    await amount.fill('8')
    await amount.press('Enter')
    await page.locator('#notice').filter({hasText: 'Program error'}).waitFor()
    assert.ok(await page.getByText('Amount: 5', {exact: true}).isVisible())
    assert.equal(await amount.inputValue(), '8')
    await increaseAmount.click()
    await rendered(page, 'Amount: 9')
    assert.equal(await amount.inputValue(), '9')
    assert.deepEqual(inputs.splice(0), [8, 9], 'the stepper must step from the displayed rejected draft')

    await openProgram(page, 'form-corrected-in-flight.vera', formProgram)
    await withRejectedText(async held => {
      await field.press('Enter')
      await held()
      await field.fill('corrected before rollback')
      await save.click()
      assert.deepEqual(inputs, [oversized], 'the correction and Save must wait behind the held 409')
    })
    await rendered(page, 'Saved: corrected before rollback')
    assert.deepEqual(inputs.splice(0), [oversized, 'corrected before rollback', 0])

    for (const activation of ['queued', 'pointer', 'space']) {
      await openProgram(page, `form-${activation}-rollback.vera`, formProgram)
      await field.fill('previous entry')
      await field.press('Enter')
      const latestRejected = activation === 'queued' ? 'y'.repeat(4097) : oversized
      await withRejectedText(async (held, rejected) => {
        if (activation === 'space') {
          await field.press('Tab') // Blur submits Entry before Save's Space activation starts.
          await held()
          assert.ok(await save.evaluate(el => el === document.activeElement))
          await page.keyboard.down('Space')
          try { await rejected() } finally { await page.keyboard.up('Space') }
        } else if (activation === 'pointer') {
          await save.hover()
          await page.mouse.down() // Capture the dirty revision before blur sends it.
          try {
            await held()
            await rejected()
            assert.equal(await field.inputValue(), latestRejected)
            // Dismissing the error must not revive a press that depended on the failed edit.
            await field.press('Escape')
            assert.equal(await entryRejection.isVisible(), false)
          } finally { await page.mouse.up() }
        } else {
          await field.press('Enter')
          await held()
          await field.fill(latestRejected)
          await save.click()
          assert.deepEqual(inputs, ['previous entry', oversized])
        }
      })
      if (activation !== 'pointer') {
        await entryRejection.waitFor()
        assert.equal(await field.inputValue(), latestRejected)
        await field.press('Escape')
      }
      assert.equal(await field.inputValue(), 'previous entry')
      assert.equal(await entryRejection.isVisible(), false)
      await check.click() // Drain any Save that slipped through.
      await rendered(page, 'Checked: Unsaved')
      const edits = activation === 'queued' ? ['previous entry', oversized, latestRejected] : ['previous entry', oversized]
      assert.deepEqual(inputs.splice(0), [...edits, 4], `rollback of the current revision must cancel ${activation} Save`)
    }
    await field.fill('after rollback')
    await field.press('Enter')
    await save.press('Space')
    await rendered(page, 'Saved: after rollback')
    assert.deepEqual(inputs.splice(0), ['after rollback', 0])

    await openProgram(page, 'form-checkbox.vera', formProgram)
    const mark = page.getByRole('checkbox', {name: 'Mark'})
    await withHeldResponse(page, inputURL, req => req.postDataJSON().key === undefined, async (held, release) => {
      await button(page, 'Swap action').click()
      await held()
      await mark.hover()
      await page.mouse.down()
      try {
        release()
        await rendered(page, 'Tick 1')
      } finally { await page.mouse.up() }
    }, async response => (await response.json()).animated === false)
    await check.click()
    await rendered(page, 'Checked: Unsaved')
    assert.deepEqual(inputs.splice(0), [1, 4], 'release must not toggle the new checkbox binding')
    assert.equal(await mark.isChecked(), false)
    await confirmComposition(mark, 'New mark: 日本', true)
    assert.equal(await mark.isChecked(), true)

    const imeControls = formProgram.replace('function view(state:', `function slideMark(state: AppState, value: number): AppState {
  state.amount = value;
  state.result = "Slide mark: [" + state.note + "]";
  return state;
}
function independent(state: AppState, value: boolean): AppState {
  state.result = "Independent after " + state.result;
  return state;
}
function view(state:`).replace('ui.Checkbox("default", "Mark", state.marked, mark)', `ui.Checkbox("default", "Mark", state.marked, mark),
    ui.Toggle("default", "Switch mark", state.marked, mark),
    ui.Slider("default", "Slide mark", state.amount, 0, 10, "slideMark"),
    ui.Section("content", "", "", [ui.Checkbox("default", "Independent", false, "independent")])`)
    const independent = page.getByRole('checkbox', {name: 'Independent'})
    const switchMark = page.getByRole('switch', {name: 'Switch mark'})
    const slideMark = page.getByRole('slider', {name: 'Slide mark'})
    const cdp = await page.context().newCDPSession(page)
    try {
      await openProgram(page, 'form-save-stale-ime.vera', formProgram)
      await field.fill('first')
      await field.press('Enter')
      await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 0, async (held, release) => {
        await save.click()
        await held()
        await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000))
        try {
          await field.selectText()
          await cdp.send('Input.imeSetComposition', {text: '次', selectionStart: 1, selectionEnd: 1})
          release()
          await rendered(page, 'Saved: first')
          assert.equal(await field.inputValue(), '次', 'the cancelled composition must still be visible at click time')
          await save.click({force: true})
        } finally { await page.clock.resume() }
      })
      await check.click() // Drain any Save that slipped through after compositionend.
      await page.getByText(/^Checked: /).waitFor()
      assert.deepEqual(inputs.splice(0), ['first', 0, 4], 'Save must not submit an empty value for the cancelled composition')
      assert.ok(await page.getByText('Checked: Saved: first', {exact: true}).isVisible())
      assert.equal(await field.inputValue(), '')

      for (const phase of ['deferred', 'stale-ime', 'ordinary']) {
        const composing = phase !== 'ordinary'
        await openProgram(page, `form-immediate-${phase}.vera`, imeControls)
        await field.fill('first')
        await field.press('Enter')
        await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 0, async (held, release) => {
          await save.click()
          await held()
          await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000))
          try {
            if (composing) {
              await field.selectText()
              await cdp.send('Input.imeSetComposition', {text: '次', selectionStart: 1, selectionEnd: 1})
              assert.equal(await field.inputValue(), '次')
            } else await field.fill('second')
            if (phase === 'stale-ime') {
              release()
              await rendered(page, 'Saved: first')
            }
            await mark.click({force: true})
            await switchMark.click({force: true})
            await slideMark.press('ArrowRight')
            await independent.click({force: true})
            assert.deepEqual(inputs, ['first', 0])
            if (phase === 'deferred') {
              // Paint the clear before the browser's composition-end task can replay the controls.
              release()
              await rendered(page, 'Saved: first')
            }
          } finally { await page.clock.resume() }
        })
        const result = page.getByText(/^Independent after /)
        await result.waitFor()
        assert.equal(await result.textContent(), composing ? 'Independent after Saved: first' : 'Independent after Slide mark: []')
        assert.ok(await page.getByText(composing ? 'Amount: 5' : 'Amount: 6', {exact: true}).isVisible())
        assert.equal(await mark.isChecked(), !composing)
        assert.equal(await switchMark.isChecked(), !composing)
        assert.equal(await issue.isVisible(), false)
        assert.deepEqual(inputs.splice(0), composing ? ['first', 0, true] : ['first', 0, true, true, 6, true])
      }
    } finally { await cdp.detach() }

    const rejectText = editor => withRejectedText(async (held, rejected) => {
      await editor.press('Enter')
      await held()
      await rejected()
    }, editor)

    const {loadVera} = require('../vera-harness/source-loader')
    const {composeProgram} = loadVera('VeraSectionCompose')
    const {blockDefaults} = loadVera('VeraTemplateContent')
    const logValues = blockDefaults('record_log')
    logValues.set('__LABELS_IDX__', '"Journal"')
    await openProgram(page, 'record-log.vera', composeProgram(['record_log'], new Map(), [logValues]))
    const note = page.getByRole('textbox', {name: 'Note', exact: true})
    const add = button(page, 'Add')
    const logAmount = page.getByRole('textbox', {name: 'Amount', exact: true})
    for (const entry of ['First record', 'Last record']) {
      await logAmount.fill('2')
      await note.fill(entry)
      await add.click()
      await rendered(page, entry)
    }
    inputs.length = 0
    await logAmount.fill('3')
    await logAmount.press('Enter')
    await rejectText(note)
    await add.click()
    await button(page, 'Remove last').click()
    await page.getByText('Last record', {exact: true}).waitFor({state: 'hidden'})
    assert.ok(await page.getByText('First record', {exact: true}).isVisible())
    assert.equal(await note.inputValue(), oversized)
    assert.ok(await draftRejection(note).isVisible(), 'Remove last must not discard the rejected note')
    assert.deepEqual(inputs.splice(0), ['3', oversized, 0], 'only Remove last may run with the rejected note')

    await add.click() // Removing a record must not unblock Add.
    await button(page, 'Start over').click()
    await rendered(page, 'Nothing yet')
    assert.equal(await note.inputValue(), '')
    assert.equal(await logAmount.inputValue(), '')
    assert.equal(await draftRejection(note).isVisible(), false)
    assert.deepEqual(inputs.splice(0), [0], 'Start over must clear the records and the rejected draft')

    await openProgram(page, 'form-scopes.vera', formScopesProgram)
    await rejectText(field)
    await button(page, 'Save entry').click()
    await save.click()
    await check.click() // Drain either Save that missed the rejected field inside the card.
    await page.getByText(/^Checked: /).waitFor()
    assert.deepEqual(inputs.splice(0), [oversized, 4], 'both copies of Save must respect the nested rejection')
    assert.ok(await page.getByText('Checked: Unsaved', {exact: true}).isVisible())
    await field.fill('nested')
    await save.click()
    await rendered(page, 'Saved: nested')
    assert.deepEqual(inputs.splice(0), ['nested', 0])

    const mixed = page.getByRole('textbox', {name: 'Mixed', exact: true})
    const saveMixed = button(page, 'Save mixed')
    await rejectText(mixed)
    await saveMixed.click()
    await button(page, 'Save summary').click()
    await check.click() // Neither Save may miss the rejected text outside its row.
    await page.getByText(/^Checked: /).waitFor()
    assert.ok(await page.getByText('Checked: Saved: nested', {exact: true}).isVisible())
    assert.deepEqual(inputs.splice(0), [oversized, 4])
    await mixed.fill('corrected mixed')
    await saveMixed.click()
    await rendered(page, 'Saved mixed: corrected mixed x5')
    assert.deepEqual(inputs.splice(0), ['corrected mixed', 3])

    const left = page.getByRole('textbox', {name: 'Left', exact: true})
    const right = page.getByRole('textbox', {name: 'Right', exact: true})
    await rejectText(left)
    await button(page, 'Save left').click()
    await right.fill('independent')
    await button(page, 'Save right').click()
    await rendered(page, 'Saved right: independent')
    assert.deepEqual(inputs.splice(0), [oversized, 'independent', 2], 'only the rejected row must be blocked')
    assert.ok(await draftRejection(left).isVisible())

    await openProgram(page, 'form-scopes-queued.vera', formScopesProgram)
    const leftRejection = draftRejection(left)
    await withRejectedText(async (held, rejected) => {
      await left.press('Enter')
      await held()
      await right.fill('queued right')
      await button(page, 'Save right').click()
      assert.deepEqual(inputs, [oversized], 'Save right must be queued while Left is awaiting rollback')
      await rejected()
    }, left)
    await rendered(page, 'Saved right: queued right')
    assert.ok(await leftRejection.isVisible())
    assert.deepEqual(inputs.splice(0), [oversized, 'queued right', 2])

    await left.press('Escape')
    await withRejectedText(async (held, rejected) => {
      await left.press('Enter')
      await held()
      await page.getByRole('slider', {name: 'Units'}).press('ArrowRight')
      await page.getByRole('checkbox', {name: 'Express'}).check()
      await page.locator('.vera-select-trigger').click()
      await page.getByRole('option', {name: 'Air'}).click()
      await saveMixed.click()
      await rejected()
    }, left)
    // Unlike a replacement before delivery, the accepted choice relabelling itself must allow Save.
    await rendered(page, 'Saved mixed: previous mixed x6 express by air')
    await page.getByRole('button', {name: 'Shipping by air'}).waitFor()
    assert.deepEqual(inputs.splice(0), [oversized, 6, true, 1, 3])

    const express = page.getByRole('checkbox', {name: 'Express'})
    const shipping = button(page, 'Shipping')
    for (const useSelect of [false, true]) {
      await openProgram(page, `form-${useSelect ? 'select' : 'checkbox'}-rejected-field.vera`, formScopesProgram)
      await withRejectedText(async (held, rejected) => {
        await left.press('Enter')
        await held()
        if (useSelect) {
          await shipping.click()
          await page.getByRole('option', {name: 'Air'}).focus()
          await page.keyboard.down('Space')
          try { await rejected() } finally { await page.keyboard.up('Space') }
        } else {
          await express.hover()
          await page.mouse.down()
          try {
            assert.deepEqual(inputs, [oversized])
            await rejected()
            await express.hover()
          } finally { await page.mouse.up() }
        }
      }, left)
      await saveMixed.click()
      await rendered(page, `Saved mixed: previous mixed x5 ${useSelect ? 'by air' : 'express'}`)
      assert.deepEqual(inputs.splice(0), [oversized, useSelect ? 1 : true, 3],
        'a rejection in Left must not cancel the held choice')
    }

    const checkboxRebind = formScopesProgram.replace('"Express", state.express, "setExpress"',
      '"Express", state.express, expressAction')
      .replace('let shippingLabel:', `let expressAction: string = "setExpress";
  if (state.express) { expressAction = "setExpressAfter"; }
  let shippingLabel:`)
      .replace('function setShipping(', `function setExpressAfter(state: AppState, v: boolean): AppState { return setExpress(state, v); }
function setShipping(`)
    const mixedResult = 'Saved mixed: previous mixed x5'
    for (const rebind of [false, true]) {
      await openProgram(page, `form-checkbox-${rebind ? 'rebind' : 'stable'}.vera`, rebind ? checkboxRebind : formScopesProgram)
      await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 4, async held => {
        await check.click()
        await held()
        await express.check()
        await saveMixed.hover()
        await page.mouse.down()
        try {
          await express.press('Space')
          assert.equal(await express.isChecked(), false)
        } finally { await page.mouse.up() }
        assert.deepEqual(inputs, [4], 'both edits and the released Save must wait behind Check')
      })
      await check.click()
      await rendered(page, rebind ? 'Checked: Checked: Unsaved' : `Checked: ${mixedResult}`)
      assert.deepEqual(inputs.splice(0), rebind ? [4, true, 4] : [4, true, false, 3, 4],
        'Save must use the off edit visible on release, or be dropped if the binding invalidates it')
      assert.equal(await express.isChecked(), rebind)
    }

    const checkboxWithReceipt = checkboxRebind.replace('return setExpress(state, v);',
      'state.result = "Express edit confirmed"; return setExpress(state, v);')
    for (const replacement of ['pending', 'confirmed', 'discarded']) {
      await openProgram(page, `form-checkbox-refresh-${replacement}.vera`, checkboxWithReceipt)
      await withHeldResponse(page, inputURL, req => req.postDataJSON().value === false, async (offHeld, releaseOff) => {
        await withHeldResponse(page, inputURL, req => req.postDataJSON().value === true, async (onHeld, releaseOn) => {
          await express.check()
          await onHeld()
          if (replacement !== 'discarded') await express.uncheck()
          await saveMixed.hover()
          await page.mouse.down()
          try {
            // In the discard case Save starts on the on edit, which will succeed.
            if (replacement === 'discarded') await express.press('Space')
            releaseOn()
            await page.getByRole('checkbox', {name: 'Express', checked: true}).waitFor()
            if (replacement !== 'discarded') {
              await express.press('Space') // Replace the invalidated sample on the new binding.
              await offHeld()
              if (replacement === 'confirmed') {
                releaseOff()
                await rendered(page, 'Express edit confirmed')
              }
              assert.equal(await express.isChecked(), false)
            }
            assert.deepEqual(inputs, replacement === 'discarded' ? [true] : [true, false], 'Save is still held')
          } finally { await page.mouse.up() }
        })
      })
      await check.click() // Drain any Save that was released.
      await rendered(page, replacement === 'discarded' ? 'Checked: Unsaved' : `Checked: ${mixedResult}`)
      assert.deepEqual(inputs.splice(0), replacement === 'discarded' ? [true, 4] : [true, false, 3, 4],
        `the held Save must use a ${replacement} replacement only if it was not dropped`)
      assert.equal(await express.isChecked(), replacement === 'discarded')
    }

    await openProgram(page, 'form-select-rebind.vera', formScopesProgram)
    await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 1, async held => {
      await shipping.click()
      await page.getByRole('option', {name: 'Air'}).click()
      await held()
      await saveMixed.click()
      await shipping.click()
      await page.getByRole('option', {name: 'Road'}).click()
      await saveMixed.click()
      assert.deepEqual(inputs, [1])
    })
    await button(page, 'Shipping by air').waitFor()
    await check.click()
    await page.getByText(/^Checked: /).waitFor()
    assert.deepEqual(inputs.splice(0), [1, 3, 4], 'only the Save depending on Air may survive the select rebinding')
    assert.ok(await page.getByText('Checked: Saved mixed: previous mixed x5 by air', {exact: true}).isVisible())

    const unitsSlider = 'ui.Slider("default", "Units", state.units, 1, 10, "setUnits")'
    await openProgram(page, 'form-sliders.vera', formScopesProgram.replace(unitsSlider,
      `${unitsSlider},\n      ${unitsSlider.replace('"Units"', '"Other units"')}`))
    const units = page.getByRole('slider', {name: 'Units', exact: true})
    const otherUnits = page.getByRole('slider', {name: 'Other units'})
    await withHeldResponse(page, inputURL, req => req.postDataJSON().value === 4, async held => {
      await check.click()
      await held()
      await units.press('ArrowRight')
      await units.press('ArrowRight') // Adjacent A samples coalesce to 7.
      await otherUnits.press('End') // B writes 10 to the same VM field.
      await units.press('Home') // The later A sample must still write 1 last.
      assert.deepEqual(inputs, [4])
    })
    await saveMixed.click()
    const result = page.getByText(/^Saved mixed:/)
    await result.waitFor()
    assert.equal(await result.textContent(), 'Saved mixed: previous mixed x1')
    assert.deepEqual(inputs.splice(0), [4, 7, 10, 1, 3])

    const limitField = 'ui.NumberField("default", "Limit", state.limit, 0, 10, "setLimit")'
    const countField = 'ui.NumberField("default", "Count", state.count, 0, 10, "setCount")'
    const countsInColumns = formScopesProgram.replace(limitField, `ui.Column("default", [${limitField}])`)
      .replace(`ui.Row("compact", [${countField},`, `ui.Column("default", [${countField},
        ui.TextField("default", "Count note", state.note, "edit"),`)
    const counts = {
      labels: ['Limit', 'Count', 'Save counts'], rejected: ['8', 8], edit: ['7', 7],
      accepted: '5', saved: 'Saved counts: 5 / 7', writes: [6],
    }
    for (const {name, source = formScopesProgram, labels: [outerLabel, innerLabel, saveLabel],
      rejected: [draft, rejectedValue], edit: [edited, committedValue], correction, accepted, saved, writes} of [
      {name: 'window', labels: ['Window date', 'Window time', 'Save window'],
        rejected: ['2024-03-01', 19783], edit: ['09:45', 585], correction: '2024-03-02', accepted: '2024-03-02',
        saved: 'Saved window: 2 Mar 2024 at 585', writes: [19784, 5]},
      {...counts, name: 'counts'},
      {...counts, name: 'counts-in-columns', source: countsInColumns},
    ]) {
      await openProgram(page, `form-${name}-rollback.vera`, source)
      const outer = page.getByLabel(outerLabel, {exact: true})
      const inner = page.getByLabel(innerLabel, {exact: true})
      const target = button(page, saveLabel)
      const error = page.locator('.vera-control').filter({has: outer})
        .locator('.vera-draft-issue').filter({hasText: 'Program error'})
      await withHeldResponse(page, inputURL, req => req.postDataJSON().value === rejectedValue, async held => {
        await outer.fill(draft)
        await outer.press('Enter')
        await held()
        await inner.fill(edited)
        await target.click()
        assert.deepEqual(inputs, [rejectedValue], 'the inner edit and Save must wait for the outer edit')
      }, async response => (await response.json()).rolledBack)
      await error.waitFor()
      assert.equal(await outer.inputValue(), draft)
      await target.click() // A fresh Save must also respect the rejected draft.
      await check.click() // A painted Check drains any Save that slipped through.
      const checked = page.getByText(/^Checked: /)
      await checked.waitFor()
      assert.equal(await checked.textContent(), 'Checked: Unsaved')
      assert.deepEqual(inputs.splice(0), [rejectedValue, committedValue, 4], 'only Save depends on the rejected outer edit')

      if (correction) await outer.fill(correction)
      else await outer.press('Escape')
      await target.click()
      await rendered(page, saved)
      assert.equal(await outer.inputValue(), accepted)
      assert.equal(await error.isVisible(), false)
      assert.deepEqual(inputs.splice(0), writes)
    }
  } finally { stop() }
}

module.exports = {exerciseForm, formScopesProgram}
