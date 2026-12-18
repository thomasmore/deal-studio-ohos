/** Closed set of record capabilities. The model picks keys, never identifiers or source code. */
export class RecordLayout {
  operation: string = ''
  reverse: boolean = false
  total: boolean = false
  suffix: boolean = false
  covered: string[] = []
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

export function recordRequest(prompt: string, description: string, numbers: string[], residual: string[], suffix: string): string {
  let q: Record<string, Object> = {}
  let keys = ['editable']
  let options = ['Edit all fields of a saved row in the same form, save or cancel. No new calculations.']
  if (numbers.length === 2) {
    keys.push('computed')
    options.push('Editable rows with one result using both numbers in each row, optionally summed across rows.')
    let a = numbers[0], b = numbers[1]
    q['row.operation'] = question('Which exact row calculation was requested? No rounding, conditions or extra steps.', OPERATIONS,
      [a + ' times ' + b, a + ' plus ' + b, a + ' minus ' + b, b + ' minus ' + a, 'Different or no calculation'])
    q['row.total'] = question('Show the sum of the computed row results?', ['sum', 'omit'], ['Yes', 'No'])
    if (suffix.length > 0) {
      q['row.suffix'] = question('Is ' + suffix + ' the unit or currency of the computed results?', ['use', 'omit'], ['Yes', 'No'])
    }
  }
  keys.push('none')
  options.push('Neither record editing nor a supported row calculation is requested.')
  q['record.layout'] = question('Which additional capability does the existing local form and list need?', keys, options)
  for (let i = 0; i < residual.length; i++) {
    q['record.need.' + i.toString()] = question('What fully supplies this remaining obligation: ' + residual[i],
      ['edit', 'result', 'total', 'writer'], ['Row editing alone', 'Row calculation, possibly also editing',
        'Row calculation and sum, possibly also editing', 'Any extra behavior, missing fields, or uncertain'])
  }
  let body: Record<string, Object> = {}
  body['model'] = 'jev-latest'
  body['state'] = 'Request: ' + prompt + '\nAlready provided: add, remove, undo removal and local storage.\n' + description
  body['questions'] = q
  return JSON.stringify(body)
}

function pick(answers: Record<string, Object>, key: string, minimum: number = 0.25): string {
  let a = answers[key] as Record<string, Object>
  if (!a || typeof a['confidence'] !== 'number') { return '' }
  let confidence = a['confidence'] as number
  if (!isFinite(confidence) || confidence < minimum || confidence > 1) { return '' }
  return typeof a['choice'] === 'string' ? a['choice'] as string : ''
}

export function readRecordLayout(reply: string, numeric: number, residual: number, suffix: boolean): RecordLayout | null {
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
    } else if (layout !== 'editable') { return null }
    for (let i = 0; i < residual; i++) {
      let need = pick(answers, 'record.need.' + i.toString(), 0.7)
      result.covered.push(need)
    }
    return result
  } catch (_e) { return null }
}
