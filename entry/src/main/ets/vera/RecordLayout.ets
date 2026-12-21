/** Closed set of record capabilities. The model picks keys, never identifiers or source code. */
export class RecordLayout {
  details: boolean = false
  search: string[] = []
  group: string = ''
  amount: string = ''
  settle: boolean = false
  roster: string = ''
  adjust: string = ''
  status: string = ''
  operation: string = ''
  order: string = ''
  reverse: boolean = false
  total: boolean = false
  suffix: boolean = false
  // A selector vote is not proof. Only the assembled program can confirm a prose claim.
  covered: string[] = []
  claims: string[] = []
  checkedSource: string = ''
  rowLabel: string = ''
  decimals: number = 2
}

function question(instructions: string, keys: string[], descriptions: string[]): Record<string, Object> {
  let criteria: Record<string, Object> = {}
  for (let i = 0; i < keys.length; i++) { criteria[keys[i]] = descriptions[i] }
  let q: Record<string, Object> = {}
  q['type'] = 'choice'
  q['instructions'] = instructions
  q['criteria'] = criteria
  return q
}

const OPERATIONS: string[] = ['multiply', 'add', 'subtract', 'reverse', 'none']

export function recordQuestions(numbers: string[], residual: string[], suffix: string, chronological: string): Record<string, Object> {
  let q: Record<string, Object> = {}
  let keys = ['editable']
  let options = ['Edit all fields of a saved row in the same form, save or cancel. No new calculations.']
  if (numbers.length === 2) {
    keys.push('computed')
    options.push('Editable rows with one result using both numbers in each row, optionally summed across rows.')
    let a = numbers[0], b = numbers[1]
    q['row.operation'] = question('Which exact row calculation was requested? No rounding, conditions or extra steps.', OPERATIONS,
      [a + ' times ' + b, a + ' plus ' + b, a + ' minus ' + b, b + ' minus ' + a, 'Different or no calculation'])
    q['row.total'] = question('Does the user want to SEE the sum of the row results itself? Omit intermediate sums used only by another figure.', ['sum', 'omit'], ['Show this exact sum', 'No or only an intermediate'])
    if (suffix.length > 0) {
      q['row.suffix'] = question('Is ' + suffix + ' the unit or currency of the computed results?', ['use', 'omit'], ['Yes', 'No'])
    }
  }
  if (chronological.length > 0) {
    keys.push('earliest', 'latest')
    options.push('Edit and order by ' + chronological + ' alone, earliest first',
      'Edit and order by ' + chronological + ' alone, latest first')
  }
  keys.push('none')
  options.push('No supported editing, ordering or row calculation is requested.')
  q['record.layout'] = question('Which additional capability does the existing local form and list need?', keys, options)
  for (let i = 0; i < residual.length; i++) {
    q['record.need.' + i.toString()] = question('Assuming the base list adds, removes, undoes removal and stores locally, what fully supplies this need: ' + residual[i],
      ['edit', 'result', 'total', 'order', 'writer'], ['Row editing alone', 'Row calculation, possibly also editing',
        'Row calculation and sum, possibly also editing', 'Only order by the single date or time, optionally edit',
        'Any extra behavior, missing fields, or uncertain'])
  }
  return q
}

function pick(answers: Record<string, Object>, key: string, minimum: number = 0.25): string {
  let a = answers[key] as Record<string, Object>
  if (!a || typeof a['confidence'] !== 'number') { return '' }
  let confidence = a['confidence'] as number
  if (!isFinite(confidence) || confidence < minimum || confidence > 1) { return '' }
  return typeof a['choice'] === 'string' ? a['choice'] as string : ''
}

export function readRecordLayout(reply: string, numeric: number, residual: number, suffix: boolean,
    chronological: boolean = false): RecordLayout | null {
  try {
    let envelope = JSON.parse(reply) as Record<string, Object>
    let answers = envelope['answers'] as Record<string, Object>
    let layout = pick(answers, 'record.layout')
    let result = new RecordLayout()
    if (layout === 'computed' && numeric === 2) {
      let op = pick(answers, 'row.operation')
      let total = pick(answers, 'row.total')
      if (OPERATIONS.indexOf(op) < 0 || op === 'none' || (total !== 'sum' && total !== 'omit')) { return null }
      result.reverse = op === 'reverse'
      result.operation = result.reverse ? 'subtract' : op
      result.total = total === 'sum'
      if (suffix) {
        let unit = pick(answers, 'row.suffix')
        if (unit !== 'use' && unit !== 'omit') { return null }
        result.suffix = unit === 'use'
      }
    } else if (chronological && (layout === 'earliest' || layout === 'latest') && pick(answers, 'record.layout', 0.7) === layout) {
      result.order = layout
    } else if (layout !== 'editable') { return null }
    let confident = pick(answers, 'record.layout', 0.7) === layout
    let calculation = confident && layout === 'computed' && pick(answers, 'row.operation', 0.7).length > 0 &&
      (!suffix || pick(answers, 'row.suffix', 0.7).length > 0)
    for (let i = 0; i < residual; i++) {
      let need = pick(answers, 'record.need.' + i.toString(), 0.7)
      let valid = (confident && need === 'edit') || (result.order.length > 0 && need === 'order') ||
        (calculation && (need === 'result' ||
        (need === 'total' && pick(answers, 'row.total', 0.7) === 'sum')))
      result.covered.push(valid ? need : '')
    }
    return result
  } catch (_e) { return null }
}

// Both the question and its decoder use the original, ordered schema. Choice keys are
// positions, not identifiers supplied by the selector.
export class RecordOptions {
  ids: string[] = []
  labels: string[] = []
  kinds: string[] = []
}

function capabilities(schema: RecordOptions): Record<string, Object> {
  let q: Record<string, Object> = {}
  let groups: string[] = [], descriptions: string[] = []
  let adjust: string[] = [], numbers: string[] = []
  let status: string[] = [], flags: string[] = []
  let search: string[] = [], texts: string[] = []
  for (let i = 0; i < schema.ids.length; i++) {
    let name = schema.labels[i]
    let key = 'f' + i.toString()
    if (schema.kinds[i] === 'number') { adjust.push(key); numbers.push(name) }
    if (schema.kinds[i] === 'toggle') { status.push(key); flags.push(name) }
    if (schema.kinds[i] !== 'text') { continue }
    search.push(key)
    texts.push(name)
    groups.push('count_' + key)
    descriptions.push('Counts by distinct typed ' + name + ', with bars')
    for (let j = 0; j < schema.ids.length; j++) {
      if (schema.kinds[j] !== 'number') { continue }
      let pair = key + '_f' + j.toString()
      groups.push('sum_' + pair, 'split_' + pair)
      descriptions.push('Totals of ' + schema.labels[j] + ' by distinct ' + name + ', with comparison bars',
        'Equal expense settlement only: ' + name + ' identifies every participant, including zero payers. Sum ' +
        schema.labels[j] + ' paid, split in cents, suggest transfers. Any single count input must be participant count. No separate named roster or weights.')
    }
  }
  let no = 'Not requested, different, or uncertain'
  if (groups.length > 0) {
    q['record.group'] = question('Which grouped summary of ALL saved rows is explicitly needed?',
      groups.concat(['none']), descriptions.concat([no]))
    if (texts.length > 1) { search.push('all'); texts.push('Across all text fields') }
    q['record.search'] = question('Search by a case-insensitive substring in which text?', search.concat(['none']), texts.concat([no]))
  }
  if (numbers.length > 0) {
    q['record.adjust'] = question('Which saved number needs adding or subtracting a typed amount while editing, not just replacing it?',
      adjust.concat(['none']), numbers.concat([no]))
  }
  if (flags.length > 0) {
    q['record.status'] = question('Which binary status should be editable with on/off counts and progress?',
      status.concat(['none']), flags.concat([no]))
  }
  if (numbers.length === 2) {
    q['record.rank'] = question('Order rows by the exact unrounded row calculation, instead of insertion order?',
      ['high', 'low', 'none'], ['Highest result first', 'Lowest result first', no])
  }
  q['record.details'] = question('Open saved rows for a separate read-only view of all fields?', ['open', 'none'], ['Requested', no])
  return q
}

export function addCapabilities(q: Record<string, Object>, schema: RecordOptions, needs: string[]): void {
  let extra = capabilities(schema)
  for (let key of Object.keys(extra)) { q[key] = extra[key] }
  let op = q['row.operation'] as Record<string, Object>
  if (op) {
    let labels = schema.labels.filter((_label: string, i: number): boolean => schema.kinds[i] === 'number')
    let options = op['criteria'] as Record<string, Object>
    options['divide'] = labels[0] + ' divided by ' + labels[1]
    options['inverse'] = labels[1] + ' divided by ' + labels[0]
  }
  for (let i = 0; i < needs.length; i++) {
    let need = q['record.need.' + i.toString()] as Record<string, Object>
    if (!need) { continue }
    let choices = need['criteria'] as Record<string, Object>
    choices['details'] = 'Open full details'
    if (extra['record.search']) { choices['search'] = 'Search and match count only' }
    if (extra['record.group']) {
      choices['group'] = 'Grouped counts or sums with bars, optionally editing'
      if (extra['record.adjust']) { choices['split'] = 'Equal split and transfers among named participants' }
    }
    if (extra['record.adjust']) { choices['adjust'] = 'Edit or add/subtract an amount on a row' }
    if (extra['record.status']) { choices['status'] = 'Binary status editing and counts' }
    if (extra['record.rank']) { choices['rank'] = 'Compute and rank by the row result' }
  }
}

export function readCapabilities(reply: string, schema: RecordOptions, residual: number, suffix: boolean,
    chronological: boolean): RecordLayout | null {
  try {
    let envelope = JSON.parse(reply) as Record<string, Object>
    let answers = envelope['answers'] as Record<string, Object>
    let extra = capabilities(schema)
    let selected = (key: string): string => {
      let q = extra['record.' + key] as Record<string, Object>
      let answer = pick(answers, 'record.' + key, 0.7)
      return q && answer !== 'none' && Object.keys(q['criteria'] as Record<string, Object>).indexOf(answer) >= 0 ? answer : ''
    }
    let result = new RecordLayout()
    let base = pick(answers, 'record.layout', 0.7)
    if (base === 'computed' && schema.kinds.filter((k: string): boolean => k === 'number').length === 2) {
      let op = pick(answers, 'row.operation', 0.7)
      let unit = suffix ? pick(answers, 'row.suffix', 0.7) : 'omit'
      if (['add', 'subtract', 'reverse', 'multiply', 'divide', 'inverse'].indexOf(op) >= 0 && (unit === 'omit' || unit === 'use')) {
        result.operation = op === 'inverse' ? 'divide' : (op === 'reverse' ? 'subtract' : op)
        result.reverse = op === 'inverse' || op === 'reverse'
        result.suffix = unit === 'use'
        result.total = pick(answers, 'row.total', 0.7) === 'sum'
        result.order = selected('rank')
      }
    } else if (chronological && (base === 'earliest' || base === 'latest')) { result.order = base }
    let id = (key: string): string => key.length > 0 ? schema.ids[Number(key.substring(1))] : ''
    let group = selected('group')
    if (group.length > 0) {
      let parts = group.split('_')
      result.group = id(parts[1])
      result.amount = parts.length === 3 ? id(parts[2]) : ''
      result.settle = parts[0] === 'split'
    }
    let search = selected('search')
    if (search === 'all') { result.search = schema.ids.filter((_name: string, i: number): boolean => schema.kinds[i] === 'text') }
    else if (search.length > 0) { result.search.push(id(search)) }
    // A compact list item cannot display more than two full fields. Make the entire
    // record reachable when expansion is proposed, without granting a coverage claim.
    let expand = schema.ids.length > 2 && pick(answers, 'record.details') === 'open'
    result.details = selected('details') === 'open' || expand
    result.status = id(selected('status'))
    result.adjust = id(selected('adjust'))
    let valid: string[] = []
    if (result.operation.length > 0) { valid.push('result') }
    if (result.total) { valid.push('total') }
    if (result.order) { valid.push(result.operation ? 'rank' : 'order') }
    if (result.group) { valid.push(result.settle ? 'split' : 'group') }
    if (result.search.length > 0) { valid.push('search') }
    if (selected('details') === 'open') { valid.push('details') }
    if (result.status) { valid.push('status') }
    if (result.adjust) { valid.push('adjust') }
    if (base !== 'editable' && valid.length === 0 && !expand) { return null }
    valid.push('edit')
    for (let i = 0; i < residual; i++) {
      let vote = pick(answers, 'record.need.' + i.toString(), 0.7)
      result.covered.push(valid.indexOf(vote) >= 0 ? vote : '')
    }
    return result
  } catch (_e) { return null }
}
