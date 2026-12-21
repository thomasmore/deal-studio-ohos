// The record of a screen that has blocks outside the catalogue (VeraComposition.ets): the composer's parts, a written section, a
// notice. What the agent and the blocks serve is recorded when, and only when, the record rebuilds exactly that program; an edit
// can add, remove, replace or move the catalogue's blocks and the written ones around the parts, never a part itself.
'use strict'
const assert = require('node:assert/strict')
// These fixtures encode the legacy block selector's question and response schema.
require('./source-loader').loadVera('RecordBench').setRecordBench('B')
const fs = require('node:fs')
const path = require('node:path')
const {loadVera} = require('./source-loader')
const {needsOf, asPlan} = require('./needs-lib')
const {AgentHost} = loadVera('agent/AgentHost')
const {AgentRequest, runAgent} = loadVera('agent/VeraAgent')
const {BlockCalls, fillSections} = loadVera('SectionFill')
const rec = loadVera('VeraComposition')
const selector = loadVera('harness/model/DecisionModel')
const {compileVeraSource} = loadVera('VeraCompiler')
const {smokeRun} = loadVera('VeraSmoke')

const fixture = (label, file) => fs.readFileSync(path.join(__dirname, 'compose', label, file), 'utf8')
function host(label) {
  const h = new AgentHost()
  h.askPlan = async (s, u, onText) => { const t = asPlan(fixture(label, 'sketch.json')); onText(t); return t }
  h.askJev = async () => fixture(label, 'jev-answer.json')
  // The catalogue's sections filled as the app fills them, with no model to ask: their own defaults.
  const calls = new BlockCalls()
  calls.search = async () => 'No results.'
  h.fillBlocks = request => fillSections(request, calls)
  return h
}
const serve = async label => runAgent(Object.assign(new AgentRequest(), {prompt: label}), host(label))
const runs = source => smokeRun(compileVeraSource(source)) === ''
const answer = (op, target = 'none', kind = 'none') => JSON.stringify({answers: {
  'edit.op': {choice: op, confidence: 0.9}, 'edit.target': {choice: target, confidence: 0.9}, 'edit.kind': {choice: kind, confidence: 0.9}}})
let selectorReply = ''
let selectorBody = ''
selector.askSelector = async body => { selectorBody = body; return selectorReply }
const select = (...choice) => { selectorReply = answer(...choice); return (request, record, cancellation) => rec.selectEdit(request, record, '', cancellation) }
const {InferenceSuffix}=loadVera('harness/model/Inference')
const offlineGateway = { complete: async () => { const suffix=new InferenceSuffix(); suffix.text=null; const r={ok:false,error:'offline',suffix}; return r } }
const change = (request, record, ...choice) => rec.editComposition(request, record, select(...choice), undefined, offlineGateway)

;(async () => {
  // Every plan the agent serves has a record that rebuilds exactly its program: parts only, parts and a section, a widget.
  const served = []
  for (const label of fs.readdirSync(path.join(__dirname, 'compose'))) {
    const r = await serve(label)
    if (r.vbc2.length === 0) { assert.equal(r.record, null, label + ': nothing served, nothing recorded'); continue }
    assert.notEqual(r.record, null, label + ': ' + r.note)
    assert.equal(rec.composeFrom(r.record), r.source, label + ': the record rebuilds the served program')
    served.push(label)
  }
  for (const label of ['tip', 'egg', 'bmi', 'stopwatch', 'sections-tipping', 'sections-beach']) assert.ok(served.includes(label), label + ' is served and recorded: ' + served.join(','))
  assert.ok(served.includes('sections-tipping') && served.includes('sections-beach'), 'the plans with a section of the catalogue are among them')

  // What it holds: the parts as they are and the section by kind and values.
  const tipping = await serve('sections-tipping')
  assert.deepEqual(tipping.record.blocks.filter(b => b.literal === null).map(b => b.kind), ['key_facts'])
  assert.ok(tipping.record.blocks.filter(b => b.literal !== null).length >= 3, 'the composer\'s parts, as they are')
  assert.deepEqual(tipping.record.targetKinds(), ['key_facts'], 'an edit may point at the section, not at a part')
  assert.ok(tipping.record.blocks.find(b => b.kind === 'key_facts').values.size > 0)

  // The format: the catalogue's blocks alone are the version a record always was; with a block as it is, version 2; both read back to the same program.
  {
    const parts = tipping.record
    const json = rec.compositionToJson(parts)
    assert.equal(JSON.parse(json).v, 2)
    const back = rec.compositionFromJson(json)
    assert.notEqual(back, null)
    assert.equal(rec.composeFrom(back), tipping.source)
    assert.deepEqual(back.kinds(), parts.kinds())
    assert.equal(back.blocks.find(b => b.literal !== null).literal.indexed, false)
    const plain = new rec.Composition()
    plain.blocks.push(new rec.Block('checklist', new Map(), new Map()))
    assert.equal(JSON.parse(rec.compositionToJson(plain)).v, 1)
    // A literal block in a version 1 record is not one this reader understands.
    const v1 = JSON.parse(json); v1.v = 1
    assert.equal(rec.compositionFromJson(JSON.stringify(v1)), null)
    assert.equal(rec.compositionFromJson(JSON.stringify(Object.assign(JSON.parse(json), {v: 3}))), null)
  }

  // Edits on it: a section is added beside the parts, the added block is the catalogue's and the program still runs.
  {
    const base = tipping.record
    const added = await change('add a note', base, rec.OP_ADD, 'none', 'note')
    assert.equal(added.applied, true, added.note)
    assert.deepEqual(added.composition.kinds().slice(-1), ['note'])
    assert.ok(runs(added.source), 'the program with a note added runs')
    assert.ok(added.source.includes('function view('))
    assert.ok(added.vbc2.length > 0)
    // The section is put on top of everything, parts included: the numbering of the others follows its place.
    const top = await change('move key facts to the top', base, rec.OP_TOP, 'key_facts')
    assert.equal(top.applied, true, top.note)
    assert.equal(top.composition.blocks[0].kind, 'key_facts')
    assert.ok(runs(top.source), 'moved to the top, it still runs')
    // Taking the section away leaves the parts.
    const removed = await change('remove key facts', base, rec.OP_REMOVE, 'key_facts')
    assert.equal(removed.applied, true, removed.note)
    assert.ok(!removed.composition.kinds().includes('key_facts') && runs(removed.source))
    // The count of sections that may be added is the catalogue's, not the parts'.
    assert.ok(base.blocks.length >= 4)
    let grown = added.composition
    for (const kind of ['rating', 'spotlight', 'actions', 'progress_goal']) {
      const next = await change('add ' + kind, grown, rec.OP_ADD, 'none', kind)
      assert.equal(next.applied, true, kind + ' was refused though the catalogue has fewer than six: ' + next.note)
      grown = next.composition
    }
    assert.equal(grown.catalogueCount(), 6)
    const seventh = await change('add metrics', grown, rec.OP_ADD, 'none', 'metrics')
    assert.equal(seventh.applied, false, 'a seventh section of the catalogue is too many')
    assert.match(seventh.note, /cannot be applied/)
    const none = await change('make it bigger', base, rec.OP_NONE)
    assert.equal(none.applied, false)
  }

  // Jev may point at the written section and the notice, never at a part: a part named as the target is no edit.
  {
    const c = tipping.record.copy()
    const written = new rec.Block('custom', new Map(), new Map())
    written.literal = c.blocks.find(b => b.literal !== null).literal
    written.literal = Object.assign(Object.create(Object.getPrototypeOf(written.literal)), written.literal, {kind: 'custom', criteria: 'a part written for this request that does: splits the bill'})
    c.blocks.push(written)
    assert.deepEqual(c.targetKinds(), ['key_facts', 'custom'])
    selectorReply = answer('remove_block', 'custom')
    const edit = await rec.selectEdit('remove the part that splits the bill', c, '')
    const criteria = JSON.parse(selectorBody).questions['edit.target'].criteria
    assert.equal(criteria.custom, 'a part written for this request that does: splits the bill')
    assert.ok(!('inputs' in criteria) && !('figures' in criteria))
    assert.equal(edit.target, 'custom')
    selectorReply = answer('remove_block', 'figures')
    const figures = await rec.selectEdit('remove the figures', c, '')
    assert.equal(figures.op, 'none', 'a part is not a target')
  }

  console.log('record-check: ok (' + served.length + ' served plans)')
})().catch(e => { console.error(e); process.exit(1) })
