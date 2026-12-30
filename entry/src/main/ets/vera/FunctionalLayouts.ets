// One choice pass. A layout can own an obligation only after its data and wiring check out.
// Blocks are assembly adapters; the plan and the writer's remaining obligations stay distinct.
import type { Composition, Sketch, SketchInput, SketchValue, SketchConstant } from './VeraCompose'
import { FragmentSpec, fragments, vetoes } from './VeraTemplates'
import { blockDefaults, escapeForVeraString } from './VeraTemplateContent'

const CONTENT: string[] = ['checklist', 'key_facts', 'trend_chart', 'spotlight', 'search_list', 'data_table',
  'timeline', 'bar_chart', 'itinerary', 'idea_deck']
const EXTERNAL: string[] = ['reminders', 'calendar_event']
const LOCAL: string[] = ['note', 'rating', 'progress_goal']
// NeedsPlan marks drawn scenes before sketching. They always stay with the writer.
const SCENE_MARK: string = 'a scene the app draws itself: '
const WRITER: string = 'Anything else, any additional behavior, or uncertain. Keep for the writer.'

function question(instructions: string, criteria: Record<string, Object>): Record<string, Object> {
  let q: Record<string, Object> = {}
  q['type'] = 'choice'
  q['instructions'] = instructions
  q['criteria'] = criteria
  return q
}

function yesNo(yes: string, no: string): Record<string, Object> {
  let options: Record<string, Object> = {}
  options['yes'] = yes
  options['no'] = no
  return options
}

// A proposal identifies an operation, never permission to mark a need done.
function proposal(answers: Record<string, Object>, key: string): string {
  let a = answers[key] as Record<string, Object>
  if (!a || typeof a !== 'object' || Array.isArray(a)) { return '' }
  let p = a['confidence']
  let value = a['choice']
  if (typeof p !== 'number' || !Number.isFinite(p) || p <= 0 || p > 1 || typeof value !== 'string') { return '' }
  return value
}

function vote(answers: Record<string, Object>, key: string, minimum: number = 0.65): string {
  let choice = proposal(answers, key)
  if (choice.length === 0) { return '' }
  let a = answers[key] as Record<string, Object>
  return (a['confidence'] as number) >= minimum ? choice : ''
}

// A record plan already has its own form and storage. Never put a second list beside it.
// A scalar name and date, on the other hand, can both be supplied by the adapter.
function scalarDate(s: Sketch): boolean {
  return s.list === null && !s.hasCountdown && !s.hasStopwatch && s.inputs.length === 2 &&
    s.inputs.every((x: SketchInput): boolean => x.kind === 'text') && s.constants.length === 0 &&
    s.events.length === 0 && s.ready.length === 0 && s.live.length === 0 && s.other.length + s.values.length > 0
}

function duration(measure: string): boolean { return measure === 'minutes' || measure === 'seconds' }

function settingQuestions(q: Record<string, Object>, s: Sketch): void {
  let options: Record<string, Object> = {}
  if (s.inputs.length + s.constants.length === 3) {
    options['interval_timer'] = 'Automatic work rounds, with a rest ONLY BETWEEN rounds. Finish immediately after the last work period. ' +
      'Editable work duration, rest duration and round count. Not a single countdown, custom sequence or final rest.'
  }
  if (s.hasCountdown && s.inputs.length === 0 && s.constants.length === 1 && duration(s.constants[0].measure)) {
    options['timer'] = 'One fixed countdown, start/pause/reset only. No presets to choose, no action when finished.'
  }
  if (Object.keys(options).length === 0) { return }
  options['none'] = 'Keep the ordinary clock or writer for all other cases.'
  q['functional.clock'] = question('Which timing behavior exactly matches the request?', options)
  if (options['interval_timer'] === undefined) { return }
  askCoverage(q, s, 'interval_timer', 'automatic work/rest timing, rest between rounds only, phase, time left, round number, skip/reset and final work time')
  let setting = (id: string, label: string, measure: string): void => {
    let roles: Record<string, Object> = {}
    if (duration(measure)) {
      roles['work'] = 'Length of ONE work period'
      roles['rest'] = 'Length of ONE rest between work periods'
    } else if (measure === 'count' || measure === 'number') { roles['rounds'] = 'Number of work periods' }
    if (Object.keys(roles).length === 0) { return }
    roles['none'] = 'Not an interval setting'
    q['functional.setting.' + id] = question('If using intervals, what exactly does ' + label + ' (' + measure + ') set?', roles)
  }
  for (let x of s.inputs) { setting(x.id, x.label, x.measure) }
  for (let k of s.constants) { setting(k.id, k.label, k.measure) }
  q['functional.signal'] = question('Explicitly vibrate after each period?', yesNo('Requested at every change', 'No'))
}

function askCoverage(q: Record<string, Object>, s: Sketch, kind: string, description: string): void {
  let ask = (key: string, words: string): void => {
    q['functional.' + key] = question('Is this entirely supplied by ' + description + '? ' + words,
      yesNo('Yes, no extra behavior needed', WRITER))
  }
  for (let i = 0; i < s.other.length; i++) { ask('other.' + i.toString(), s.other[i]) }
  for (let v of s.values) { ask('value.' + v.id, v.label + ': ' + v.means) }
  if (kind === 'interval_timer') {
    for (let e of s.events) { ask('event.' + e.id, e.what + ' (' + e.when + ')') }
  }
}

function clockCandidate(s: Sketch): boolean {
  return !s.hasStopwatch && s.list === null && s.live.length === 0 && s.ready.length === 0 &&
    (s.hasCountdown || (s.other.length > 0 && s.inputs.length + s.constants.length === 3 &&
      (s.inputs.some((x: SketchInput): boolean => duration(x.measure)) || s.constants.some((k: SketchConstant): boolean => duration(k.measure)))))
}

function choices(specs: FragmentSpec[], kinds: string[]): Record<string, Object> {
  let out: Record<string, Object> = {}
  for (let spec of specs) {
    if (kinds.indexOf(spec.kind) >= 0) { out[spec.kind] = spec.criteria }
  }
  if (kinds.indexOf('progress_goal') >= 0) { out['progress_goal'] = 'One counter from zero toward ten, with +1 and reset only.' }
  out['calendar_event'] = 'One button to create a fixed one-hour calendar event at 09:00, 12:00, 15:00 or 18:00. No other times or dates.'
  out['none'] = WRITER
  return out
}

export function addFunctionalQuestions(questions: Record<string, Object>, sketch: Sketch, widget: boolean): void {
  if (widget) { return }
  let s = sketch
  if (s.list !== null) { return }
  if (scalarDate(s)) {
    let dates: Record<string, Object> = {}
    dates['due_items'] = 'Show whole calendar days from today until the date, Today on that day, and how many days ago afterward. Add by name and date.'
    dates['none'] = 'Two dates, time of day, typed format required, other arithmetic or another behavior.'
    questions['functional.date'] = question('Can a name and a calendar date entered through a date picker fully serve this request?', dates)
    let fields: Record<string, Object> = {}
    fields['first'] = s.inputs[0].label + ' is the date and ' + s.inputs[1].label + ' is its name'
    fields['second'] = s.inputs[1].label + ' is the date and ' + s.inputs[0].label + ' is its name'
    fields['none'] = 'Not exactly one name and one date, or unsure'
    questions['functional.dateField'] = question('For whole calendar days from today, which one field is the target date and which its name? Pick none for other operations.', fields)
    askCoverage(questions, s, 'due_items', 'a name and date picker with whole days left, Today, or days ago relative to today')
    return
  }
  if (clockCandidate(s)) {
    settingQuestions(questions, s)
    return
  }
  if (s.ready.length + s.other.length + s.events.length === 0) { return }
  let specs = fragments()
  let kinds = CONTENT.concat(EXTERNAL, LOCAL)
  let needs = s.ready.concat(s.other)
  for (let i = 0; i < needs.length; i++) {
    let need = needs[i]
    if (need.startsWith(SCENE_MARK)) { continue }
    let key = i.toString()
    questions['functional.need.' + key] = question('Which capability fully supplies this need independently? ' + need, choices(specs, kinds))
    let data: Record<string, Object> = {}
    data['own'] = 'Personal records, user inputs, computed figures, files, messages, or data the person maintains'
    data['written'] = 'Independent public or supplied content, facts, suggestions or steps that can be written for this request'
    questions['functional.data.' + key] = question('Whose data does this need show? ' + need, data)
  }
  for (let e of s.events) {
    questions['functional.action.' + e.id] = question('Only if this is a standalone user action, not an automatic trigger: ' +
      e.what + ' (' + e.when + ')', choices(specs, EXTERNAL))
  }
  if (needs.length > 0) {
    for (let v of vetoes()) {
      if (v.key !== 'needs_real_data') { continue }
      let criteria: Record<string, Object> = {}
      v.criteria.forEach((value: string, key: string) => { criteria[key] = value })
      questions['real_data'] = question(v.instructions, criteria)
    }
  }
  // Ask only about options that change behavior, not cosmetic slots.
  for (let spec of specs) {
    if (EXTERNAL.indexOf(spec.kind) < 0 && !(spec.kind === 'itinerary' && needs.length > 0)) { continue }
    for (let slot of spec.slots) {
      let criteria: Record<string, Object> = {}
      slot.criteria.forEach((value: string, key: string) => { criteria[key] = value })
      if (spec.kind === 'calendar_event') {
        for (let hour of slot.values) { criteria[hour] = 'Exactly ' + hour + ':00' }
        criteria['none'] = 'Other time, unknown, or not requested'
      }
      questions['functional.' + spec.kind + '.' + slot.token] = question(slot.instructions, criteria)
    }
  }
}

function add(comp: Composition, kind: string, need: string, values: Map<string, string>): void {
  // screenPlan emits the live slot before the adapters in replaced.
  while (comp.layoutValues.length < comp.blocks.length) { comp.layoutValues.push(new Map<string, string>()) }
  comp.blocks.push(kind)
  comp.layoutValues.push(values)
  comp.addReplacement(kind, need)
  comp.answers.push('functional.layout=' + kind)
}

function claim(comp: Composition, need: string): void {
  comp.claimed.push(need)
  if (comp.phoneNeeds.indexOf(need) >= 0) { comp.claimedPhoneEffects.set(need, comp.customEffects.get(need) ?? '') }
  comp.custom = comp.custom.filter((item: string): boolean => item !== need)
  comp.phoneNeeds = comp.phoneNeeds.filter((item: string): boolean => item !== need)
  comp.unboundNeeds = comp.unboundNeeds.filter((item: string): boolean => item !== need)
  comp.customEffects.delete(need)
}

// Prose coverage is verified on the assembled program. Keep the original open slots
// even when a hypothetical coverage answer was positive. A phone event or a failed
// formula is not just prose: require its own compatible binding before taking inputs.
function covered(comp: Composition, answers: Record<string, Object>, clock: boolean): boolean {
  let s = comp.sketch
  let needs: string[] = []
  for (let i = 0; i < s.other.length; i++) {
    let item = s.other[i]
    // These adapters replace the original controls. A confident rejection cannot be
    // repaired by adding a section next to the controls the adapter already installed.
    if (item.startsWith(SCENE_MARK) || vote(answers, 'functional.other.' + i.toString()) === 'no') { return false }
    needs.push(item)
  }
  if (clock) {
    for (let e of s.events) {
      if (vote(answers, 'functional.event.' + e.id) !== 'yes') { return false }
      needs.push(e.what + ' (' + e.when + ')')
    }
  }
  for (let need of comp.custom) {
    let v = comp.recordFigures.get(need)
    if (v !== undefined && vote(answers, 'functional.value.' + v.id) === 'yes') { needs.push(need) }
  }
  return comp.custom.length === needs.length && needs.every((n: string): boolean => comp.custom.indexOf(n) >= 0 && needs.indexOf(n) === needs.lastIndexOf(n))
}

function claimNonProse(comp: Composition): void {
  for (let need of comp.custom.slice()) {
    if (comp.sketch.other.indexOf(need) < 0) { claim(comp, need) }
  }
}

function bindDue(comp: Composition, answers: Record<string, Object>): void {
  let s = comp.sketch
  let field = vote(answers, 'functional.dateField')
  if ((field !== 'first' && field !== 'second') || proposal(answers, 'functional.date') !== 'due_items' ||
    comp.blocks.length > 0 || comp.dropped.length > 0 || comp.bindings.size > 0 || s.values.length > 0 ||
    comp.custom.length === 0 || comp.phoneNeeds.length > 0 || comp.unboundNeeds.length > 0 || !covered(comp, answers, false)) { return }
  let date = s.inputs[field === 'first' ? 0 : 1]
  let name = s.inputs[field === 'first' ? 1 : 0]
  let values = blockDefaults('due_items')
  values.set('__NAME_LABEL_IDX__', escapeForVeraString(name.label, 16))
  values.set('__DATE_LABEL_IDX__', escapeForVeraString(date.label, 16))
  add(comp, 'due_items', name.label + ' and ' + date.label, values)
  for (let x of s.inputs) { comp.widgets.delete(x.id) }
  comp.inputs = []
  comp.customReads = []
  s.inputs = []
  claimNonProse(comp)
}

function intervalRole(input: SketchInput, answers: Record<string, Object>): string {
  let role = vote(answers, 'functional.setting.' + input.id)
  if ((role === 'work' || role === 'rest') && duration(input.measure)) { return role }
  if (role === 'rounds' && (input.measure === 'count' || input.measure === 'number')) { return role }
  return ''
}

function intervalValues(comp: Composition, answers: Record<string, Object>): Map<string, string> | null {
  let s = comp.sketch
  // The fragment can set defaults, not change its three whole-number controls or hide one of them.
  if (s.inputs.length !== 3 || s.constants.length > 0) { return null }
  let settings = new Map<string, SketchInput>()
  for (let x of s.inputs) {
    let role = intervalRole(x, answers)
    if (role.length === 0 || settings.has(role) || (x.kind !== 'count' && x.kind !== 'amount') ||
      x.options.length > 0 || !Number.isInteger(x.value) || x.value < x.min || x.value > x.max ||
      comp.widgets.get(x.id) === 'slider' || vote(answers, 'widget.' + x.id) === 'slider') { return null }
    settings.set(role, x)
  }
  let work = settings.get('work')!
  let rest = settings.get('rest')!
  let rounds = settings.get('rounds')!
  let workSeconds = work.measure === 'minutes' ? work.value * 60 : work.value
  // The fragment switches both controls to whole minutes at 120 seconds of work.
  let seconds = workSeconds < 120
  let measure = seconds ? 'seconds' : 'minutes'
  if (work.measure !== measure || rest.measure !== measure || work.min !== (seconds ? 5 : 1) || work.max !== 240 ||
    rest.min !== 0 || rest.max !== 120 || rounds.min !== 1 || rounds.max !== 50) { return null }
  let values = blockDefaults('interval_timer')
  values.set('__WORK_SECONDS_IDX__', workSeconds.toString())
  values.set('__WORK_MIN_IDX__', work.min.toString())
  values.set('__REST_SECONDS_IDX__', (seconds ? rest.value : rest.value * 60).toString())
  values.set('__ROUNDS_IDX__', rounds.value.toString())
  values.set('__SIGNAL_IDX__', vote(answers, 'functional.signal') === 'yes' ? 'true' : 'false')
  return values
}

// The ordinary typed-number widget does not enforce min/max. Keep a bounded control on the
// composed fallback, or leave fractional ranges to the whole-screen writer instead of widening them.
function keepIntervalControls(comp: Composition, answers: Record<string, Object>): void {
  for (let x of comp.sketch.inputs) {
    if (intervalRole(x, answers).length === 0 || (x.kind !== 'count' && x.kind !== 'amount') ||
      comp.inputs.indexOf(x) < 0) { continue }
    if (!Number.isInteger(x.min) || !Number.isInteger(x.max) || !Number.isInteger(x.value) ||
      x.min > x.value || x.max < x.value) {
      comp.unbound.push('needs a custom interval control for ' + x.label)
      continue
    }
    let slider = x.min < x.max && (comp.widgets.get(x.id) === 'slider' || vote(answers, 'widget.' + x.id) === 'slider')
    comp.widgets.set(x.id, slider ? 'slider' : 'stepper')
  }
}

function bindClock(comp: Composition, answers: Record<string, Object>): void {
  let s = comp.sketch
  if (comp.blocks.length > 0 || comp.events.length > 0 || comp.args.size > 0 || comp.defaulted.length > 0) { return }
  let kind = vote(answers, 'functional.clock')
  let values: Map<string, string> | null = null
  let need = s.countdown
  if (kind === 'timer') {
    if (!s.hasCountdown || s.constants.length !== 1 || s.inputs.length > 0 || s.values.length > 0 ||
      s.events.length > 0 || comp.custom.length > 0 || s.other.length > 0) { return }
    let k = s.constants[0]
    if (k.id !== comp.countdownFrom || !duration(k.measure) || k.measure !== comp.countdownUnit) { return }
    let seconds = k.measure === 'minutes' ? k.value * 60 : k.value
    if (!Number.isInteger(seconds) || seconds < 5 || seconds > 86400) { return }
    values = blockDefaults(kind)
    values.set('__PRESETS_IDX__', '{name: "Timer", seconds: ' + seconds.toString() + '}')
    values.set('__HOLE_WHENFINISHED_IDX__', '  return 0;')
    need += ': ' + seconds.toString() + ' seconds'
  } else if (kind === 'interval_timer') {
    if (!covered(comp, answers, true) || s.values.some((v: SketchValue): boolean =>
      vote(answers, 'functional.value.' + v.id) !== 'yes')) { return }
    values = intervalValues(comp, answers)
    if (values === null) { keepIntervalControls(comp, answers); return }
    need += ' work ' + values.get('__WORK_SECONDS_IDX__') + ' seconds, rest ' + values.get('__REST_SECONDS_IDX__') +
      ' seconds between rounds only, ' + values.get('__ROUNDS_IDX__') + ' rounds'
    for (let x of s.inputs) { comp.claimed.push('the person sets ' + x.label); comp.widgets.delete(x.id) }
    for (let v of s.values) { if (!v.hidden) { comp.claimed.push(v.label + ': ' + v.means) } }
    claimNonProse(comp)
    comp.inputs = []
    comp.customReads = []
    comp.bindings.clear()
    s.inputs = []
    s.values = []
  } else { return }
  add(comp, kind, need, values)
  comp.claimed.push(need)
  s.hasCountdown = false
  s.countdown = ''
  s.countdownLength = ''
  comp.countdownFrom = ''
}

function independentData(answers: Record<string, Object>, key: string): boolean {
  if (vote(answers, key) !== 'written') { return false }
  let probabilities = (answers[key] as Record<string, Object>)['probabilities']
  if (probabilities === undefined) { return vote(answers, key, 0.81) === 'written' }
  if (!probabilities || typeof probabilities !== 'object') { return false }
  let own = (probabilities as Record<string, Object>)['own']
  return typeof own === 'number' && own >= 0 && own < 0.2
}

function bindIndependent(comp: Composition, answers: Record<string, Object>): void {
  let s = comp.sketch
  let needs = s.ready.concat(s.other)
  if (needs.length === 0 && s.events.length === 0) { return }
  let specs = fragments()
  let data = vote(answers, 'real_data', 0.35)
  let bind = (need: string, kind: string, content: boolean): void => {
    if (comp.blocks.indexOf(kind) >= 0 || comp.custom.indexOf(need) < 0 || comp.custom.indexOf(need) !== comp.custom.lastIndexOf(need)) { return }
    let spec = specs.find((f: FragmentSpec): boolean => f.kind === kind)
    if (spec === undefined) { return }
    let values = new Map<string, string>()
    if (kind === 'itinerary' || EXTERNAL.indexOf(kind) >= 0) {
      for (let slot of spec.slots) {
        let v = vote(answers, 'functional.' + kind + '.' + slot.token)
        if (slot.values.indexOf(v) < 0) { return }
        values.set(slot.token, v)
      }
    }
    if (kind === 'reminders' && comp.phoneNeeds.indexOf(need) >= 0 && values.get('__CALENDAR_IDX__') !== 'true') { return }
    if (kind === 'itinerary') {
      let times = s.inputs.filter((x: SketchInput): boolean => x.kind === 'time')
      if (times.length > 1 || (times.length === 1 && comp.inputs.indexOf(times[0]) < 0)) { return }
    }
    if (content && data === 'true') { comp.realData = true }
    add(comp, kind, need, values)
    claim(comp, need)
  }
  for (let i = 0; i < needs.length; i++) {
    let need = needs[i]
    if (need.startsWith(SCENE_MARK) || needs.indexOf(need) !== needs.lastIndexOf(need)) { continue }
    let kind = vote(answers, 'functional.need.' + i.toString())
    if (CONTENT.indexOf(kind) >= 0) {
      if (!independentData(answers, 'functional.data.' + i.toString()) || (data !== 'true' && data !== 'false')) { continue }
      bind(need, kind, true)
    } else if ((EXTERNAL.indexOf(kind) >= 0 || LOCAL.indexOf(kind) >= 0) && s.inputs.length === 0 &&
      s.events.length === 0 && s.constants.length === 0 && s.values.length === 0) { bind(need, kind, false) }
  }
  for (let e of s.events) {
    if (s.inputs.length > 0 || s.constants.length > 0 || comp.effects.has(e.id) || !e.asked ||
      s.hasCountdown || s.hasStopwatch || s.values.length > 0) { continue }
    let effect = comp.customEffects.get(e.what + ' (' + e.when + ')')
    if (effect !== undefined && effect !== 'calendar_add') { continue }
    let kind = vote(answers, 'functional.action.' + e.id)
    if (EXTERNAL.indexOf(kind) >= 0) { bind(e.what + ' (' + e.when + ')', kind, false) }
  }
}

export function bindFunctionalLayouts(comp: Composition, answers: Record<string, Object>): void {
  if (comp.widget || comp.provisional || comp.unbound.length > 0 || comp.recordLayout !== null || comp.replaced.length > 0) { return }
  if (comp.sketch.list !== null) { return }
  if (scalarDate(comp.sketch)) { bindDue(comp, answers) }
  else if (clockCandidate(comp.sketch)) { bindClock(comp, answers) }
  else { bindIndependent(comp, answers) }
}
