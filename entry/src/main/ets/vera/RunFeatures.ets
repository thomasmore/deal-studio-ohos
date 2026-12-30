import { Block, Composition as SavedComposition, compositionFromJson } from './VeraComposition'
import { Binding, Composition, ListField, SketchList, barFraction, compositionParts } from './VeraCompose'
import { loadLayoutRecipe } from './LayoutRecipe'
import { FragmentSpec, StateFieldSpec, fragments, LIVE_KIND } from './VeraTemplates'

class Feature {
  constructor(key: string, text: string, details: string[]) {
    this.key = key
    this.text = text
    this.details = details
  }
  key: string
  text: string
  details: string[]
}

class Features {
  items: Feature[] = []
  add(key: string, text: string, details: string[] = []): void {
    this.items.push(new Feature(key, text, details))
  }
}

function cleanLabel(label: string): string {
  return label.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim()
}

function withLabel(text: string, label: string): string {
  let clean = cleanLabel(label)
  return clean.length > 0 ? text + ': ' + clean : text
}

function sameStrings(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value: string, i: number): boolean => value === b[i])
}

function samePart(saved: FragmentSpec, rendered: FragmentSpec): boolean {
  return saved.functions === rendered.functions && saved.viewBlock === rendered.viewBlock &&
    saved.initStatements === rendered.initStatements && saved.initEntries === rendered.initEntries &&
    saved.supportClass === rendered.supportClass && sameStrings(saved.imports, rendered.imports) &&
    saved.stateFields.length === rendered.stateFields.length &&
    saved.stateFields.every((f: StateFieldSpec, i: number): boolean =>
      f.name === rendered.stateFields[i].name && f.type === rendered.stateFields[i].type)
}

/** A valid recipe is not enough: its generated parts must still be the parts actually saved. */
function matchedRecipe(record: SavedComposition, live: Composition | null = null): Composition | null {
  // Calculators and clocks have no saved list recipe. Their resolved plan is available
  // during generation only. Require the same fragment match as a restored list.
  let recipe = record.layoutRecipe.length === 0 && live !== null && live.sketch.list === null ?
    live : loadLayoutRecipe(record.layoutRecipe)
  if (recipe === null) { return null }
  try {
    for (let part of compositionParts(recipe)) {
      let matches = record.blocks.filter((b: Block): boolean => b.kind === part.kind)
      if (matches.length !== 1) { return null }
      let literal = matches[0].literal
      if (literal === null || !samePart(literal, part)) { return null }
    }
    return recipe
  } catch (_e) { return null }
}

function fieldLabel(list: SketchList, id: string): string {
  return list.fields.find((field: ListField): boolean => field.id === id)?.label ?? ''
}

function fieldType(kind: string): string {
  if (kind === 'toggle') { return 'On/off' }
  if (kind === 'number') { return 'Number' }
  if (kind === 'date') { return 'Date' }
  if (kind === 'time') { return 'Time' }
  return 'Text'
}

function rowOperator(operation: string): string {
  switch (operation) {
    case 'multiply': return ' × '
    case 'divide': return ' ÷ '
    case 'subtract': return ' − '
    default: return ' + '
  }
}

function recordFeatures(comp: Composition, list: SketchList, out: Features): void {
  out.add('list', withLabel('Saved entries', list.label))
  for (let field of list.fields) {
    out.add('field.' + field.id, withLabel(fieldType(field.kind) + ' field', field.label))
  }
  let layout = comp.recordLayout
  if (layout === null) { return }
  out.add('edit', 'Edit saved entries')
  if (layout.details) {
    out.add('details', 'Open entry details')
  }
  const search = layout.search
  if (search.length > 0) {
    let searched = list.fields.filter((field: ListField): boolean => search.indexOf(field.id) >= 0)
    let labels = searched.map((field: ListField): string => cleanLabel(field.label)).filter((label: string): boolean => label.length > 0)
    out.add('search', withLabel('Search entries', labels.join(', ')), search.slice().sort())
  }
  if (layout.group) {
    let group = cleanLabel(fieldLabel(list, layout.group))
    let amount = cleanLabel(fieldLabel(list, layout.amount))
    let summary = layout.amount ? withLabel('Grouped totals', amount) : 'Grouped counts'
    let by = group.length > 0 ? ' by ' + group : ''
    if (layout.settle) {
      out.add('group', withLabel('Equal split and suggested transfers', group), [layout.group, layout.amount, amount, layout.roster])
    } else {
      out.add('group', summary + by, [layout.group, layout.amount])
    }
  }
  if (layout.adjust) {
    out.add('adjust', withLabel('Adjust an entry amount', fieldLabel(list, layout.adjust)), [layout.adjust])
  }
  if (layout.status) {
    out.add('status', withLabel('On/off counts and progress', fieldLabel(list, layout.status)), [layout.status])
  }
  if (layout.operation) {
    let numbers = list.fields.filter((field: ListField): boolean => field.kind === 'number')
    let reversed = layout.reverse && (layout.operation === 'subtract' || layout.operation === 'divide')
    let left = numbers[reversed ? 1 : 0]
    let right = numbers[reversed ? 0 : 1]
    let leftLabel = cleanLabel(left.label)
    let rightLabel = cleanLabel(right.label)
    let formula = leftLabel && rightLabel ? leftLabel + rowOperator(layout.operation) + rightLabel : ''
    let label = cleanLabel(layout.rowLabel)
    let detail = label && formula ? label + ' (' + formula + ')' : label || formula
    let signature = [layout.operation, left.id, right.id, layout.decimals.toString(), layout.suffix ? comp.inputs[0].id : '']
    out.add('calculation', withLabel('Row calculation', detail), signature)
    if (layout.total) { out.add('total', 'Sum of row results', signature) }
  }
  if (layout.order === 'high' || layout.order === 'low') {
    out.add('order', layout.order === 'high' ? 'Highest row result first' : 'Lowest row result first')
  } else if (layout.order) {
    let time = list.fields.find((field: ListField): boolean => field.kind === 'date' || field.kind === 'time')
    if (time !== undefined) {
      out.add('order', withLabel(layout.order === 'earliest' ? 'Earliest first' : 'Latest first', time.label), [time.id])
    }
  }
}

function bindingDetails(binding: Binding): string[] {
  return [binding.formula, binding.a, binding.b, binding.expr, binding.scale]
}

function recipeFeatures(comp: Composition, out: Features): void {
  let sketch = comp.sketch
  let list = sketch.list
  for (let input of comp.inputs) { out.add('input.' + input.id, withLabel('Input', input.label)) }
  if (list !== null) { recordFeatures(comp, list, out) }
  if (sketch.hasCountdown) {
    out.add('clock', withLabel('Countdown', sketch.countdown), [comp.countdownFrom, comp.countdownUnit])
  } else if (sketch.hasStopwatch) {
    out.add('clock', withLabel('Stopwatch', sketch.stopwatch))
  }
  // The hero renderer uses only the first visible hero. A progress choice for a value
  // that isn't a fraction or percent is rendered as an ordinary statistic or table row.
  let hero = false
  let table = false
  for (let v of sketch.values) {
    let binding = comp.bindings.get(v.id)
    if (v.hidden || binding === undefined) { continue }
    let presentation = 'Figure'
    if (binding.show === 'hero') {
      if (hero) { continue }
      hero = true
      presentation = 'Headline figure'
    } else if (binding.show === 'progress' && barFraction(v).length > 0) {
      presentation = 'Progress bar'
    } else if (comp.figures) {
      presentation = 'Figure in table'
      table = true
    }
    out.add('figure.' + v.id, withLabel(presentation, v.label),
      bindingDetails(binding).concat([v.format, v.unit, v.decimals.toString(), v.yesNo.toString()]))
  }
  if (comp.figures && !table) {
    // Constants referenced by a formula also get table rows, even when every result is a hero or bar.
    for (let binding of comp.bindings.values()) {
      table = table || sketch.constants.some(c => c.id === binding.a || c.id === binding.b || binding.reads.indexOf(c.id) >= 0)
    }
    if (table) { out.add('figureTable', 'Figures table') }
  }
}

function blockLabel(kind: string): string {
  switch (kind) {
    case 'checklist': return 'Checklist'
    case 'timer': return 'Countdown timer'
    case 'interval_timer': return 'Work and rest interval timer'
    case 'calendar_event': return 'Calendar event button'
    case 'reminders': return 'Reminders list'
    case 'due_items': return 'Due dates and days remaining'
    case 'progress_goal': return 'Goal progress counter'
    case 'note': return 'Editable note'
    case 'rating': return 'Rating control'
    case 'key_facts': return 'Key facts'
    case 'trend_chart': return 'Trend chart'
    case 'spotlight': return 'Spotlight card'
    case 'search_list': return 'Searchable list'
    case 'data_table': return 'Data table'
    case 'timeline': return 'Timeline'
    case 'bar_chart': return 'Bar chart'
    case 'itinerary': return 'Itinerary'
    case 'idea_deck': return 'Idea cards'
    case LIVE_KIND: return 'Live figures'
    default: return ''
  }
}

function blockFeatures(record: SavedComposition, out: Features): void {
  for (let b of record.blocks) {
    if (b.literal !== null) { continue }
    let label = blockLabel(b.kind)
    if (label.length === 0) { continue }
    out.add('block.' + b.kind, label)
    if (b.kind === 'interval_timer' && b.values.get('__SIGNAL_IDX__') === 'true') {
      out.add('intervalSignal', 'Vibration between timer phases')
    }
    if (b.kind === 'itinerary' && b.values.get('__NAVIGATE_IDX__') === 'true') {
      out.add('itineraryMaps', 'Directions for itinerary stops')
    }
    if (b.values.get('__CALENDAR_IDX__') === 'true') {
      if (b.kind === 'itinerary') { out.add('itineraryCalendar', 'Calendar actions for itinerary stops') }
      if (b.kind === 'reminders') { out.add('reminderCalendar', 'Schedule reminders in the calendar') }
    }
  }
}

/** Describe current saved capabilities, or additions and changes when the previous record is readable.
 * Nothing is inferred from requests, notices, row contents or arbitrary written code. A missing/stale
 * recipe on a previous composed screen leaves its layout changes unreported, not presumed new.
 */
export function runFeatures(metadata: string, previous: string, live: Composition | null = null): string[] {
  let current = readComposition(metadata)
  if (current === null) { return [] }
  let prior = readComposition(previous)
  let before = new Features()
  let after = new Features()
  let recipe = matchedRecipe(current, live)
  if (recipe !== null) {
    let oldRecipe = prior !== null ? matchedRecipe(prior) : null
    if (oldRecipe !== null) { recipeFeatures(oldRecipe, before) }
    if (oldRecipe !== null || prior === null || !prior.blocks.some((b: Block): boolean => b.kind === 'screen' && b.literal !== null)) {
      recipeFeatures(recipe, after)
    }
  }
  if (prior !== null) { blockFeatures(prior, before) }
  blockFeatures(current, after)
  let lines: string[] = []
  let reported = new Set<string>()
  for (let feature of after.items) {
    if (reported.has(feature.text)) { continue }
    let unchanged = before.items.some((old: Feature): boolean => old.key === feature.key && old.text === feature.text &&
      sameStrings(old.details, feature.details))
    if (!unchanged) {
      reported.add(feature.text)
      lines.push(feature.text)
    }
  }
  return lines
}

function readComposition(metadata: string): SavedComposition | null {
  return typeof metadata === 'string' ? compositionFromJson(metadata) : null
}

/** Token comparison ignores comments and formatting, but keeps string literals intact. */
function codeTokens(source: string): string[] {
  let pattern = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|[A-Za-z_][A-Za-z_0-9]*|\d+(?:\.\d+)?|[^\s]/g
  let tokens: string[] = []
  let match = pattern.exec(source)
  while (match !== null) {
    let token = match[0]
    if (!token.startsWith('//') && !token.startsWith('/*')) { tokens.push(token) }
    match = pattern.exec(source)
  }
  return tokens
}

function hasStatements(tokens: string[]): boolean {
  // A quoted body, comment, or set of empty braces is not a statement.
  return tokens.some((token: string): boolean => /^[A-Za-z_][A-Za-z_0-9]*$/.test(token))
}

function customSection(spec: FragmentSpec): boolean {
  if (hasStatements(codeTokens(spec.viewBlock)) || hasStatements(codeTokens(spec.initStatements)) ||
      hasStatements(codeTokens(spec.initEntries))) { return true }
  // Skip function signatures; consider the tokens inside their bodies instead.
  let depth = 0
  for (let token of codeTokens(spec.functions)) {
    if (token === '{') { depth++ }
    else if (token === '}') { depth-- }
    else if (depth > 0 && /^[A-Za-z_][A-Za-z_0-9]*$/.test(token)) { return true }
  }
  return false
}

/** True for a saved flat composition with both a deterministic renderer and written code.
 * Only real code slots are inspected, never catalogue values or notice text. This is a structural
 * check, not a proof of reachability or semantic novelty. Source-only, repaired and multi-view
 * programs without saved composition metadata cannot be classified here.
 */
export function hybridComposition(metadata: string): boolean {
  let record = readComposition(metadata)
  if (record === null) { return false }
  let catalogue = fragments()
  let deterministic = false
  let written = false
  for (let b of record.blocks) {
    let literal = b.literal
    if (literal !== null) {
      if (b.kind === 'custom') { written = written || customSection(literal) }
      // The composer's helpers exist even for an empty sketch. Its actual UI lives in these parts.
      if (b.kind === 'screen' || b.kind === 'settings') {
        deterministic = deterministic || hasStatements(codeTokens(literal.viewBlock))
      }
    } else {
      let spec = catalogue.find((f: FragmentSpec): boolean => f.kind === b.kind)
      if (spec === undefined) { continue }
      deterministic = true
      for (let hole of spec.holes) {
        let body = b.holes.get(hole.key)
        if (!hole.byModel || body === undefined) { continue }
        let tokens = codeTokens(body).filter((token: string): boolean => token !== ';')
        let defaults = codeTokens(hole.defaultBody).filter((token: string): boolean => token !== ';')
        if (hasStatements(tokens) && !sameStrings(tokens, defaults)) { written = true }
      }
    }
    if (written && deterministic) { return true }
  }
  return false
}
