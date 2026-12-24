// A program as the on-device model edits it (LocalPassthrough.ets): what is collapsed, that filling gives the program back, and
// that the cloud's requests are what they were. No device, no model.
//
//   node tools/vera-harness/local-passthrough-check.js
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {loadVera} = require('./source-loader')
const P = loadVera('LocalPassthrough')
const {compileVeraSource} = loadVera('VeraCompiler')
const {AgentHost} = loadVera('agent/AgentHost')
const {editProgram, checkPlainProgram} = loadVera('agent/AgentSurfaceEdit')
const {repairProgram} = loadVera('agent/AgentRepair')
const {CodeRequestRouter}=loadVera('codewriter/routing/CodeRequestRouter')
const {trainedModelPipelines}=loadVera('codewriter/routing/implementations/TrainedModelRouter')
const {promptCodeRequestPipelines}=loadVera('codewriter/routing/implementations/DefaultCodeRequestRouter')
const {ProgramEditContext}=loadVera('codewriter/routing/CodeRequestRouter')
const {InferenceSuffix}=loadVera('harness/model/Inference')
const handler=(collapse,reply)=>new CodeRequestRouter({complete:async (prefix,options)=>Object.assign(new InferenceSuffix(),{text:await reply(prefix.messages[0].content,prefix.messages[1].content,options)})},
  collapse?trainedModelPipelines(true,['refine','repair']):promptCodeRequestPipelines()).handleCodeRequest
let checks = 0
const check = async (what, body) => { await body(); checks++ }

const program = `@jsonable
class AppState {
  count: number;
  label: string;
  items: string[];
}

function init(): AppState { return {count: 0, label: "a", items: []}; }

function add(state: AppState, ignored: number): AppState {
  return {count: state.count + 1, label: state.label, items: state.items};
}

function rename(state: AppState, value: string): AppState {
  return {label: value, items: state.items, count: state.count};
}

function same(state: AppState, ignored: number): AppState {
  return {count: state.count, label: state.label, items: state.items};
}

function view(state: AppState): ui.View {
  return ui.AppTheme("clean", "", [ui.Text("body", state.label), ui.NumberText("metric", state.count, "", "", 1),
    ui.Button("primary", "{add}", "add", 0, true), ui.TextField("default", "Label", state.label, "rename"),
    ui.Button("secondary", "Same", "same", 0, true)]);
}
`

;(async () => {
  const shown = P.collapseState(program)
  await check('a handler keeps what it sets and passes the rest, init is left as it is', () => {
    assert.ok(shown.includes('return {count: state.count + 1__PASSTHROUGH__};'))
    assert.ok(shown.includes('return {label: value__PASSTHROUGH__};'))
    assert.ok(shown.includes('return {__PASSTHROUGH__};'))
    assert.ok(shown.includes('return {count: 0, label: "a", items: []};'))
    assert.ok(shown.includes('ui.Button("primary", "{add}", "add", 0, true)'))
  })
  await check('filled it is the same program, line by line', () => {
    const filled = P.fillState(shown)
    assert.equal(filled.split('\n').length, program.split('\n').length)
    assert.equal(compileVeraSource(filled).vbc2.length > 0, true)
    assert.equal(P.collapseState(filled), shown)
  })
  await check('what is not a whole state literal is left alone', () => {
    const partial = program.replace('items: state.items};\n}\n\nfunction rename', 'items: []};\n}\n\nfunction rename').replace('label: state.label, items: []', 'items: []')
    assert.ok(P.collapseState(partial).includes('{count: state.count + 1, items: []}'))
    const multi = program.replace('return {count: state.count, label: state.label, items: state.items};', 'return {\n    count: state.count, label: state.label, items: state.items};')
    assert.equal(P.collapseState(multi).split('\n').length, multi.split('\n').length)
    assert.equal(P.collapseState('let x: number = 1;'), 'let x: number = 1;')
    assert.equal(P.fillState(program), program)
  })
  const asked = []
  const host = (collapse, reply) => {
    const h = new AgentHost()
    h.language = 'LANGUAGE'
    h.handleCodeRequest = handler(collapse,async (system,user)=>{asked.push(user);return reply})
    return h
  }
  const edit = `<<<<<<< SEARCH
  label: string;
=======
  label: string;
  total: number;
>>>>>>> REPLACE
<<<<<<< SEARCH
function init(): AppState { return {count: 0, label: "a", items: []}; }
=======
function init(): AppState { return {count: 0, label: "a", items: [], total: 0}; }
>>>>>>> REPLACE
<<<<<<< SEARCH
  return {count: state.count + 1__PASSTHROUGH__};
=======
  return {count: state.count + 1, total: state.total + 2__PASSTHROUGH__};
>>>>>>> REPLACE`
  await check('on the phone: a new field takes the class, init and the handler that sets it, and the program served is whole', async () => {
    const made = await editProgram(program, 'Count twice', 'a counter', host(true, edit))
    assert.equal(made.failed, '')
    assert.ok(made.source.includes('return {label: value, count: state.count, total: state.total, items: state.items};') ||
      made.source.includes('total: state.total'), made.source)
    assert.ok(!made.source.includes('__PASSTHROUGH__'))
    assert.equal(checkPlainProgram(made.source), '')
    const user = asked[asked.length - 1]
    assert.ok(user.includes('return {label: value__PASSTHROUGH__};') && user.includes(P.PASSTHROUGH_RULE))
    assert.ok(!user.includes('every object literal that builds an AppState'))
  })
  await check('the cloud is asked what it was asked before', async () => {
    const before = fs.readFileSync(path.join(__dirname, 'fixtures/edit-request.txt'), 'utf8')
    asked.length = 0
    await editProgram(program, 'Count twice', 'a counter', host(false, '<cannot>no</cannot>'))
    assert.equal(asked[0], before)
  })
  await check('a repair on the phone edits the collapsed program at the line the failure names', async () => {
    const broken = program.replace('state.count + 1', 'state.count + "1"')
    let problem = checkPlainProgram(broken)
    assert.ok(/E20/.test(problem))
    let user = ''
    const context=new ProgramEditContext();context.plain=true;context.language='LANGUAGE';context.source=broken
    const repaired = await repairProgram(broken, problem, 'Request', 'LANGUAGE', handler(true,async (_s, u, options) => {
      assert.equal(options.modelAdapter,'repair')
      user = u
      return '<<<<<<< SEARCH\n  return {count: state.count + "1"__PASSTHROUGH__};\n=======\n  return {count: state.count + 1__PASSTHROUGH__};\n>>>>>>> REPLACE'
    }), checkPlainProgram, undefined, context, 'standard')
    assert.equal(repaired.failed, '')
    assert.ok(user.includes('return {count: state.count + "1"__PASSTHROUGH__};\n'))
    assert.equal(checkPlainProgram(repaired.source), '')
    assert.ok(!repaired.source.includes('__PASSTHROUGH__'))
  })
  console.log('local-passthrough-check: ' + checks + ' ok')
})().catch(e => { console.error(e); process.exit(1) })
