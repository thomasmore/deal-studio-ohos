// A saved record of the served screen keeps both catalogue blocks and literal fragments. No network.
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {loadVera, sourceRoot} = require('./source-loader')
const ts = require(process.env.VERA_TYPESCRIPT_PATH || 'typescript')
const {asPlan} = require('./needs-lib')
const {AgentHost} = loadVera('agent/AgentHost')
const {AgentRequest, runAgent} = loadVera('agent/VeraAgent')
const {BlockCalls, fillSections} = loadVera('SectionFill')
const rec = loadVera('VeraComposition')
const {compileVeraSource} = loadVera('VeraCompiler')
const {FragmentSpec, StateFieldSpec} = loadVera('VeraTemplates')
const {ScreenPlan, PlanComponent, FILL_HOLE, assemblePlan} = loadVera('ScreenPlan')
const {smokeRun} = loadVera('VeraSmoke')
const {UI} = require('./record-ui')
const {createCodeRequestHandler} = loadVera('codewriter/CodeRequestHandlers')
const {FakeInferenceServer: HttpInferenceServer} = require('./source-loader')
const {editSection, writtenSectionAt} = loadVera('agent/AgentSectionEdit')
const {editProgram} = loadVera('agent/AgentSurfaceEdit')
const {OperationController} = loadVera('OperationCancellation')

const fixture = (label, file) => fs.readFileSync(path.join(__dirname, 'compose', label, file), 'utf8')
const choice = value => ({choice: value, confidence: 1, probabilities: {[value]: 1}})
function host(label, kind) {
  const h = new AgentHost()
  h.askPlan = async (_s, _u, onText) => {
    const sketch = JSON.parse(fixture(label, 'sketch.json'))
    // The old beach reply delegated its figures to the retired selector. The checklist owns its own progress.
    if (label === 'sections-beach') sketch.values = []
    const text = asPlan(JSON.stringify(sketch))
    onText(text)
    return text
  }
  h.askJev = async body => {
    const {questions} = JSON.parse(body)
    const {answers} = JSON.parse(fixture(label, 'jev-answer.json'))
    if (questions['does.0']) {
      return JSON.stringify({answers: Object.fromEntries(Object.keys(questions).map(key => [key, choice('yes')]))})
    }
    if (kind) {
      assert.ok(questions['functional.need.0']?.criteria[kind], kind + ' is offered by the unified selector')
      answers['functional.need.0'] = choice(kind)
      answers['functional.data.0'] = {...choice('written'), probabilities: {written: 1, own: 0}}
      answers.real_data = choice('false')
    }
    return JSON.stringify({answers})
  }
  const calls = new BlockCalls()
  h.fillBlocks = request => fillSections(request, calls)
  return h
}
const serve = async (label, kind) => runAgent(Object.assign(new AgentRequest(), {prompt: label}), host(label, kind))
const runs = source => smokeRun(compileVeraSource(source)) === ''

// Run the actual GeneratePage refine dispatcher without loading ArkUI. Only UI, persistence and inference are stubbed.
async function refineSaved(source, compositionJson, ask, reply) {
  const pageSource = fs.readFileSync(path.join(sourceRoot, 'pages/GeneratePage.ets'), 'utf8')
  const method = pageSource.match(/^  private async refineByEdits\([\s\S]*?^  \}/m)?.[0]
  const elapsed = pageSource.match(/^  private appElapsed\([\s\S]*?^  \}/m)?.[0]
  assert.ok(method && elapsed, 'GeneratePage source refinement entry point')
  const {outputText, diagnostics} = ts.transpileModule('class GeneratePage {\n' + method + '\n' + elapsed + '\n}', {
    compilerOptions: {target: ts.ScriptTarget.ES2020}, reportDiagnostics: true,
  })
  assert.deepEqual(diagnostics, [])
  const host = new AgentHost()
  const prompts = []
  host.language = 'VERA-L'
  host.handleCodeRequest = createCodeRequestHandler(new HttpInferenceServer(async prefix => {
    prompts.push(prefix.messages.at(-1).content)
    return {text: reply, finishReason: 'stop'}
  }))
  let failure = ''
  const deps = {compositionFromJson: rec.compositionFromJson, compositionToJson: rec.compositionToJson,
    rebuilds: rec.rebuilds, writtenSectionAt, editSection, editProgram, appAgentHost: () => host,
    settings: {useLocalModel: () => false}, trace(_event, fields) { failure = fields.failed }}
  const page = new Function(...Object.keys(deps), outputText + '\nreturn new GeneratePage()')(...Object.values(deps))
  let accepted = false
  Object.assign(page, {compiledSource: source, compositionJson, requestHistory: 'Original request', runId: 0,
    runGateway: {usesLocal: () => false}, questionWaitMs: 0, removalWaitMs: 0, failRefinement(_run, error) { throw error },
    prepareRequest() {}, beginOperation: () => new OperationController(), resetRunMetrics() {}, markMetricsPartial() {},
    metricWork: (_run, work) => work(), screensKept: async () => '', startRun() {},
    acceptRequest() { accepted = true }, refineWithModel() { assert.fail('unexpected whole-program rewrite: ' + failure) },
  })
  await page.refineByEdits(ask)
  assert.ok(accepted, page.status)
  assert.equal(prompts.length, 1, 'one writer call, no extra repair or rewrite')
  assert.equal(page.previousSource, source)
  assert.ok(page.compiledVbc2)
  return {page, prompt: prompts[0]}
}

;(async () => {
  // Every plan the agent serves has a record that rebuilds exactly its program: parts only, parts and a section, a widget.
  const adapters = {'sections-tipping': 'key_facts', 'sections-beach': 'checklist'}
  const served = new Map()
  for (const label of fs.readdirSync(path.join(__dirname, 'compose'))) {
    const r = await serve(label, adapters[label])
    if (r.vbc2.length === 0) {
      assert.ok(!adapters[label], label + ': ' + r.note + ' ' + r.errors)
      assert.equal(r.record, null, label + ': nothing served, nothing recorded')
      continue
    }
    assert.ok(r.record, label + ': ' + r.note)
    assert.ok(rec.rebuilds(r.record, r.source), label + ': the record rebuilds the served program')
    if (adapters[label]) assert.deepEqual(r.record.blocks.filter(b => b.literal === null).map(b => b.kind), [adapters[label]])
    served.set(label, r)
  }
  for (const label of ['tip', 'egg', 'bmi', 'stopwatch', ...Object.keys(adapters)]) {
    assert.ok(served.has(label), label + ' is served and recorded')
  }

  // What it holds: the parts as they are and the section by kind and values.
  const tipping = served.get('sections-tipping')
  assert.deepEqual(tipping.record.blocks.filter(b => b.literal === null).map(b => b.kind), ['key_facts'])
  assert.ok(tipping.record.blocks.filter(b => b.literal !== null).length >= 3, 'the composer\'s parts, as they are')
  assert.ok(tipping.record.blocks.find(b => b.kind === 'key_facts').values.size > 0)

  // The format: the catalogue's blocks alone are the version a record always was; with a block as it is, version 2; both read back to the same program.
  {
    const parts = tipping.record
    const json = rec.compositionToJson(parts)
    assert.equal(JSON.parse(json).v, 2)
    const back = rec.compositionFromJson(json)
    assert.notEqual(back, null)
    assert.ok(rec.rebuilds(back, tipping.source))
    assert.ok(runs(rec.composeFrom(back)))
    assert.deepEqual(back.kinds(), parts.kinds())
    assert.equal(rec.compositionToJson(back.copy()), json)
    assert.equal(back.blocks.find(b => b.literal !== null).literal.indexed, false)
    const plain = new rec.Composition()
    plain.blocks.push(new rec.Block('checklist', new Map(), new Map()))
    assert.equal(JSON.parse(rec.compositionToJson(plain)).v, 1)
    // A literal block in a version 1 record is not one this reader understands.
    const v1 = JSON.parse(json); v1.v = 1
    assert.equal(rec.compositionFromJson(JSON.stringify(v1)), null)
    assert.equal(rec.compositionFromJson(JSON.stringify(Object.assign(JSON.parse(json), {v: 99}))), null)
  }

  // A written section is held by value in JSON and is still full, runnable code after reading.
  {
    const plan = new ScreenPlan()
    plan.globals.set('__TITLE__', 'Custom score')
    const spec = new FragmentSpec('custom', '', '', [new StateFieldSpec('score', 'number')], '', 'score: 7', '',
      '{ sections.push(ui.Section("custom", "", "", [ui.Text("score", ui.numberToString(state.score))])); }', [], [])
    spec.indexed = false
    spec.tab = 'Score'
    spec.owns = 'the score'
    plan.components.push(new PlanComponent(FILL_HOLE, spec, new Map()))
    plan.fillWith(plan.addToWrite('custom.0', 'shows the score'), FILL_HOLE, 0)
    const c = rec.compositionFromPlan(plan, 'Show a score', [], [])
    const source = assemblePlan(plan)
    const json = rec.compositionToJson(c)
    const back = rec.compositionFromJson(json)
    assert.ok(back && rec.rebuilds(back, source))
    assert.ok(runs(source))
    assert.deepEqual(back.kinds(), ['custom'])
    const literal = back.blocks[0].literal
    assert.equal(literal.criteria, 'a part written for this request that does: shows the score')
    assert.equal(literal.tab, 'Score')
    assert.equal(literal.owns, 'the score')
    assert.equal(literal.stateFields[0].name, 'score')
    assert.equal(literal.initEntries, 'score: 7')
    const copy = back.copy()
    assert.ok(rec.rebuilds(copy, source))
    copy.blocks[0].literal = null
    assert.equal(rec.compositionToJson(back), json, 'replacing the copied block payload leaves the original intact')

    // An editable legacy section still takes the section writer path, not the source fallback.
    const reply = [
      '<classes>', '</classes>', '<fields>', 'score: number = 7', '</fields>', '<functions>', '</functions>',
      '<view>', 'sections.push(ui.Section("custom", "", "", [ui.Text("body", "Current score: " + ui.numberToString(state.score))]));', '</view>',
    ].join('\n')
    const changed = await refineSaved(source, json, 'Label the score as Current score', reply)
    assert.match(changed.prompt, /score: number = 7/)
    assert.match(changed.page.status, /by changing the section/)
    assert.ok(new UI(changed.page.compiledSource).texts().includes('Current score: 7'))
    const saved = rec.compositionFromJson(changed.page.compositionJson)
    assert.ok(saved && rec.rebuilds(saved, changed.page.compiledSource))
    assert.equal(saved.blocks[0].literal.criteria, literal.criteria)
  }

  // The retired template is only metadata. Its saved program still renders and can be edited directly.
  {
    const version = JSON.stringify({v: 1, layout: 'stack', prompt: 'Weekly sales', globals: {__TITLE__: 'Sales'},
      blocks: [{kind: 'metrics', values: {}, holes: {}}]})
    const source = [
      'import * as ui from "std/ui"', '@jsonable', 'class AppState { total: number; }',
      'function init(): AppState { return {total: 42}; }', 'function view(state: AppState): ui.View {',
      '  return ui.Column("default", [ui.NumberStat("default", "Weekly sales", state.total, "", "", 0, "", "chart", 0)]);', '}',
    ].join('\n')
    assert.equal(rec.compositionFromJson(version), null, 'the obsolete kind invalidates the record, not its program')
    assert.ok(new UI(source).texts().includes('42'))
    const edited = source.replace('Weekly sales', 'Sales this week')
    const {page, prompt} = await refineSaved(source, version, 'Rename the total to Sales this week', edited)
    assert.ok(prompt.includes(source), 'the writer receives the exact saved source')
    assert.equal(page.compiledSource, edited)
    assert.equal(page.compositionJson, '', 'do not keep a record that cannot rebuild the edited source')
    assert.ok(new UI(page.compiledSource).texts().includes('Sales this week'))
  }

  console.log('record-check: ok (' + served.size + ' served plans)')
})().catch(e => { console.error(e); process.exit(1) })
