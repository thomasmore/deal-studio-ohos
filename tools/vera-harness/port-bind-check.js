// Bind a live itinerary to a form, and a live checklist's computed outputs to a small reader.
'use strict'
const {
  assert, fragments, FragmentSpec, StateFieldSpec, PortSpec, globals, composeFragments, bindPorts,
} = require('./template-fixture')
const {loadVera} = require('./source-loader')
const {UI} = require('./record-ui')
const {blockDefaults} = loadVera('VeraTemplateContent')
const spec = (kind, fields, init, functions, view, ports) => {
  const f = new FragmentSpec(kind, '', '', fields, '', init, functions, view, [], [])
  f.ports = ports
  return f
}
const form = type => spec('form', [new StateFieldSpec('departIDX', type)],
  type === 'number' ? 'departIDX: 600' : 'departIDX: "10:00"',
  type === 'number' ? 'function moveIDX(state: AppState, v: number): AppState { return {departIDX: v__PASSTHROUGH__}; }' : '',
  type === 'number' ? 'sections.push(ui.TimeField("default", "Depart", state.departIDX, "moveIDX"));' : '',
  [new PortSpec('writes', 'start', type, 'departIDX')])
const itinerary = fragments().find(f => f.kind === 'itinerary')
const itineraryValues = blockDefaults('itinerary')
itineraryValues.set('__START_TIME_IDX__', '540')
const compose = specs => composeFragments(specs, globals, specs.map(f => f === itinerary ? itineraryValues : blockDefaults(f?.kind ?? 'none')))

// A reader sees the numbered publisher on either side, with or without a gap.
for (const order of [[form('number'), itinerary], [itinerary, form('number')], [form('number'), null, itinerary]]) {
  const publisher = order.findIndex(f => f?.kind === 'form') + 1
  const src = compose(order)
  assert.match(src, new RegExp('let given: number = state\\.depart' + publisher + ';'))
  const ui = new UI(src)
  assert.ok(ui.texts().some(t => /^10:00 - /.test(t)))
  assert.ok(!ui.texts().includes('Day starts'), 'the adapter uses the shared form instead of a second time field')
  ui.send(ui.nodes.find(n => n.kind === 'timefield' && n.action === 'move' + publisher), 480)
  assert.ok(ui.texts().some(t => /^08:00 - /.test(t)))
}
assert.deepEqual([...bindPorts(['itinerary'])[0]], [['__PORT_deadline__', '-1'], ['__PORT_start__', '-1']])
for (const order of [[itinerary], [form('string'), itinerary]]) {
  const src = compose(order)
  assert.match(src, /let given: number = -1;/, 'an absent or wrongly typed writer uses the fallback')
  const ui = new UI(src)
  assert.ok(ui.texts().includes('Day starts'))
  assert.ok(ui.texts().some(t => /^09:00 - /.test(t)))
}

// every block's ports are real: a reads token occurs in its text, a writes ref is one of its own state fields
for (const f of fragments()) {
  const text = f.initStatements + f.initEntries + f.functions + f.viewBlock
  for (const port of f.ports) {
    if (port.dir === 'reads') {
      assert.ok(text.includes(port.ref), f.kind + ': reads token ' + port.ref + ' is not used')
      assert.ok(port.fallback.length > 0, f.kind + ': reads port ' + port.name + ' needs a fallback')
    } else {
      if (port.computed) { assert.ok(port.ref.includes('state') || port.ref.includes('IDX'), f.kind + ': computed port ' + port.name + ' has no expression'); continue }
      const field = f.stateFields.find(x => x.name === port.ref)
      assert.ok(field, f.kind + ': writes ' + port.name + ' names no state field ' + port.ref)
      assert.equal(field.type, port.type, f.kind + ': writes ' + port.name + ' type differs from its field')
    }
  }
}

// Computed ports are evaluated against the current state of the checklist, even when it follows the reader.
{
  const summary = spec('counts', [], '', '',
    'sections.push(ui.Text("body", ui.numberToString(__PORT_done__) + " of " + ui.numberToString(__PORT_total__)));',
    [new PortSpec('reads', 'done', 'number', '__PORT_done__', '0'), new PortSpec('reads', 'total', 'number', '__PORT_total__', '0')])
  const checklist = fragments().find(f => f.kind === 'checklist')
  const src = compose([summary, checklist])
  assert.match(src, /ui\.numberToString\(doneCount2\(state\)\)/)
  const ui = new UI(src)
  assert.ok(ui.texts().includes('0 of 3'))
  const toggle = index => ui.tap(ui.nodes.find(n => n.action === 'toggle2' && n.eventValue === index))
  toggle(0); toggle(2)
  assert.ok(ui.texts().includes('2 of 3'))
  assert.ok(new UI(compose([summary])).texts().includes('0 of 0'))
}
console.log('port-bind-check ok')
