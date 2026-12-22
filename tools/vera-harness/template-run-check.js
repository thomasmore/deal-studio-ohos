// Runs every functional adapter through the real VM, including mixed screens, handlers and legacy widget tabs.
'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const {fragments} = loadVera('VeraTemplates')
const {blockDefaults} = loadVera('VeraTemplateContent')
const {composeProgram} = loadVera('VeraSectionCompose')
const {compileVeraSource} = loadVera('VeraCompiler')
const {VirtualMachine, deserializeVbc2, decodeRuntimeValue} = loadVera('VeraInterpreter')
// Handler arguments are VM values, in the same tagged form run.js takes for a state.
const str = v => decodeRuntimeValue(['s', v])
const int = v => decodeRuntimeValue(['n', v])
const {UiHostEnvironment, decodeVeraUi} = loadVera('VeraUi')

const globals = new Map([['__THEME__', 'clean'], ['__HEADER_STYLE__', 'default'], ['__BANNER_SECTION__', 'hide'], ['__TITLE__', 'Check']])
const values = blockDefaults
const adapters = fragments()
assert.deepEqual(adapters.map(f => f.kind).sort(), [
  'bar_chart', 'calendar_event', 'checklist', 'data_table', 'due_items', 'idea_deck', 'interval_timer',
  'itinerary', 'key_facts', 'live_figure', 'note', 'progress_goal', 'rating', 'reminders', 'search_list',
  'spotlight', 'timeline', 'timer', 'trend_chart',
])
function build(kinds) {
  const src = composeProgram(kinds, globals, kinds.map(values))
  const result = compileVeraSource(src)
  const vm = new VirtualMachine(deserializeVbc2(result.vbc2 !== undefined ? result.vbc2 : result), new UiHostEnvironment())
  return vm
}
const view = (vm, state) => decodeVeraUi(vm.execute('view', [state]))[0]
const texts = node => [node.text, node.label, node.value].filter(Boolean).concat((node.children || []).flatMap(texts))
const kindsIn = node => [node.kind].concat((node.children || []).flatMap(kindsIn))

for (const f of adapters) {
  const vm = build([f.kind])
  const tree = view(vm, vm.execute('init'))
  assert.ok(tree && (tree.children || []).length > 0, f.kind + ': empty tree')
}
const all = build(['search_list', 'bar_chart', 'checklist', 'timeline'])
const t0 = view(all, all.execute('init'))
assert.ok(kindsIn(t0).includes('sparkline') && kindsIn(t0).includes('timeline'))

// The remaining search and checklist adapters update independently in the same AppState.
{
  let state = all.execute('init')
  const shown = () => texts(view(all, state)).join('|')
  assert.match(shown(), /first item/)
  assert.match(shown(), /second item/)
  state = all.execute('setQuery1', [state, str('second')])
  assert.match(shown(), /second item/)
  assert.doesNotMatch(shown(), /first item/)
  const row = () => (function find(n) {
    return n.action === 'toggle3' && n.eventValue === 0 ? n : (n.children || []).map(find).find(Boolean)
  })(view(all, state))
  const before = row().icon
  state = all.execute('toggle3', [state, int(0)])
  assert.notEqual(row().icon, before)
  assert.doesNotMatch(shown(), /first item/, 'toggling the checklist keeps the search query')
  state = all.execute('setQuery1', [state, str('missing')])
  assert.match(shown(), /No matches/)
}
// smokeRun: every fragment starts, draws something and survives every handler tapped; a program that traps in view(), or
// draws nothing, does not pass
const {smokeRun} = loadVera('VeraSmoke')
for (const f of adapters) {
  const src = composeProgram([f.kind], globals, [values(f.kind)])
  const r = smokeRun(compileVeraSource(src))
  assert.equal(r, '', f.kind + ': ' + r)
}
const trap = `import * as ui from "std/ui"

@jsonable
class AppState {
  items: number[];
}

function init(): AppState {
  let empty: number[] = [];
  return {items: empty};
}

function view(state: AppState): ui.View {
  let v: number = state.items[3];
  return ui.Column("default", [ui.Text("body", ui.numberToString(v))]);
}`
const bad = smokeRun(compileVeraSource(trap))
assert.ok(bad.length > 0)
const empty = `import * as ui from "std/ui"

@jsonable
class AppState {
  n: number;
}

function init(): AppState {
  return {n: 0};
}

function view(state: AppState): ui.View {
  return ui.Column("default", []);
}`
assert.match(smokeRun(compileVeraSource(empty)), /drew an empty screen/)
// A widget with more than one block in it is one window of tabs: only the open pane is drawn, and the handler opens another.
{
  const widgetGlobals = new Map(globals); widgetGlobals.set('__WIDGET__', 'true'); widgetGlobals.set('__HEADER_STYLE__', 'none')
  const kinds = ['search_list', 'checklist', 'bar_chart']
  const tabSource = composeProgram(kinds, widgetGlobals, kinds.map(values))
  const result = compileVeraSource(tabSource)
  const vm = new VirtualMachine(deserializeVbc2(result.vbc2 !== undefined ? result.vbc2 : result), new UiHostEnvironment())
  let state = vm.execute('init')
  const tabs = node => node.kind === 'tabs' ? node : (node.children || []).map(tabs).find(Boolean)
  const t = tabs(view(vm, state))
  assert.ok(t, 'the widget is a ui.Tabs')
  assert.deepEqual(t.options, ['Search list', 'Checklist', 'Bar chart'])
  assert.equal(t.eventValue, 0); assert.equal(t.children.length, 3)
  assert.equal(t.children[0].kind, 'screen'); assert.equal(t.children[0].screenId, 'tabPane0')
  assert.equal(t.children[1].children.length, 0, 'inactive panes are not constructed')
  assert.equal(smokeRun(result), '', 'legacy Chat tabs retain the ordinary smoke contract')
  assert.doesNotMatch(tabSource, /function c_view_/, 'legacy panes do not opt into the planned-screen contract')
  state = vm.execute('setPaneTab', [state, int(1)])
  assert.equal(tabs(view(vm, state)).eventValue, 1, 'the handler opens another pane')
  state = vm.execute('toggle2', [state, int(0)])
  assert.equal(tabs(view(vm, state)).eventValue, 1, 'a handler of a block keeps the pane open')
  // One block alone is not tabbed.
  const one = compileVeraSource(composeProgram(['checklist'], widgetGlobals, [values('checklist')]))
  const vm1 = new VirtualMachine(deserializeVbc2(one.vbc2 !== undefined ? one.vbc2 : one), new UiHostEnvironment())
  assert.ok(!tabs(view(vm1, vm1.execute('init'))), 'one block: no tabs')
}
console.log('template-run: widget tabs ok')

// Existing fragments keep view-local scope and the ordinary smoke contract, including initially empty panes.
{
  const {composeFragments} = loadVera('VeraSectionCompose')
  const specs = [fragments()[0], fragments()[1]]
  specs[0].viewBlock = 'let sharedCaption: string = "Shared"; sections.push(ui.Text("body", sharedCaption));'
  specs[1].viewBlock = 'if (sections.length() === 0) { sections.push(ui.Text("body", sharedCaption)); }'
  const g = new Map(globals); g.set('__WIDGET__', 'true')
  let source = composeFragments(specs, g, [values(specs[0].kind), values(specs[1].kind)])
  let compiled = compileVeraSource(source)
  assert.equal(smokeRun(compiled), '')
  const vm = new VirtualMachine(deserializeVbc2(compiled.vbc2), new UiHostEnvironment())
  const state = vm.execute('setPaneTab', [vm.execute('init'), int(1)])
  assert(texts(view(vm, state)).includes('Shared'), 'later block can read earlier view-local bindings and sections')
  specs[1].viewBlock = 'sections.push(ui.Column("default", [ui.Spacer("default")]));'
  source = composeFragments(specs, g, [values(specs[0].kind), values(specs[1].kind)])
  assert.equal(smokeRun(compileVeraSource(source)), '', 'initially empty legacy pane is not a planned-screen failure')
}
console.log('template-run: legacy tab scope and empty panes ok')

// An itinerary has its own start time (hours and minutes) and gap; changing them moves the stops' windows.
{
  const vm = build(['itinerary'])
  let s = vm.execute('init')
  const find = (node, kind) => node.kind === kind ? node : (node.children || []).map(c => find(c, kind)).find(Boolean)
  const t0 = view(vm, s)
  assert.ok(find(t0, 'timefield'), 'the day has a start time field')
  const before = texts(t0).join('|')
  s = vm.execute('setStart1', [s, int(600)])
  const after = texts(view(vm, s)).join('|')
  assert.notEqual(before, after, 'a later start moves the stops')
  assert.match(after, /10:00/)
}
console.log('template-run-check: ok (' + adapters.length + ' adapters, including widget and itinerary cases)')
