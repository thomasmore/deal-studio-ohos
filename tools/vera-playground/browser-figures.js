'use strict'

const assert = require('node:assert/strict')
const {button, openProgram, rendered} = require('./browser-smoke')
const {inputURL, withHeldResponse} = require('./browser-fixture')

const figuresProgram = (pushNotifications = false) => `import * as ui from "std/ui"
@jsonable class AppState { removed: boolean; dismissed: boolean; percent: number; }
function init(): AppState { return {removed: false, dismissed: false, percent: 12.5}; }
function remove(state: AppState, v: number): AppState { state.removed = true; return state; }
function undo(state: AppState, v: number): AppState { state.removed = false; return state; }
function dismiss(state: AppState, v: number): AppState { state.dismissed = true; return state; }
function setPercent(state: AppState, v: number): AppState { state.percent = v; return state; }
function view(state: AppState): ui.View {
  let total: number = 100 + 100 * 0.19;
  let content: ui.View[] = [
    ui.Slider("default", "Percentage " + ui.numberToString(state.percent), state.percent, 0, 100, "setPercent"),
    ui.MetricGroup("default", 3, [
      ui.NumberStat("default", "Tip", total - 100, "$", "", 1, "", "", 2),
      ui.NumberStat("default", "Total", total, "$", "", 1, "", "", 2),
      ui.NumberStat("default", "Per person", total / 2, "$", "", 1, "", "", 2)
    ]),
    ui.Sparkline("accent", [50, 70, 80, 100], 100, "Shares", true, [], "", "", "", ["A", "B", "C", "Long last category"], 50),
    ui.Sparkline("accent", [10, 20], 20, "Units", false, [], "", "", "", [], 10),
    ui.Sparkline("accent", [100, 200], 200, "Hundreds", false, [], "", "", "", [], 100),
    ui.ProgressRing("default", "Goal", 12, 8, ""),
    ui.ProgressRing("default", "Zero maximum", 25, 0, ""),
    ui.ProgressRing("default", "Negative maximum", -2, -8, "")
  ];${pushNotifications ? `
  if (state.removed) { content.push(ui.Snackbar("default", "Removed", "Undo", "undo")); }
  if (!state.dismissed) { content.push(ui.Snackbar("default", "Reminder", "Dismiss", "dismiss")); }` : `
  content.push(ui.When(state.removed, ui.Snackbar("default", "Removed", "Undo", "undo")));
  content.push(ui.When(!state.dismissed, ui.Snackbar("default", "Reminder", "Dismiss", "dismiss")));`}
  let i: number = 0;
  while (i < 25) { content.push(ui.Spacer("large")); i = i + 1; }
  content.push(ui.Button("secondary", "Remove", "remove", 0, !state.removed));
  return ui.Column("default", content);
}`

async function exerciseFigures({exerciseSurfaceKeyboard, exerciseTabs}, page) {
  await page.setViewportSize({width: 390, height: 900})
  const figures = figuresProgram().replace('"Units", false, [], "", "", "", [], 10',
    '"Units", false, [15], "muted", "Observed", "Target", ["Mon", "Tue"], 10')
  await openProgram(page, 'figures.vera', figures.replace('  let i: number = 0;', `  content.push(ui.Progress("default", "Bar zero maximum", 25, 0));
  content.push(ui.Progress("default", "Bar negative maximum", 25, -8));
  let i: number = 0;`))
  const total = page.getByText('$119.00', {exact: true})
  await total.waitFor()
  const money = await total.evaluate(el => {
    const range = document.createRange()
    range.selectNodeContents(el)
    return {lines: range.getClientRects().length, width: range.getBoundingClientRect().width, cell: el.getBoundingClientRect().width}
  })
  assert.equal(money.lines, 1, '$119.00 must not wrap on a narrow phone')
  assert.ok(money.width <= money.cell + 1, '$119.00 must fit its metric cell')

  const chart = name => page.locator('figure').filter({has: page.getByRole('img', {name, exact: true})})
  const bars = chart('Shares')
  assert.deepEqual(await bars.locator('.vera-chart-value').allTextContents(), ['50', '70', '80', '100'])
  const geometry = await bars.evaluate(figure => {
    const svg = figure.querySelector('svg'), plot = svg.getBoundingClientRect()
    const {width, height} = svg.viewBox.baseVal
    const series = svg.querySelector('path:not(.vera-chart-grid)')
    const slots = [...figure.querySelectorAll('.vera-chart-axis > span')]
    return slots.map((slot, i) => {
      const x = (i + 0.5) / slots.length
      const range = document.createRange()
      range.selectNodeContents(slot)
      const label = range.getBoundingClientRect()
      let filled = 0
      for (let y = .5; y < height; y++) if (series.isPointInFill(new DOMPoint(x * width, y))) filled++
      return {offset: (label.left + label.right) / 2 - (plot.left + x * plot.width), filled}
    })
  })
  assert.equal(geometry.length, 4)
  for (const {offset} of geometry) assert.ok(Math.abs(offset) < 3, 'category must be centered at its bar group')
  const ratio = geometry[0].filled / geometry[3].filled
  assert.ok(ratio > .45 && ratio < .55, '50 must draw half as tall as 100, even when minimum is 50')
  const cdp = await page.context().newCDPSession(page)
  try {
    const {nodes} = await cdp.send('Accessibility.getFullAXTree')
    for (const [name, floor, ceiling, points] of [
      ['Units', '10', '20', 'Observed: Mon: 10, Tue: 20. Target: Mon: 15.'],
      ['Hundreds', '100', '200', 'Series 1: Point 1: 100, Point 2: 200.'],
    ]) {
      const scale = chart(name).locator('.vera-chart-ticks > span')
      assert.equal(await scale.first().textContent(), ceiling)
      assert.equal(await scale.last().textContent(), floor)
      assert.ok(await scale.first().isVisible())
      const image = nodes.find(node => node.role?.value === 'image' && node.name?.value === name)
      assert.equal(image?.description?.value, points, `${name}: the chart image must describe its points without renaming it`)
    }
  } finally { await cdp.detach() }

  for (const [name, caption, fill, max, value] of [
    ['Goal', '150%', '1', '8', '8'], ['Zero maximum', '25%', '0.25', '100', '25'],
    ['Negative maximum', '-2%', '0', '100', '0'],
  ]) {
    const ring = page.getByRole('progressbar', {name, exact: true})
    const actual = await ring.evaluate(el => [el.textContent, el.style.getPropertyValue('--fraction'),
      el.getAttribute('aria-valuemax'), el.getAttribute('aria-valuenow'), el.getAttribute('aria-valuetext')])
    assert.deepEqual(actual, [caption, fill, max, value, caption], `${name} must show actual progress and bound the fill`)
  }
  for (const name of ['Bar zero maximum', 'Bar negative maximum']) {
    const bar = page.getByRole('progressbar', {name, exact: true})
    const actual = await bar.evaluate(el => [el.max, el.value, el.position])
    assert.deepEqual(actual, [100, 25, .25], `${name} must show 25 out of 100`)
  }

  const percentage = page.getByRole('slider', {name: /^Percentage /})
  const sliderValue = page.locator('.vera-slider output')
  assert.equal(await sliderValue.textContent(), '12.5', 'the Slider caption must show the fractional model value')
  await percentage.press('ArrowRight')
  await page.getByRole('slider', {name: 'Percentage 14', exact: true}).waitFor()
  assert.equal(await sliderValue.textContent(), '14', 'keyboard input must still advance one native step')

  const notifications = page.locator('#notifications')
  const messages = notifications.getByRole('status')
  const dismiss = notifications.getByRole('button', {name: 'Dismiss', exact: true})
  const snackbar = notifications.locator('.vera-snackbar').filter({hasText: 'Removed'})
  const undo = snackbar.getByRole('button', {name: 'Undo', exact: true})
  const remove = button(page, 'Remove')
  async function showRemoved(focus) {
    await withHeldResponse(page, inputURL, req => req.postDataJSON().key !== undefined, async (held, release) => {
      await remove.click()
      await held()
      await focus()
      release()
    })
    await snackbar.getByRole('status').waitFor()
  }
  async function insertBeforeFocusedReminder() {
    await dismiss.waitFor()
    assert.deepEqual(await messages.allTextContents(), ['Reminder'])
    await showRemoved(async () => {
      await dismiss.focus()
      assert.ok(await dismiss.evaluate(el => el === document.activeElement))
    })
    assert.deepEqual(await messages.allTextContents(), ['Removed', 'Reminder'], 'a new Snackbar must follow tree order')
  }
  await insertBeforeFocusedReminder()
  assert.ok(await dismiss.evaluate(el => el === document.activeElement), 'adding a Snackbar must preserve focus on the existing action')
  // Playwright's click would scroll an offscreen Undo into view, hiding this regression.
  const box = await undo.boundingBox()
  assert.ok(box, 'Undo must be laid out')
  const point = {x: box.x + box.width / 2, y: box.y + box.height / 2}
  assert.ok(await undo.evaluate((el, {x, y}) => document.querySelector('#viewport').scrollTop > 0 &&
    el.contains(document.elementFromPoint(x, y)), point), 'Undo must be clickable without scrolling back up')
  await page.mouse.click(point.x, point.y)
  await snackbar.waitFor({state: 'hidden'})
  assert.ok(await remove.isEnabled())
  assert.deepEqual(await messages.allTextContents(), ['Reminder'])
  await dismiss.click()
  await dismiss.waitFor({state: 'hidden'})
  assert.deepEqual(await messages.allTextContents(), [])

  await openProgram(page, 'pushed-notifications.vera', figuresProgram(true))
  await insertBeforeFocusedReminder()
  assert.ok(await undo.evaluate(el => el !== document.activeElement),
    'shifting Snackbar slots with push must not transfer focus from Dismiss to Undo')

  await openProgram(page, 'focused-notifications.vera', figuresProgram().replace('  return ui.Column("default", content);',
    '  content.push(ui.Button("secondary", "Keep focus", "setPercent", 25, true));\n$&'))
  const keep = button(page, 'Keep focus')
  for (const reminder of [true, false]) {
    let scroll
    await showRemoved(async () => {
      scroll = await keep.evaluate(el => {
        const viewport = document.getElementById('viewport')
        const stack = document.getElementById('notifications')
        el.focus({preventScroll: true})
        const edge = stack.firstElementChild ? stack.getBoundingClientRect().top : viewport.getBoundingClientRect().bottom
        viewport.scrollTop += el.getBoundingClientRect().bottom - edge + 8
        return {pageTop: window.scrollY, playerTop: viewport.scrollTop, edge, bottom: el.getBoundingClientRect().bottom}
      })
      assert.ok(scroll.bottom <= scroll.edge && scroll.bottom >= scroll.edge - 10, 'start with focus just above the overlay')
    })
    await page.waitForFunction(({pageTop, playerTop}) => {
      const viewport = document.getElementById('viewport')
      const stack = document.getElementById('notifications')
      const focused = document.activeElement
      return focused.textContent === 'Keep focus' && focused.getBoundingClientRect().bottom <= stack.getBoundingClientRect().top &&
        viewport.scrollTop > playerTop && window.scrollY === pageTop
    }, scroll)
    if (reminder) {
      await undo.click()
      await snackbar.waitFor({state: 'hidden'})
      await dismiss.click()
      await dismiss.waitFor({state: 'hidden'})
    }
  }

  await exerciseActionFocus(page)
  await exerciseResponsiveControls(page)
  await exerciseBoardAndSurfaces(page)
  await exerciseCanvasEffects(page)
  await exerciseSurfaceKeyboard(page)
  await exerciseTabs(page)
}

async function exerciseActionFocus(page) {
  await openProgram(page, 'action-focus.vera', `import * as ui from "std/ui"
@jsonable class AppState { orders: string[]; swapped: boolean; armed: boolean; picked: number; }
function init(): AppState { return {orders: ["Order A", "Order B"], swapped: false, armed: false, picked: 0}; }
function arm(s: AppState, v: number): AppState { s.armed = true; return s; }
function swap(s: AppState, ms: number): AppState {
  s.orders = [s.orders[1], s.orders[0]];
  s.swapped = !s.swapped;
  s.armed = false;
  return s;
}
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
function pick(s: AppState, v: number): AppState { s.picked = v; return s; }
function view(s: AppState): ui.View {
  let orders: ui.View[] = [];
  let i: number = 0;
  while (i < s.orders.length()) {
    orders.push(ui.SectionHeader("default", s.orders[i], "", ""));
    orders.push(ui.ListItem("default", "Open order", "", "", "pick", i, true, ""));
    orders.push(ui.ActionBar("end", [ui.Button("secondary", "Remove", "remove", i, true)]));
    i = i + 1;
  }
  let phase: string = "Original";
  let value: number = 1;
  if (s.swapped) { phase = "Swapped"; value = 2; }
  return ui.Column("default", [
    ui.Button("primary", "Reorder", "arm", 0, true),
    ui.Ticker("default", "reorder", 16, s.armed, "swap"),
    ui.Text("body", phase),
    ui.ListGroup("default", "", orders),
    ui.Row("default", [
      ui.Button("secondary", "Action", "pick", value, true),
      ui.Button("secondary", "Keep focus", "pick", 7, true),
      ui.When(s.swapped, ui.Button("secondary", "Extra", "pick", 8, true))
    ]),
    ui.Text("body", "Picked " + ui.numberToString(s.picked))
  ]);
}`)
  for (const [label, phase, keepFocus] of [
    ['Remove', 'Swapped', false],
    ['Open order', 'Original', false],
    ['Action', 'Swapped', false],
    ['Keep focus', 'Original', true],
  ]) {
    const target = button(page, label).first()
    await withHeldResponse(page, inputURL, req => req.postDataJSON().key === undefined, async (held, release) => {
      await button(page, 'Reorder').click()
      await held()
      await target.focus()
      assert.ok(await target.evaluate(el => el === document.activeElement))
      release()
      await rendered(page, phase)
    })
    assert.equal(await target.evaluate(el => el === document.activeElement), keepFocus, `${label}: focus must follow the action, not the slot or key`)
  }
  await page.keyboard.press('Enter')
  await rendered(page, 'Picked 7')
}

async function exerciseResponsiveControls(page) {
  const viewport = page.viewportSize()
  await page.setViewportSize({width: 360, height: 900})
  try {
    await openProgram(page, 'responsive-controls.vera', `import * as ui from "std/ui"
@jsonable class AppState { picked: number; }
function init(): AppState { return {picked: 0}; }
function pick(state: AppState, v: number): AppState { state.picked = v; return state; }
function rows(value: number): ui.View[] {
  return [
    ui.Row("default", [
      ui.Cell("default", "10", "pick", value, true), ui.Cell("default", "", "pick", value + 2, true),
      ui.Cell("default", "20", "pick", value + 1, true)
    ]),
    ui.Row("default", [ui.Text("body", "Ordinary row")]),
    ui.Row("default", [
      ui.Text("body", "A long sentence that fills the line and leaves no room beside it for the board controls."),
      ui.Cell("default", "", "pick", value + 3, true), ui.Cell("default", "30", "pick", value + 4, true)
    ]),
    ui.MetricGroup("default", 3, [
      ui.NumberStat("default", "Tip", 19, "$", "", 1, "", "", 2),
      ui.NumberStat("default", "Total", 119, "$", "", 1, "", "", 2),
      ui.NumberStat("default", "Per person", 59.5, "$", "", 1, "", "", 2)
    ])
  ];
}
function view(state: AppState): ui.View {
  return ui.AppTheme("clean", "", [
    ui.Text("body", "Picked " + ui.numberToString(state.picked)),
    ui.Column("center", rows(10)), ui.Column("end", rows(20)),
    ui.Grid("default", 2, [
      ui.Cell("default", "", "pick", 30, true), ui.Cell("default", "Marked", "pick", 31, true),
      ui.Cell("default", "", "pick", 32, true)
    ]),
    ui.InsetBanner("warning", "Permission required", "Choose another option.", "Open notification settings", "pick", "warning"),
    ui.Card("surface", [ui.Skeleton("default", 120, 16, false)])
  ]);
}`)
    for (const [alignment, picked] of [['center', 11], ['end', 21]]) {
      const column = page.locator(`.vera-column[data-style="${alignment}"]`)
      const layout = await column.evaluate(el => {
        const [board, ordinary, mixed, metrics] = el.children
        const width = el.getBoundingClientRect().width
        const fillsColumn = child => Math.abs(child.getBoundingClientRect().width - width) < 1
        const labelsFit = row => [...row.querySelectorAll('.vera-cell-label')].filter(label => label.textContent).map(label => {
          const range = document.createRange()
          range.selectNodeContents(label)
          const {left, right, top, bottom, width, height} = range.getBoundingClientRect()
          const {parentElement: cell} = label
          const box = cell.getBoundingClientRect()
          return range.getClientRects().length === 1 && width > 0 && height > 0 &&
            left >= box.left + cell.clientLeft && right <= box.right - cell.clientLeft &&
            top >= box.top + cell.clientTop && bottom <= box.bottom - cell.clientTop
        })
        return {
          boardFillsColumn: fillsColumn(board),
          boardLabelsFit: labelsFit(board),
          ordinaryFitsContent: ordinary.getBoundingClientRect().width < width - 1,
          mixedWraps: mixed.lastElementChild.getBoundingClientRect().top >= mixed.firstElementChild.getBoundingClientRect().bottom,
          mixedLabelsFit: labelsFit(mixed),
          metricsFillColumn: fillsColumn(metrics),
        }
      })
      assert.ok(layout.boardFillsColumn, `${alignment}: the cell row must fill the column`)
      assert.deepEqual(layout.boardLabelsFit, [true, true], `${alignment}: both labels must fit without clipping`)
      assert.ok(layout.ordinaryFitsContent, `${alignment}: an ordinary row must not stretch`)
      assert.ok(layout.mixedWraps, `${alignment}: cells in a mixed row must wrap after the long text`)
      assert.deepEqual(layout.mixedLabelsFit, [true], `${alignment}: the mixed row's cell label must fit`)
      assert.ok(layout.metricsFillColumn, `${alignment}: the metrics must fill the column`)
      for (const name of ['Row 1, column 2', 'Row 3, column 2']) {
        assert.equal(await column.getByRole('button', {name, exact: true}).count(), 1)
      }
      await column.getByRole('button', {name: '20', exact: true}).click()
      await rendered(page, `Picked ${picked}`)
    }

    const grid = page.locator('.vera-grid')
    for (const name of ['Row 1, column 1', 'Marked', 'Row 2, column 1']) {
      assert.equal(await grid.getByRole('button', {name, exact: true}).count(), 1)
    }

    const banner = page.locator('.vera-banner')
    const bannerLayout = await banner.evaluate(el => {
      const message = el.querySelector('.vera-titleblock').getBoundingClientRect()
      const action = el.querySelector('button').getBoundingClientRect()
      return {below: action.top >= message.bottom, fits: action.right <= message.right + 1}
    })
    assert.ok(bannerLayout.below && bannerLayout.fits, 'the long banner action must fit below the message')

    const visibleFill = await page.locator('.vera-card[data-style="surface"] > .vera-skeleton').evaluate(el => {
      const {width, height} = el.getBoundingClientRect()
      const fill = getComputedStyle(el).backgroundColor
      return width > 0 && height > 0 && fill !== 'rgba(0, 0, 0, 0)' &&
        fill !== getComputedStyle(el.parentElement).backgroundColor
    })
    assert.ok(visibleFill, 'a Skeleton must have visible fill distinct from its light Card')
  } finally { await page.setViewportSize(viewport) }
}

async function exerciseBoardAndSurfaces(page) {
  const viewport = page.viewportSize()
  await page.setViewportSize({width: 360, height: 900})
  await openProgram(page, 'board-and-surfaces.vera', `import * as ui from "std/ui"
import * as gfx from "std/gfx"
import * as math from "std/math"
@jsonable class AppState { picked: number; corners: number; }
function init(): AppState { return {picked: 0, corners: 0}; }
function pick(state: AppState, v: number): AppState { state.picked = v; return state; }
function touch(state: AppState, p: gfx.Pointer): AppState {
  if (p.phase === "up" && p.x >= 0 && p.x < 6 && p.y >= 0 && p.y < 6) { state.corners = state.corners + 1; }
  return state;
}
function draw(state: AppState): gfx.Shape[] {
  let bad: number = math.sqrt(-1);
  let inf: number = math.pow(10, 400);
  let trigger: number = bad;
  if (state.picked === 700) { trigger = inf; }
  return [
    gfx.rect(0, 0, 6, 6, "#ff3300"),
    gfx.circle(bad, 20, 6, "ink"), gfx.roundRect(25, 1, 6, 6, bad, "ink"),
    gfx.line(72, 10, inf, 10, 4, "ink"),
    gfx.polygon([60, 25, 75, bad, 90, 25, 75, 38], "#00ff00"),
    gfx.group(15, 44, bad, 1, 1, [gfx.rect(0, 0, 6, 6, "ink")]),
    gfx.shadow(1, 1, bad, "ink", [gfx.rect(30, 44, 6, 6, "ink")]),
    gfx.repeat(2, 1, inf, 0, [gfx.rect(45, 44, 6, 6, "ink")]),
    gfx.moving("fade", bad, 25, 70, [gfx.rect(20, 65, 10, 10, "#ff0000")]),
    gfx.moving("fade", trigger, bad, 70, [gfx.rect(40, 65, 10, 10, "#ff0000")]),
    gfx.moving("fade", trigger, 65, 70, [gfx.rect(60, 65, 10, 10, "#ff0000")]),
    gfx.drift("right", "fast", [gfx.rect(0, 88, 10, 8, "#0000ff"), gfx.circle(bad, 82, 2, "ink")])
  ];
}
function view(state: AppState): ui.View {
  let calendar: ui.View[] = [
    ui.Text("body", "Mo"), ui.Text("body", "Tu"), ui.Text("body", "We"), ui.Text("body", "Th"),
    ui.Text("body", "Fr"), ui.Text("body", "Sa"), ui.Text("body", "Su"),
    ui.When(false, ui.Cell("default", "Unused", "pick", 0, true)), ui.Spacer("none")
  ];
  let board: ui.View[] = [];
  let medium: ui.View[] = [];
  let wide: ui.View[] = [];
  let i: number = 0;
  while (i < 40) {
    let label: string = ui.numberToString(i);
    if (i >= 1 && i <= 7) { calendar.push(ui.Cell("default", label, "pick", i, true)); }
    if (i >= 1 && i <= 10) { board.push(ui.Cell("default", label, "pick", i, true)); }
    if (i < 19) { medium.push(ui.Cell("default", label, "pick", i, true)); }
    wide.push(ui.Cell("default", label, "pick", i, true));
    i = i + 1;
  }
  if (state.picked === 39) { wide.push(ui.Cell("default", "N", "pick", 40, true)); }
  return ui.AppTheme("playful", "", [
    ui.Text("body", "Board and surfaces"), ui.Spacer("none"),
    ui.Text("body", "Picked " + ui.numberToString(state.picked)),
    ui.Grid("default", 7, calendar), ui.Row("default", board),
    ui.Row("default", [
      ui.Button("secondary", "First ordinary button", "pick", 1, true),
      ui.Button("secondary", "Second ordinary button", "pick", 2, true),
      ui.Button("secondary", "Third ordinary button", "pick", 3, true)
    ]),
    ui.Grid("default", 19, medium), ui.Grid("default", 40, wide),
    ui.Text("body", "Corner taps " + ui.numberToString(state.corners)),
    ui.Layers("default", 100, 100, [ui.Surface("clear", 100, 100, "draw", "", "touch")]),
    ui.Surface("clear", 100, 100, "draw", "", "touch"),
    ui.Column("default", [ui.Transform("default", [0, 0, 0, 0, 0, 700], 0, 40, [
      ui.Button("secondary", "Z", "pick", 700, true)
    ])]),
    ui.Grid("default", 1000000, [ui.Cell("default", "Small", "pick", 1, true)])
  ]);
}`)
  const grids = page.locator('.vera-grid')
  const calendar = await grids.first().evaluate(grid => {
    const rects = selector => [...grid.querySelectorAll(selector)].map(el => el.getBoundingClientRect())
    const weekdays = rects('.vera-text'), days = rects('.vera-cell')
    return {columns: days.map(day => weekdays.findIndex(header => Math.abs(header.left - day.left) < 1)),
      tops: days.map(day => day.top),
      extraSpace: grid.getBoundingClientRect().bottom - days.at(-1).bottom,
      fits: grid.scrollWidth === grid.clientWidth}
  })
  assert.deepEqual(calendar.columns, [2, 3, 4, 5, 6, 0, 1], 'both empty slots must keep their calendar positions')
  assert.ok(calendar.tops.slice(0, 5).every(top => top === calendar.tops[0]) &&
    calendar.tops[5] > calendar.tops[0] && calendar.tops[6] === calendar.tops[5], 'the sixth day starts the next week')
  assert.ok(calendar.fits && Math.abs(calendar.extraSpace) < 1, 'a fitting calendar must not reserve scrollbar space')

  const rows = page.locator('.vera-row')
  const board = await rows.first().evaluate(row => {
    const bounds = row.getBoundingClientRect()
    return [...row.querySelectorAll('button')].map(cell => {
      const {top, left, right, bottom, width} = cell.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(document.createTreeWalker(cell, NodeFilter.SHOW_TEXT).nextNode())
      const label = range.getBoundingClientRect()
      return {top, text: cell.textContent, fits: width > 0 && left >= bounds.left - 1 && right <= bounds.right + 1,
        labelFits: range.getClientRects().length === 1 && label.left >= left + cell.clientLeft &&
          label.right <= right - cell.clientLeft && label.top >= top + cell.clientTop && label.bottom <= bottom - cell.clientTop}
    })
  })
  assert.equal(board.length, 10)
  assert.ok(board.every(cell => cell.fits && Math.abs(cell.top - board[0].top) < 1), 'all ten cells must fit on one row')
  assert.equal(board.at(-1).text, '10')
  assert.ok(board.every(cell => cell.labelFits), 'all ten labels, including 10, must be visible on one line at 360px')
  const ordinaryTops = await rows.last().locator('button').evaluateAll(buttons => buttons.map(el => el.getBoundingClientRect().top))
  assert.ok(ordinaryTops[2] > ordinaryTops[0], 'ordinary buttons must still wrap on a narrow phone')
  const emptyGap = await page.getByText('Picked 0', {exact: true}).evaluate(el => {
    const heading = el.parentElement.firstElementChild
    return el.getBoundingClientRect().top - heading.getBoundingClientRect().bottom - parseFloat(getComputedStyle(el.parentElement).rowGap)
  })
  assert.ok(Math.abs(emptyGap) < 1, 'a none spacer outside Grid must not add another gap')

  for (const [index, count] of [[1, 19], [2, 40]]) {
    const grid = grids.nth(index)
    const labels = await grid.locator('button').evaluateAll(cells => cells.slice(10).map(cell => {
      const range = document.createRange()
      range.selectNodeContents(cell)
      const label = range.getBoundingClientRect(), box = cell.getBoundingClientRect()
      return range.getClientRects().length === 1 && label.left >= box.left + cell.clientLeft &&
        label.right <= box.right - cell.clientLeft && label.top >= box.top && label.bottom <= box.bottom
    }))
    assert.ok(labels.length === count - 10 && labels.every(Boolean), `${count} columns: all two-digit labels must fit`)
    await grid.scrollIntoViewIfNeeded()
    const lastCell = grid.getByRole('button', {name: String(count - 1), exact: true})
    await lastCell.focus()
    const {x, y, hit, scrolled, clearance} = await lastCell.evaluate(el => {
      const box = el.getBoundingClientRect(), grid = el.closest('.vera-grid')
      const x = box.x + box.width / 2, y = box.bottom - 2
      return {x, y, hit: [y, box.y + box.height / 2].every(at => el.contains(document.elementFromPoint(x, at))),
        scrolled: grid.scrollLeft > 0, clearance: grid.getBoundingClientRect().top + grid.clientHeight - box.bottom}
    })
    assert.ok(scrolled && hit, `${count} columns: focus must scroll the last cell into view and leave it clickable`)
    assert.ok(clearance >= 16, `${count} columns: an overlay scrollbar must have room below the cells`)
    await page.mouse.click(x, y)
    await rendered(page, `Picked ${count - 1}`)
  }
  const wide = grids.nth(2)
  const [first, last, next] = await wide.locator('button').evaluateAll(cells => [0, 39, 40].map(i => {
    const {left, top} = cells[i].getBoundingClientRect()
    return {left, top}
  }))
  assert.ok(last.top === first.top && last.left > first.left && next.top > first.top && next.left === first.left,
    'the 40th cell must be in the first row and the 41st must start the next row')
  assert.ok(await grids.last().locator('.vera-grid-tracks').evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length <= 550),
    'an oversized Grid must not create more tracks than the player can populate')

  await page.setViewportSize(viewport)
  // Read actual bitmap pixels in the fixture's square 100-by-100 surface coordinates.
  const pixels = (surface, points) => surface.evaluate((canvas, points) => {
    const ctx = canvas.getContext('2d')
    return points.map(([x, y]) => [...ctx.getImageData(Math.floor(x * canvas.width / 100),
      Math.floor(y * canvas.height / 100), 1, 1).data])
  }, points)
  const surfaces = page.getByRole('button', {name: 'Drawing surface', exact: true})
  let restingDrawing
  try {
    await page.emulateMedia({reducedMotion: 'reduce'})
    for (const [index, placement] of ['layered', 'standalone'].entries()) {
      const surface = surfaces.nth(index)
      await surface.scrollIntoViewIfNeeded()
      const box = await surface.boundingBox()
      const point = {x: box.x + 2, y: box.y + 2}
      assert.ok(await surface.evaluate((el, {x, y}) => document.elementFromPoint(x, y) === el, point),
        `the ${placement} surface must receive hits in its drawn corner`)
      await page.mouse.click(point.x, point.y)
      await rendered(page, `Corner taps ${index + 1}`)
      await page.clock.runFor(32)
      const colors = await pixels(surface, [[3, 3], [75, 30], [5, 92], [2, 20], [28, 4], [66, 10], [75, 15],
        [18, 47], [33, 47], [48, 47], [1, 82]])
      assert.deepEqual(colors.slice(0, 3), [[255, 51, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]],
        `the ${placement} surface must keep the corner, valid polygon vertices, and drift tile`)
      assert.ok(colors.slice(3).every(([, , , alpha]) => alpha === 0),
        `the ${placement} surface must not draw stray pixels from non-finite coordinates, sizes, or parameters`)
    }
    restingDrawing = await surfaces.first().evaluate(canvas => canvas.toDataURL())
  } finally { await page.emulateMedia({reducedMotion: 'no-preference'}) }
  // No input, resize, or VM frame should be needed to wake a resting Surface.
  await page.waitForFunction(resting => document.querySelector('.vera-surface canvas').toDataURL() !== resting, restingDrawing)

  const projected = button(page, 'Z')
  const projection = await projected.evaluate(el => {
    el.closest('.vera-transform').parentElement.scrollIntoView({block: 'center'})
    const {x, y, width, height} = el.getBoundingClientRect()
    const point = {x: x + width / 2, y: y + height / 2}
    return {point, scale: width / el.offsetWidth, hit: el.contains(document.elementFromPoint(point.x, point.y))}
  })
  assert.ok(projection.hit && Math.abs(projection.scale - 4.5) < .02,
    'at Z=700 a flat button must still be on screen and project at 900 / (900 - 700) scale')

  const surface = surfaces.first()
  const driftRow = () => surface.evaluate(canvas => [...canvas.getContext('2d')
    .getImageData(0, Math.floor(canvas.height * .92), canvas.width, 1).data])
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000))
  try {
    await page.mouse.click(projection.point.x, projection.point.y)
    await rendered(page, 'Picked 700')
    await page.clock.runFor(100)
    const [[, , , stable], [, , , atRest], [, , , fading]] = await pixels(surface, [[25, 70], [45, 70], [65, 70]])
    assert.ok(fading > 0 && fading < 255, 'changing the trigger from NaN to infinity must play the finite-pivot part')
    assert.equal(stable, 255, 'an unchanged NaN trigger must not restart its part')
    assert.equal(atRest, 255, 'a moving part with a non-finite pivot must draw at rest')
    const row = await driftRow()
    await page.clock.runFor(220)
    const later = await driftRow()
    assert.ok(row.includes(255) && later.includes(255), 'the moving drift tile must stay visible')
    assert.notDeepEqual(later, row, 'the drift tile must still move with the clock')
  } finally { await page.clock.resume() }
}

async function exerciseCanvasEffects(parent) {
  const source = `import * as ui from "std/ui"
import * as gfx from "std/gfx"
@jsonable class AppState { n: number; frame: number; }
function init(): AppState { return {n: 0, frame: 0}; }
function advance(state: AppState, value: number): AppState {
  state.n = state.n + value;
  state.frame = state.frame + 1;
  return state;
}
function draw(state: AppState): gfx.Shape[] {
  return [
    gfx.shadow(-20, 20, 8, "#00ff00", [gfx.rect(36, 10, 18, 18, "#ff0000")]),
    gfx.glow(10, "#00ff00", [gfx.rect(65, 20, 15, 15, "#ff0000")]),
    gfx.blur(5, [gfx.rect(40, 65, 20, 20, "#0000ff")]),
    gfx.rect(85, 75, 10, 10, "success")
  ];
}
function view(state: AppState): ui.View {
  return ui.AppTheme("clean", "", [
    ui.Surface("clear", 100, 100, "draw", "", ""),
    ui.Surface("clear", 100, 220, "draw", "", ""),
    ui.Motion("spin", state.n, [ui.Path("success", "M50 10 L65 50 L35 50 Z", 0)]),
    ui.Motion("flip", state.n, [ui.Text("body", "Frame " + ui.numberToString(state.frame))]),
    ui.Button("secondary", "Animate", "advance", 1, true),
    ui.Button("secondary", "Redraw", "advance", 0, true)
  ]);
}`
  const baseline = []
  for (const deviceScaleFactor of [1, 2]) {
    const context = await parent.context().browser().newContext({viewport: {width: 1100, height: 1100}, deviceScaleFactor,
      reducedMotion: 'no-preference'})
    context.setDefaultTimeout(10000)
    try {
      const page = await context.newPage()
      if (deviceScaleFactor === 1) await page.clock.install()
      await page.goto(new URL('/runner', parent.url()).href)
      await openProgram(page, 'canvas-effects.vera', source)
      for (const [index, unitsHigh] of [100, 220].entries()) {
        // Sample the shadow center and the soft edges of all three effects, in surface units at both densities.
        const sample = await page.waitForFunction(({index, unitsHigh}) => {
          const canvas = document.querySelectorAll('.vera-surface canvas')[index]
          if (!canvas) return false
          const ctx = canvas.getContext('2d')
          const pixel = (x, y) => ctx.getImageData(Math.floor(x * canvas.width / 100),
            Math.floor(y * canvas.height / unitsHigh), 1, 1).data
          const alpha = (x, y) => pixel(x, y)[3]
          if (alpha(45, 19) !== 255) return false // The source rectangle has not been painted yet.
          const style = getComputedStyle(canvas)
          return {width: parseFloat(style.width), height: parseFloat(style.height), bitmapHeight: canvas.height,
            alphas: [alpha(25, 39), alpha(13, 39), alpha(62, 27), alpha(36, 75)],
            success: Array.from(pixel(90, 80).subarray(0, 3))}
        }, {index, unitsHigh})
        const {width, height, bitmapHeight, alphas, success} = await sample.jsonValue()
        await sample.dispose()
        assert.equal(height * 2 > 960, index === 1, 'only the tall fixture exercises the bitmap cap at DPR 2')
        assert.equal(bitmapHeight, Math.min(960, Math.round(height * deviceScaleFactor)))
        if (deviceScaleFactor === 1) {
          assert.ok(alphas[0] > 200 && alphas.slice(1).every(alpha => alpha > 16 && alpha < 128),
            `DPR 1 must draw the displaced shadow and all soft edges: ${alphas}`)
          if (index === 0) {
            const fill = await page.locator('.vera-path path').evaluate(path => getComputedStyle(path).fill)
            assert.equal(fill, `rgb(${success.join(', ')})`, 'a success Path must use the same pigment as a success shape')
          }
          baseline.push({width, height, alphas})
        } else {
          const expected = baseline[index]
          assert.deepEqual([width, height], [expected.width, expected.height], 'DPR must not change the CSS drawing size')
          for (const [i, effect] of ['shadow offset', 'shadow blur', 'glow', 'filter blur'].entries()) {
            assert.ok(Math.abs(alphas[i] - expected.alphas[i]) <= 12,
              `DPR 2 (${unitsHigh} units): ${effect} alpha ${alphas[i]} must match DPR 1 (${expected.alphas[i]})`)
          }
        }
      }
      if (deviceScaleFactor === 1) await exerciseCanvasMotion(page)
    } finally { await context.close() }
  }
}

async function exerciseCanvasMotion(page) {
  const pose = preset => page.locator(`.vera-motion[data-style="${preset}"]`).evaluate(el => {
    const transform = getComputedStyle(el).transform
    const {b, m13} = new DOMMatrix(transform === 'none' ? undefined : transform)
    return {transform, b, m13}
  })
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000))
  await button(page, 'Animate').press('Enter')
  await rendered(page, 'Frame 1')
  await page.clock.runFor(350)
  assert.ok(Math.abs((await pose('flip')).m13) > .01, 'flip must still be rotating about Y at 350 ms')
  await button(page, 'Redraw').press('Enter')
  await rendered(page, 'Frame 2')
  await page.clock.runFor(200)
  assert.equal((await pose('flip')).transform, 'none', 'flip must finish on time after an unrelated redraw')
  assert.ok((await pose('spin')).b < -.97, 'spin should have turned about 630 degrees at 550 ms, not 360')
  await page.clock.runFor(600)
  assert.equal((await pose('spin')).transform, 'none', 'spin must finish at rest')

  await page.emulateMedia({reducedMotion: 'reduce'})
  await button(page, 'Animate').press('Enter')
  await rendered(page, 'Frame 3')
  await page.clock.runFor(100)
  assert.equal((await pose('spin')).transform, 'none', 'reduced motion must skip the spin')
}

module.exports = {exerciseFigures}
