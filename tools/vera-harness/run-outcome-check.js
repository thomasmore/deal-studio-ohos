'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const {generationOutcome, addWorkGroups} = loadVera('RunOutcome')
const {RunBreakdown} = loadVera('RunBreakdown')
const {Stage, WHO_PHONE, WHO_MODEL, WHO_YOU, WHO_JEV} = loadVera('RunStages')
const {ScreenPlan, PlanComponent, FILL_HOLE, FILL_BLOCK, FILL_PART, FILL_REPORTED} = loadVera('ScreenPlan')
const {FragmentSpec} = loadVera('VeraTemplates')
const {AgentHost} = loadVera('agent/AgentHost')
const {prepareHole, resumeHole} = loadVera('agent/AgentHole')
const spec = kind => new FragmentSpec(kind, '', '', [], '', '', '', '', [], [])
const custom = {section:spec('custom')}
const route = patch => generationOutcome({composed:{}, screen:null, ...patch}, '')

function fillSlot(screen, fill, need, fragment, slot = screen.addToWrite(String(screen.slots.length), need)) {
  screen.components.push(new PlanComponent(fill, fragment, new Map()))
  screen.fillWith(slot, fill, screen.components.length - 1)
}

test('route follows the served program, not incidental writer attempts', () => {
  const screen = new ScreenPlan()
  fillSlot(screen, FILL_PART, 'Enter dates', spec('inputs'))
  assert.equal(route({screen}).route,'Assembled')
  assert.equal(route({screen, custom:{section:null,failed:'not served'}}).route,'Assembled')
  assert.equal(route({screen, custom}).route,'Assembled')
  assert.equal(route({screen, repair:{}}).route,'Hybrid')
  assert.equal(route({composed:{appPlan:{}}, custom}).route,'Written')
  assert.equal(route({}).route,'Written')

  const written = new ScreenPlan()
  fillSlot(written, FILL_HOLE, 'Export the list', custom.section)
  assert.equal(route({screen:written, custom}).route,'Written')
  const whole = route({screen:written, whole:custom, repair:{}})
  assert.equal(whole.route,'Written')
  assert.match(whole.reason,/writer supplied the whole screen/)
  for (const fill of [FILL_PART,FILL_BLOCK]) {
    const mixed = new ScreenPlan()
    fillSlot(mixed, fill, 'Enter dates', spec('inputs'))
    fillSlot(mixed, FILL_HOLE, 'Export the list', custom.section)
    const result = route({screen:mixed, custom})
    assert.equal(result.route,'Hybrid')
    assert.match(result.reason,/Export the list/)
    assert.doesNotMatch(result.reason,/Enter dates/)
  }
})

test('built-in camera fill counts as assembled, even on the whole-screen route', async () => {
  for (const whole of [false, true]) {
    const screen = new ScreenPlan()
    if (!whole) fillSlot(screen, FILL_PART, 'Enter dates', spec('inputs'))
    const camera = screen.addToWrite('photo', 'Use a camera to capture a photo', true)
    const host = new AgentHost()
    const prepared = await prepareHole(screen, '', [], host)
    const filled = await resumeHole(prepared, host)
    assert.ok(filled?.section)
    assert.equal(camera.fill, FILL_HOLE)
    const result = route({screen, [whole ? 'whole' : 'custom']:filled})
    assert.equal(result.route,'Assembled')
    assert.equal(result.reason,'')
  }
})

test('ready camera plus served writer code is hybrid and only credits written needs', async () => {
  const screen = new ScreenPlan()
  const camera = screen.addToWrite('photo', 'Use a camera to capture a photo', true)
  const extra = screen.addToWrite('extra', 'Export the list')
  // Use the real built-in fill and simulate the writer settling the remaining slot.
  const host = new AgentHost()
  host.language = 'VERA'
  host.handleCodeRequest = async () => assert.fail('prepareHole must not call the writer')
  const prepared = await prepareHole(screen, '', [], host)
  assert.deepEqual(prepared.slots, [extra])
  camera.need = 'Prendre une photo'
  fillSlot(screen, FILL_HOLE, extra.need, custom.section, extra)
  for (const field of ['custom', 'whole']) {
    const result = route({screen, [field]:custom})
    assert.equal(result.route,'Hybrid')
    assert.equal(result.reason,'Written for this request: Export the list')
  }

  // A writer part can be served even when verification assigns every one of its slots to a notice.
  fillSlot(screen, FILL_REPORTED, extra.need, spec('notice'), extra)
  const result = route({screen, custom:{section:null}})
  assert.equal(result.route,'Hybrid')
  assert.equal(result.reason,'The writer supplied a custom section.')
})

test('measured local and lookup work do not count as additional model calls or invent time', () => {
  const run = new RunBreakdown()
  addWorkGroups(run, [], [], 0)
  assert.deepEqual(run.groups,[])
  addWorkGroups(run, [{ms:4,ok:false},{ms:10,ok:true}], [new Stage('Select',WHO_JEV,500),
    new Stage('Build',WHO_PHONE,20),new Stage('Write',WHO_MODEL,1100),new Stage('Question',WHO_YOU,2000)], 8)
  assert.deepEqual(run.groups.map(g=>[g.label,g.ms,g.failed]),[['Tools',14,1],['On device',28,0]])
  assert.equal(run.writerCalls,0)
})
