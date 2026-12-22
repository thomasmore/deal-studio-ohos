'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const A = loadVera('agent/VeraAgent')
const {AgentHost} = loadVera('agent/AgentHost')
const {Composition, Block, compositionToJson} = loadVera('VeraComposition')
const {ScreenPlan} = loadVera('ScreenPlan')
const {copyPrepared} = loadVera('PreparedData')
const {BlockRequest} = loadVera('SectionFill')
;(async () => {
  const prepared = new A.PreparedAgent()
  prepared.phase = 'done'
  prepared.result.record = new Composition()
  prepared.result.record.prompt = 'packing'
  prepared.result.record.globals.set('__TITLE__', 'Packing')
  prepared.result.record.blocks.push(new Block('checklist', new Map([['title', 'Beach']]), new Map()))
  prepared.result.screen = new ScreenPlan()
  prepared.result.screen.addToWrite('custom.0', 'analyze DNA')
  prepared.result.asked = [{waitedMs: 17}]
  const wire = copyPrepared(prepared)
  assert.equal(typeof wire.result.record.kinds, 'undefined')
  const result = await A.resumeAgent(wire, new AgentHost())
  assert.deepEqual(result.record.kinds(), ['checklist'])
  assert.deepEqual(result.record.copy().kinds(), ['checklist'])
  assert.equal(result.screen.toWrite()[0].need, 'analyze DNA')
  assert.equal(result.screen.open().length, 1)
  assert.equal(result.waitedMs(), 17)
  assert.equal(compositionToJson(result.record), compositionToJson(prepared.result.record))
  assert.equal(typeof wire.result.record.kinds, 'undefined', 'caller snapshot not mutated')
  result.record.globals.set('__TITLE__', 'Changed')
  assert.equal(wire.result.record.globals.get('__TITLE__'), 'Packing', 'resume owns isolated data')
  const empty = await A.resumeAgent(Object.assign(new A.PreparedAgent(), {phase: 'done'}), new AgentHost())
  assert.equal(empty.record, null)
  assert.equal(empty.screen, null)
  // Production assembles a ready screen before settlement. Replay must preserve that source.
  const settle = new A.PreparedAgent()
  settle.phase = 'settle'
  settle.result.screen = new ScreenPlan()
  const {assemblePlan} = loadVera('ScreenPlan')
  const expected = assemblePlan(settle.result.screen) + '\n// prepared source'
  settle.result.composed.source = expected
  const host = new AgentHost()
  host.preview = host.status = host.askPlan = () => assert.fail('settlement restarted preparation')
  const settled = await A.resumeAgent(settle, host)
  assert.equal(settled.composed.source, expected)
  assert.equal(settle.result.composed.source, expected)
  assert.ok(settled.vbc2.length > 0, settled.errors)
  settle.ready = false
  settle.result.composed.source = ''
  const failed = await A.resumeAgent(settle, host)
  assert.equal(failed.composed.source, '')
  assert.equal(failed.vbc2, '')
  await assert.rejects(A.resumeAgent(new A.PreparedAgent(), host), /Unsupported agent phase/)
  const request = new BlockRequest()
  request.kinds = ['checklist']
  request.prompt = 'packing'
  request.work = 'packing list'
  request.realData = true
  request.offset = 2
  request.live = []
  request.slotValues = [new Map([['title', 'Beach']])]
  request.globals = new Map([['__TITLE__', 'Packing']])
  request.compose = () => 'live callback'
  const data = copyPrepared(new A.PreparedBlockRequest(request))
  assert.equal('compose' in data, false)
  const restored = A.PreparedBlockRequest.restore(data)
  assert.deepEqual(new A.PreparedBlockRequest(restored), new A.PreparedBlockRequest(request))
  assert.equal(restored.compose([], new Map()), '', 'callback must be restored explicitly')
  console.log('PASS prepared done-agent roundtrip restores record and screen methods, wire data, nulls and isolation; no inference')
})().catch(e => { console.error(e); process.exitCode = 1 })
