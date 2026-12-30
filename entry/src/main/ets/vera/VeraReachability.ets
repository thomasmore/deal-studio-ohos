/** Bounded, deterministic UI exploration. A screen passes only after view() actually displays it.
 * No c_view_* calls, state injection, hidden handlers, network calls or model-authored test journeys.
 * Missing witnesses are repair diagnostics, not a claim of mathematical unreachability.
 */
import { VirtualMachine, deserializeVbc2, RuntimeValue, VeraNumberValue, VeraStringValue,
  VeraBooleanValue, VeraArrayValue, VeraObjectValue, encodeRuntimeValue, decodeRuntimeValue } from './VeraInterpreter'
import { UiHostEnvironment, VeraUiNode, decodeVeraUi } from './VeraUi'
import { pointerValue } from './VeraGfx'

const MAX_STATES: number = 192
const MAX_ACTIONS: number = 768
const MAX_DEPTH: number = 16
const MAX_STEPS: number = 2000000
const MAX_STATE_SIZE: number = 65536

/** Freeze the clock too: two runs of the same bytecode must explore the same states. */
class ReachHost extends UiHostEnvironment {
  invoke(module: string, name: string, args: RuntimeValue[], awaited: boolean): RuntimeValue {
    if (module === 'std/time') {
      switch (name) {
        case 'nowMillis': return new VeraNumberValue(1767268800000)
        case 'nowSeconds': return new VeraNumberValue(1767268800)
        case 'daysSinceEpoch': return new VeraNumberValue(20454)
        case 'millisOfDay': return new VeraNumberValue(43200000)
        case 'hourOfDay': return new VeraNumberValue(12)
        case 'minuteOfHour': return new VeraNumberValue(0)
        case 'weekday': return new VeraNumberValue(4)
        case 'dayOfMonth': return new VeraNumberValue(1)
        case 'monthOfYear': return new VeraNumberValue(1)
        case 'year': return new VeraNumberValue(2026)
      }
    }
    return super.invoke(module, name, args, awaited)
  }
}

class ReachState {
  state: RuntimeValue
  path: string[]
  constructor(state: RuntimeValue, path: string[]) { this.state = state; this.path = path }
}

export class ReachabilityResult {
  reached: string[] = []
  paths: string[] = []
  missing: string[] = []
  states: number = 0
  actions: number = 0
  steps: number = 0
  limits: string[] = []
  observations: string[] = []
  diagnostic: string = ''
}

function clone(value: RuntimeValue): RuntimeValue { return decodeRuntimeValue(encodeRuntimeValue(value)) }

/** Field insertion order is not application state. Sort it before deduplicating branches. */
function stateKey(value: RuntimeValue): string {
  if (value instanceof VeraObjectValue) {
    let names: string[] = []
    value.fields.forEach((_v: RuntimeValue, name: string) => { names.push(name) })
    names.sort()
    return JSON.stringify([value.classIdentity, names.map((name: string): string => JSON.stringify(name) + ':' + stateKey(value.fields.get(name)!))])
  }
  if (value instanceof VeraArrayValue) { return '[' + value.elements.map((v: RuntimeValue): string => stateKey(v)).join(',') + ']' }
  return JSON.stringify(encodeRuntimeValue(value))
}

/** Match native Tabs: only the selected child's controls are available. When(false) is already a spacer. */
function visible(roots: VeraUiNode[]): VeraUiNode[] {
  let out: VeraUiNode[] = []
  let visit = (node: VeraUiNode): void => {
    out.push(node)
    if (node.kind === 'tabs') {
      let index = Math.max(0, Math.min(Math.floor(node.eventValue), node.children.length - 1))
      if (index >= 0 && node.children[index] !== undefined) { visit(node.children[index]) }
    } else {
      for (let child of node.children) { visit(child) }
    }
  }
  for (let root of roots) { visit(root) }
  return out
}

function isInput(node: VeraUiNode): boolean {
  return ['field', 'numberfield', 'datefield', 'timefield', 'slider', 'select', 'toggle', 'checkbox'].indexOf(node.kind) >= 0
}

function isControl(node: VeraUiNode): boolean {
  if (!node.enabled || node.action.length === 0) { return false }
  // These components only render their action button when its label is nonempty.
  if ((node.kind === 'emptystate' || node.kind === 'insetbanner') && node.value.length === 0) { return false }
  return isInput(node) || ['button', 'cell', 'listitem', 'numberlistitem', 'emptystate', 'insetbanner',
    'backhandler', 'tabs', 'path', 'iconbutton', 'timelineitem'].indexOf(node.kind) >= 0
}

function inputValue(node: VeraUiNode): RuntimeValue {
  if (node.kind === 'field') {
    let text = node.value.length > 0 ? node.value : (node.email || node.keyboardType === 'email' ? 'test@example.com' : '12')
    while (text.length < Math.min(node.minLength, 128)) { text += '1' }
    if (node.maxLength >= 0) { text = text.substring(0, node.maxLength) }
    return new VeraStringValue(text)
  }
  if (node.kind === 'toggle' || node.kind === 'checkbox') { return new VeraBooleanValue(!node.checked) }
  if (node.kind === 'select') { return new VeraNumberValue(0) }
  if (node.kind === 'datefield') { return new VeraNumberValue(node.numberValue || 20454) }
  if (node.kind === 'timefield') { return new VeraNumberValue(node.numberValue || 720) }
  return new VeraNumberValue(Math.max(node.minimum, Math.min(node.maximum, node.kind === 'slider' ? 1 : (node.numberValue || 1))))
}

function note(result: ReachabilityResult, text: string): void {
  if (result.observations.indexOf(text) < 0) {
    result.observations.push(text)
    if (result.observations.length > 12) { result.observations.shift() }
  }
}

function touchableSurface(node: VeraUiNode): boolean {
  return node.kind === 'surface' && node.value.startsWith('c_') && node.minimum > 0 && node.maximum > 0
}

class ClockTap {
  node: VeraUiNode
  x: number
  y: number
  name: string
  constructor(node: VeraUiNode, fraction: number = 0) {
    this.node = node
    this.x = node.minimum * fraction
    this.y = node.maximum * fraction
    this.name = node.kind === 'surface' ? node.value + '(' + this.x.toString() + ',' + this.y.toString() + ')' :
      node.action + '(' + node.eventValue.toString() + ')'
  }
}

function clockTaps(nodes: VeraUiNode[]): ClockTap[] {
  let taps: ClockTap[] = []
  for (let node of nodes) {
    if (touchableSurface(node)) {
      // Opposite quarters cover both horizontal and vertical pairs.
      taps.push(new ClockTap(node, 0.25), new ClockTap(node, 0.75))
    } else if (node.action.startsWith('c_') &&
      ['button', 'cell', 'iconbutton', 'listitem', 'numberlistitem'].indexOf(node.kind) >= 0) {
      taps.push(new ClockTap(node))
    }
    if (taps.length >= 4) { break }
  }
  return taps.slice(0, 4)
}

/**
 * Follow the built-in Start, its ticker and up to two taps on the rendered controls. Probe two points
 * on a touch surface and distinguish a frame's effect from a tap's. A disabled or unchanged control
 * may legitimately need more time or an input first, so these are observations for the semantic check.
 * Effects stay disabled. A probe that traps or runs out of budget is not evidence of broken controls.
 */
export function clockControlObservations(vbc2: string): string[] {
  let host = new ReachHost()
  let vm = new VirtualMachine(deserializeVbc2(vbc2), host, 100000)
  let steps = 0
  let run = (name: string, args: RuntimeValue[]): RuntimeValue => {
    if (steps >= 500000) { throw new Error('Clock observation budget') }
    try { return vm.execute(name, args) } finally { steps += vm.stepsExecuted() }
  }
  let draw = (state: RuntimeValue): VeraUiNode[] => visible(decodeVeraUi(run('view', [clone(state)])))
  let tick = (state: RuntimeValue): RuntimeValue => {
    let node = draw(state).find((n: VeraUiNode): boolean => n.kind === 'ticker' && n.tickerId === 'clock' &&
      n.action === 'onTick' && n.checked && n.minimum > 0)
    if (node === undefined) { return state }
    return run(node.action, [clone(state), new VeraNumberValue(node.minimum)])
  }
  let press = (state: RuntimeValue, tap: ClockTap): RuntimeValue => {
    let node = tap.node
    if (node.kind !== 'surface') {
      return run(node.action, [clone(state), new VeraNumberValue(node.eventValue)])
    }
    let down = run(node.value, [clone(state), pointerValue('down', 0, tap.x, tap.y)])
    let present = draw(down).some((n: VeraUiNode): boolean =>
      touchableSurface(n) && n.enabled && n.value === node.value && n.label === node.label)
    if (!present) { return down }
    return run(node.value, [down, pointerValue('up', 0, tap.x, tap.y)])
  }
  let observations: string[] = []
  let inspect = (prepare: () => RuntimeValue, path: string, branch: boolean): void => {
    let state: RuntimeValue
    let nodes: VeraUiNode[]
    let before: string
    try {
      state = prepare()
      nodes = draw(state)
      before = stateKey(state)
    } catch (_e) {
      observations.push(path + ': not observed')
      return
    }
    let statuses: string[] = []
    let surface = nodes.find((n: VeraUiNode): boolean => touchableSurface(n) && n.action.startsWith('c_'))
    if (surface !== undefined) {
      let label = surface.action + '(16)'
      try {
        let next = run(surface.action, [clone(state), new VeraNumberValue(16)])
        let nextKey = stateKey(next)
        let nextNodes = draw(next)
        statuses.push(label + (nextKey !== before ? ' changed state' : ' left state unchanged'))
        state = next
        nodes = nextNodes
        before = nextKey
      } catch (_e) {
        // If the frame or its redraw fails, use the last successfully rendered state for the taps.
        statuses.push(label + ' not observed')
      }
    }
    let taps = clockTaps(nodes)
    if (taps.length === 0 && statuses.length === 0) { return }
    if (before.length > MAX_STATE_SIZE) {
      observations.push(path + ': not observed')
      return
    }
    let remaining = branch ? 2 : 0
    let index = observations.length
    observations.push('')
    for (let tap of taps) {
      if (!tap.node.enabled) { statuses.push(tap.name + ' disabled'); continue }
      let after: RuntimeValue
      let changed: boolean
      try {
        after = press(state, tap)
        changed = stateKey(after) !== before
      } catch (_e) {
        statuses.push(tap.name + ' not observed')
        continue
      }
      statuses.push(tap.name + (changed ? ' changed state' : ' left state unchanged'))
      if (changed && remaining > 0) {
        remaining--
        inspect((): RuntimeValue => tick(after), path + ' -> ' + tap.name, false)
      }
    }
    observations[index] = path + ': ' + statuses.join(', ')
  }
  let initial: RuntimeValue
  let nodes: VeraUiNode[]
  try {
    initial = run('init', [])
    nodes = draw(initial)
  } catch (_e) {
    return ['init: not observed']
  }
  let start = nodes.find((n: VeraUiNode): boolean => n.kind === 'button' && n.action === 'onStart' && n.enabled)
  if (start === undefined) { return [] }
  if (nodes.some(touchableSurface)) { inspect((): RuntimeValue => initial, 'idle', false) }
  const action = start.action
  const eventValue = start.eventValue
  inspect((): RuntimeValue => tick(run(action, [initial, new VeraNumberValue(eventValue)])), 'onStart', true)
  return observations
}

/** Runs on fresh disposable state; every branch is deep-cloned, including apps that mutate arrays in place. */
export function checkScreenReachability(vbc2: string, screens: string[]): ReachabilityResult {
  let result = new ReachabilityResult()
  if (screens.length < 2) { return result }
  let host = new ReachHost()
  let vm = new VirtualMachine(deserializeVbc2(vbc2), host, 100000)
  let queue: ReachState[] = []
  let seen = new Set<string>()
  let run = (name: string, args: RuntimeValue[]): RuntimeValue => {
    try { return vm.execute(name, args) } finally { result.steps += vm.stepsExecuted() }
  }
  let draw = (state: RuntimeValue): VeraUiNode[] => visible(decodeVeraUi(run('view', [clone(state)])))
  let enqueue = (state: RuntimeValue, path: string[]): void => {
    let key = stateKey(state)
    if (key.length > MAX_STATE_SIZE) { if (result.limits.indexOf('state size') < 0) { result.limits.push('state size') }; return }
    if (seen.has(key)) { return }
    if (queue.length >= MAX_STATES) { if (result.limits.indexOf('states') < 0) { result.limits.push('states') }; return }
    seen.add(key); queue.push(new ReachState(state, path))
  }
  let act = (state: RuntimeValue, node: VeraUiNode, value: RuntimeValue): RuntimeValue => {
    result.actions++
    host.effectsAllowed = true
    try {
      let next = run(node.action, [clone(state), value])
      if (host.pendingEffects.length > 0) { note(result, node.action + ' requested an external effect (not executed)') }
      return next
    } finally { host.effectsAllowed = false; host.pendingEffects = [] }
  }
  try {
    enqueue(run('init', []), [])
    for (let index = 0; index < queue.length && result.actions < MAX_ACTIONS && result.steps < MAX_STEPS; index++) {
      let current = queue[index]
      result.states++
      let nodes: VeraUiNode[]
      try { nodes = draw(current.state) } catch (e) { note(result, 'view: ' + (e as Error).message); continue }
      for (let node of nodes) {
        if (node.kind !== 'screen') { continue }
        for (let id of screens) {
          if ((node.screenId === id || node.screenId.startsWith(id + ':')) && result.reached.indexOf(id) < 0) {
            result.reached.push(id); result.paths.push(id + ': ' + (current.path.length > 0 ? current.path.join(' -> ') : 'init'))
          }
        }
      }
      if (result.reached.length === screens.length) { return result }
      if (current.path.length >= MAX_DEPTH) { if (result.limits.indexOf('depth') < 0) { result.limits.push('depth') }; continue }
      // One deterministic form-fill shortcut avoids exploring every permutation of independent field edits.
      // Each setter still comes from a fresh render; hidden/disappearing fields are never invoked.
      let filled = clone(current.state)
      let filledNames: string[] = []
      let inputs = nodes.filter((n: VeraUiNode): boolean => isInput(n) && n.enabled && n.action.length > 0)
      for (let input of inputs) {
        if (result.actions >= MAX_ACTIONS || result.steps >= MAX_STEPS) { break }
        try {
          let live = draw(filled).find((n: VeraUiNode): boolean => n.kind === input.kind && n.action === input.action && n.enabled)
          if (live === undefined) { continue }
          filled = act(filled, live, inputValue(live)); filledNames.push(live.action)
        } catch (e) { note(result, input.action + ': ' + (e as Error).message) }
      }
      if (filledNames.length > 0) { enqueue(filled, current.path.concat(['fill(' + filledNames.join(', ') + ')'])) }
      let choices = nodes.filter((n: VeraUiNode): boolean => isControl(n))
      let tried = new Set<string>()
      for (let node of choices) {
        let values: RuntimeValue[] = [isInput(node) ? inputValue(node) : new VeraNumberValue(node.eventValue)]
        if (node.kind === 'tabs' || node.kind === 'select') {
          values = node.options.map((_s: string, i: number): RuntimeValue => new VeraNumberValue(i))
        }
        for (let value of values) {
          if (result.actions >= MAX_ACTIONS || result.steps >= MAX_STEPS) { break }
          let label = node.action + '(' + JSON.stringify(encodeRuntimeValue(value)) + ')'
          if (tried.has(label)) { continue }
          tried.add(label)
          try {
            let next = act(current.state, node, value)
            if (!isInput(node) && stateKey(next) === stateKey(current.state)) { note(result, label + ' left state unchanged') }
            enqueue(next, current.path.concat([label]))
          } catch (e) { note(result, label + ': ' + (e as Error).message) }
        }
      }
    }
  } catch (e) { note(result, (e as Error).message) }
  if (result.actions >= MAX_ACTIONS) { result.limits.push('actions') }
  if (result.steps >= MAX_STEPS) { result.limits.push('VM steps') }
  result.missing = screens.filter((id: string): boolean => result.reached.indexOf(id) < 0)
  result.diagnostic = 'Screen reachability check failed. No executed UI path reached: ' + result.missing.join(', ') +
    '. Reached: ' + result.reached.join(', ') + '. Explored ' + result.states.toString() + ' states and ' + result.actions.toString() + ' actions.' +
    '\n' + result.paths.join('\n') + '\nObserved: ' + result.observations.join('; ') +
    (result.limits.length > 0 ? '\nSearch limits: ' + result.limits.join(', ') : '') +
    '\nRepair the actual navigation controls and their payloads. Row/action IDs must match stored record IDs; do not convert prefixed string IDs to numbers. ' +
    'Keep every planned screen and requested function. Tests start from init(), fill visible inputs and execute only rendered callbacks with their real payloads; external effects are not executed.'
  return result
}
