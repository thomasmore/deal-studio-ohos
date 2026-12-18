'use strict'

// Host adapter: read only renderer-visible properties and dispatch the current node's own payload.
const {loadVera} = require('./source-loader')
const {compileVeraSource} = loadVera('VeraCompiler')
const {VirtualMachine, deserializeVbc2, encodeRuntimeValue, decodeRuntimeValue,
  VeraStringValue, VeraNumberValue} = loadVera('VeraInterpreter')
const {UiHostEnvironment, decodeVeraUi, formatVeraNumber, unitAfter} = loadVera('VeraUi')

class Unsupported extends Error {}
class Failure extends Error {}
const input = n => ['field', 'numberfield'].includes(n.kind)
const enabled = n => n.enabled && Boolean(n.action)
function displayed(n) {
  if (['backhandler', 'ticker', 'apptheme', 'tab-option'].includes(n.kind)) return []
  const texts = [n.text, n.label]
  if (!input(n) && !['world', 'surface', 'image', 'path'].includes(n.kind)) texts.push(n.value)
  if (['numbertext', 'numberstat', 'numberlistitem'].includes(n.kind)) texts.push(
    n.prefix + formatVeraNumber(n.numberValue, n.decimals, n.minimumDigits) + unitAfter(n.numberValue, n.suffix))
  return texts.filter(Boolean)
}
function flatten(nodes, parent = null, out = []) {
  for (const n of nodes) {
    out.push(n)
    n.parent = parent
    if (n.kind === 'tabs') {
      const chosen = Math.max(0, Math.min(n.children.length - 1, Math.floor(n.eventValue)))
      const options = n.options.map((text, i) => ({...n, kind: 'tab-option', text, eventValue: i, children: []}))
      n.children = [...options, ...n.children.slice(chosen, chosen + 1)]
    }
    flatten(n.children, n, out)
  }
  return out
}
class UI {
  constructor(source) {
    this.bytecode = deserializeVbc2(compileVeraSource(source).vbc2)
    this.start()
  }
  start(saved) {
    this.host = new UiHostEnvironment()
    this.vm = new VirtualMachine(this.bytecode, this.host)
    this.state = saved === undefined ? this.vm.execute('init') : decodeRuntimeValue(JSON.parse(saved))
    this.render()
  }
  reload() { this.start(JSON.stringify(encodeRuntimeValue(this.state))) }
  render() { this.nodes = flatten(decodeVeraUi(this.vm.execute('view', [this.state]))) }
  texts() { return this.nodes.flatMap(displayed) }
  summary() { return this.nodes.flatMap(n => displayed(n).length || n.action ? [{kind:n.kind,
    text: displayed(n).join(' | '), ...(n.action ? {action:n.action, enabled:n.enabled, payload:input(n) ? n.value : n.eventValue} : {})}] : []).slice(0, 40) }
  send(n, value) {
    if (!this.nodes.includes(n) || !enabled(n)) throw new Failure('Control is not wired and enabled in the current view')
    this.host.pendingEffects = []
    this.host.effectsAllowed = true
    try { this.state = this.vm.execute(n.action, [this.state, typeof value === 'string' ? new VeraStringValue(value) : new VeraNumberValue(value)]) }
    finally { this.host.effectsAllowed = false }
    if (this.host.pendingEffects.length) throw new Unsupported('Offline harness cannot deliver host effects: ' + this.host.pendingEffects.map(e => e.rawTarget).join(', '))
    this.render()
  }
  tap(n) { this.send(n, n.eventValue) }
  type(n, value) {
    if (n.kind !== 'field') {
      if (n.kind !== 'numberfield' || !Number.isFinite(Number(value))) throw new Unsupported('No host input adapter for ' + n.kind)
      value = Math.max(n.minimum, Math.min(n.maximum, Math.round(Number(value))))
      if (value === n.numberValue) return
    } else {
      if (value === n.value) return
      if (n.maxLength >= 0 && value.length > n.maxLength) throw new Failure(`${n.label} does not accept the frozen ${value.length}-character value`)
    }
    this.send(n, value)
  }
}
module.exports = {UI}
