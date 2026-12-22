// Compatible layouts replace the parts they implement; incompatible choices leave those parts intact.
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {loadVera} = require('./source-loader')
const {UI} = require('./record-ui')
const c = loadVera('VeraCompose')
const {compileVeraSource} = loadVera('VeraCompiler')
const {smokeRun} = loadVera('VeraSmoke')
const {AgentHost} = loadVera('agent/AgentHost')
const {AgentRequest, runAgent} = loadVera('agent/VeraAgent')
const {FILL_BLOCK} = loadVera('ScreenPlan')

const fixture = file => fs.readFileSync(path.join(__dirname, 'compose', 'stopwatch', file), 'utf8')
const runs = source => assert.equal(smokeRun(compileVeraSource(source), false), '')
function readStopwatch(edit) {
  const sketch = JSON.parse(fixture('sketch.json'))
  edit(sketch)
  const comp = c.readComposition(fixture('jev-answer.json'), c.parseSketch(JSON.stringify(sketch)))
  assert.deepEqual(comp.unbound, [])
  assert.deepEqual(comp.custom, [])
  assert.deepEqual(comp.blocks, [])
  return {comp}
}

// A stopwatch whose list is its laps: the Lap button is the stopwatch's, the list has no form to type one in, and a lap holds the time passed
// and what it took since the one before. Nothing is left for a section the model writes.
{
  const {comp} = readStopwatch(s => { s.list = {label: 'Laps', fields: []} })
  const program = c.assembleProgram(comp)
  assert.match(program, /function lapEntry\(/); assert.match(program, /ui\.Button\("secondary", "Lap", "lapEntry"/)
  assert.ok(!/ui\.Button\("primary", "Add", "addEntry"/.test(program), 'no form to add a lap by hand')
  assert.match(program, /Start the stopwatch and tap Lap/)
  assert.ok(comp.sketch.list.fields.some(f => f.id === 'seconds') && comp.sketch.list.fields.some(f => f.id === 'split'))
  runs(program)
  assert.ok(/state\.entries\.length\(\) - 1\]/.test(program), 'the split is taken from the lap before')
  // A list that is not laps keeps its form.
  const plain = readStopwatch(s => { s.list = {label: 'Exercises', fields: []} })
  assert.ok(!/lapEntry/.test(c.assembleProgram(plain.comp)))
}


const say = (choice, confidence = 0.96) => ({choice, confidence})

async function timer(vote, adjustable = false) {
  const h = new AgentHost(), batches = []
  h.askPlan = async () => JSON.stringify({title: 'Brew tea',
    ...(adjustable ? {inputs:[{id:'brew', label:'Brew time', kind:'amount', measure:'minutes', min:1, max:10, value:4}]} :
      {constants:[{id:'brew', label:'Brew time', measure:'minutes', value:4}]}),
    needs:[{type:'countdown', label:'Tea', length:'brew'}]})
  h.askJev = async body => {
    const q = JSON.parse(body).questions
    batches.push(Object.keys(q))
    if (batches.length === 2) {
      assert.deepEqual(Object.keys(q), ['does.0'])
      return JSON.stringify({answers:{'does.0':{probabilities:{yes:1,no:0}}}})
    }
    assert.equal(batches.length, 1)
    assert.ok(q['countdown.length'].criteria.brew)
    if (adjustable) assert.ok(!('functional.clock' in q))
    else assert.deepEqual(Object.keys(q['functional.clock'].criteria), ['timer','none'])
    return JSON.stringify({answers:{'countdown.length':say('brew'), 'unit.brew':say('minutes'),
      ...(adjustable ? {} : {'functional.clock':vote})}})
  }
  h.fillBlocks = async () => assert.fail('a local timer needs no block content call')
  h.askCode = async () => assert.fail('a bound clock needs no writer')
  const r = await runAgent(Object.assign(new AgentRequest(), {prompt:'Brew tea for 4 minutes'}), h)
  assert.equal(r.errors, '', r.note)
  assert.ok(r.vbc2, r.note)
  assert.deepEqual(r.screen.open(), [])
  return {r, batches}
}

;(async () => {
  const {r, batches} = await timer(say('timer'))
  assert.equal(batches.length, 2)
  assert.deepEqual(r.blocks, ['timer'])
  assert.equal(r.composed.composition.sketch.hasCountdown, false)
  assert.equal(r.screen.components.filter(c => c.fill === FILL_BLOCK && c.spec.kind === 'timer').length, 1)
  assert.equal(r.screen.components.filter(c => c.spec?.kind === 'clock').length, 0)
  const ui = new UI(r.source)
  assert.ok(ui.texts().includes('240s left'), ui.texts().join(' | '))
  for (const [vote, adjustable] of [[say('none'),false],[say('timer',0.3),false],[say('timer'),true]]) {
    const {r, batches} = await timer(vote, adjustable)
    assert.equal(batches.length, 1)
    assert.deepEqual(r.blocks, [])
    assert.equal(r.composed.composition.sketch.hasCountdown, true)
    assert.ok(new UI(r.source).texts().includes('4:00'), r.note)
  }
  console.log('merge-check: stopwatch laps, local timer replacement and ordinary clock fallback')
})().catch(error => { console.error(error); process.exitCode = 1 })
