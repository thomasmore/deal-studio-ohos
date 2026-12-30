/** A resolved, flat composition, not a request, selector reply or rendered program. */
import { encodeDataValue, decodeDataValue } from './DataValue'
import { Binding, Composition, ListField, Replaced, Sketch, SketchConstant, SketchEvent, SketchInput,
  SketchList, SketchLive, SketchOption, SketchValue, compositionBlocks } from './VeraCompose'
import { RecordLayout } from './RecordLayout'
import { parseErrorOf } from './VeraCompiler'

const VERSION: number = 1
const MAX_RECIPE: number = 128 * 1024

type Data = Object | null

function requireRecipe(ok: boolean): void {
  if (!ok) { throw new Error('Invalid layout recipe') }
}

function objectData(raw: Data): Record<string, Data> {
  requireRecipe(raw !== null && typeof raw === 'object' && !Array.isArray(raw) && !(raw instanceof Map))
  return raw as Record<string, Data>
}

function textData(raw: Data): string {
  requireRecipe(typeof raw === 'string')
  return raw as string
}

function numberData(raw: Data): number {
  requireRecipe(typeof raw === 'number')
  return raw as number
}

function arrayData<T>(raw: Data, read: (item: Data) => T): T[] {
  requireRecipe(Array.isArray(raw))
  return (raw as Data[]).map(read)
}

function mapData<T>(raw: Data, read: (item: Data) => T): Map<string, T> {
  requireRecipe(raw instanceof Map)
  let out = new Map<string, T>()
  let source = raw as Map<string, Data>
  source.forEach((value: Data, key: string): void => { out.set(textData(key), read(value)) })
  return out
}

function oneOf(value: string, choices: string[]): string {
  requireRecipe(choices.indexOf(value) >= 0)
  return value
}

function name(value: string): string {
  requireRecipe(/^[A-Za-z_][A-Za-z0-9_]*$/.test(value))
  return value
}

class Fields {
  private data: Record<string, Data>
  constructor(raw: Data) { this.data = objectData(raw) }
  get(key: string): Data { return this.data[key] }
  text(key: string): string { return textData(this.get(key)) }
  id(key: string): string { return name(this.text(key)) }
  flag(key: string): boolean {
    let raw = this.get(key)
    requireRecipe(typeof raw === 'boolean')
    return raw as boolean
  }
  number(key: string, allowNaN: boolean = false): number {
    let n = numberData(this.get(key))
    requireRecipe(Number.isFinite(n) || (allowNaN && Number.isNaN(n)))
    return n
  }
  decimals(): number {
    let n = this.number('decimals')
    requireRecipe(Number.isInteger(n) && n >= -1 && n <= 6)
    return n
  }
  array<T>(key: string, read: (item: Data) => T): T[] { return arrayData<T>(this.get(key), read) }
  texts(key: string): string[] { return this.array<string>(key, textData) }
  map<T>(key: string, read: (item: Data) => T): Map<string, T> { return mapData<T>(this.get(key), read) }
  textMap(key: string): Map<string, string> { return this.map<string>(key, textData) }
}

function option(raw: Data): SketchOption {
  let f = new Fields(raw)
  let out = new SketchOption()
  out.label = f.text('label'); out.value = f.number('value')
  return out
}

function input(raw: Data): SketchInput {
  let f = new Fields(raw)
  let out = new SketchInput()
  out.id = f.id('id'); out.label = f.text('label')
  out.kind = oneOf(f.text('kind'), ['amount', 'percent', 'count', 'choice', 'toggle', 'text', 'time'])
  out.min = f.number('min'); out.max = f.number('max'); out.value = f.number('value')
  out.unit = f.text('unit'); out.measure = f.text('measure'); out.setting = f.flag('setting')
  out.options = f.array<SketchOption>('options', option)
  requireRecipe(out.kind !== 'choice' || (Number.isInteger(out.value) && out.value >= 0 && out.value < out.options.length))
  return out
}

function constant(raw: Data): SketchConstant {
  let f = new Fields(raw)
  let out = new SketchConstant()
  out.id = f.id('id'); out.label = f.text('label'); out.value = f.number('value'); out.measure = f.text('measure')
  return out
}

function value(raw: Data): SketchValue {
  let f = new Fields(raw)
  let out = new SketchValue()
  out.id = f.id('id'); out.label = f.text('label'); out.means = f.text('means')
  out.format = oneOf(f.text('format'), ['money', 'percent', 'count', 'seconds', 'minutes', 'clock', 'fraction', 'plain'])
  out.unit = f.text('unit'); out.decimals = f.decimals(); out.formula = f.text('formula')
  out.given = f.map<number>('given', numberData); out.result = f.number('result', true)
  out.hidden = f.flag('hidden'); out.yesNo = f.flag('yesNo')
  return out
}

function event(raw: Data): SketchEvent {
  let f = new Fields(raw)
  let out = new SketchEvent()
  out.id = f.text('id'); out.when = f.text('when'); out.what = f.text('what'); out.asked = f.flag('asked')
  return out
}

function live(raw: Data): SketchLive {
  let f = new Fields(raw)
  let out = new SketchLive()
  out.id = f.id('id'); out.label = f.text('label'); out.means = f.text('means')
  out.unit = f.text('unit'); out.measure = f.text('measure'); out.query = f.text('query')
  return out
}

function field(raw: Data): ListField {
  let f = new Fields(raw)
  let out = new ListField()
  out.id = f.id('id'); out.label = f.text('label')
  out.kind = oneOf(f.text('kind'), ['text', 'number', 'time', 'date', 'toggle'])
  out.measure = f.text('measure'); out.unit = f.text('unit'); out.decimals = f.decimals()
  out.value = f.number('value'); out.seed = f.number('seed', true)
  out.appended = f.flag('appended')
  return out
}

function unique(ids: string[]): void {
  requireRecipe(new Set<string>(ids).size === ids.length)
}

function sketch(raw: Data): Sketch {
  let f = new Fields(raw)
  let out = new Sketch()
  out.title = f.text('title'); out.eyebrow = f.text('eyebrow'); out.subtitle = f.text('subtitle')
  out.inputs = f.array<SketchInput>('inputs', input); out.constants = f.array<SketchConstant>('constants', constant)
  out.values = f.array<SketchValue>('values', value); out.events = f.array<SketchEvent>('events', event)
  out.live = f.array<SketchLive>('live', live); out.ready = f.texts('ready'); out.other = f.texts('other')
  out.countdown = f.text('countdown'); out.hasCountdown = f.flag('hasCountdown')
  out.countdownLength = f.text('countdownLength'); out.stopwatch = f.text('stopwatch'); out.hasStopwatch = f.flag('hasStopwatch')
  requireRecipe(!(out.hasCountdown && out.hasStopwatch))
  let rawList = f.get('list')
  if (rawList !== null) {
    let list = new Fields(rawList)
    let rows = new SketchList()
    rows.label = list.text('label'); rows.fields = list.array<ListField>('fields', field)
    unique(rows.fields.map((x: ListField): string => x.id))
    requireRecipe(rows.fields.every((x: ListField): boolean => ['minute', 'status', 'number', 'string', 'boolean'].indexOf(x.id) < 0))
    out.list = rows
  }
  return out
}

function binding(raw: Data): Binding {
  let f = new Fields(raw)
  let out = new Binding()
  out.formula = oneOf(f.text('formula'), ['written', 'copy', 'round_up', 'add', 'subtract', 'multiply', 'divide',
    'divide_up', 'percent_of', 'add_percent', 'subtract_percent', 'ratio_percent'])
  out.a = f.text('a'); out.b = f.text('b'); out.expr = f.text('expr'); out.reads = f.texts('reads').map(name)
  out.show = oneOf(f.text('show'), ['stat', 'hero', 'progress'])
  out.scale = oneOf(f.text('scale'), ['', ' * 60', ' / 60'])
  if (out.a) { name(out.a) }
  if (out.b) { name(out.b) }
  if (out.formula === 'written') {
    // Binding.expr is emitted as an expression by VeraCompose. Keep it byte-for-byte;
    // this is a shape check, not a substitute for matching the saved literals.
    requireRecipe(/^[A-Za-z0-9_., ()+*/%<>=!-]+$/.test(out.expr) && !/\/\/|\/\*/.test(out.expr) &&
      parseErrorOf('function recipeValue(): number { return ' + out.expr + '; }') === '')
  } else {
    requireRecipe(out.a.length > 0 && (out.b.length > 0 || out.formula === 'copy' || out.formula === 'round_up'))
    requireRecipe(out.expr === '' && out.reads.length === 0)
  }
  return out
}

function records(raw: Data, list: SketchList | null, inputs: SketchInput[]): RecordLayout | null {
  if (raw === null) { return null }
  if (list === null || list.fields.length === 0) { throw new Error('Missing layout records') }
  let f = new Fields(raw)
  let out = new RecordLayout()
  out.details = f.flag('details'); out.search = f.texts('search'); out.group = f.text('group'); out.amount = f.text('amount')
  out.settle = f.flag('settle'); out.roster = f.text('roster'); out.adjust = f.text('adjust'); out.status = f.text('status')
  out.operation = oneOf(f.text('operation'), ['', 'multiply', 'add', 'subtract', 'divide'])
  out.order = oneOf(f.text('order'), ['', 'earliest', 'latest', 'high', 'low'])
  out.reverse = f.flag('reverse'); out.total = f.flag('total'); out.suffix = f.flag('suffix')
  out.rowLabel = f.text('rowLabel'); out.decimals = f.decimals()
  let kind = (id: string): string => list.fields.find((x: ListField): boolean => x.id === id)?.kind ?? ''
  let numeric = list.fields.filter((x: ListField): boolean => x.kind === 'number').length
  let times = list.fields.filter((x: ListField): boolean => x.kind === 'date' || x.kind === 'time').length
  unique(out.search)
  requireRecipe(out.search.every((id: string): boolean => kind(id) === 'text') &&
    (!out.group || kind(out.group) === 'text') && (!out.amount || (out.group.length > 0 && kind(out.amount) === 'number')) &&
    (!out.settle || out.amount.length > 0) && (!out.adjust || kind(out.adjust) === 'number') && (!out.status || kind(out.status) === 'toggle') &&
    (!out.roster || (out.settle && inputs.some((x: SketchInput): boolean => x.id === out.roster))) &&
    (!out.operation || numeric === 2) && (!(out.total || out.suffix || out.reverse || out.rowLabel) || out.operation.length > 0) &&
    (!out.suffix || (inputs.length === 1 && inputs[0].kind === 'text')) &&
    ((out.order !== 'high' && out.order !== 'low') || out.operation.length > 0) &&
    ((out.order !== 'earliest' && out.order !== 'latest') || times === 1))
  if (out.suffix) { out.suffixInput = inputs[0].id }
  return out
}

function replacement(raw: Data): Replaced {
  let f = new Fields(raw)
  return new Replaced(f.text('kind'), f.text('need'), f.text('detail'))
}

function eventBindings(comp: Composition): void {
  unique(comp.events.map((e: SketchEvent): string => name(e.id)))
  requireRecipe(comp.effects.size === comp.events.length && comp.moments.size === comp.events.length &&
    comp.args.size === comp.events.length)
  for (let e of comp.events) {
    let effect = oneOf(comp.effects.get(e.id) ?? '', ['vibrate', 'beep', 'calendar_add', 'calendar_clear', 'calendar_open', 'navigate'])
    let moment = oneOf(comp.moments.get(e.id) ?? '', ['countdown_end', 'entry_added', 'row_button', 'button'])
    let args = comp.args.get(e.id)
    if (args === undefined) { throw new Error('Missing layout effect arguments') }
    let params = effect === 'calendar_add' ? ['title', 'time', 'repeat', 'remind'] :
      (effect === 'navigate' ? ['place', 'latitude', 'longitude'] : [])
    requireRecipe(args.size === params.length)
    for (let param of params) {
      let source = args.get(param) ?? ''
      let parts = source.split('.')
      requireRecipe(parts.length === 2)
      let id = name(parts[1])
      let from = parts[0]
      if (from === 'entry') {
        requireRecipe((moment === 'entry_added' || moment === 'row_button') &&
          comp.sketch.list?.fields.some((x: ListField): boolean => x.id === id) === true)
      } else if (from === 'input') {
        requireRecipe(comp.inputs.some((x: SketchInput): boolean => x.id === id))
      } else if (from === 'const') {
        requireRecipe(comp.sketch.constants.some((x: SketchConstant): boolean => x.id === id))
      } else {
        requireRecipe(from === 'fixed' && ['blank', 'title', 'once', 'daily', 'zero', 'none'].indexOf(id) >= 0)
      }
    }
    requireRecipe((moment !== 'countdown_end' || comp.sketch.hasCountdown) &&
      ((moment !== 'entry_added' && moment !== 'row_button') || comp.sketch.list !== null))
  }
}

// The same projection admits only resolved data when saving and constructs real class instances when loading.
function project(raw: Data): Composition {
  let f = new Fields(raw)
  let s = sketch(f.get('sketch'))
  let out = new Composition(s)
  out.inputs = f.array<SketchInput>('inputs', input); out.events = f.array<SketchEvent>('events', event)
  out.recordLayout = records(f.get('recordLayout'), s.list, out.inputs)
  out.recordFigures = f.map<SketchValue>('recordFigures', value)
  out.deadline = f.text('deadline'); out.widgets = f.textMap('widgets')
  out.theme = oneOf(f.text('theme'), ['clean', 'soft', 'expressive', 'technical', 'playful'])
  out.bindings = f.map<Binding>('bindings', binding)
  out.countdownFrom = f.text('countdownFrom'); out.countdownUnit = oneOf(f.text('countdownUnit'), ['', 'seconds', 'minutes', 'hours'])
  out.effects = f.textMap('effects'); out.moments = f.textMap('moments')
  out.args = f.map<Map<string, string>>('args', (item: Data): Map<string, string> => mapData<string>(item, textData))
  out.figures = f.flag('figures'); out.realData = f.flag('realData')
  out.blocks = f.texts('blocks'); out.live = f.array<SketchLive>('live', live)
  out.layoutValues = f.array<Map<string, string>>('layoutValues', (item: Data): Map<string, string> => mapData<string>(item, textData))
  out.custom = f.texts('custom'); out.customReads = f.texts('customReads'); out.phoneNeeds = f.texts('phoneNeeds')
  out.workedNeeds = f.texts('workedNeeds')
  out.customEffects = f.textMap('customEffects'); out.unboundNeeds = f.texts('unboundNeeds')
  out.replaced = f.array<Replaced>('replaced', replacement)
  let names = out.inputs.map((x: SketchInput): string => x.id).concat(s.constants.map((x: SketchConstant): string => x.id),
    out.live.map((x: SketchLive): string => x.id))
  unique(names.concat(s.values.map((x: SketchValue): string => x.id)))
  if (s.hasCountdown) { names.push('remaining', 'elapsed', 'duration') }
  if (s.hasStopwatch) { names.push('elapsed') }
  if (s.list !== null) {
    names.push('entryCount', 'entryTotal')
    if (s.list.fields.filter((x: ListField): boolean => x.kind === 'number').length === 2) {
      names.push('entry_second_total', 'entry_product_total')
    }
  }
  requireRecipe(s.values.length === out.bindings.size)
  for (let v of s.values) {
    let b = out.bindings.get(v.id)
    if (b === undefined) { throw new Error('Missing layout binding') }
    let reads = b.formula === 'written' ? b.reads : [b.a, b.b].filter((id: string): boolean => id.length > 0)
    requireRecipe(reads.every((id: string): boolean => names.indexOf(id) >= 0))
    names.push(v.id)
  }
  eventBindings(out)
  if (out.deadline) { requireRecipe(out.bindings.has(out.deadline)) }
  if (s.hasCountdown) { requireRecipe(out.countdownFrom.length > 0 && names.indexOf(out.countdownFrom) >= 0) }
  if (out.countdownFrom) { name(out.countdownFrom) }
  requireRecipe(out.layoutValues.length <= out.blocks.length &&
    compositionBlocks(out).length === out.blocks.length)
  return out
}

function omit(raw: Data, keys: string[]): Record<string, Data> {
  let data = objectData(raw)
  let out: Record<string, Data> = {}
  for (let key of Object.keys(data)) {
    if (keys.indexOf(key) < 0) { out[key] = data[key] }
  }
  return out
}

function packed(comp: Composition): Record<string, Data> {
  let data = omit(encodeDataValue(comp), ['answers', 'dropped', 'defaulted', 'unusedInputCount', 'claimed',
    'claimedPhoneEffects', 'unbound', 'widget', 'provisional'])
  data['sketch'] = omit(data['sketch'], ['questions', 'liveCut'])
  // Keep the existing recipe format: the resolved suffix ID is derived after validation.
  if (data['recordLayout'] !== null) { data['recordLayout'] = omit(data['recordLayout'], ['covered', 'claims', 'suffixInput']) }
  return data
}

function recipeText(data: Record<string, Data>): string {
  let root: Record<string, Data> = { 'v': VERSION, 'comp': data }
  return JSON.stringify(root)
}

/** Guard the shared decoder before it recursively copies keys into plain objects. */
function checkTree(raw: Data, depth: number): void {
  requireRecipe(depth <= 16)
  if (raw === null || typeof raw !== 'object') { return }
  if (Array.isArray(raw)) {
    for (let item of raw as Data[]) { checkTree(item, depth + 1) }
    return
  }
  let data = objectData(raw)
  for (let key of Object.keys(data)) {
    requireRecipe(key !== '__proto__' && key !== 'constructor' && key !== 'prototype')
    checkTree(data[key], depth + 1)
  }
}

export function saveLayoutRecipe(comp: Composition): string {
  try {
    if (comp.widget || comp.provisional || comp.unbound.length > 0) { return '' }
    let data = packed(project(comp))
    checkTree(data, 0)
    let text = recipeText(data)
    return text.length <= MAX_RECIPE ? text : ''
  } catch (_e) { return '' }
}

export function loadLayoutRecipe(text: string): Composition | null {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_RECIPE) { return null }
  try {
    let root = objectData(JSON.parse(text) as Data)
    if (root['v'] !== VERSION || Object.keys(root).length !== 2) { return null }
    let data = objectData(root['comp'])
    checkTree(data, 0)
    let comp = project(decodeDataValue(data))
    // The recipe is opaque. Requiring the canonical wire form also rejects extra fields,
    // malformed codec tags and duplicate keys that decoding would normalize.
    return recipeText(packed(comp)) === text ? comp : null
  } catch (_e) { return null }
}
