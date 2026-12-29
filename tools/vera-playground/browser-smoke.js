'use strict'

const assert = require('node:assert/strict')
const {once} = require('node:events')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

const rendered = (page, text) => page.getByText(text, {exact: true}).waitFor()
const button = (page, name) => page.getByRole('button', {name, exact: true})

async function openProgram(page, name, source) {
  await page.locator('#file').setInputFiles({name, mimeType: 'text/plain', buffer: Buffer.from(source)})
  await rendered(page, `Running: ${name}`)
}

const program = `import * as ui from "std/ui"
@jsonable class AppState { count: number; note: string; }
function init(): AppState { return {count: 0, note: ""}; }
function add(state: AppState, value: number): AppState { state.count = state.count + value; return state; }
function edit(state: AppState, value: string): AppState { state.note = value; return state; }
function view(state: AppState): ui.View {
  return ui.Column("default", [
    ui.Text("body", "Count: " + ui.numberToString(state.count) + "; note: [" + state.note + "]"),
    ui.Button("primary", "Add", "add", 1, true),
    ui.TextField("default", "Note", state.note, "edit")
  ]);
}`

async function exerciseSmoke(page, base) {
  await page.goto(new URL('/runner', base).href)
  await require('../vera-harness/browser-catalog-check').checkCatalog(page)
  await openProgram(page, 'smoke.vera', program)
  const field = page.getByRole('textbox', {name: 'Note', exact: true})
  await rendered(page, 'Count: 0; note: []')
  await button(page, 'Add').click()
  await rendered(page, 'Count: 1; note: []')
  await field.fill('Hello')
  await field.press('Enter')
  await rendered(page, 'Count: 1; note: [Hello]')
  await button(page, 'Reset').click()
  await rendered(page, 'Count: 0; note: []')
  assert.equal(await field.inputValue(), '')
}

async function runBrowserSmoke({prepare, exercise} = {}) {
  const {chromium} = require('playwright-core')
  const {createPlayground} = require('./server')
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'vera-browser-'))
  const selector = process.env.VERA_SELECTOR
  let app, browser, port = 0
  async function stop() {
    if (app?.server.listening) await new Promise(resolve => app.server.close(resolve))
    else app?.close()
    app = undefined
  }
  async function start(mode = '') {
    await stop()
    process.env.VERA_SELECTOR = mode
    app = createPlayground({output, credentials: () => ({}), runPath: () => assert.fail('Playback must not generate a program')})
    const listening = once(app.server, 'listening')
    app.server.listen(port, '127.0.0.1')
    await listening
    port = app.server.address().port
  }
  try {
    await prepare?.(output)
    await start()
    browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH})
    const context = await browser.newContext({viewport: {width: 1100, height: 1100}, reducedMotion: 'no-preference'})
    context.setDefaultTimeout(10000)
    const errors = [], generationRequests = []
    context.on('page', page => page.on('pageerror', error => errors.push(error.message)))
    // Fail closed even if an accidental submit would reach a configured model before runPath.
    await context.route(/\/api\/(?:run|random)(?:\?|$)/, route => {
      generationRequests.push(route.request().url())
      return route.abort()
    })
    const base = `http://127.0.0.1:${port}/`
    const page = await context.newPage()
    try { await exerciseSmoke(page, base) }
    finally { await page.close() }
    await exercise?.({context, base, start})
    assert.deepEqual(generationRequests, [])
    assert.deepEqual(errors, [])
  } finally {
    if (selector === undefined) delete process.env.VERA_SELECTOR
    else process.env.VERA_SELECTOR = selector
    try { await browser?.close() }
    finally {
      try { await stop() }
      finally { await fs.rm(output, {recursive: true, force: true}) }
    }
  }
}

if (require.main === module) {
  runBrowserSmoke()
    .then(() => console.log('Browser smoke: renderer catalogue, uploaded program, click, field edit and Reset passed'))
    .catch(error => { console.error(error); process.exitCode = 1 })
}

module.exports = {runBrowserSmoke, openProgram, rendered, button}
