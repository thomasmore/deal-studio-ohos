#!/usr/bin/env node
'use strict'
// Exercise GeneratePage's persistence methods without ArkUI, disk IO, or network.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {before, test} = require('node:test')
const ts = require(process.env.VERA_TYPESCRIPT_PATH || 'typescript')
const {loadVera, sourceRoot} = require('./source-loader')
const {UI} = require('./record-ui')
const {Composition, parseSketch, screenPlan} = loadVera('VeraCompose')
const {saveLayoutRecipe} = loadVera('LayoutRecipe')
const {compileVeraSource, preservesStateTypes, appUsesWidgetError, widgetRefinementError} = loadVera('VeraCompiler')
const {VersionMetrics} = loadVera('VersionMetrics')
const {ModelGateway, ModelSettings} = loadVera('harness/model/ModelGateway')
const {ModelPricing} = loadVera('harness/model/Pricing')
const {RunTelemetry} = loadVera('RunTelemetry')
const {OperationController} = loadVera('OperationCancellation')
const {encodeRuntimeValue} = loadVera('VeraInterpreter')
const {hasWidgetFunction} = loadVera('WidgetStatus')
const {veraStateStamp} = loadVera('VeraStateStamp')
const {initialLayoutSnapshot, validateLayoutCarry} = loadVera('LayoutState')
const {removeWidget, WIDGET_REMOVED_NOTE} = loadVera('WidgetRemove')
const {editLayout} = loadVera('LayoutEdit')
const {compositionFromPlan, compositionFromJson, compositionToJson, composeFrom, rebuilds} = loadVera('VeraComposition')

// Same extraction pattern as widget-refine-check: transpile the methods, not the ArkUI builders.
const pageSource = fs.readFileSync(path.join(sourceRoot, 'pages/GeneratePage.ets'), 'utf8')
const projectSource = fs.readFileSync(path.join(sourceRoot, 'pages/ProjectPage.ets'), 'utf8')
const previewSource = fs.readFileSync(path.join(sourceRoot, 'components/VeraPreview.ets'), 'utf8')
function extract(source, pattern) {
  const match = source.match(pattern)
  assert.ok(match, `Missing host extraction: ${pattern}`)
  return match[0]
}
const methods = ['aboutToAppear', 'protectsLayoutState', 'loadVersionState', 'loadWidgetState', 'widgetSaveState',
  'checkWidgetSave', 'layoutPreviewKeys', 'updateLiveState', 'previewSnapshot', 'doRefine',
  'modelRequestHistory', 'prepareRequest', 'tryStructuralEdit', 'acceptRequest', 'refineWithModel',
  'refineByEdits', 'appElapsed', 'carryLayoutInto', 'hasResult', 'isSaved', 'keepWidget', 'commitSave', 'versionCount',
  'originLabel', 'copyMetrics', 'currentBase', 'restoreBase', 'editRequest', 'cancelRequestEdit', 'send']
const {outputText, diagnostics} = ts.transpileModule([
  extract(previewSource, /^export class VeraPreviewController\b[\s\S]*?^\}/m).replace(/^export /, ''),
  extract(pageSource, /^class RequestBase\b[\s\S]*?^\}/m),
  'class GeneratePage {',
  ...methods.map(name => extract(pageSource, new RegExp(`^  (?:private )?(?:async )?${name}\\([^\\{]*\\{[\\s\\S]*?^  \\}`, 'm'))),
  '}', 'class ProjectPage {',
  extract(projectSource, /^  private async doRemoveWidget\([^\{]*\{[\s\S]*?^  \}/m),
  '}'
].join('\n'), {compilerOptions: {target: ts.ScriptTarget.ES2020}, reportDiagnostics: true})
assert.equal(diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error).length, 0,
  diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n'))

const addEditing = 'Let me edit existing workouts'
const choice = value => ({choice: value, confidence: 1, probabilities: {[value]: 1}})
const turn = () => new Promise(resolve => setImmediate(resolve))
function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return {promise, resolve}
}
const snapshot = ui => JSON.stringify(encodeRuntimeValue(ui.state))
const control = (ui, action) => ui.nodes.find(n => n.enabled && n.action === action)
function addRow(ui, activity, minutes) {
  ui.send(control(ui, 'set_draft_activity'), activity)
  ui.send(control(ui, 'set_draft_minutes'), minutes)
  ui.tap(control(ui, 'addEntry'))
}
function restoredUI(source, state) {
  const ui = new UI(source)
  ui.start(state)
  return ui
}
const activities = ui => ui.state.fields.get('entries').elements.map(row => row.fields.get('activity').value)
let initial, initialState, compatible, losing
before(() => {
  // Start at the saved-record boundary, not the agent route that creates new apps.
  const prompt = 'Log workouts by activity and minutes.'
  const sketch = parseSketch(JSON.stringify({title: 'Training', list: {label: 'Workouts', fields: [
    {id: 'activity', label: 'Activity', kind: 'text'}, {id: 'minutes', label: 'Minutes', kind: 'number'}
  ]}}))
  assert.ok(sketch?.list)
  const resolved = new Composition(sketch)
  const record = compositionFromPlan(screenPlan(resolved), prompt, [], [])
  record.layoutRecipe = saveLayoutRecipe(resolved)
  assert.ok(record.layoutRecipe, 'fixture requires a serializable recipe')
  const source = composeFrom(record)
  initial = {id: 'v1', source, vbc2: compileVeraSource(source).vbc2, composition: compositionToJson(record),
    origin: record.kinds().join(','), note: prompt, prompt, lastPrompt: prompt}
  const ui = new UI(initial.source)
  addRow(ui, 'Cycling', '25')
  initialState = snapshot(ui)
  const titled = source.replaceAll('Training', 'Workout journal')
  compatible = {source: titled, vbc2: compileVeraSource(titled).vbc2, edits: 1}
  const renamed = titled.replace(/\bentries\b/g, 'replacementEntries')
  losing = {source: renamed, vbc2: compileVeraSource(renamed).vbc2, edits: 1}
  assert.notEqual(compatible.vbc2, initial.vbc2)
  assert.equal(validateLayoutCarry(losing.vbc2, initialState), null, 'the fallback fixture would drop the existing records')
})

function memoryStore() {
  const versions = [initial], reads = [], saves = []
  const key = (project, id, stamp) => JSON.stringify([project, id, stamp])
  const states = new Map([[key('project', initial.id, veraStateStamp(initial.vbc2)), initialState]])
  return {
    reads, saves, init() {}, listVersions: () => versions,
    getVersion: (_project, id) => versions.find(v => v.id === id) || null,
    getLatestVersion: () => versions[0] || null,
    getProject: () => ({name: 'Training'}),
    async loadState(...args) { reads.push(args); return states.get(key(...args)) || '' },
    async createVersion(...args) {
      saves.push(args)
      const [project, source, vbc2, note, prompt, origin, composition, lastPrompt, , , state, stamp, preserveLayoutState] = args
      const saved = {id: 'v' + (versions.length + 1), source, vbc2, note, prompt, origin, composition, lastPrompt, preserveLayoutState}
      states.set(key(project, saved.id, stamp), state)
      versions.unshift(saved)
      return saved
    }
  }
}

function fixture(store = memoryStore(), id = initial.id) {
  const selections = [], modelCalls = []
  let selection = 'edit', candidate, structural, fallback
  const dependencies = {
    store, VersionMetrics, ModelGateway, ModelSettings, ModelPricing,
    compositionFromJson, compositionToJson, rebuilds, editLayout, initialLayoutSnapshot, validateLayoutCarry,
    preservesStateTypes, veraStateStamp,
    hasWidgetFunction, appUsesWidgetError, widgetRefinementError, removeWidget, WIDGET_REMOVED_NOTE,
    WIDGET_ASK: 'The home-screen widget should show: ',
    validateWidgetOffMain: async () => { throw new Error('unexpected widget validation') },
    TAB_WIDGET: 'widget',
    settings: {init() {}, hasExaKey: () => false, getBaseUrl: () => 'https://fixture.invalid',
      cloudDialect: () => 'deepseek', getReasoningEffort: () => 'high', getApiKey: () => 'fixture', getModel: () => 'host', getCloudModel: () => 'host',
      useLocalModel: () => false, useLocalSelector: () => false, useJevProxy: () => false,
      hasSelectorKey: () => true, getSelectorKey: () => 'fixture', providerLabel: () => 'host'},
    async askSelector(body) {
      selections.push(JSON.parse(body))
      return JSON.stringify({answers: {'layout.change': choice(selection), 'layout.whole': choice(selection)}})
    },
    surfaceRouteEnabled: () => false, drawsSurface: () => false, refineEditEnabled: () => true, templateSelectEnabled: () => true,
    appAgentHost: () => ({}), writtenSectionAt: () => -1, // The fixture has no custom written section.
    async editProgram(base, ask, history) {
      modelCalls.push({base, ask, history})
      assert.ok(candidate, 'unexpected model fallback')
      return candidate
    },
    recordBenchArm: () => '', initTrace() {}, trace() {}, refreshProjectListForms() {},
    KeyboardAvoidMode: {RESIZE: 'resize'}, window: {getLastWindow: async () => ({on() {}})}
  }
  const {GeneratePage, VeraPreviewController, ProjectPage} = new Function(...Object.keys(dependencies),
    outputText + '\nreturn {GeneratePage, VeraPreviewController, ProjectPage}')(...Object.values(dependencies))
  const controller = new VeraPreviewController()
  const page = Object.assign(new GeneratePage(), {
    params: {projectId: 'project', baseVersionId: id}, projectId: '', baseError: '', makeWidget: false,
    refreshWidgetCards() {}, widgetBase: '', widgetPassed: '', requestLabel: '',
    compiledSource: '', compiledVbc2: '', savedVbc2: '', compositionJson: '', templateKinds: [],
    carriedState: '', liveState: '', widgetSeed: '', layoutStateActive: false, layoutPreviewId: 0,
    savedLayoutSnapshot: '', layoutStateDirty: false,
    previewController: controller, requestHistory: '', acceptedBase: null, acceptedMetrics: null,
    stages: [], questionWaitMs: 0, removalWaitMs: 0, metricHistory: [], telemetry: new RunTelemetry(), runId: 0, snapshotRequestId: 0, status: '',
    disposed: false, generating: false, saving: false, snapshotting: false, widgetStateLoading: false,
    rewriting: false, widgetChecking: false, refinePrompt: '', rewriteNext: false,
    hostContext: () => ({filesDir: '/fixture'}), loadResources: async () => {},
    getUIContext: () => ({setKeyboardAvoidMode() {}, getPromptAction: () => ({showToast() {}})}),
    beginOperation: () => new OperationController(), metricWork: (_run, work) => work(),
    failRefinement(_run, error) { throw error }, finishMetrics() {}, resetRunMetrics() {}, markMetricsPartial() {},
    screensKept: async () => '', startRun() {}, scrollDown() {},
    // These two production callers dispatch without awaiting. Keep their promises so assertions cannot race them.
    tryStructuralEdit(...args) { return structural = callPageMethod('tryStructuralEdit', args) },
    refineByEdits(...args) { return fallback = callPageMethod('refineByEdits', args) }
  })
  const callPageMethod = (name, args) => GeneratePage.prototype[name].apply(page, args)
  return {
    page, store, selections, modelCalls, newController: () => new VeraPreviewController(),
    projectPage() {
      const messages = []
      return Object.assign(new ProjectPage(), {projectId: 'project', pageVisible: true, messages,
        showProjectMessage: message => messages.push(message), reload() {}})
    },
    setSelection(value) { selection = value },
    setFallback(value) { selection = 'decline'; candidate = value },
    async open() { page.aboutToAppear(); await turn() },
    async edit(ask = addEditing, send = false) {
      structural = fallback = undefined
      if (send) { page.draft = ask; await page.send() }
      else { page.refinePrompt = ask; await page.doRefine() }
      await structural
      await fallback
    }
  }
}

function accepted(page) {
  const {compiledSource, compiledVbc2, compositionJson, requestHistory, acceptedRequest,
    acceptedComposition, acceptedBase, previewController, layoutPreviewId} = page
  return {compiledSource, compiledVbc2, compositionJson, requestHistory, acceptedRequest,
    acceptedComposition, acceptedBase, previewController, layoutPreviewId}
}

async function acceptStructural(f) {
  const {page} = f
  await f.open()
  const old = page.previewController, key = page.layoutPreviewId
  old.attach(async () => initialState)
  await f.edit()
  assert.notEqual(page.compiledVbc2, initial.vbc2)
  assert.notEqual(page.previewController, old)
  assert.deepEqual(page.layoutPreviewKeys(), [key + 1])
  return page
}

test('loads a stamped saved record before allowing the preview to mount', async () => {
  const f = fixture(), {page, store} = f
  const loaded = deferred(), read = store.loadState
  store.loadState = async (...args) => { const saved = await read(...args); await loaded.promise; return saved }
  const opening = f.open()
  assert.equal(page.layoutStateActive, true)
  assert.equal(page.widgetStateLoading, true)
  assert.deepEqual(page.layoutPreviewKeys(), [])
  assert.deepEqual(store.reads, [['project', initial.id, veraStateStamp(initial.vbc2), 0, true]])
  loaded.resolve()
  await opening
  assert.equal(page.widgetStateLoading, false)
  assert.equal(page.baseError, '')
  assert.deepEqual(page.layoutPreviewKeys(), [page.layoutPreviewId])
  assert.equal(page.carriedState, initialState)
  assert.equal(page.liveState, initialState)
  assert.equal(page.widgetSeed, '')
  assert.deepEqual(activities(restoredUI(page.compiledSource, page.carriedState)), ['Cycling'])
})

test('a seeded list stays empty after its last row is deleted, saved and reopened', async () => {
  const sketch = parseSketch(JSON.stringify({title: 'Readings', list: {label: 'Readings', fields: [
    {id: 'temperature', label: 'Temperature', kind: 'number', unit: '°C'}
  ]}}))
  sketch.list.fields[0].seed = 37.5
  const comp = new Composition(sketch)
  const record = compositionFromPlan(screenPlan(comp), 'Log readings', [], [])
  const source = composeFrom(record)
  const code = compileVeraSource(source).vbc2
  const store = memoryStore()
  const version = await store.createVersion('project', source, code, '', 'Log readings', '', compositionToJson(record), '',
    initial.id, null, '', '', true)
  const f = fixture(store, version.id), {page} = f
  await f.open()
  const ui = new UI(source)
  assert.equal(ui.state.fields.get('entries').elements.length, 1)
  ui.tap(control(ui, 'removeEntry'))
  assert.equal(ui.state.fields.get('entries').elements.length, 0)
  const empty = snapshot(ui)
  page.previewController.attach(async () => empty)
  // Refine changes the compiled version before Save is offered.
  const renamed = source.replaceAll('Readings', 'Temperature log')
  page.compiledSource = renamed
  page.compiledVbc2 = compileVeraSource(renamed).vbc2
  assert.equal(await page.commitSave(), true, page.status)
  const reopened = fixture(store, page.baseVersionId)
  await reopened.open()
  assert.equal(reopened.page.baseError, '')
  assert.equal(JSON.parse(reopened.page.carriedState)[2].find(([name]) => name === 'entries')[1][1].length, 0)
})

test('rejects invalid saved state instead of mounting with defaults', async () => {
  const f = fixture()
  f.store.loadState = async () => 'not a state snapshot'
  await f.open()
  assert.match(f.page.baseError, /saved data does not fit/)
  assert.deepEqual(f.page.layoutPreviewKeys(), [])
  assert.equal(f.page.carriedState, '')
  assert.equal(f.page.liveState, '')
})

test('creating a widget cannot turn incompatible protected state into an empty seed', async () => {
  const f = fixture(), {page, store} = f
  // No recipe remains after an ordinary source edit; the explicit flag still protects its data.
  const protectedBase = {...initial, composition: '', preserveLayoutState: true}
  const getVersion = store.getVersion
  store.getVersion = (project, id) => id === initial.id ? protectedBase : getVersion(project, id)
  const read = store.loadState
  page.params.makeWidget = '1'
  store.loadState = async (...args) => {
    await read(...args)
    if (args[4]) throw new Error('PROJECT_STATE_INCOMPATIBLE')
    return ''
  }
  await f.open()
  assert.match(page.baseError, /PROJECT_STATE_INCOMPATIBLE/)
  assert.deepEqual(store.reads.at(-1), ['project', initial.id, veraStateStamp(initial.vbc2), 0, true])

  // Also check a snapshot that becomes incompatible after widget generation, just before Save.
  store.loadState = read
  const ready = fixture(store)
  ready.page.params.makeWidget = '1'
  await ready.open()
  assert.equal(ready.page.baseError, '')
  assert.equal(ready.page.carriedState, initialState)
  const source = initial.source + '\nfunction widget(state: AppState): ui.View { return ui.Text("body", "Workouts"); }'
  const vbc2 = compileVeraSource(source).vbc2
  const widgetPassed = vbc2 + '\0' + initialState
  Object.assign(ready.page, {compiledSource: source, compiledVbc2: vbc2, widgetPassed: vbc2 + '\0'})
  store.loadState = async (...args) => {
    if (args[4]) throw new Error('PROJECT_STATE_INCOMPATIBLE')
    return ''
  }
  assert.equal(await ready.page.checkWidgetSave(), false)
  assert.match(ready.page.status, /PROJECT_STATE_INCOMPATIBLE/)
  assert.equal(await ready.page.commitSave(), false)
  assert.equal(store.saves.length, 0)
  assert.equal(store.getLatestVersion().id, initial.id)
  store.loadState = read
  ready.page.widgetPassed = widgetPassed
  assert.equal(await ready.page.commitSave(), true, ready.page.status)
  assert.equal(store.saves[0][10], initialState)
  assert.equal(store.saves[0][12], true)
})

test('removing a widget keeps the record protection flag and refuses incompatible saved state', async () => {
  const store = memoryStore()
  const source = initial.source + '\nfunction widget(state: AppState): ui.View { return ui.Text("body", "Workouts"); }'
  const code = compileVeraSource(source).vbc2
  const widget = await store.createVersion('project', source, code, '', initial.prompt, '', '', '', initial.id, null,
    initialState, veraStateStamp(code), true)
  const f = fixture(store, widget.id), project = f.projectPage()
  const read = store.loadState
  store.loadState = async (...args) => {
    await read(...args)
    if (args[4]) throw new Error('PROJECT_STATE_INCOMPATIBLE')
    return ''
  }
  await project.doRemoveWidget()
  assert.match(project.messages.at(-1), /PROJECT_STATE_INCOMPATIBLE/)
  assert.equal(store.getLatestVersion().id, widget.id)

  store.loadState = read
  await project.doRemoveWidget()
  assert.deepEqual(store.reads.at(-1), ['project', widget.id, veraStateStamp(code), 0, true])
  const removed = store.getLatestVersion()
  assert.equal(hasWidgetFunction(removed.source), false)
  assert.equal(removed.preserveLayoutState, true)
  const reopened = fixture(store, removed.id)
  await reopened.open()
  assert.deepEqual(activities(restoredUI(reopened.page.compiledSource, reopened.page.carriedState)), ['Cycling'])
})

test('accepts a structural edit, remounts with migrated rows, and ignores the old preview callback', async () => {
  const f = fixture(), {page} = f
  const oldSnapshot = page.previewSnapshot(page.previewController)
  await acceptStructural(f)
  assert.equal(f.selections.length, 1)
  assert.ok(f.selections[0].questions['layout.whole'].criteria.edit)
  assert.equal(f.modelCalls.length, 0)
  assert.equal(page.layoutStateActive, true)
  assert.equal(page.metricRoute, 'Structural edit')
  assert.equal(page.metricPreserved, true)
  assert.deepEqual(page.stages.map(s => s.name), ['Rebuild layout','Compile and validate','Check and migrate state'])
  assert.equal(page.acceptedRequest, addEditing)
  assert.equal(page.requestHistory, initial.prompt + '\n\nRefinement:\n' + addEditing)
  assert.equal(page.acceptedComposition, page.compositionJson)
  assert.ok(rebuilds(compositionFromJson(page.compositionJson), page.compiledSource))
  assert.equal(page.acceptedBase.layoutSnapshot, initialState)
  const migrated = page.carriedState
  const ui = restoredUI(page.compiledSource, migrated)
  assert.deepEqual(activities(ui), ['Cycling'])
  assert.ok(control(ui, 'editRecord'), 'the selected layout actually enables editing')
  oldSnapshot(initialState)
  assert.equal(page.liveState, migrated)
  addRow(ui, 'Swimming', '30')
  page.previewSnapshot(page.previewController)(snapshot(ui))
  assert.equal(page.liveState, snapshot(ui))
})

test('a saved layout stays dirty when reverting its bytecode with new records', async () => {
  const f = fixture(), {page, store} = f
  const editable = await acceptStructural(f)
  editable.previewController.attach(async () => editable.carriedState)
  assert.equal(await page.commitSave(), true)
  const original = page.savedVbc2
  assert.equal(page.isSaved(), true)
  f.setSelection('details')
  page.previewController.attach(async () => page.carriedState)
  await f.edit('Show row details')
  assert.notEqual(page.compiledVbc2, original)
  const ui = restoredUI(page.compiledSource, page.carriedState)
  addRow(ui, 'Swimming', '30')
  page.previewController.attach(async () => snapshot(ui))
  f.setSelection('remove_details')
  await f.edit('Hide row details')
  assert.equal(page.compiledVbc2, original)
  assert.equal(page.isSaved(), false, 'matching bytecode does not mean the records are saved')
  page.previewController.attach(async () => page.carriedState)
  assert.equal(await page.commitSave(), true)
  assert.equal(page.isSaved(), true)
  const reopened = fixture(store, page.baseVersionId)
  await reopened.open()
  assert.deepEqual(activities(restoredUI(reopened.page.compiledSource, reopened.page.carriedState)), ['Cycling', 'Swimming'])
})

test('a state change alone makes Save available on a reopened layout', async () => {
  const f = fixture(), {page} = f
  await f.open()
  const ui = restoredUI(page.compiledSource, page.carriedState)
  assert.equal(page.isSaved(), true)
  addRow(ui, 'Swimming', '30')
  page.previewSnapshot(page.previewController)(snapshot(ui))
  assert.equal(page.isSaved(), false)
  page.previewController.attach(async () => snapshot(ui))
  assert.equal(await page.commitSave(), true)
  assert.equal(page.isSaved(), true)
})

test('an absent state file compares preview snapshots to init even if the first one contains an edit', async () => {
  for (const publishInit of [true, false]) {
    const f = fixture(), {page, store} = f
    store.loadState = async () => ''
    await f.open()
    assert.equal(page.isSaved(), true)
    const ui = new UI(page.compiledSource)
    const notify = page.previewSnapshot(page.previewController)
    if (publishInit) {
      notify(snapshot(ui))
      assert.equal(page.isSaved(), true)
    }
    addRow(ui, 'Swimming', '30')
    notify(snapshot(ui))
    assert.equal(page.isSaved(), false)
  }
})

test('save requires a valid flush and reloads the newer rows, not a stale notification', async () => {
  const f = fixture(), page = await acceptStructural(f)
  const {store} = f
  const oldState = page.liveState
  for (const [invalid, error] of [['', /Could not capture/], ['not a snapshot', /does not fit/]]) {
    page.previewController.attach(async () => invalid)
    assert.equal(await page.commitSave(), false)
    assert.match(page.status, error)
    assert.equal(store.saves.length, 0)
    assert.equal(page.baseVersionId, initial.id)
    assert.equal(page.liveState, oldState)
    assert.equal(page.saving, false)
  }
  const ui = restoredUI(page.compiledSource, oldState)
  addRow(ui, 'Running', '45')
  const fresh = snapshot(ui), flush = deferred()
  let captures = 0
  page.previewController.attach(() => { captures++; return flush.promise })
  const saving = page.commitSave()
  assert.equal(captures, 1)
  assert.equal(store.saves.length, 0, 'version creation must wait for the flush')
  assert.equal(page.liveState, oldState)
  flush.resolve(fresh)
  assert.equal(await saving, true)
  assert.equal(store.saves.length, 1)
  const [project, source, program, , history, , composition, request, parent, , state, stamp] = store.saves[0]
  assert.deepEqual([project, source, program, history, composition, request, parent, stamp],
    ['project', page.compiledSource, page.compiledVbc2, page.requestHistory, page.compositionJson,
      addEditing, initial.id, veraStateStamp(page.compiledVbc2)])
  assert.equal(state, validateLayoutCarry(program, fresh))
  assert.notEqual(state, oldState)
  assert.equal(page.carriedState, state)
  assert.equal(page.liveState, state)
  assert.equal(page.baseVersionId, 'v2')
  assert.equal(page.isSaved(), true)
  const reopened = fixture(store, page.baseVersionId)
  await reopened.open()
  assert.deepEqual(store.reads.at(-1), ['project', 'v2', stamp, 0, true])
  assert.equal(reopened.page.compositionJson, composition)
  assert.equal(reopened.page.liveState, state)
  const reopenedUI = restoredUI(reopened.page.compiledSource, reopened.page.carriedState)
  const rows = reopenedUI.state.fields.get('entries').elements
  assert.equal(rows.length, 2)
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.fields.get('activity').value, row.fields.get('minutes').value])),
    {Cycling: 25, Running: 45})
})

test('an empty capture cannot submit an edit from stale layout state', async () => {
  const f = fixture(), {page} = f
  await f.open()
  page.previewController.attach(async () => '')
  const before = accepted(page)
  await f.edit()
  assert.match(page.status, /No current snapshot/)
  assert.deepEqual(accepted(page), before)
  assert.equal(f.selections.length + f.modelCalls.length, 0)
})

test('a stale saved-state reply cannot seed a replacement controller', async () => {
  const f = fixture(), load = deferred()
  f.store.loadState = () => load.promise
  const opening = f.open()
  f.page.previewController = f.newController()
  load.resolve(initialState)
  await opening
  assert.equal(f.page.carriedState, '')
  assert.equal(f.page.liveState, '')
  assert.equal(f.page.baseError, '')
})

test('a stale save flush cannot write a version or update the replacement controller seed', async () => {
  const f = fixture(), page = await acceptStructural(f)
  const oldState = page.carriedState, flush = deferred()
  page.previewController.attach(() => flush.promise)
  const saving = page.commitSave()
  assert.equal(page.saving, true)
  const replacement = f.newController()
  page.previewController = replacement
  const ui = restoredUI(page.compiledSource, oldState)
  addRow(ui, 'Running', '45')
  flush.resolve(snapshot(ui))
  assert.equal(await saving, false)
  assert.equal(f.store.saves.length, 0)
  assert.equal(page.baseVersionId, initial.id)
  assert.equal(page.previewController, replacement)
  assert.equal(page.carriedState, oldState)
  assert.equal(page.liveState, oldState)
  assert.equal(page.saving, false)
})

test('a selector decline followed by a lossy model fallback leaves the accepted app and history unchanged', async () => {
  const f = fixture(), {page} = f
  await f.open()
  const before = accepted(page)
  page.previewController.attach(async () => initialState)
  f.setFallback(losing)
  await f.edit('Rename my workout log')
  assert.equal(f.selections.length, 1)
  assert.deepEqual(f.modelCalls, [{base: initial.source, ask: 'Rename my workout log', history: initial.prompt}])
  assert.match(page.status, /Could not preserve your data.*original app is unchanged/)
  assert.equal(page.metricRoute, '')
  assert.equal(page.metricPreserved, false)
  assert.equal(page.generating, false)
  assert.deepEqual(accepted(page), before)
  assert.equal(page.carriedState, initialState)
  assert.equal(page.liveState, initialState)
})

test('a model edit cannot reinterpret hidden fields in old arrays', () => {
  const base = 'class AppState { rows: Detail[]; } class Detail { amount: number; }'
  assert.equal(preservesStateTypes(base, base.replace('amount: number', 'amount: string')), false)
  assert.equal(preservesStateTypes(base, base.replace('Detail[]', 'number[]')), false)
  assert.equal(preservesStateTypes(base, base.replace('rows:', 'title: string; rows:')), true)
})

test('save and reopen keep rows after a source edit invalidates the recipe', async () => {
  const f = fixture(), {page} = f
  await f.open()
  page.previewController.attach(async () => initialState)
  f.setFallback(compatible)
  await f.edit('Rename my workout log')
  assert.equal(page.metricRoute, 'Source edit')
  assert.match(page.metricReason, /selector could not confirm/)
  assert.equal(page.metricPreserved, true)
  page.previewController.attach(async () => page.carriedState)
  assert.equal(await page.commitSave(), true)
  const reopened = fixture(f.store, page.baseVersionId)
  await reopened.open()
  assert.equal(reopened.page.compositionJson, '')
  assert.equal(reopened.page.layoutStateActive, true)
  assert.deepEqual(activities(restoredUI(reopened.page.compiledSource, reopened.page.carriedState)), ['Cycling'])
})

test('replacing a request never discards rows entered after it was accepted', async () => {
  const f = fixture(), {page} = f
  await f.open()
  page.previewController.attach(async () => initialState)
  f.setFallback(compatible)
  await f.edit('Rename my workout log')
  const before = accepted(page), ui = restoredUI(page.compiledSource, page.carriedState)
  addRow(ui, 'Newer row', '45')
  page.previewController.attach(async () => snapshot(ui))
  page.previewSnapshot(page.previewController)(snapshot(ui))
  page.editRequest()
  await f.edit('Replace that request', true)
  assert.match(page.status, /Send a new change/)
  assert.equal(f.modelCalls.length, 1)
  assert.deepEqual(accepted(page), before)
  assert.equal(page.liveState, snapshot(ui))
  assert.equal(await page.commitSave(), true)
  const reopened = fixture(f.store, page.baseVersionId)
  await reopened.open()
  assert.deepEqual(activities(restoredUI(reopened.page.compiledSource, reopened.page.carriedState)).sort(), ['Cycling','Newer row'])
})

test('failed replacement leaves the accepted source, preview controller and state untouched', async () => {
  const f = fixture(), {page} = f
  await f.open()
  page.previewController.attach(async () => initialState)
  f.setFallback(compatible)
  await f.edit('Rename my workout log')
  const before = accepted(page), snapshot = page.carriedState
  page.previewController.attach(async () => snapshot)
  page.editRequest()
  f.setFallback(losing)
  await f.edit('Replace that request', true)
  assert.deepEqual(f.modelCalls.at(-1), {base: initial.source, ask: 'Replace that request', history: initial.prompt})
  assert.match(page.status, /Could not preserve your data/)
  assert.deepEqual(accepted(page), before)
  assert.equal(page.liveState, snapshot)
})

test('closing Edit request cancels a replacement while its state is being captured', async () => {
  const f = fixture(), page = await acceptStructural(f)
  const before = accepted(page), flush = deferred()
  page.previewController.attach(() => flush.promise)
  page.editRequest()
  page.draft = 'Use a different title'
  const sending = page.send()
  assert.equal(page.snapshotting, true)
  page.cancelRequestEdit()
  flush.resolve(page.carriedState)
  await sending
  assert.equal(page.rewriting, false)
  assert.equal(page.snapshotting, false)
  assert.equal(page.draft, '')
  assert.equal(f.selections.length, 1, 'only the first edit reached the selector')
  assert.equal(f.modelCalls.length, 0)
  assert.deepEqual(accepted(page), before)
})

test('a source fallback replacing a structural edit uses the earlier schema and history', async () => {
  const f = fixture(), page = await acceptStructural(f)
  assert.equal(preservesStateTypes(page.compiledSource, initial.source), false, 'the structural edit added state')
  const acceptedController = page.previewController
  acceptedController.attach(async () => page.carriedState)
  const source = initial.source.replaceAll('Training','Revised title')
  f.setFallback({source, vbc2:compileVeraSource(source).vbc2, edits:1})
  page.editRequest()
  await f.edit('Title two', true)
  assert.equal(page.compiledSource, source)
  assert.notEqual(page.previewController, acceptedController)
  assert.equal(page.requestHistory, initial.prompt + '\n\nRefinement:\nTitle two')
  assert.deepEqual(activities(restoredUI(page.compiledSource,page.carriedState)), ['Cycling'])
})

test('old versions with retired metadata load and save their actual rows via source refinement', async () => {
  const store = memoryStore()
  const original = {...initial, composition: JSON.stringify({v:1, blocks:[{kind:'record_log'}]})}
  const get = store.getVersion
  store.getVersion = (project, id) => id === initial.id ? original : get(project, id)
  const f = fixture(store), {page} = f
  await f.open()
  assert.equal(page.carriedState, initialState)
  page.previewController.attach(async () => initialState)
  f.setFallback(compatible)
  await f.edit('Rename my workout log')
  assert.equal(f.selections.length, 0)
  assert.equal(page.compiledSource, compatible.source)
  page.previewController.attach(async () => page.carriedState)
  assert.equal(await page.commitSave(), true)
  const reopened = fixture(store, page.baseVersionId)
  await reopened.open()
  assert.deepEqual(activities(restoredUI(reopened.page.compiledSource, reopened.page.carriedState)), ['Cycling'])
})
