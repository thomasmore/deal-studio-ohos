// A section the model was to write that it answers it cannot: the input kept for it has nothing to do and is not on the screen; the
// notice is. Through runAgent with the plan and Jev's answers given. No network.
'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./codeask-test-loader')
const {AgentHost} = loadVera('agent/AgentHost')
const {AgentRequest, runAgent} = loadVera('agent/VeraAgent')
const {FILL_REPORTED} = loadVera('ScreenPlan')
const {compileVeraSource} = loadVera('VeraCompiler')
const {VirtualMachine, deserializeVbc2} = loadVera('VeraInterpreter')
const {UiHostEnvironment, decodeVeraUi} = loadVera('VeraUi')

const says = (choice, confidence = 0.95) => ({type: 'choice', choice, confidence})
const REQUEST = 'what is the weather today'
const plan = {title: 'Weather', eyebrow: 'WEATHER', subtitle: 'Today',
  inputs: [{id: 'place', label: 'Place', kind: 'text'}],
  needs: [{type: 'content', what: 'the weather in the place the person types, fetched live', from: REQUEST}]}

function screen(source) {
  const compiled = compileVeraSource(source)
  const vm = new VirtualMachine(deserializeVbc2(compiled.vbc2), new UiHostEnvironment())
  const texts = []
  const walk = n => { for (const k of Object.keys(n)) { const v = n[k]; if (typeof v === 'string' && v.length) texts.push(v); else if (Array.isArray(v)) v.forEach(c => c && typeof c === 'object' && walk(c)); else if (v && typeof v === 'object') walk(v) } }
  decodeVeraUi(vm.execute('view', [vm.execute('init')])).forEach(walk)
  return texts
}

;(async () => {
  const h = new AgentHost()
  h.askPlan = async (system, user, onText) => { const t = JSON.stringify(plan); onText(t); return t }
  let choices = 0, writes = 0
  h.askJev = async body => {
    const q = JSON.parse(body).questions
    assert.ok('theme' in q && 'functional.need.0' in q)
    choices++
    return JSON.stringify({answers: {'functional.need.0': says('none')}})
  }
  h.fillBlocks = async () => assert.fail('the weather is for the writer')
  h.askCode = async (_system, user) => {
    writes++
    assert.match(user, /weather in the place/)
    assert.match(user, /Place/)
    return '<cannot>This app cannot look up the weather: no phone function does it.</cannot>'
  }
  h.lookup = async () => ''
  h.language = 'the language'
  const r = await runAgent(Object.assign(new AgentRequest(), {prompt: REQUEST}), h)
  assert.ok(r.source.length > 0, r.note + ' // ' + r.errors)
  assert.equal(r.errors, '', r.note)
  const texts = screen(r.source)
  assert.ok(texts.some(t => /cannot look up the weather/.test(t)), 'the notice is on the screen: ' + texts.join(' | '))
  assert.ok(!texts.includes('Place'), 'the input kept for the section nobody wrote is not: ' + texts.join(' | '))
  assert.equal(r.screen.open().length, 0)
  assert.equal(choices, 1)
  assert.equal(writes, 1)
  assert.deepEqual(r.composed.composition.inputs.map(i => i.id), [], 'the dead control was removed from the composition')
  assert.deepEqual(r.screen.slots.filter(s => s.fill === FILL_REPORTED).map(s => s.need), [plan.needs[0].what])
  console.log('dead-input-check ok')
})().catch(e => { console.error(e); process.exit(1) })
