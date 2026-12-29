'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const core = loadVera('VeraHoles')
const {buildFunctionHolePrompt}=require('./expected-function-hole-prompt')
const {functionHoleFixtureWriter} = require('./function-hole-fixture')
const {composeProgram} = loadVera('VeraSectionCompose')
const {fragments} = loadVera('VeraTemplates')
const {expandListRows} = loadVera('VeraTemplateContent')
const {OperationController} = loadVera('OperationCancellation')
const fillHoles = (prompt, kinds, ask, ...rest) => core.fillHoles(prompt, kinds, async request => {
  const result = await ask(request.functionHoles)
  return {holeBodies: result, text: null}
}, ...rest)
const kinds = ['filter_box', 'master_list', 'detail_view']
const globals = new Map([['__THEME__', 'clean'], ['__HEADER_STYLE__', 'default'], ['__BANNER_SECTION__', 'hide'], ['__TITLE__', 'Check']])
const base = kinds.map(kind => {
  const spec = fragments().find(s => s.kind === kind), values = new Map()
  spec.slots.forEach(s => values.set(s.token, s.values[0]))
  spec.contentFields.forEach(s => values.set(s.token, s.fallback))
  spec.listFields.forEach(s => values.set(s.token, expandListRows(undefined, s).text))
  return values
})
const build = bodies => {
  const extra = core.holeValues(kinds, bodies)
  return composeProgram(kinds, globals, base.map((m, i) => new Map([...m, ...extra[i]])))
}
const good = 'return query === "" || strings.contains(strings.toLowerCase(label), strings.toLowerCase(query)) || strings.contains(strings.toLowerCase(detail), strings.toLowerCase(query));'
async function main() {
  assert.equal(core.buildHolePrompt, undefined)
  assert.equal(core.parseHoleAnswer, undefined)
  let seen = []
  const filled = await fillHoles('Case-insensitive recipes', kinds, async task => {
    seen.push(task)
    assert.equal(task.requirement, 'Case-insensitive recipes')
    assert.deepEqual(Object.keys(task.holes[0]).sort(), ['key', 'purpose', 'signature', 'usesSdk'])
    assert.equal(task.holes[0].signature, 'function rowMatches2(query: string, label: string, detail: string): boolean')
    assert.equal(task.holes[0].usesSdk, false)
    assert.ok(!JSON.stringify(task).includes('defaultBody'))
    if (!task.attempt) return new Map([['rowMatches2', 'return label;'], ['unrequested', 'return true;']])
    assert.equal(task.attempt, 1)
    assert.match(task.previous.get('rowMatches2'), /return label/)
    assert.ok(task.errors.every(e => e.hole === 'rowMatches2'))
    return new Map([['rowMatches2', good]])
  }, build)
  assert.equal(filled.bodies.size, 1, filled.note)
  assert.equal(filled.repairs, 1)
  assert.match(filled.note, /filled/)
  const cloudSeen = []
  const cloud = await core.fillHoles('recipes', kinds, functionHoleFixtureWriter(async (s, u) => {
    cloudSeen.push([s, u]); return JSON.stringify({holes: {rowMatches2: good}})
  }), build)
  assert.deepEqual(cloud.bodies, filled.bodies)
  assert.match(cloudSeen[0][0], /strict JSON/)
  assert.deepEqual(cloudSeen[0], buildFunctionHolePrompt(core.holeRequest('recipes', core.holesOf(kinds))))
  // Production holes use the exact same common provider as sections/programs, including compiler-driven subset repair.
  for (let round = 0; round < 2; round++) {
    const attempts = []
    const {FakeInferenceServer: HttpInferenceServer} = require('./source-loader')
    const {createCodeRequestHandler} = loadVera('codewriter/CodeRequestHandlers')
    const server = new HttpInferenceServer(async (prefix, options) => {
      assert.equal(options.maxOutputTokens, 500); assert.equal(options.thinking, false)
      assert.deepEqual(prefix.messages.map(m => m.content), buildFunctionHolePrompt(attempts.at(-1).functionHoles))
      return {text: JSON.stringify({holes: {rowMatches2: attempts.length > 1 ? good : 'return label;'}}), finishReason: 'stop'}
    })
    const ask = createCodeRequestHandler(server)
    const provider = async request => {
      attempts.push(request)
      assert.ok(request instanceof loadVera('codewriter/routing/CodeRequestRouter').FunctionBodiesRequest || request instanceof loadVera('codewriter/routing/CodeRequestRouter').FunctionBodiesRepairRequest)
      assert.equal(request.attempt, request.functionHoles.attempt)
      if (request.attempt) {
        assert.ok(request instanceof loadVera('codewriter/routing/CodeRequestRouter').FunctionBodiesRepairRequest)
        assert.deepEqual(request.functionHoles.holes.map(h => h.key), ['rowMatches2'])
        assert.equal(request.functionHoles.previous.get('rowMatches2').trim(), 'return label;')
      }
      return ask(request)
    }
    const result = await core.fillHoles('recipes', kinds, provider, build)
    assert.deepEqual(result.bodies, filled.bodies, result.note)
    assert.equal(result.repairs, 1)
    assert.equal(attempts.length, 2)
  }
  const mutated = await fillHoles('recipes', kinds, async task => {
    task.holes.push({key: 'injected', signature: '', purpose: '', usesSdk: false})
    task.holes[0].key = 'injected'
    return new Map([['injected', good]])
  }, build)
  assert.equal(mutated.bodies.size, 0)
  for (const value of [null, new Map(), new Map([['rowMatches2', 'function injected(): boolean { return true; }']])]) {
    const f = await fillHoles('recipes', kinds, async () => value, build)
    assert.equal(f.bodies.size, 0)
  }
  const controller = new OperationController()
  await assert.rejects(fillHoles('recipes', kinds, async () => {
    controller.cancel(); return new Map([['rowMatches2', good]])
  }, build, null, '', controller), e => e.name === 'OperationCancelledError')

  console.log('hole-provider-check: structured core, cloud/local production contracts, subset repairs, rejection and cancellation passed (fake transport; real compiler)')
}
main().catch(e => { console.error(e); process.exitCode = 1 })
