/**
 * The slow fill of a plan (ScreenPlan.ets): the slots nothing ready does, written by the model as one section of the
 * program (AgentCustom.ets's writeSection) against the rest of the plan, checked, and put in the plan as the component
 * that fills them. Whichever way the plan was made -- the agent's sketch or the blocks' layout -- it is filled the same way.
 */

import { AgentHost, HoleRecord, checkAgent, agentCancellation } from './AgentHost'
import { CustomRequest, CustomResult, writeSection, stillWorks, sectionWriterRequest } from './AgentCustom'
import { SectionWriterRequest } from '../codewriter/routing/CodeRequestRouter'
import { FragmentSpec, StateFieldSpec, cameraCaptureFragment } from '../VeraTemplates'
import { ScreenPlan, PlanComponent, PlanSlot, assemblePlan, FILL_HOLE, FILL_REPORTED, NOTICE_SPLIT, NOTICE_INSTEAD_TITLE } from '../ScreenPlan'
import { PartsContract } from '../VeraCompose'
import { isCameraCaptureNeed } from '../NeedsPlan'
import { withoutRepeatedButtons } from './AgentClaims'

const OUTCOME_WRITTEN: string = 'written'
const OUTCOME_PARTIAL: string = 'partial'
const OUTCOME_REPORTED: string = 'reported'
const OUTCOME_KNOWN: string = 'known'

function recordOf(plan: ScreenPlan, prompt: string, slots: PlanSlot[], written: CustomResult, outcome: string): HoleRecord {
  let r = new HoleRecord()
  r.prompt = prompt
  r.origin = plan.origin
  r.needs = slots.map((s: PlanSlot): string => s.need)
  r.phone = slots.map((s: PlanSlot): boolean => s.phone)
  r.outcome = outcome
  r.attempts = written.attempts
  r.thought = written.thought
  r.ms = written.ms
  r.missed = written.missed
  r.why = written.cannot.length > 0 ? written.cannot : written.failed
  let s = written.section
  if (s !== null) {
    r.code = s.supportClass + '\n' + s.stateFields.map((f: StateFieldSpec): string => f.name + ': ' + f.type).join('\n') +
      '\n' + s.functions + '\n' + s.viewBlock
  }
  return r
}

/** Text as it goes between the quotes of a VERA string literal: no quotes, backslashes or line breaks. */
function literal(text: string): string {
  return text.split('\\').join('/').split('"').join("'").split('\n').join(' ').trim()
}

/** The title of a notice that says what the screen does instead of what was asked: shown after the rest, not as a warning. */
export const NOTICE_INSTEAD: string = NOTICE_INSTEAD_TITLE

/** Whether the writer's sentence says what the screen offers in place of the thing it cannot do. */
export function offersInstead(why: string): boolean {
  return /\binstead\b|,\s*so\s+(it|you|the app|this app|this)\b|\bbut (it|you) can\b/i.test(why)
}

/** The first sentence of `text`, at most 140 characters. */
function firstSentence(text: string): string {
  let t = text.trim()
  let at = t.search(/[.!?](\s|$)/)
  if (at > 0) { t = t.substring(0, at + 1) }
  return t.length > 140 ? t.substring(0, 137).trim() + '...' : t
}

/**
 * A warning in place of what could not be built. The plan's needs are its own wording, not the person's, so the title is
 * fixed and `why` -- the writer's own sentence for the person when it said it cannot -- carries the rest.
 */
export function noticeBlock(cannot: boolean, why: string): FragmentSpec {
  let unchecked = !cannot && why.startsWith('It may not do')
  // A refusal that says what is offered instead is not a refusal: the screen does the nearest thing (Baby fever: "cannot show a
  // care card of its own, so the guidance is written out"; Water: "cannot post a notification, so ..."). A warning above
  // everything that works read as if the app were broken; it is a quiet line after the rest (ScreenPlan.ets's assemblePlan).
  let instead = cannot && offersInstead(why)
  let title = instead ? NOTICE_INSTEAD :
    (cannot ? 'Not available on this phone' : (unchecked ? 'Not checked' : 'Part of this app could not be built'))
  // The person sees one short sentence: the plan's needs and the writer's failure are its own wording and stay in the trace.
  let body = cannot ? firstSentence(why) : (unchecked ? 'This part may not work exactly as described.' : 'Try asking for it again, or describe it differently.')
  let style = instead ? 'default' : 'warning'
  let icon = instead ? 'info' : 'warning'
  let view = '{\n  sections.push(ui.Section("supporting", "", "", [ui.InsetBanner("' + style + '", "' + literal(title) + '", "' +
    literal(body) + '", "", "", "' + icon + '")]));\n}'
  let spec = new FragmentSpec('notice', '', '', [], '', '', '', view, [], [])
  spec.indexed = false
  // A warning shows under the title; one that says what is done instead goes after what it explains (ScreenPlan.ets).
  spec.viewFirst = !instead
  // Its title and words, for the notices of one screen to be shown as one (ScreenPlan.ets's assemblePlan).
  spec.criteria = literal(title) + NOTICE_SPLIT + literal(body)
  return spec
}

/**
 * The screen's subtitle is the plan's own line about what the app does, written before anything was built: when part of the
 * screen is a notice that something could not be done, a subtitle that promises it contradicts the notice, so there is none.
 */
function quietSubtitle(plan: ScreenPlan): void {
  if (plan.components.some((c: PlanComponent): boolean => c.fill === FILL_REPORTED)) { plan.globals.set('__SUPPORTING__', '') }
}

/** The plan with `section` after everything else, assembled; null assembles what is filled, the program so far. */
function withSection(plan: ScreenPlan, section: FragmentSpec | null): string {
  if (section === null) { return assemblePlan(plan, true) }
  plan.components.push(new PlanComponent(FILL_HOLE, section, new Map<string, string>()))
  let source = assemblePlan(plan, true)
  plan.components.pop()
  return source
}

/**
 * Writes the section for the plan's slots to be written, and fills them with it. Null when there are none; otherwise
 * what writing did, with `failed` saying why the slots are still open. `hints` are lines the writer is told about the
 * screen (inputs nothing else reads, and where they are in the state).
 */
export class PreparedHole {
  plan: ScreenPlan = new ScreenPlan()
  prompt: string = ''
  hints: string[] = []
  facts: string[] = []
  contract: PartsContract | null = null
  slots: PlanSlot[] = []
  texts: string[] = []
  asked: SectionWriterRequest | null = null
  result: CustomResult | null = null
}

export async function writeHole(plan: ScreenPlan, prompt: string, hints: string[], host: AgentHost,
    facts: string[] = [], contract: PartsContract | null = null): Promise<CustomResult | null> {
  let prepared = await prepareHole(plan, prompt, hints, host, facts, contract)
  return resumeHole(prepared, host)
}

export async function prepareHole(plan: ScreenPlan, prompt: string, hints: string[], host: AgentHost,
    facts: string[] = [], contract: PartsContract | null = null): Promise<PreparedHole> {
  let prepared = new PreparedHole()
  prepared.plan = plan
  prepared.prompt = prompt
  prepared.hints = hints
  prepared.facts = facts
  prepared.contract = contract
  checkAgent(host)
  let cancellation = agentCancellation(host)
  let slots: PlanSlot[] = plan.toWrite()
  if (slots.length === 0) { return prepared }
  // A camera view is ready-made: the live preview, its shutter and the photos it kept.
  // It is filled here, not written by the model, so a camera need never competes with
  // the screen's own list or clock (measured: Exam Prep's writer duplicated its list
  // and the camera section was lost).
  let cameraSlots = slots.filter((s: PlanSlot): boolean => isCameraCaptureNeed(s.need))
  if (plan.appPlan === null && cameraSlots.length > 0) {
    let cameraSpec = cameraCaptureFragment()
    plan.components.push(new PlanComponent(FILL_HOLE, cameraSpec, new Map<string, string>()))
    let cameraAt = plan.components.length - 1
    for (let s of cameraSlots) { plan.fillWith(s, FILL_HOLE, cameraAt) }
    slots = slots.filter((s: PlanSlot): boolean => !isCameraCaptureNeed(s.need))
    if (slots.length === 0) {
      let done = new CustomResult()
      done.section = cameraSpec
      prepared.result = done
      return prepared
    }
  }
  // Phone needs an earlier hole of this request already found nothing can do are reported as it said, not asked again.
  let known = slots.filter((s: PlanSlot): boolean => s.phone && host.cannot.has(s.need))
  if (known.length > 0 && plan.components.length === 0 && known.length === slots.length) {
    // The whole screen is nothing but those: there is nothing to write, and no rest to serve.
    let nothing = new CustomResult()
    nothing.cannot = host.cannot.get(known[0].need)!
    nothing.failed = 'custom section cannot: ' + nothing.cannot + ' (known from an earlier hole)'
    prepared.result = nothing
    return prepared
  }
  if (known.length > 0) {
    let why = host.cannot.get(known[0].need)!
    plan.components.push(new PlanComponent(FILL_REPORTED, noticeBlock(true, why), new Map<string, string>()))
    for (let s of known) { plan.fillWith(s, FILL_REPORTED, plan.components.length - 1, why) }
    slots = plan.toWrite()
    if (slots.length === 0) {
      let reported = new CustomResult()
      reported.cannot = why
      reported.failed = 'custom section cannot: ' + why + ' (known from an earlier hole)'
      host.onHole(recordOf(plan, prompt, known, reported, OUTCOME_KNOWN))
      checkAgent(host)
      quietSubtitle(plan)
      prepared.result = reported
      return prepared
    }
  }
  if (host.handleCodeRequest === null || host.language.length === 0) {
    let none = new CustomResult()
    none.failed = 'no model to write a custom section'
    prepared.result = none
    return prepared
  }
  let asked = new CustomRequest()
  asked.appPlan = plan.appPlan
  asked.needs = slots.map((s: PlanSlot): string => s.need)
  asked.prompt = prompt
  asked.inputs = hints
  asked.facts = facts
  if (contract !== null) { asked.parts = contract.lines; asked.ownsClock = contract.clock; asked.ownsList = contract.list }
  // A plan with nothing in it yet is the whole screen as one hole.
  asked.whole = plan.components.length === 0
  asked.compose = (section: FragmentSpec | null): string => withSection(plan, section)
  asked.verify = host.askJev
  // What the phone could do for each need: its functions found for every need, not only those the plan marked as the phone's.
  // Whether "show it on a map" or "turn the torch on" is the phone's job is not for a keyword or the plan to decide; the lookup
  // answers nothing for a need that is not, and the writer may call only what was found. A figure the plan works out by its
  // own formula is not looked up: that is the plan's rule for a formula, not a keyword's guess -- it reads only the screen's
  // own numbers, so whatever comes near it (an uptime, a 24-hour-clock setting) is noise.
  checkAgent(host)
  let texts = await Promise.all(slots.map(async (s: PlanSlot): Promise<string> => {
    checkAgent(host)
    if (s.worked) { return '' }
    let text = host.looked.get(s.need) ?? await host.lookup(s.need, s.phone)
    checkAgent(host)
    host.looked.set(s.need, text)
    return text
  }))
  checkAgent(host)
  let found: string[] = []
  for (let i = 0; i < slots.length; i++) {
    if (texts[i].length > 0) { found.push('For "' + slots[i].need + '":\n' + texts[i]) }
  }
  asked.phone = found.join('\n\n')
  checkAgent(host)
  prepared.asked = sectionWriterRequest(asked, host.language)
  prepared.slots = slots
  prepared.texts = texts
  return prepared
}

export async function resumeHole(prepared: PreparedHole, host: AgentHost): Promise<CustomResult | null> {
  checkAgent(host)
  if (prepared.asked === null) { return prepared.result }
  let plan = prepared.plan
  let prompt = prepared.prompt
  let hints = prepared.hints
  let facts = prepared.facts
  let contract = prepared.contract
  // Preserve slot identity after a JSON round trip: settle mutates the plan's actual slots.
  let slots = prepared.slots.map((slot: PlanSlot): PlanSlot => plan.slots.find((s: PlanSlot): boolean => s.id === slot.id)!)
  let texts = prepared.texts
  let cancellation = agentCancellation(host)
  let asked = new CustomRequest()
  let snapshot = prepared.asked
  asked.appPlan = snapshot.appPlan
  asked.needs = snapshot.needs
  asked.prompt = snapshot.prompt
  asked.inputs = snapshot.inputs
  asked.facts = snapshot.facts
  asked.parts = snapshot.parts
  asked.ownsClock = snapshot.ownsClock
  asked.ownsList = snapshot.ownsList
  asked.phone = snapshot.phone
  asked.whole = snapshot.whole
  asked.previous = snapshot.previous
  asked.compose = (section: FragmentSpec | null): string => withSection(plan, section)
  asked.verify = host.askJev
  let written = await writeSection(asked, host.language, host.handleCodeRequest!, cancellation)
  checkAgent(host)
  // A refusal of several needs at once says nothing of each: a need the phone can do is not lost with one it cannot. Each is
  // then written on its own, with only the functions found for it.
  if (written.cannot.length > 0 && slots.length > 1 && !asked.whole) {
    host.onHole(recordOf(plan, prompt, slots, written, OUTCOME_REPORTED))
    for (let i = 0; i < slots.length; i++) {
      checkAgent(host)
      let one = new CustomRequest()
      one.needs = [slots[i].need]
      one.prompt = prompt
      one.inputs = hints
      one.facts = facts
      if (contract !== null) { one.parts = contract.lines; one.ownsClock = contract.clock; one.ownsList = contract.list }
      one.compose = asked.compose
      one.verify = host.askJev
      one.phone = texts[i].length > 0 ? 'For "' + slots[i].need + '":\n' + texts[i] : ''
      let single = await writeSection(one, host.language, host.handleCodeRequest!, cancellation)
      checkAgent(host)
      settle(plan, prompt, [slots[i]], one, single, host)
    }
    checkAgent(host)
    quietSubtitle(plan)
    return written
  }
  settle(plan, prompt, slots, asked, written, host)
  quietSubtitle(plan)
  return written
}

/** Puts what writing the section did in the plan: the section for the slots it does, a notice for the rest. */
function settle(plan: ScreenPlan, prompt: string, slots: PlanSlot[], asked: CustomRequest, written: CustomResult, host: AgentHost): void {
  checkAgent(host)
  // Remembered for the rest of the request only when this was the need alone: a refusal of several says nothing of each.
  if (written.cannot.length > 0 && slots.length === 1 && slots[0].phone) { host.cannot.set(slots[0].need, written.cannot) }
  let record = recordOf(plan, prompt, slots, written, written.section === null ? OUTCOME_REPORTED :
    (written.missed.length > 0 ? OUTCOME_PARTIAL : OUTCOME_WRITTEN))
  record.whole = asked.whole
  record.lookup = asked.phone
  if (written.section !== null) { record.program = asked.compose(written.section) }
  checkAgent(host)
  host.onHole(record)
  checkAgent(host)
  if (written.section !== null) {
    // What the rest of the screen already has a button for is not drawn twice, whatever the writer was told. The section was
    // checked with its own: without them it is checked again, and kept as written when it no longer compiles, runs or reads
    // every field it sets (a field only the removed button set).
    let view = written.section.viewBlock
    let trimmed = withoutRepeatedButtons(view, assemblePlan(plan, true), written.section.functions)
    if (trimmed !== view) {
      written.section.viewBlock = trimmed
      if (!stillWorks(asked.compose(written.section))) { written.section.viewBlock = view }
    }
    plan.components.push(new PlanComponent(FILL_HOLE, written.section, new Map<string, string>()))
    let at = plan.components.length - 1
    let missed = slots.filter((s: PlanSlot): boolean => written.missed.indexOf(s.need) >= 0)
    // What the writer declined it says in its own words; what Jev does not read the section as doing is only "not checked".
    let said = missed.filter((s: PlanSlot): boolean => written.declined.has(s.need))
    let unread = missed.filter((s: PlanSlot): boolean => !written.declined.has(s.need))
    let noticeAt = new Map<string, number>()
    for (let s of said) {
      let why = written.declined.get(s.need)!
      if (!noticeAt.has(why)) {
        plan.components.push(new PlanComponent(FILL_REPORTED, noticeBlock(true, why), new Map<string, string>()))
        noticeAt.set(why, plan.components.length - 1)
      }
    }
    if (unread.length > 0) {
      // Served, with a notice for the part of it Jev does not read it as doing.
      let why = 'It may not do: ' + unread.map((s: PlanSlot): string => s.need).join('; ') + '.'
      plan.components.push(new PlanComponent(FILL_REPORTED, noticeBlock(false, why), new Map<string, string>()))
    }
    for (let s of slots) {
      if (written.declined.has(s.need) && missed.indexOf(s) >= 0) {
        plan.fillWith(s, FILL_REPORTED, noticeAt.get(written.declined.get(s.need)!)!, written.declined.get(s.need)!)
      } else if (missed.indexOf(s) >= 0) { plan.fillWith(s, FILL_REPORTED, plan.components.length - 1, written.failed) }
      else { plan.fillWith(s, FILL_HOLE, at) }
    }
  } else if (!asked.whole) {
    // Reported, not dropped: the rest of the screen is served with a notice in place of what could not be built. The
    // whole screen as a hole has no rest to serve.
    let cannot = written.cannot.length > 0
    let why = cannot ? written.cannot : 'Not built: ' + asked.needs.join('; ') + '. ' + written.failed
    plan.components.push(new PlanComponent(FILL_REPORTED, noticeBlock(cannot, why), new Map<string, string>()))
    for (let s of slots) { plan.fillWith(s, FILL_REPORTED, plan.components.length - 1, why) }
  }
}
