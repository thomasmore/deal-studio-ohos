/** Draw and review a plan of needs, then compose it with one selector request. */
import { OperationCancellation, isCancelled, throwIfCancelled } from './OperationCancellation'
import { Sketch, SketchInput, ListField, SketchOption, SketchAsk, JevAsk, PlanReview, ComposeResult, composeFromSketch, closePartialJson, sketchSignature,
  SketchQuestion, answerTo, keepAnswers } from './VeraCompose'
import { NeedsPlan, NEEDS_PROMPT, plainScenes, WIDGET_ROOM, WIDGET_NEEDS_NOTE, capForWidget, dropUnasked, parseNeedsPlan, sketchFrom, planningSketch,
  ensureCameraNeed, navigationPlanProblem } from './NeedsPlan'

/** Every length of time the request names, in seconds, each once: "10 minute", "2 hours", "90 s". */
export function requestedSeconds(prompt: string): number[] {
  let found: number[] = []
  let pattern = /(\d+(?:\.\d+)?)[ -]?(seconds?|secs?|minutes?|mins?|hours?|hrs?)\b/gi
  let m = pattern.exec(prompt)
  while (m !== null) {
    let unit = m[2].toLowerCase()
    let each = unit.startsWith('h') ? 3600 : (unit.startsWith('m') ? 60 : 1)
    let seconds = Math.round(parseFloat(m[1]) * each)
    if (seconds > 0 && found.indexOf(seconds) < 0) { found.push(seconds) }
    m = pattern.exec(prompt)
  }
  return found
}

/**
 * A request that names one length of time ("a 10 minute timer") starts the one input that holds a length on it, when the plan
 * has the length among its options (or within its range) and starts elsewhere. Returns what was changed, in words; '' when nothing.
 */
export function startOnRequested(sketch: Sketch, prompt: string): string {
  let wanted = requestedSeconds(prompt)
  if (wanted.length !== 1) { return '' }
  let input = soleLengthInput(sketch)
  return input !== undefined ? startLengthOnRequested(input, wanted[0]) : ''
}

function soleLengthInput(sketch: Sketch): SketchInput | undefined {
  let input: SketchInput | undefined
  for (let i of sketch.inputs) {
    if (i.measure !== 'seconds' && i.measure !== 'minutes') { continue }
    if (input !== undefined) { return undefined }
    input = i
  }
  return input
}

function startLengthOnRequested(input: SketchInput, seconds: number): string {
  let unit = input.measure === 'minutes' ? 60 : 1
  if (input.kind === 'choice') {
    let at = input.options.findIndex((o: SketchOption): boolean => Math.round(o.value * unit) === seconds)
    if (at < 0 || input.value === at) { return '' }
    input.value = at
    return input.label + ' starts on ' + input.options[at].label
  }
  let value = seconds / unit
  if (input.kind !== 'amount' && input.kind !== 'count') { return '' }
  if (input.value === value || value < input.min || value > input.max) { return '' }
  input.value = value
  return input.label + ' starts at ' + value.toString()
}

/** The unit a number in the request or a field's unit or label is in, as one key; '' when none is recognised. */
export function unitKey(text: string): string {
  let t = text.toLowerCase()
  // Fahrenheit first: "degrees fahrenheit" and "Temperature (°F)" say degrees and temperature too.
  if (/°\s*f\b|℉|fahrenheit/.test(t)) { return 'fahrenheit' }
  if (/°\s*c\b|℃|celsius|\bdegrees?\b|temperature|\btemp\b/.test(t)) { return 'celsius' }
  if (/\bml\b|millilit/.test(t)) { return 'ml' }
  if (/\bkg\b|kilo(gram)?s?\b/.test(t)) { return 'kg' }
  if (/\bkm\b|kilomet/.test(t)) { return 'km' }
  if (/\bbpm\b|heart rate|pulse/.test(t)) { return 'bpm' }
  if (/mmhg|blood pressure/.test(t)) { return 'mmhg' }
  if (/mmol|blood sugar|glucose/.test(t)) { return 'mmol' }
  return ''
}

/** Every number the request names with a unit, as [value, unit key] pairs, each pair once. */
export function requestedMeasures(prompt: string): [number, string][] {
  let found: [number, string][] = []
  let pattern = /(\d+(?:[.,]\d+)?)\s*(°\s*[cf]\b|℃|degrees?(?:\s+(?:celsius|fahrenheit))?|ml\b|millilit\w*|kg\b|km\b|bpm\b|mmhg\b|mmol\S*)/gi
  let m = pattern.exec(prompt)
  while (m !== null) {
    let value = parseFloat(m[1].replace(',', '.'))
    let unit = unitKey(m[2])
    if (unit.length > 0 && !found.some((p: [number, string]): boolean => p[0] === value && p[1] === unit)) { found.push([value, unit]) }
    m = pattern.exec(prompt)
  }
  return found
}

/**
 * A request that states a reading the person has now ("my baby has a fever of 37.5°C") starts the list of readings with it,
 * when the list has exactly one number field in that unit and the request names exactly one number in it. Without it the
 * screen said "No reading yet" under a request that gave the reading. Returns what was done, in words; '' when nothing.
 */
export function seedFromRequest(sketch: Sketch, prompt: string): string {
  if (sketch.list === null) { return '' }
  // Not the size of a tap or a goal ("log 250 ml with one tap", "get down to 70 kg"): what was not measured is no reading. Millilitres
  // and kilometres are sizes and goals far more often than readings.
  let measures = requestedMeasures(prompt).filter((p: [number, string]): boolean => p[1] !== 'ml' && p[1] !== 'km' &&
    !aimedAt(prompt, p[0]))
  if (measures.length === 0) { return '' }
  let done: string[] = []
  for (let unit of measures.map((p: [number, string]): string => p[1]).filter((u: string, i: number, a: string[]): boolean => a.indexOf(u) === i)) {
    let values = measures.filter((p: [number, string]): boolean => p[1] === unit)
    if (values.length !== 1) { continue }
    let fields = sketch.list!.fields.filter((f: ListField): boolean => f.kind === 'number' &&
      (unitKey(f.unit) === unit || (f.unit.length === 0 && unitKey(f.label) === unit)))
    if (fields.length !== 1) { continue }
    fields[0].seed = values[0][0]
    done.push(fields[0].label + ' starts with ' + values[0][0].toString())
  }
  return done.join('; ')
}

/** Whether the request names `value` as a goal, a limit or the size of a tap rather than as a reading it has now. */
function aimedAt(prompt: string, value: number): boolean {
  let digits = /(\d+(?:[.,]\d+)?)/g
  let m = digits.exec(prompt)
  while (m !== null) {
    if (parseFloat(m[1].replace(',', '.')) === value) {
      let before = prompt.substring(Math.max(0, m.index - 30), m.index)
      let after = prompt.substring(m.index, Math.min(prompt.length, m.index + m[0].length + 30))
      if (/\b(goal|target|aim|reach|get (down |up )?to|lose|gain|under|below|above|over|at least|at most|up to|limit|per|each|every|log|add)\b\W*(\w+\W+)?$/i.test(before) ||
        /^[\d.,]+\s*[^\s\d]+\s+(a |per |each |with one |with a )?(goal|target|day|tap)\b/i.test(after)) { return true }
    }
    m = digits.exec(prompt)
  }
  return false
}

/** Labels of inputs that are settings by their words: a goal, a limit, a size, a gap, quiet or sleep hours, a warning level. */
const SETTING_WORDS: RegExp = /\b(threshold|goal|target|limit|size|gap|between|buffer|margin|warn|alert|soon|asleep|sleep|awake|wake|quiet|reminder interval|every)\b/i

/**
 * Marks the inputs that are settings: those the plan says are, or whose label says so, unless the request states their value (then
 * they are what the request is about: "12 hours before my flight"). Returns the labels marked, for the note.
 */
export function markSettings(sketch: Sketch, prompt: string): string[] {
  let marked: string[] = []
  let numbers = (prompt.match(/\d+(?:[.,:]\d+)?/g) ?? []).map((n: string): number => parseFloat(n.replace(',', '.').replace(':', '.')))
  for (let input of sketch.inputs) {
    let byWords = SETTING_WORDS.test(input.label) && input.kind !== 'text' && input.kind !== 'choice'
    if (!input.setting && !byWords) { continue }
    // As the request says it: a time of day as 7:30 (450 minutes), a length in hours or minutes (2 hours as 120 minutes).
    let said = (n: number): boolean => n === input.value || n * 60 === input.value || n === input.value * 60 ||
      (input.kind === 'time' && Math.floor(n) * 60 + Math.round((n - Math.floor(n)) * 100) === input.value)
    let stated = numbers.some(said) && input.value !== 0
    input.setting = !stated
    if (input.setting) { marked.push(input.label) }
  }
  return marked
}

type RequestSettingsNote = (sketch: Sketch, resolvedChoice: SketchInput | undefined) => string

function joinSettings(first: string, next: string): string {
  return first.length === 0 ? next : (next.length === 0 ? first : first + '; ' + next)
}

function prepareRequestSettings(sketch: Sketch, prompt: string): RequestSettingsNote {
  let wanted = requestedSeconds(prompt)
  let input = wanted.length === 1 ? soleLengthInput(sketch) : undefined
  let plannedChoice = input !== undefined && input.kind === 'choice' ? input : undefined
  // The selector sees the range's starting number, but sees a choice's options, not its starting index.
  let rangeStart = input !== undefined && plannedChoice === undefined ? startLengthOnRequested(input, wanted[0]) : ''
  let seeded = seedFromRequest(sketch, prompt)
  return (composed: Sketch, resolvedChoice: SketchInput | undefined): string => {
    let choice = resolvedChoice ?? plannedChoice
    let choiceStart = choice !== undefined && wanted.length === 1 ? startLengthOnRequested(choice, wanted[0]) : ''
    markSettings(composed, prompt)
    return joinSettings(joinSettings(rangeStart, choiceStart), seeded)
  }
}

/** Apply the request's explicit settings before selecting components or restoring a fallback. */
export function applyRequestSettings(sketch: Sketch, prompt: string): string {
  return prepareRequestSettings(sketch, prompt)(sketch, undefined)
}

class DrawnPlan {
  appAttempted: boolean = false
  text: string = ''
  plan: NeedsPlan | null = null
  sketch: Sketch | null = null
  tries: number = 0
}

/** One plan, streamed: each new shape of it goes to onSketch as it arrives. */
async function drawOnce(askPlan: SketchAsk, prompt: string, onSketch: (partial: Sketch) => void, think: boolean,
    cancellation?: OperationCancellation): Promise<string | null> {
  throwIfCancelled(cancellation)
  let shown = ''
  let show = (reply: string): void => {
    if (isCancelled(cancellation)) { return }
    let plan = parseNeedsPlan(reply)
    if (plan === null) { return }
    ensureCameraNeed(plan!, prompt)
    let sketch = planningSketch(plan!)
    if (sketch === null) { return }
    let signature = sketchSignature(sketch!)
    if (signature === shown) { return }
    shown = signature
    onSketch(sketch!)
  }
  let reply = await askPlan(NEEDS_PROMPT, prompt, (soFar: string): void => {
    let closed = closePartialJson(soFar)
    if (closed.length > 0) { show(closed) }
  }, think)
  throwIfCancelled(cancellation)
  if (reply !== null) { show(reply!) }
  return reply
}

/** A plan that can be used, asked for until there is one: the first, then once more with what was wrong with it quoted, then once thinking. */
async function drawPlan(askPlan: SketchAsk, prompt: string, onSketch: (partial: Sketch) => void, note: string = '',
    cancellation?: OperationCancellation): Promise<DrawnPlan> {
  throwIfCancelled(cancellation)
  let out = new DrawnPlan()
  let user = prompt + note
  for (let attempt = 0; attempt < 3; attempt++) {
    out.tries = attempt + 1
    throwIfCancelled(cancellation)
    let reply = await drawOnce(askPlan, user, onSketch, attempt === 2, cancellation)
    throwIfCancelled(cancellation)
    if (reply !== null) {
      try {
        let body = reply!.substring(reply!.indexOf('{'), reply!.lastIndexOf('}') + 1)
        let raw = JSON.parse(body) as Record<string, Object>
        let screens = raw['screens']
        if (screens !== undefined && (!Array.isArray(screens) || screens.length > 1)) { out.appAttempted = true }
      } catch (_e) {}
    }
    let problems: string[] = []
    let plan = reply !== null ? parseNeedsPlan(reply!, problems) : null
    let cameraProblem = plan !== null ? ensureCameraNeed(plan!, prompt) : ''
    let sketch = plan !== null ? planningSketch(plan!) : null
    let navigation = plan !== null ? navigationPlanProblem(plan!) : ''
    // Prose is only a heuristic. It may request a better plan, but cannot disable the ordinary fallback on its own.
    if (plan !== null && sketch !== null && navigation.length === 0 && cameraProblem.length === 0) {
      out.text = reply!
      out.plan = plan
      out.sketch = sketch
      return out
    }
    if (cameraProblem.length > 0) { problems.push(cameraProblem) }
    let wrong = navigation.length > 0 ? navigation : (problems.length > 0 ? problems.join('; ') :
      (reply === null ? 'there was no answer' : 'it was not one JSON object in the form asked for: ' + reply!.substring(0, 200)))
    user = prompt + note + '\n\nThe last answer could not be used: ' + wrong + '. Answer with the JSON object only, in the form asked for.'
  }
  return out
}

/**
 * Added to the request the plan is drawn from when the route was told part of the screen is a scene (AgentSurface.ets): the
 * plan model on its own makes a spinning wheel a figure and a button.
 */
export function sceneNote(scene: string): string {
  return '\n\nPart of this screen is a scene, one need of type scene: ' + scene
}

/**
 * Compose a new screen from the reviewed plan of needs. Jev selects widgets, formulas, effects, moments and supported layouts.
 */
export async function composeNeeds(prompt: string, askPlan: SketchAsk, askChoices: JevAsk,
    onSketch: (partial: Sketch) => void = (_s: Sketch): void => {}, widget: boolean = false,
    review: PlanReview | null = null, scene: string = '', sceneAllowed: boolean = true,
    cancellation?: OperationCancellation): Promise<ComposeResult> {
  throwIfCancelled(cancellation)
  let result = new ComposeResult()
  let started = Date.now()
  // What the plan is told besides the request: a widget's room, and the scene the route was told part of the screen is.
  let note = (widget ? WIDGET_NEEDS_NOTE : '') + (scene.length > 0 ? sceneNote(scene) : '')
  let drawn = await drawPlan(askPlan, prompt, onSketch, note, cancellation)
  throwIfCancelled(cancellation)
  result.sketchMs = Date.now() - started
  result.planTries = drawn.tries
  if (drawn.plan === null) {
    result.appPlanFailed = drawn.appAttempted
    result.note = 'no usable plan after ' + drawn.tries.toString() + ' tries'
    return result
  }
  let plan: NeedsPlan = drawn.plan!
  let sketch: Sketch = drawn.sketch!
  let text = drawn.text
  throwIfCancelled(cancellation)
  let settled = review !== null && sketch.questions.length > 0 ? await review(sketch) : ''
  throwIfCancelled(cancellation)
  // What each question stands at, the person's answer or its default, before a plan drawn again drops the questions.
  let answered: string[] = sketch.questions.map((q: SketchQuestion): string => answerTo(q)).filter((a: string): boolean => a.length > 0)
  let clarified: string[] = sketch.questions.filter((q: SketchQuestion): boolean => answerTo(q).length > 0)
    .map((q: SketchQuestion): string => q.ask + ' ' + answerTo(q))
  if (settled.length > 0) {
    prompt = prompt + '\n\n' + settled
    let again = Date.now()
    let redrawn = await drawPlan(askPlan, prompt, onSketch, note, cancellation)
    throwIfCancelled(cancellation)
    result.sketchMs += Date.now() - again
    result.replanned = true
    result.planTries += redrawn.tries
    if (redrawn.plan === null) {
      result.appPlanFailed = plan.screens.length > 1 || redrawn.appAttempted
      result.note = 'no usable plan drawn again after ' + redrawn.tries.toString() + ' tries'
      return result
    }
    plan = redrawn.plan!
    sketch = redrawn.sketch!
    sketch.questions = []
    text = redrawn.text
  }
  result.sketch = text
  // The route asked whether anything here is drawn and was told no: a scene the plan made up anyway (a coin flip that
  // asked for no animation) is built as any other need.
  let unscened = sceneAllowed ? 0 : plainScenes(plan)
  if (unscened > 0) {
    let redone = planningSketch(plan)
    if (redone !== null) { redone!.questions = sketch.questions; sketch = redone! }
  }
  // What the model added that the request does not ask for (a note, a reminder nobody named) is not built.
  let unasked = dropUnasked(plan, prompt)
  // A multi-screen app is written once from the full plan, before choosing any flat parts or sections.
  if (plan.screens.length > 1) {
    plan.request = prompt + (clarified.length > 0 ? '\n\nClarification answers (chosen or default):\n' + clarified.join('\n') : '')
    plan.compact = widget
    result.appPlan = plan
    result.note = 'shared app (' + plan.presentation + (widget ? ', compact' : '') + '): ' + plan.screens.map((s): string => s.id).join(', ')
    if (unasked.length > 0) {
      result.note += '; not in the request, so not built: ' + unasked.join('; ')
      result.dropped = unasked.map((words: string): string => 'not in the request: ' + words)
    }
    return result
  }
  // A widget has room for a few things: the plan was asked to keep to them, and what it did not is cut here.
  let cut: string[] = widget ? capForWidget(plan, WIDGET_ROOM) : []
  if (unasked.length > 0 || cut.length > 0) {
    let redone = sketchFrom(plan)
    if (redone !== null) { redone!.questions = sketch.questions; sketch = redone! }
  }
  let kept = keepAnswers(sketch, answered)
  if (kept.length > 0) { console.info('VERA-COMPOSE answers kept: ' + kept) }
  let finishSettings = prepareRequestSettings(sketch, prompt)
  throwIfCancelled(cancellation)
  let startedOn = ''
  let composed = await composeFromSketch(result, prompt, sketch, askChoices, widget, cancellation,
    (draft: Sketch, resolvedChoice: SketchInput | undefined): void => { startedOn = finishSettings(draft, resolvedChoice) })
  throwIfCancelled(cancellation)
  if (startedOn.length > 0) { composed.note += '; ' + startedOn + ', as the request says' }
  if (unscened > 0) { composed.note += '; no scene: the request asks for nothing drawn, so ' + unscened.toString() + ' is built as any other need' }
  if (unasked.length > 0) {
    composed.note += '; not in the request, so not built: ' + unasked.join('; ')
    for (let words of unasked) { composed.dropped.push('not in the request: ' + words) }
  }
  if (cut.length > 0) {
    composed.note += '; no room in a widget, so not built: ' + cut.join('; ')
    for (let words of cut) { composed.dropped.push('no room in a widget: ' + words) }
  }
  return composed
}
