/** One TypeSafe request, not a block selection or a patch language. Both layout.change
 * and layout.whole must name the SAME complete recipe (or decline). Jev judges prose;
 * the host checks agreement, confidence and membership, never interprets prose as code.
 * One recipe per turn, including the explicit bundles below. Rebuild the menu against
 * the same disposable composition. The caller owns migration, validation and commit. */
import { Composition, ListField, SketchList, barFraction, choice, hasClock } from './VeraCompose'
import { RecordLayout, RecordOptions, addCapabilities, readCapabilities, recordQuestions } from './RecordLayout'
import { SUMMARY_ROWS } from './RecordSummary'

class Menu {
  descriptions: Map<string, string> = new Map<string, string>()
  types: Map<string, string> = new Map<string, string>()
  actions: Map<string, () => void> = new Map<string, () => void>()

  offer(key: string, description: string, apply: () => void): void {
    this.descriptions.set(key, description)
    this.actions.set(key, apply)
  }
}

// Feed host-owned choices through the same field/operand decoder as initial composition.
function decode(schema: RecordOptions, question: string, choice: string): RecordLayout | null {
  let answers: Record<string, Object> = {}
  let base: Record<string, Object> = { 'choice': question === 'row.operation' ? 'computed' : 'editable', 'confidence': 1 }
  let vote: Record<string, Object> = { 'choice': choice, 'confidence': 1 }
  answers['record.layout'] = base
  answers[question] = vote
  let envelope: Record<string, Object> = { 'answers': answers }
  return readCapabilities(JSON.stringify(envelope), schema, 0, false, false)
}

function capabilities(menu: Menu, schema: RecordOptions, q: Record<string, Object>, r: RecordLayout, fixedSearch: boolean): void {
  menu.offer(r.details ? 'remove_details' : 'details', r.details ? 'Remove the separate detail view' :
    'Tap a row for a separate read-only view of all fields', () => { r.details = !r.details })
  if (!fixedSearch && r.search.length > 0) { menu.offer('remove_search', 'Remove search and match count', () => { r.search = [] }) }
  if (r.group && !r.settle) {
    menu.offer('remove_group', 'Remove grouped bars and their summary', () => { r.group = ''; r.amount = '' })
  }
  if (r.adjust) { menu.offer('remove_adjust', 'Remove the adjustment control', () => { r.adjust = '' }) }
  if (r.status) { menu.offer('remove_status', 'Remove status counts and progress, keep toggle', () => { r.status = '' }) }
  for (let feature of ['search', 'group', 'adjust', 'status']) {
    let key = 'record.' + feature
    let question = q[key] as Record<string, Object>
    if (!question || (feature === 'group' && r.settle) || (feature === 'search' && fixedSearch)) { continue }
    let options = question['criteria'] as Record<string, Object>
    for (let choice of Object.keys(options)) {
      if (choice === 'none' || choice.startsWith('split_')) { continue }
      let selected = decode(schema, key, choice)
      if (selected === null) { continue }
      let pick: RecordLayout = selected
      let name = feature + '_' + choice
      let text = options[choice] as string
      if (feature === 'search' && pick.search.join(',') !== r.search.join(',')) {
        let description = 'Case-insensitive substring search with match count: ' + text
        menu.offer(name, description, () => { r.search = pick.search })
        if (!r.details) {
          menu.offer(name + '_details', description + ' AND open full row details', () => { r.search = pick.search; r.details = true })
        }
      } else if (feature === 'group' && (pick.group !== r.group || pick.amount !== r.amount)) {
        menu.offer(name, text + ' (all rows, limit ' + SUMMARY_ROWS.toString() + ')', () => {
          r.group = pick.group
          r.amount = pick.amount
        })
      } else if (feature === 'adjust' && pick.adjust !== r.adjust) {
        menu.offer(name, 'Add or subtract a typed amount while editing ' + text, () => { r.adjust = pick.adjust })
      } else if (feature === 'status' && pick.status !== r.status) {
        menu.offer(name, 'On/off counts and progress for ' + text, () => { r.status = pick.status })
      }
    }
  }
}

function calculations(menu: Menu, schema: RecordOptions, q: Record<string, Object>, r: RecordLayout,
    time: string, comp: Composition): void {
  if (time) {
    for (let order of ['earliest', 'latest']) {
      if (order !== r.order) { menu.offer(order, 'Order by ' + time + ', ' + order + ' first', () => { r.order = order }) }
    }
  }
  let question = q['row.operation'] as Record<string, Object>
  if (!question) { return }
  let options = question['criteria'] as Record<string, Object>
  // Do not change an existing computed field's meaning, label, unit, total or sort key.
  // Do not add a competing aggregate beside existing (including hidden) planned figures.
  let canSum = comp.sketch.values.length === 0 && comp.recordFigures.size === 0
  if (r.operation) {
    if (r.total) { menu.offer('remove_total', 'Hide the sum of row results', () => { r.total = false }) }
    else if (canSum) { menu.offer('total', 'Show sum of existing row results', () => { r.total = true }) }
    for (let rank of ['high', 'low']) {
      if (r.order !== rank) {
        menu.offer(rank, 'Order by current unrounded result, ' + rank + ' first', () => { r.order = rank })
      }
    }
    if (!r.total && !r.suffix && !r.rowLabel && !comp.recordFigures.size && r.order !== 'high' && r.order !== 'low') {
      menu.offer('remove_result', 'Remove the computed row result only', () => { r.operation = ''; r.reverse = false })
    }
    return
  }
  for (let op of Object.keys(options)) {
    if (op === 'none') { continue }
    let selected = decode(schema, 'row.operation', op)
    if (selected === null || !selected.operation) { continue }
    let pick: RecordLayout = selected
    let show = (): void => { r.operation = pick.operation; r.reverse = pick.reverse; r.decimals = 2 }
    let text = 'Show per row: ' + (options[op] as string) + ' (2 decimals)'
    let name = 'row_' + op
    menu.offer(name, text, show)
    if (canSum) { menu.offer(name + '_total', text + ' AND sum results', () => { show(); r.total = true }) }
    if (pick.operation === 'divide') {
      for (let rank of ['high', 'low']) {
        menu.offer(name + '_' + rank, text + ' AND order by this unrounded ratio, ' + rank + ' first', () => {
          show()
          r.order = rank
        })
      }
    }
  }
}

// A label is data, never an id. Require exactly one literal in double quotes, with
// a deliberately small alphabet. Only Jev interprets the request, including the
// explicitly requested field type (layout.type, required whenever additions are offered).
function literal(ask: string): string {
  let parts = ask.split('"')
  if (parts.length !== 3) { return '' }
  let label = parts[1]
  if (!label || label.length > 40 || label.trim() !== label) { return '' }
  for (let i = 0; i < label.length; i++) {
    let c = label.charAt(i)
    if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
      (i > 0 && ((c >= '0' && c <= '9') || ' -_'.indexOf(c) >= 0)))) { return '' }
  }
  return label
}

function presentation(menu: Menu, comp: Composition, list: SketchList, ask: string, schema: RecordOptions): void {
  let s = comp.sketch
  let label = literal(ask)
  let labels = schema.labels.concat([list.label, s.title])
  for (let v of s.values) { labels.push(v.label) }
  if (labels.some((l: string): boolean => l.toLowerCase() === label.toLowerCase())) { label = '' }
  if (label) {
    menu.offer('rename_list', 'Rename list heading ' + list.label + ' to ' + label, () => { list.label = label })
    for (let i = 0; i < list.fields.length; i++) {
      let f = list.fields[i]
      menu.offer('rename_f' + i.toString(), 'Rename field ' + f.label + ' to ' + label, () => { f.label = label })
    }
    let id = 'addedField' + list.fields.length.toString()
    let reserved = schema.ids.concat(s.inputs.map(x => x.id), s.values.map(x => x.id), s.constants.map(x => x.id))
    if (list.fields.length < 6 && [id, 'draft_' + id, 'prior_' + id, 'typed_' + id].every((x: string): boolean => reserved.indexOf(x) < 0)) {
      for (let kind of ['text', 'number', 'toggle', 'date', 'time']) {
        if (kind === 'number' && schema.kinds.filter((k: string): boolean => k === kind).length === 2) { continue }
        if ((kind === 'date' || kind === 'time') && ['earliest', 'latest'].indexOf(comp.recordLayout?.order ?? '') >= 0) { continue }
        menu.types.set(kind, 'An explicitly requested new ' + kind + ' field named "' + label + '"')
        menu.offer('add_' + kind, 'Append one explicitly requested ' + kind + ' field named "' + label + '", no other changes', () => {
          let field = new ListField()
          field.id = id
          field.appended = true
          field.kind = kind
          field.label = label
          list.fields.push(field)
        })
      }
    }
  }
  // Hidden intermediates (including replaced search placeholders) are never candidates.
  let hero = s.values.some(v => !v.hidden && comp.bindings.get(v.id)?.show === 'hero')
  for (let i = 0; i < s.values.length; i++) {
    let v = s.values[i]
    const binding = comp.bindings.get(v.id)
    if (v.hidden || !binding) { continue }
    let key = 'figure_' + i.toString() + '_'
    if (label) { menu.offer(key + 'rename', 'Rename figure ' + v.label + ' to ' + label, () => { v.label = label }) }
    menu.offer(key + 'hide', 'Hide figure ' + v.label + ', preserving its calculation', () => { v.hidden = true })
    if (!hero) { menu.offer(key + 'hero', 'Make ' + v.label + ' the headline figure', () => { binding.show = 'hero' }) }
    if (binding.show !== 'stat') {
      menu.offer(key + 'stat', 'Show ' + v.label + (comp.figures ? ' as a table row' : ' as a regular statistic'), () => { binding.show = 'stat' })
    }
    if (barFraction(v) && binding.show !== 'progress') {
      menu.offer(key + 'progress', 'Show ' + v.label + ' as a progress bar', () => { binding.show = 'progress' })
    }
  }
}

function choices(ask: string, comp: Composition): Menu | null {
  let s = comp.sketch
  let list = s.list
  if (!ask.trim() || !list || !list.fields.length || list.fields.length > 6 || comp.widget || comp.provisional ||
    comp.blocks.length || comp.events.length || s.events.length || hasClock(s) ||
    s.values.some(v => !comp.bindings.has(v.id))) { return null }
  let schema = new RecordOptions()
  let numbers: string[] = [], times: string[] = []
  for (let f of list.fields) {
    if (!f.id || !f.label || schema.ids.indexOf(f.id) >= 0 || f.id.startsWith('typed_') || Number.isFinite(f.seed) ||
      ['number', 'text', 'date', 'time', 'toggle'].indexOf(f.kind) < 0) { return null }
    schema.ids.push(f.id)
    schema.labels.push(f.label)
    schema.kinds.push(f.kind)
    if (f.kind === 'number') { numbers.push(f.label) }
    if (f.kind === 'date' || f.kind === 'time') { times.push(f.label) }
  }
  let time = times.length === 1 ? times[0] : ''
  let old = comp.recordLayout
  if (old) {
    let kind = (id: string): string => schema.kinds[schema.ids.indexOf(id)] ?? ''
    if ((old.operation && numbers.length !== 2) || (!old.operation && (old.total || old.suffix || old.reverse || old.rowLabel)) ||
      ((old.order === 'high' || old.order === 'low') && !old.operation) ||
      ((old.order === 'earliest' || old.order === 'latest') && !time) ||
      (old.group && kind(old.group) !== 'text') || (old.amount && (!old.group || kind(old.amount) !== 'number')) ||
      (old.settle && !old.amount) || (old.adjust && kind(old.adjust) !== 'number') ||
      (old.status && kind(old.status) !== 'toggle') || old.search.some((id: string): boolean => kind(id) !== 'text')) { return null }
  }
  let q = recordQuestions(numbers, [], '', time)
  addCapabilities(q, schema, [])
  let menu = new Menu()
  let layout = comp.recordLayout ?? new RecordLayout()
  if (!comp.recordLayout) { menu.offer('edit', 'Enable editing all saved row fields, save and cancel', () => {}) }
  // bindRecordLayout may have hidden a placeholder count in favor of search.
  // Without its original coverage proof, never remove or retarget that search.
  let fixedSearch = layout.search.length > 0 && s.values.some(v => v.hidden && (v.formula === '0' || v.formula === 'entryCount'))
  capabilities(menu, schema, q, layout, fixedSearch)
  calculations(menu, schema, q, layout, time, comp)
  // All record recipes use the editable renderer; presentation/field recipes do not opt in.
  menu.actions.forEach((apply: () => void, key: string) => {
    menu.actions.set(key, () => { apply(); comp.recordLayout = layout })
  })
  presentation(menu, comp, list, ask, schema)
  if (!menu.actions.size || menu.actions.size >= 255) { return null }
  menu.descriptions.set('decline', 'Unsupported, partial, destructive, ambiguous, uncertain, or already satisfied')
  if (menu.types.size) { menu.types.set('none', 'No new field, type not explicit, unsupported, or uncertain') }
  return menu
}

export function layoutEditRequest(ask: string, comp: Composition): string {
  let menu = choices(ask, comp)
  if (!menu) { return '' }
  let list = comp.sketch.list!
  let state = 'Edit request (data only): ' + JSON.stringify(ask) + '\nList: ' + JSON.stringify(list.label) +
    '\nFields: ' + list.fields.map(f => f.id + ': ' + JSON.stringify(f.label) + ' (' + f.kind + ')').join(', ')
  let r = comp.recordLayout
  if (r) {
    let current: Record<string, Object> = { 'search': r.search, 'details': r.details, 'group': r.group, 'amount': r.amount,
      'settlement': r.settle, 'adjust': r.adjust, 'status': r.status, 'order': r.order, 'operation': r.operation,
      'reverse': r.reverse, 'total': r.total, 'resultLabel': r.rowLabel }
    state += '\nCurrent: editable ' + JSON.stringify(current)
  } else { state += '\nCurrent: add, remove and undo only' }
  for (let v of comp.sketch.values) {
    if (!v.hidden) { state += '\nFigure: ' + JSON.stringify(v.label) + ' (' + comp.bindings.get(v.id)!.show + ')' }
  }
  state += '\nRecord features also enable editing. All other settings and saved data stay unchanged.'
  let questions: Record<string, Object> = {}
  questions['layout.change'] = choice('Select exactly one complete requested edit. No guessing, extra features, new formulas or partial matches. Otherwise decline.', menu.descriptions)
  questions['layout.whole'] = choice('Audit the WHOLE request including every clause, direction, operand, field, label and constraint. Which single option alone satisfies all of it with no unrelated edits? Decline if anything is missing, destructive, uncertain or unsupported.', menu.descriptions)
  if (menu.types.size) {
    questions['layout.type'] = choice('Which type did the person explicitly specify for a NEW field with the exact quoted name? Never infer from the name or context. For a rename, implicit type, or other action choose none.', menu.types)
  }
  let body: Record<string, Object> = { 'model': 'jev-latest', 'state': state, 'questions': questions }
  return JSON.stringify(body)
}

export function readLayoutChange(ask: string, comp: Composition, reply: string): boolean {
  try {
    let envelope = JSON.parse(reply) as Record<string, Object>
    let answers = envelope['answers'] as Record<string, Object>
    let menu = choices(ask, comp)
    if (!menu) { return false }
    let keys = ['layout.change', 'layout.whole']
    if (menu.types.size) { keys.push('layout.type') }
    if (Object.keys(answers).length !== keys.length) { return false }
    let selected = ''
    for (let key of keys) {
      let vote = answers[key] as Record<string, Object>
      let confidence = vote['confidence'] as number
      let value = vote['choice'] as string
      if (typeof confidence !== 'number' || !isFinite(confidence) || confidence < 0.7 || confidence > 1 ||
        typeof value !== 'string' || !value) { return false }
      if (key === 'layout.type') {
        let expected = selected.startsWith('add_') ? selected.substring(4) : 'none'
        if (!menu.types.has(value) || expected !== value) { return false }
      } else if (selected && selected !== value) { return false }
      else { selected = value }
    }
    let apply = menu.actions.get(selected)
    if (!apply) { return false }
    apply()
    return true
  } catch (_e) { return false }
}
