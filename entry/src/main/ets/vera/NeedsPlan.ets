/**
 * The plan of a new screen as the model writes it when it knows nothing of how the screen will be built: the needs of the
 * request, in words, by what each does and whose data it is -- never by the part or the section of the catalogue that will do it.
 * NeedsChoose.ets chooses those; sketchFrom here turns the plan and the choices into the Sketch the composer reads
 * (VeraCompose.ets), so everything after the plan is as it was.
 *
 * The prompt names no section and no part. What it does say of a countdown, a stopwatch and entries is what the person sees,
 * which a part and a section of the catalogue both give.
 */

import { Sketch, parseSketch, unknownFormulaNames, formulaNamesId, SCENE_MARK } from './VeraCompose'

export const NEED_FIGURE: string = 'figure'
export const NEED_COUNTDOWN: string = 'countdown'
export const NEED_STOPWATCH: string = 'stopwatch'
export const NEED_ENTRIES: string = 'entries'
export const NEED_CONTENT: string = 'content'
export const NEED_ACTION: string = 'action'
export const NEED_OTHER: string = 'other'
/** A picture the app draws itself every frame, moving on its own or touched anywhere: written as a ui.Surface in the section hole. */
export const NEED_SCENE: string = 'scene'
/** A figure of the real world as it is now (a price, a rate, the weather), fetched by the app itself: the live_figure section. */
export const NEED_LIVE: string = 'live'
const NEED_TYPES: string[] = [NEED_FIGURE, NEED_LIVE, NEED_COUNTDOWN, NEED_STOPWATCH, NEED_ENTRIES, NEED_CONTENT, NEED_ACTION, NEED_SCENE, NEED_OTHER]

/** The moments an action can be tied to, for the choice of what does a need (NeedsChoose.ets). */
export const ON_END: string = 'countdown_end'
export const ON_ADDED: string = 'entry_added'
export const ON_TAP: string = 'row_tap'
export const ON_BUTTON: string = 'button'
export const ON_TIME: string = 'time'
const ON_MOMENTS: string[] = [ON_END, ON_ADDED, ON_TAP, ON_BUTTON, ON_TIME, 'other']

/**
 * The numbers a screen's time and entries give a formula, under names that mean the same whoever gives them. The composer
 * reads them under its own (right-hand) names.
 */
const QUANTITIES: string[][] = [['clock.remaining', 'remaining'], ['clock.elapsed', 'elapsed'], ['clock.duration', 'duration'],
  ['entries.count', 'entryCount'], ['entries.total', 'entryTotal'],
  ['entries.secondTotal', 'entry_second_total'], ['entries.productTotal', 'entry_product_total']]

export class Need {
  /** Stable within a plan; old one-screen replies receive a positional id. */
  id: string = ''
  /** References to needs whose data this presentation uses, not copies of their collections. */
  uses: string[] = []
  /** One of NEED_TYPES. */
  type: string = NEED_OTHER
  /** The need's own words: what it is, for the question of what does it. */
  words: string = ''
  /** The need as the composer's plan holds it (VeraCompose.ets's parseSketch reads these fields): a figure, a countdown, ... */
  raw: Record<string, Object> = {}
  /** For an action: the moment it is tied to. */
  on: string = ''
  /** For a figure: the quantities it reads (clock.remaining, entries.count, ...). */
  reads: string[] = []
  /** For a countdown: the id the plan says sets its length. */
  length: string = ''
  /** For content and an action: the words of the request that ask for it, as the model quoted them. */
  from: string = ''
}

export class NeedScreen {
  id: string = ''
  needs: string[] = []
}

export class NeedTransition {
  from: string = ''
  to: string = ''
  on: string = ''
  /** Optional need id followed by .id: the selected record, never its array position. */
  record: string = ''
}

export class NeedsPlan {
  /** Effective request after blocking questions, set by composeNeeds before the app handoff. */
  request: string = ''
  /** Title, eyebrow, subtitle, inputs, constants, questions: as the composer's plan has them. */
  base: Record<string, Object> = {}
  needs: Need[] = []
  /** Omitted in old replies and ordinary one-screen apps. */
  screens: NeedScreen[] = []
  startScreen: string = ''
  /** Presentation is independent of entry point: peer views can be tabs; record flows use pages. */
  presentation: string = 'pages'
  compact: boolean = false
  transitions: NeedTransition[] = []
}

/** The shared needs planner instructions (D123). Keep the evaluated text unchanged. */
export const NEEDS_PROMPT: string = `Turn the request into one compact JSON plan for a phone app. No code. For a live interaction, describe its visual priority in the need: put the main controls first, before settings or history. Specify large direct touch targets, what tapping each does and the visible response. When several sides take turns or act independently, make each side’s display its own large tap target. Preserve every requested input, result, interaction, constraint, unit and external effect exactly once. Use short labels (1–3 words) in the user's language. Omit empty arrays, optional defaults and redundant prose. No invented features.

{"title":"short title","eyebrow":"SHORT LABEL","subtitle":"short line","inputs":[input],"constants":[constant],"needs":[need],"questions":[question]}
Use unique camelCase ids. Each input is a shared editable control: {id,label,kind:amount|percent|count|choice|toggle|text|time,measure:money|percent|count|seconds|minutes|number,min,max,value,unit}. Use numbers for ranges and starting values, sensible defaults unless specified. For choice add options:[{label,value:number}], starting value is the option index; formulas read the option's numeric value. setting:true only for rarely changed settings. Fixed numbers are constants {id,label,value,measure}, not inputs. Time of day is minutes since midnight. Durations are seconds unless typed in minutes; hours and days use measure number with unit.

needs in dependency order. Use a built-in only if it can perform the entire interaction it controls. If any part needs different controls, timing or state transitions, use one other or scene need for that whole interaction, including its state, controls and results. Do not include a partial built-in for it. Keep settings as inputs. Use entries only for records the user wants to keep. Choose from:
{"type":"figure","id":"...","label":"...","means":"short precise meaning","format":"plain","unit":"","formula":"...","example":{"given":{"inputId":2},"result":4}}
Every figure needs a correct numeric worked example: give actual ids and quantities read directly or transitively and verify the result. Formula uses numbers, ids of inputs, constants, live and earlier figures, + - * / %, parentheses, floor ceil round abs min max pow sqrt. Prefer one operation per figure, shown:false for intermediate figures only. Format money|percent (0–100)|count|seconds|minutes|time_of_day|fraction (0–1 progress)|yes_no (1/0)|plain. Use decimals 0–6 when needed. Use the requested units. Never invent operands.
{"type":"entries","label":"...","fields":[{"id":"...","label":"...","kind":"text"}]}
User records start empty. Fields are text|number|time|date|toggle; numbers can include measure, unit, decimals and value. Per-entry data belongs here, never in shared inputs. Preserve who owns each entry. Form, add, list, remove, persistence, timestamp, entries.count and entries.total (sum of FIRST numeric field only) are automatic. No fields for one-tap logging. One-screen entries support up to six fields. If the record model cannot fit, describe the complete editor and all fields together in other; never truncate. With exactly two numeric fields, entries.secondTotal sums the second numeric field and entries.productTotal sums the products of both numeric fields per row. Use these quantities directly in figure formulas, with numeric samples under those same names in example.given. Do not display intermediate totals. For a displayed row calculation use a separate figure with a formula over both field ids (+, - or *) and a one-row example. Put editing in its own other need. For unsupported computations, grouping, ordering or totals specify exact operands, scope, units and behavior in other. Do not substitute a simple total.
{"type":"countdown","label":"...","length":"durationId"} or {"type":"stopwatch","label":"..."} includes start, stop, reset, time display and clock.elapsed in seconds; countdown also has clock.remaining and clock.duration.
{"type":"live","id":"...","label":"...","means":"...","measure":"number","unit":"...","query":"specific current search terms"} for up to three changing real-world numbers fetched from a fixed source, not manually supplied values. Measures money|percent|count|number.
{"type":"content","what":"...","from":"exact request quote"} for supplied starter material, facts, suggestions or steps, including their own progress. Not personal records.
{"type":"action","id":"...","when":"...","what":"...","asked":true,"on":"button","from":"exact request quote"} only for requested external phone effects. on: countdown_end|entry_added|row_tap|button|time|other. Include required times and arguments. Alarms are not countdowns.
{"type":"scene","what":"drawing, motion, touch, controls, outcome and linked state","from":"exact request quote"} only for requested custom drawing or animation. Not charts or camera.
{"type":"other","what":"precise remaining behavior"} for requirements not already covered, including camera preview and capture. Keep related behavior together. Don't repeat built-ins.

Only for distinct views, detail or separate editing flows: give every need an id. Add presentation:pages|tabs, screens:[{id,needs:[need ids]}], startScreen:id, transitions:[{from,to,on,record:optional owningNeed.id}]. Use 2–8 reachable screens, a single owner per collection, uses:[need ids] for consumers, stable selection and save/cancel. Inline forms need no navigation.
Omit questions when a reasonable default works. Do not ask about optional features, adjustable settings or standard rules. Only when essential information has no safe default and changes the app: at most two {id,ask,options:[2–4 short strings],default:index}. Plan for the default. Before replying check all requested features, edge cases and formulas. Output JSON only.`

function text(o: Record<string, Object>, key: string): string {
  let v = o[key]
  return typeof v === 'string' ? (v as string).trim() : ''
}

/** The quantities of QUANTITIES a formula (or the sample numbers of its example) names. */
function quantitiesIn(raw: Record<string, Object>): string[] {
  let found: string[] = []
  let formula = text(raw, 'formula')
  for (let q of QUANTITIES) { if (formula.indexOf(q[0]) >= 0 && found.indexOf(q[0]) < 0) { found.push(q[0]) } }
  return found
}

/** A formula, or the names of an example's sample numbers, with the quantities under the composer's own names. */
function composerNames(s: string): string {
  let out = s
  for (let q of QUANTITIES) { out = out.split(q[0]).join(q[1]) }
  return out
}

/** The plan from the model's reply, or null when it is not one. */
export function parseNeedsPlan(reply: string, problems: string[] = []): NeedsPlan | null {
  let start = reply.indexOf('{')
  let end = reply.lastIndexOf('}')
  if (start < 0 || end <= start) { return null }
  let o: Record<string, Object>
  try {
    o = JSON.parse(reply.substring(start, end + 1)) as Record<string, Object>
  } catch (_e) {
    return null
  }
  let plan = new NeedsPlan()
  let keep: string[] = ['title', 'eyebrow', 'subtitle', 'inputs', 'constants', 'questions']
  for (let key of keep) { if (o[key] !== undefined) { plan.base[key] = o[key] } }
  let needs = o['needs']
  if (!Array.isArray(needs)) { return o['screens'] === undefined ? plan : null }
  for (let item of needs as Object[]) {
    if (item === null || typeof item !== 'object') { continue }
    let raw = item as Record<string, Object>
    let type = text(raw, 'type')
    if (NEED_TYPES.indexOf(type) < 0) { continue }
    let need = new Need()
    need.id = text(raw, 'id') || 'need' + plan.needs.length.toString()
    let uses = raw['uses']
    let multi = Array.isArray(o['screens']) && (o['screens'] as Object[]).length > 1
    if (multi && uses !== undefined && (!Array.isArray(uses) || (uses as Object[]).some((v: Object): boolean => typeof v !== 'string'))) {
      problems.push('Need ' + need.id + ' has invalid uses: expected an array of need ids')
      return null
    }
    need.uses = multi && uses !== undefined ? (uses as string[]).slice() : []
    need.type = type
    need.raw = raw
    if (type === NEED_FIGURE) {
      need.words = text(raw, 'label') + (text(raw, 'means').length > 0 ? ' (' + text(raw, 'means') + ')' : '')
      need.reads = quantitiesIn(raw)
    } else if (type === NEED_LIVE) {
      need.words = text(raw, 'label') + (text(raw, 'means').length > 0 ? ' (' + text(raw, 'means') + ')' : '')
    } else if (type === NEED_COUNTDOWN || type === NEED_STOPWATCH || type === NEED_ENTRIES) {
      need.words = text(raw, 'label')
      need.length = text(raw, 'length')
    } else if (type === NEED_ACTION) {
      need.words = text(raw, 'when') + ': ' + text(raw, 'what')
      need.on = ON_MOMENTS.indexOf(text(raw, 'on')) >= 0 ? text(raw, 'on') : 'other'
      need.from = text(raw, 'from')
    } else {
      need.words = text(raw, 'what')
      if (type === NEED_CONTENT || type === NEED_SCENE) { need.from = text(raw, 'from') }
    }
    plan.needs.push(need)
  }
  let problem = readScreens(plan, o)
  if (problem.length > 0) { problems.push(problem); return null }
  return plan
}

/** Screen plans are validated before they can bypass the one-screen composer. No guessed dangling references. */
function readScreens(plan: NeedsPlan, raw: Record<string, Object>): string {
  let screens = raw['screens']
  // Optional one-screen metadata must not impose the shared-app id/reference contract on legacy plans.
  if (Array.isArray(screens) && screens.length < 2) { return '' }
  if (screens === undefined) {
    return raw['startScreen'] === undefined && raw['transitions'] === undefined ? '' : 'startScreen/transitions require screens'
  }
  if (!Array.isArray(screens) || screens.length > 8) { return 'screens must be an array of 2 to 8 screens' }
  let presentation = raw['presentation']
  if (presentation !== undefined && presentation !== 'pages' && presentation !== 'tabs') { return 'presentation must be pages or tabs' }
  if (presentation !== undefined) { plan.presentation = presentation as string }
  let validId = (id: string): boolean => /^[a-z][A-Za-z0-9_]{0,47}$/.test(id)
  let ids: string[] = []
  for (let n of plan.needs) {
    if (!validId(text(n.raw, 'id'))) { return 'Every multi-screen need requires a valid id: missing/invalid id for ' + n.words }
    if (ids.indexOf(n.id) >= 0) { return 'Duplicate need id: ' + n.id }
    ids.push(n.id)
  }
  for (let n of plan.needs) {
    for (let id of n.uses) {
      if (ids.indexOf(id) < 0 || id === n.id) { return 'Need ' + n.id + ' has dangling/self uses reference: ' + id }
    }
  }
  let screenIds: string[] = []
  for (let item of screens as Object[]) {
    if (item === null || typeof item !== 'object') { return 'Each screen must be an object with id and needs' }
    let value = item as Record<string, Object>
    let screen = new NeedScreen()
    screen.id = text(value, 'id')
    if (!validId(screen.id) || screenIds.indexOf(screen.id) >= 0) { return 'Missing, invalid or duplicate screen id: ' + screen.id }
    let refs = value['needs']
    if (!Array.isArray(refs) || refs.some((id: Object): boolean => typeof id !== 'string' || ids.indexOf(id as string) < 0)) {
      return 'Screen ' + screen.id + ' needs must reference declared need ids'
    }
    screen.needs = (refs as string[]).slice()
    screenIds.push(screen.id)
    plan.screens.push(screen)
  }
  plan.startScreen = text(raw, 'startScreen')
  if (screenIds.indexOf(plan.startScreen) < 0) { return 'startScreen must reference a declared screen id' }
  let transitions = raw['transitions']
  if (transitions !== undefined && !Array.isArray(transitions)) { return 'transitions must be an array' }
  for (let item of (transitions ?? []) as Object[]) {
    if (item === null || typeof item !== 'object') { return 'Each transition must be an object' }
    let value = item as Record<string, Object>
    let t = new NeedTransition()
    t.from = text(value, 'from'); t.to = text(value, 'to'); t.on = text(value, 'on'); t.record = text(value, 'record')
    if (value['record'] !== undefined && typeof value['record'] !== 'string') { return 'Transition record must be a need id or need.id string' }
    // A bare declared owner names the same record source. Canonicalize locally rather than buying another plan.
    if (ids.indexOf(t.record) >= 0) { t.record += '.id' }
    if (screenIds.indexOf(t.from) < 0 || screenIds.indexOf(t.to) < 0 || t.on.length === 0) { return 'Transition requires declared from/to screens and a nonempty on' }
    if (t.record.length > 0 && (!t.record.endsWith('.id') || ids.indexOf(t.record.substring(0, t.record.length - 3)) < 0)) { return 'Transition has an undeclared record owner: ' + t.record }
    plan.transitions.push(t)
  }
  let reached: string[] = [plan.startScreen]
  for (let i = 0; i < screenIds.length; i++) {
    for (let t of plan.transitions) { if (reached.indexOf(t.from) >= 0 && reached.indexOf(t.to) < 0) { reached.push(t.to) } }
  }
  return reached.length === screenIds.length ? '' : 'Every screen must be reachable from startScreen through transitions'
}

/** A named destination in prose must not silently go through the lossy flat composer.
 * Conservative English structural guard, not a semantic classifier of every possible request.
 */
export function navigationPlanProblem(plan: NeedsPlan): string {
  if (plan.screens.length > 1) { return '' }
  // Action needs describe the PHONE's destinations, not this app's internal views.
  let words = plan.needs.filter((n: Need): boolean => n.type !== NEED_ACTION).map((n: Need): string => n.words).join('\n')
  if (!/\b(?:detail|editor|edit|second|another|separate)\s+(?:screen|view|page)\b|\b(?:opens?|navigat\w*)\b[^.\n]{0,80}\b(?:details|editor|screen|page)\b/i.test(words)) { return '' }
  return 'The needs describe navigation to a detail/editor or another view, but the plan has no multi-view metadata. ' +
    'Declare screens, startScreen and transitions for every destination; use one shared collection and record IDs. ' +
    'Use presentation pages for list/detail/editor flows or tabs for peer views. Do not flatten the navigation into a single inline section.'
}

/** The ids of `list`'s records ('inputs', 'constants'), in order; a row without one is skipped. */
function idsOf(plan: NeedsPlan, list: string): string[] {
  let out: string[] = []
  let raw = plan.base[list]
  if (!Array.isArray(raw)) { return out }
  for (let item of raw as Object[]) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) { continue }
    let id = text(item as Record<string, Object>, 'id')
    if (id.length > 0 && out.indexOf(id) < 0) { out.push(id) }
  }
  return out
}

/**
 * The ids of the figures the app's plan works out by itself (PlanSlot.worked), so nothing of the phone's is looked up for
 * them. The rule is the composer's (workedByPlan, VeraCompose.ets), over the plan's own names: a figure whose formula reads
 * only what the app has -- its inputs, its constants, the figures and live figures before it, and the clock's and entries'
 * quantities -- and reads no live figure, directly or through a figure before it.
 *
 * A formula naming something the app does not have is not one the plan works out: it cannot bind, and what the figure
 * really needs is likely the phone's own (free storage as `freeBytes / 1000000000`), so it is looked up like any other need.
 */
export function workedNeedIds(plan: NeedsPlan): Set<string> {
  let out: Set<string> = new Set<string>()
  let known: string[] = idsOf(plan, 'inputs').concat(idsOf(plan, 'constants'))
  // Both spellings of the clock's and entries' quantities: the plan writes the left-hand names, the composer the right.
  for (let q of QUANTITIES) { known.push(q[0]); known.push(q[1]) }
  let live: string[] = []
  for (let n of plan.needs) {
    let id = text(n.raw, 'id')
    let formula = text(n.raw, 'formula')
    if (n.type === NEED_FIGURE && formula.length > 0) {
      let readsLive = live.some((l: string): boolean => formulaNamesId(formula, l))
      if (!readsLive && unknownFormulaNames(formula, known).length === 0 && id.length > 0) { out.add(id) }
      if (readsLive && id.length > 0) { live.push(id) }
    }
    if (n.type === NEED_LIVE && id.length > 0) { live.push(id) }
    if ((n.type === NEED_FIGURE || n.type === NEED_LIVE) && id.length > 0 && known.indexOf(id) < 0) { known.push(id) }
  }
  return out
}

/** Only metadata and questions, not the lossy one-list/one-clock projection, for the app-plan handoff. */
export function planningSketch(plan: NeedsPlan): Sketch | null {
  return plan.screens.length > 1 ? parseSketch(JSON.stringify(plan.base)) : sketchFrom(plan)
}

/** The first need of a type, or null. One countdown, one stopwatch and one list of entries make a screen: a second is left to `other`. */
export function needOf(plan: NeedsPlan, type: string): Need | null {
  for (let n of plan.needs) { if (n.type === type) { return n } }
  return null
}

/**
 * The composer's plan for this one: each need as its own field. A need the choices give to a section of the catalogue is
 * a `ready` need (NeedsChoose.ets puts Jev's answer for it where readComposition looks); the others are as the plan wrote them.
 * Null when the composer cannot read the result.
 */
export function sketchFrom(plan: NeedsPlan): Sketch | null {
  let o: Record<string, Object> = {}
  Object.keys(plan.base).forEach((key: string) => { o[key] = plan.base[key] })
  let values: Object[] = []
  let events: Object[] = []
  let ready: Object[] = []
  let live: Object[] = []
  let other: Object[] = []
  for (let n of plan.needs) {
    let r: Record<string, Object> = {}
    Object.keys(n.raw).forEach((key: string) => { r[key] = n.raw[key] })
    if (n.type === NEED_FIGURE) {
      r['formula'] = composerNames(text(r, 'formula'))
      let example = r['example']
      if (example !== null && example !== undefined && typeof example === 'object') {
        let e = example as Record<string, Object>
        let given = e['given']
        if (given !== null && given !== undefined && typeof given === 'object') {
          let g = given as Record<string, Object>
          let renamed: Record<string, Object> = {}
          Object.keys(g).forEach((key: string) => { renamed[composerNames(key)] = g[key] })
          let e2: Record<string, Object> = {}
          Object.keys(e).forEach((key: string) => { e2[key] = e[key] })
          e2['given'] = renamed
          r['example'] = e2
        }
      }
      values.push(r)
    } else if (n.type === NEED_COUNTDOWN || n.type === NEED_STOPWATCH) {
      // One clock per screen: a second is left to the part's own rule in parseSketch (a stopwatch beside a countdown is `other`).
      if (n.type === NEED_COUNTDOWN && o['countdown'] === undefined) { o['countdown'] = r }
      else if (n.type === NEED_STOPWATCH && o['stopwatch'] === undefined) { o['stopwatch'] = r }
      else { other.push('a second ' + (n.type === NEED_COUNTDOWN ? 'countdown' : 'stopwatch') + ': ' + n.words) }
    } else if (n.type === NEED_ENTRIES) {
      if (o['list'] === undefined) { o['list'] = r } else { other.push('a second list of entries: ' + n.words) }
    } else if (n.type === NEED_LIVE) {
      live.push(r)
    } else if (n.type === NEED_CONTENT) {
      ready.push(n.words)
    } else if (n.type === NEED_ACTION) {
      events.push(r)
    } else if (n.type === NEED_SCENE) {
      if (isCameraNeed(n.words)) {
        // A camera view is not a drawn scene: the written section uses ui.Camera, with a live preview, not a Surface.
        other.push(n.words)
      } else {
        // Marked, so it goes to the written section as a scene: nothing of the catalogue or the parts draws one.
        other.push(SCENE_MARK + n.words)
      }
    } else {
      other.push(n.words)
    }
  }
  o['values'] = values
  o['events'] = events
  o['ready'] = ready
  o['live'] = live
  o['other'] = other
  return parseSketch(JSON.stringify(o))
}

const CAMERA_SCAN_WORD: RegExp = /\bscan(?:s|ned|ning|ners?)?\b/i

export function isCameraNeed(words: string): boolean {
  return /\b(?:cameras?|photograph(?:s|ed|ing|y)?)\b/i.test(words) || CAMERA_SCAN_WORD.test(words)
}

/**
 * True only for a need the capture fragment can actually satisfy on its own:
 * framing a live preview, snapping one photo and keeping it. A need that also
 * asks to scan, decode, recognize or identify something (a QR scanner that
 * decodes a code and opens its URL), or one that mentions a camera only in
 * passing (a camera-settings checklist, "display ... without taking photos"),
 * is not satisfied by appending a captured JPEG to a photo list, so it returns
 * false and is left for the section writer -- the rest of the behavior stays
 * open instead of being silently dropped with no unsupported-feature notice.
 */
export function isCameraCaptureNeed(words: string): boolean {
  if (!isCameraNeed(words)) { return false }
  if (CAMERA_SCAN_WORD.test(words) ||
      /\b(qr|barcode|bar\s?code|decode|recognize|recognise|identify|detect|checklist|settings)\b/i.test(words)) {
    return false
  }
  if (/without\b[^.]*\b(taking|capturing|snapping|shooting)\b/i.test(words)) { return false }
  return true
}

/**
 * A request that says the person photographs or scans something must keep a
 * camera need even when the plan leaves it out: the Exam Prep starter does, and
 * a plan without it served a practice screen with no way to photograph a page.
 * The need is written as other, so the section writer gets ui.Camera.
 * For a multi-screen plan, return a retry reason if the camera has no screen.
 */
export function ensureCameraNeed(plan: NeedsPlan, prompt: string): string {
  if (!isCameraNeed(prompt)) { return '' }
  for (let n of plan.needs) {
    if ((isCameraNeed(n.words) || isCameraNeed(n.from)) &&
        (plan.screens.length === 0 || plan.screens.some((s: NeedScreen): boolean => s.needs.indexOf(n.id) >= 0))) { return '' }
  }
  if (plan.screens.length > 0) {
    return 'Describe the requested camera need, give it an id and reference that id on the relevant screen'
  }
  let need = new Need()
  need.type = NEED_OTHER
  need.words = 'A live camera view inside the app: the person frames what they want to photograph and taps a shutter; ' +
    'the captured photo is shown and kept.'
  plan.needs.push(need)
  return ''
}

const STOP_WORDS: string[] = ['the', 'and', 'for', 'with', 'that', 'this', 'when', 'from', 'your', 'you', 'are', 'its', 'has', 'have', 'will',
  'all', 'any', 'can', 'each', 'every', 'into', 'then', 'than', 'what', 'who', 'how', 'out', 'one', 'new', 'get', 'set', 'per']

/** Spaces and punctuation, ASCII and the wide forms Chinese and Japanese write: what separates words in any script. */
const BREAKS: RegExp = /[\s!-/:-@[-`{-~ -¿ -⁯　-〿！-／：-＠［-｀｛-･]+/
/**
 * Scripts written without spaces between words (Chinese, Japanese kana, Thai, Lao, Myanmar, Khmer): there a run between two breaks is a
 * whole clause, so it is compared by its pairs of characters instead.
 */
const UNSPACED: RegExp = /[㐀-鿿豈-﫿぀-ヿ฀-໿က-႟ក-៿]/

/** Lower case, the wide forms as the narrow ones, every run of breaks one space. */
function plain(sentence: string): string {
  return sentence.normalize('NFKC').toLowerCase().split(BREAKS).filter((w: string): boolean => w.length > 0).join(' ')
}

/**
 * The words of a sentence that carry its meaning: lower case, three letters or more, not one of the small ones; in a script written
 * without spaces, each pair of characters (a single character when that is all there is).
 */
function meaningWords(sentence: string): string[] {
  let found: string[] = []
  let add = (w: string): void => { if (found.indexOf(w) < 0) { found.push(w) } }
  for (let w of plain(sentence).split(' ')) {
    if (w.length === 0) { continue }
    if (UNSPACED.test(w)) {
      if (w.length === 1) { add(w) }
      for (let i = 0; i + 1 < w.length; i++) { add(w.substring(i, i + 2)) }
    } else if (w.length >= 3 && STOP_WORDS.indexOf(w) < 0) {
      add(w)
    }
  }
  return found
}

/**
 * Whether the words a need quotes from the request are in it: the quote as it stands, in any language, or at least half of its meaning
 * words are the request's own (a plural or a longer form of one counts). A quote that is not from the request is a need the model made
 * up; one with nothing to compare (no meaning words) cannot be judged, and stays.
 */
export function asksFor(request: string, quote: string): boolean {
  let q = plain(quote)
  if (q.length === 0) { return false }
  if (plain(request).indexOf(q) >= 0) { return true }
  let words = meaningWords(quote)
  if (words.length === 0) { return true }
  let have = meaningWords(request)
  let same = (a: string, b: string): boolean => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)))
  let found = words.filter((w: string): boolean => have.some((h: string): boolean => same(w, h))).length
  return found * 2 >= words.length
}

/**
 * The needs the request does not ask for, taken out of the plan: a content or action need whose quote is not the request's (one with no
 * quote stays). The
 * inputs and figures such an action needed are left with nothing that reads them, and the composer leaves them out.
 * Returns the words of each need dropped.
 */
export function dropUnasked(plan: NeedsPlan, request: string): string[] {
  let dropped: string[] = []
  let kept: Need[] = []
  for (let n of plan.needs) {
    // A need with no quote at all cannot be judged and stays: the check is for what the model made up and signed with words not the request's.
    if ((n.type === NEED_CONTENT || n.type === NEED_ACTION) && n.from.length > 0 && !asksFor(request, n.from)) {
      dropped.push(n.words.length > 60 ? n.words.substring(0, 60) + '...' : n.words)
    } else {
      kept.push(n)
    }
  }
  plan.needs = kept
  // Do not hand a writer references to a need the request never asked for.
  let ids = kept.map((n: Need): string => n.id)
  for (let n of kept) { n.uses = n.uses.filter((id: string): boolean => ids.indexOf(id) >= 0) }
  for (let s of plan.screens) { s.needs = s.needs.filter((id: string): boolean => ids.indexOf(id) >= 0) }
  for (let t of plan.transitions) {
    if (t.record.length > 0 && ids.indexOf(t.record.substring(0, t.record.length - 3)) < 0) { t.record = '' }
  }
  return dropped
}

/** Every scene of the plan made a need of type other, with the same words; returns how many there were. */
export function plainScenes(plan: NeedsPlan): number {
  let n = 0
  for (let need of plan.needs) {
    if (need.type === NEED_SCENE) { need.type = NEED_OTHER; n++ }
  }
  return n
}

/** How many things a widget in a chat reply has room for: it is about 360 by 420 vp and does not scroll. */
export const WIDGET_ROOM: number = 5

/** Added to the request the plan is drawn from, for a widget; the cap below holds when the model does not keep to it. */
export const WIDGET_NEEDS_NOTE: string =
  '\n\nThis app is a small widget inside a chat reply, about 360 by 420 points with no scrolling: plan only the ' +
  WIDGET_ROOM.toString() + ' things the request names first or most plainly, and leave the rest out. ' +
  'Keep requested navigation: declare the same screens/startScreen/transitions as a full app. Use tabs for peer views, pages for record detail/editor flows. ' +
  'Do not cut a declared multi-view flow into independent blocks; keep each active view compact.'

/**
 * A widget's plan cut to what fits in it: the first `room` needs the person sees, in the plan's order. A figure that only feeds
 * another (`shown: false`) takes no room. What read a need that was cut goes with it: a figure of the entries or the clock, an
 * action at the end of the countdown or on an entry. Returns the words of each need cut.
 */
export function capForWidget(plan: NeedsPlan, room: number): string[] {
  let cut: Need[] = []
  let kept: Need[] = []
  let seen = 0
  for (let n of plan.needs) {
    if (n.type === NEED_FIGURE && n.raw['shown'] === false) { kept.push(n); continue }
    if (seen < room) { seen++; kept.push(n) } else { cut.push(n) }
  }
  let has = (type: string): boolean => kept.some((n: Need): boolean => n.type === type)
  let supplied = (reads: string): boolean => reads.startsWith('entries.') ? has(NEED_ENTRIES) : has(NEED_COUNTDOWN) || has(NEED_STOPWATCH)
  // A figure's formula names the figures and the live figures before it by id: one that names one cut is cut with it.
  let readsCut = (n: Need): boolean => {
    let formula = text(n.raw, 'formula')
    return formula.length > 0 && cut.some((c: Need): boolean => {
      let id = c.type === NEED_FIGURE || c.type === NEED_LIVE ? text(c.raw, 'id') : ''
      return formulaNamesId(formula, id)
    })
  }
  let orphan = (n: Need): boolean => {
    if (n.type === NEED_FIGURE) { return n.reads.some((q: string): boolean => !supplied(q)) || readsCut(n) }
    if (n.type === NEED_ACTION) {
      return (n.on === ON_END && !has(NEED_COUNTDOWN)) || ((n.on === ON_ADDED || n.on === ON_TAP) && !has(NEED_ENTRIES))
    }
    return false
  }
  // A figure cut may have been what another figure read, so the check runs until nothing more goes.
  for (let again = true; again;) {
    again = false
    let next: Need[] = []
    for (let n of kept) { if (orphan(n)) { cut.push(n); again = true } else { next.push(n) } }
    kept = next
  }
  plan.needs = kept
  return cut.map((n: Need): string => n.words.length > 60 ? n.words.substring(0, 60) + '...' : n.words)
}
