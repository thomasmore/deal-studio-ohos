/**
 * The agent: the slow path for a request the blocks do not serve. It plans the screen (DeepSeek, no thinking,
 * a JSON plan), has Jev choose how each part of the plan is built, assembles the program and checks it --
 * compiled, then run once with every handler tapped (VeraSmoke.ets) -- before anything is shown.
 *
 * The plan is VeraCompose.ets's sketch; Jev's choices bind each of its parts, and pick a section of the catalogue
 * (VeraTemplates.ets) for each need the plan says one handles whole, whose content and holes the host fills. What
 * neither does is one custom section the model writes (AgentCustom.ets). Callers see only runAgent and AgentResult,
 * so those can change behind it. Never throws.
 */

import { agentCancellation, checkAgent, AgentHost } from './AgentHost'
import { ModelInvocation } from '../harness/model/Inference'
import { BlockRequest, BlockFill } from '../SectionFill'
import { CustomResult } from './AgentCustom'
import { prepareHole, resumeHole, PreparedHole } from './AgentHole'
import { PreparedSections } from '../SectionFill'
import { copyPrepared } from '../PreparedData'
import { unifiedLayouts } from '../RecordBench'
import { blockDefaults } from '../VeraTemplateContent'
import { AgentQuestion, Asked, PersonAnswer, askBlocking } from './AgentQuestions'
import { isScene, Replaced, inputsOnlyForCustom, composePlanEnabled, provisionalProgram, sketchPlan, assembleProgram, screenPlan, partCount, customInputs, partsContract, dropProvided, ComposeResult, Composition, Sketch, SketchInput, SketchLive } from '../VeraCompose'
import { ScreenPlan, PlanSlot, PlanComponent, assemblePlan, FILL_BLOCK, FILL_PART, FILL_REPORTED } from '../ScreenPlan'
import { compileVeraSource } from '../VeraCompiler'
import { Repaired, settleProgram, checkProgram } from './AgentRepair'
import { FragmentSpec } from '../VeraTemplates'
import { buildSlotRequest, readSlotValues, specsOf } from '../VeraSectionCompose'
import { buttonsOnScreen, claimsDone, claimsUndone, putBack } from './AgentClaims'
import { composeNeeds } from '../NeedsChoose'
import { NEED_ACTION, NEED_LIVE, workedNeedIds } from '../NeedsPlan'
import { AlignResult, alignCandidates, alignIsEnabled, alignLeftovers } from './AgentAlign'
import { Composition as ScreenRecord, compositionFromPlan, rebuilds } from '../VeraComposition'
import { holeBodiesBySlot } from '../VeraHoles'
import { toolCount, toolSpanSince } from '../ToolLog'
import { Stage, addStage, WHO_MODEL, WHO_JEV, WHO_SEARCH, WHO_PHONE, WHO_YOU } from '../RunStages'

export class AgentRequest {
  /** What to build, in the person's words (or the chat's request for them). */
  prompt: string = ''
  /** A widget inside a chat reply rather than a whole screen. */
  widget: boolean = false
  /** What the route was told is drawn on the screen, moving or touched (AgentSurface.ets), for the plan; '' for nothing. */
  scene: string = ''
  /** False when the route asked and was told nothing here is drawn: the plan's scenes are then built as other needs. */
  sceneAllowed: boolean = true
}

/** Restore plan methods without replacing the snapshot's arrays, maps or slot identities. */
export function restoreScreenPlan(source: ScreenPlan): ScreenPlan {
  let plan = new ScreenPlan()
  plan.appPlan = source.appPlan
  plan.origin = source.origin
  plan.prompt = source.prompt
  plan.widget = source.widget
  plan.layout = source.layout
  plan.globals = source.globals
  plan.state = source.state
  plan.slots = source.slots
  plan.components = source.components
  return plan
}

export class AgentResult {
  /** The checked program; empty when the agent could not build one. */
  source: string = ''
  vbc2: string = ''
  /** One line for the trace: what was built, or why not. */
  note: string = ''
  /** Why the assembled program was not served: compile or runtime diagnostics, '' when it was or when nothing was assembled. */
  errors: string = ''
  /** The plan and Jev's answers, with their timings. */
  composed: ComposeResult = new ComposeResult()
  /** The plan in words for a generation to keep to, '' when there is none or plans are off. */
  plan: string = ''
  /** The catalogue's sections on the screen, in order; empty when it has none. */
  blocks: string[] = []
  /** What filling them did, when there were any. */
  blockFill: BlockFill | null = null
  /** What was left for the model to write that sections of the catalogue were then found for (AgentAlign.ets); null when not asked. */
  align: AlignResult | null = null
  /** What writing the custom section did, when the composition needed one. */
  custom: CustomResult | null = null
  /** What repairing the assembled program by edits did, when it did not compile or run; null otherwise. */
  repair: Repaired | null = null
  /** What writing the whole screen as one hole did, when nothing narrower served (agent/VeraBuildRoute.ets). */
  whole: CustomResult | null = null
  /** The questions put to the person, with their answers. */
  asked: Asked[] = []
  /** The screen's plan (ScreenPlan.ets) as far as it got: every slot and what fills it; null when Jev chose nothing. */
  screen: ScreenPlan | null = null
  /** The record of the served screen (VeraComposition.ets), for edits that change its structure; null when there is none that rebuilds this very program. */
  record: ScreenRecord | null = null
  firstPreviewMs: number = 0
  previews: number = 0
  checkMs: number = 0
  ms: number = 0
  /** Where the time went, in the order it happened (RunStages.ets); the person's waiting is a stage of its own. */
  stages: Stage[] = []
  /** Model invocations made by this agent run. */
  invocations: ModelInvocation[] = []

  /** Restore result methods while keeping the original shallow-copy references. */
  static fromSnapshot(source: AgentResult): AgentResult {
    let result = new AgentResult()
    result.source = source.source
    result.vbc2 = source.vbc2
    result.note = source.note
    result.errors = source.errors
    result.composed = source.composed
    result.plan = source.plan
    result.blocks = source.blocks
    result.blockFill = source.blockFill
    result.align = source.align
    result.custom = source.custom
    result.repair = source.repair
    result.whole = source.whole
    result.asked = source.asked
    result.screen = source.screen !== null ? restoreScreenPlan(source.screen) : null
    if (source.record !== null) {
      // Prepared snapshots carry data, not prototypes. Restore the record used by
      // Generate/Chat structural edits as well as the outer AgentResult methods.
      let record = new ScreenRecord()
      record.layout = source.record.layout
      record.prompt = source.record.prompt
      record.globals = source.record.globals
      record.blocks = source.record.blocks
      result.record = record
    }
    result.firstPreviewMs = source.firstPreviewMs
    result.previews = source.previews
    result.checkMs = source.checkMs
    result.ms = source.ms
    result.stages = source.stages
    result.invocations = source.invocations !== undefined ? source.invocations.map((i: ModelInvocation): ModelInvocation => i.clone()) : []
    return result
  }

  /** Time the person spent answering the plan's questions: part of `ms`, and theirs, not the app's. */
  waitedMs(): number {
    let n = 0
    for (let a of this.asked) { n += a.waitedMs }
    return n
  }
}

/**
 * The record of the screen the agent served: its plan's components in order, the catalogue's blocks with the values and hole
 * bodies they were filled with. Null unless it rebuilds exactly the served program, so a screen no edit can be made to
 * through the record is never claimed to have one.
 */
function recordOf(result: AgentResult, comp: Composition, prompt: string): ScreenRecord | null {
  if (result.screen === null) { return null }
  let base: Map<string, string>[] = []
  let holes: Map<string, string>[] = []
  let fill = result.blockFill
  if (fill !== null && comp.blocks.length > 0) {
    let kinds: string[] = []
    let offset = partCount(comp)
    for (let i = 0; i < offset; i++) { kinds.push('none') }
    kinds = kinds.concat(comp.blocks)
    base = fill.baseValues
    holes = holeBodiesBySlot(kinds, fill.holeBodies).slice(offset)
  }
  let record = compositionFromPlan(result.screen!, prompt, base, holes)
  return rebuilds(record, result.source) ? record : null
}

/**
 * The screen again without the inputs only a section nobody could write was to read; the notices stay where the written
 * section's slots were.
 */
function withoutDeadInputs(comp: Composition, values: Map<string, string>[], plan: ScreenPlan): ScreenPlan {
  let dead = inputsOnlyForCustom(comp)
  comp.inputs = comp.inputs.filter((i: SketchInput): boolean => dead.indexOf(i.id) < 0)
  comp.customReads = comp.customReads.filter((id: string): boolean => dead.indexOf(id) < 0)
  let again = screenPlan(comp, values)
  let moved: Map<number, number> = new Map<number, number>()
  for (let i = 0; i < plan.components.length; i++) {
    if (plan.components[i].fill !== FILL_REPORTED) { continue }
    again.components.push(plan.components[i])
    moved.set(i, again.components.length - 1)
  }
  for (let s of again.toWrite()) {
    let was = plan.slots.find((x: PlanSlot): boolean => x.id === s.id)
    let at = was !== undefined && moved.has(was.by) ? moved.get(was.by)! : -1
    if (at < 0) { return plan }
    again.fillWith(s, FILL_REPORTED, at, was!.detail)
  }
  return again
}

/** Data-only snapshot for prepared section filling. The live callback is recreated on resume. */
export class PreparedBlockRequest {
  kinds: string[]
  prompt: string
  work: string
  realData: boolean
  offset: number
  live: SketchLive[]
  slotValues: Map<string, string>[]
  globals: Map<string, string>

  constructor(request: BlockRequest) {
    this.kinds = request.kinds
    this.prompt = request.prompt
    this.work = request.work
    this.realData = request.realData
    this.offset = request.offset
    this.live = request.live
    this.slotValues = request.slotValues
    this.globals = request.globals
  }

  static restore(snapshot: PreparedBlockRequest): BlockRequest {
    let request = new BlockRequest()
    request.kinds = snapshot.kinds
    request.prompt = snapshot.prompt
    request.work = snapshot.work
    request.realData = snapshot.realData
    request.offset = snapshot.offset
    request.live = snapshot.live
    request.slotValues = snapshot.slotValues
    request.globals = snapshot.globals
    return request
  }
}

export class PreparedAgent {
  schema: string = 'vera-prepared-agent-v1'
  request: AgentRequest = new AgentRequest()
  result: AgentResult = new AgentResult()
  phase: string = 'start'
  blocks: PreparedBlockRequest | null = null
  sections: PreparedSections | null = null
  hole: PreparedHole | null = null
  values: Map<string, string>[] = []
  ready: boolean = true
}

export async function runAgent(request: AgentRequest, host: AgentHost): Promise<AgentResult> {
  if (host.prepareBlocks !== null && host.resumeBlocks !== null) { return resumeAgent(await prepareAgent(request, host), host) }
  // Atomic hosts use the same continuations without serializing an intermediate snapshot.
  let saved = await planAgent(request, host)
  return continueAgent(saved, host)
}

export async function prepareAgent(request: AgentRequest, host: AgentHost): Promise<PreparedAgent> {
  if (host.prepareBlocks === null || host.resumeBlocks === null) { throw new Error('Preparing an agent requires paired block preparation/resume') }
  return planAgent(request, host)
}

export async function resumeAgent(state: PreparedAgent, host: AgentHost): Promise<AgentResult> {
  let fresh = copyPrepared(state)
  fresh.result = AgentResult.fromSnapshot(fresh.result)
  if (fresh.hole !== null) { fresh.hole.plan = restoreScreenPlan(fresh.hole.plan) }
  if (fresh.result.screen !== null && fresh.hole !== null) { fresh.result.screen = fresh.hole.plan }
  return continueAgent(fresh, host)
}

/** The phase names the next operation. Only the initial pass can return a checkpoint. */
async function continueAgent(saved: PreparedAgent, host: AgentHost): Promise<AgentResult> {
  checkAgent(host)
  let result = saved.result
  let started = Date.now() - result.ms
  switch (saved.phase) {
    case 'done':
      for (let invocation of host.invocations) { result.invocations.push(invocation.clone()) }
      return result
    case 'app':
      await writeApp(saved, host)
      break
    case 'blocks':
      await resumeAgentBlocks(saved, host, started)
      break
    case 'hole':
      await writeCustom(saved, host)
      await settleAgent(saved, host)
      break
    case 'settle':
      await settleAgent(saved, host)
      break
    default:
      throw new Error('Unsupported agent phase: ' + saved.phase)
  }
  result.ms = Date.now() - started
  for (let invocation of host.invocations) { result.invocations.push(invocation.clone()) }
  return result
}

function preview(source: string, host: AgentHost, result: AgentResult, started: number): void {
  let cancellation = agentCancellation(host)
  if (cancellation.isCancelled() || source.length === 0) { return }
  try {
    host.preview(compileVeraSource(source).vbc2)
    checkAgent(host)
    result.previews++
    if (result.firstPreviewMs === 0) { result.firstPreviewMs = Date.now() - started }
  } catch (_e) {
    checkAgent(host)
    if ((_e as Error).name === 'OperationCancelledError') { throw (_e as Error) }
  }
}

async function planAgent(request: AgentRequest, host: AgentHost): Promise<PreparedAgent> {
  checkAgent(host)
  let started = Date.now()
  let saved = new PreparedAgent()
  saved.request = request
  let result = saved.result
  let cancellation = agentCancellation(host)
  host.status(request.widget ? 'Sketching the widget...' : 'Composing...')
  let composed = await composeNeeds(request.prompt, host.askPlan, host.askJev, (partial: Sketch): void => {
    preview(provisionalProgram(partial, request.widget), host, result, started)
  }, request.widget, async (sketch: Sketch): Promise<string> => {
    checkAgent(host)
    let settled = await askBlocking(request.prompt, sketch.questions, host.askJev, (q: AgentQuestion): Promise<PersonAnswer> => {
      host.status('Waiting for your answer...')
      checkAgent(host)
      return host.ask(q)
    }, result.asked, cancellation)
    checkAgent(host)
    if (settled.length > 0) { host.status('Planning again with your answer...') }
    return settled
  }, request.scene, request.sceneAllowed, cancellation)
  checkAgent(host)
  result.composed = composed
  result.note = composed.note
  let planning = Date.now() - started
  let waitedOnYou = result.waitedMs()
  addStage(result.stages, 'Plan of needs', WHO_MODEL, composed.sketchMs, 'the request as a list of needs')
  addStage(result.stages, 'Choosing parts and sections', WHO_JEV, composed.jevMs)
  addStage(result.stages, 'Your answers', WHO_YOU, waitedOnYou, result.asked.length.toString() + ' question(s)')
  addStage(result.stages, 'Planning, the rest', WHO_PHONE, planning - composed.sketchMs - composed.jevMs - waitedOnYou, 'building the sketch, checks')
  result.plan = composed.parsed !== null && composePlanEnabled() ? sketchPlan(composed.parsed!) : ''

  if (composed.appPlan !== null) {
    await prepareApp(saved, host)
  } else {
    await prepareComposition(saved, host, started)
  }
  result.ms = Date.now() - started
  return saved
}

function appFailure(result: AgentResult, host: AgentHost, error: Error): void {
  checkAgent(host)
  result.errors = error.message
  result.note += '; shared app failed: ' + result.errors
}

async function prepareApp(saved: PreparedAgent, host: AgentHost): Promise<void> {
  let request = saved.request
  let result = saved.result
  let app = result.composed.appPlan!
  let plan = new ScreenPlan()
  plan.appPlan = app
  plan.widget = request.widget
  plan.prompt = request.prompt
  plan.globals.set('__HEADER_STYLE__', 'none')
  plan.globals.set('__TITLE__', typeof app.base['title'] === 'string' ? app.base['title'] as string : 'App')
  // A figure the plan works out whole by its own formula is not looked up; one over a live figure, or over a name the app
  // does not have, is looked up as any other need (workedNeedIds, PlanSlot.worked).
  let worked = workedNeedIds(app)
  for (let n of app.needs) {
    let id = typeof n.raw['id'] === 'string' ? n.raw['id'] as string : ''
    plan.addToWrite(n.id, n.words, n.type === NEED_ACTION || n.type === NEED_LIVE).worked = id.length > 0 && worked.has(id)
  }
  result.screen = plan
  result.plan = JSON.stringify(app)
  try {
    host.status('Writing the shared app...')
    saved.hole = await prepareHole(plan, app.request || request.prompt, [], host)
    saved.phase = 'app'
  } catch (e) {
    appFailure(result, host, e as Error)
    saved.phase = 'done'
  }
}

async function writeApp(saved: PreparedAgent, host: AgentHost): Promise<void> {
  let request = saved.request
  let result = saved.result
  let composed = result.composed
  let app = composed.appPlan!
  let hole = saved.hole!
  let plan = hole.plan
  try {
    let writeStart = Date.now()
    let writeTools = toolCount()
    let written = await resumeHole(hole, host)
    checkAgent(host)
    result.custom = written
    let wrote = Date.now() - writeStart
    let lookups = Math.min(toolSpanSince(writeTools), wrote)
    addStage(result.stages, 'Looking up phone functions', WHO_PHONE, lookups)
    addStage(result.stages, 'Model writes the shared app', WHO_MODEL, wrote - lookups,
      written !== null ? written.attempts.toString() + ' attempt(s)' : '')
    if (written !== null && written.section !== null && plan.open().length === 0 && written.missed.length === 0) {
      let settled = await settleProgram(assemblePlan(plan), app.request || request.prompt, host, app)
      checkAgent(host)
      result.checkMs = settled.checkMs
      result.repair = settled.repair
      result.errors = settled.errors
      result.note += settled.note
      addStage(result.stages, 'Compile and check app views', WHO_PHONE, settled.checkMs)
      if (settled.errors.length === 0) {
        result.source = settled.source
        result.vbc2 = settled.vbc2
        composed.source = settled.source
      }
    } else { result.errors = written !== null ? written.failed : 'no shared app contribution' }
    if (result.source.length === 0) { result.note += '; app not built: ' + result.errors }
    // No flat composition record: structural block edits cannot preserve this app's named views and shared data.
  } catch (e) {
    appFailure(result, host, e as Error)
  }
}

async function prepareComposition(saved: PreparedAgent, host: AgentHost, started: number): Promise<void> {
  let request = saved.request
  let result = saved.result
  let composed = result.composed
  let cancellation = agentCancellation(host)
  // If the selected record part claims the entire remainder, verify the actual assembled screen
  // before searching for another section. A failed check still gets normal alignment and writing.
  let candidate = composed.composition
  if (!unifiedLayouts() && candidate !== null && candidate.recordLayout !== null && candidate.custom.length > 0 &&
    candidate.custom.every((need: string): boolean => candidate!.recordLayout!.claims.indexOf(need) >= 0) &&
    candidate.claimed.length === 0 && !host.cancelled() && alignIsEnabled() && alignCandidates(candidate).length > 0) {
    let source = assembleProgram(candidate)
    let began = Date.now()
    let done = await claimsDone(candidate.custom, request.prompt, source, host.askJev, cancellation)
    checkAgent(host)
    addStage(result.stages, 'Checking record layout', WHO_JEV, Date.now() - began)
    candidate.custom = candidate.custom.filter((need: string): boolean => done.indexOf(need) < 0)
    candidate.recordLayout!.checkedSource = source
    candidate.answers.push('record.verified=' + done.length.toString() + ',remaining=' + candidate.custom.length.toString())
    if (done.length > 0) { result.note += '; verified on record layout: ' + done.join('; ') }
  }
  // What the composition leaves to be written is first offered to the catalogue: a section may do exactly that.
  if (!unifiedLayouts() && composed.composition !== null && alignIsEnabled() && !host.cancelled() && alignCandidates(composed.composition!).length > 0) {
    host.status('Looking for ready-made parts...')
    let alignStart = Date.now()
    let aligned = await alignLeftovers(composed.composition!, request.prompt, host.askJev, cancellation)
    checkAgent(host)
    addStage(result.stages, 'Looking for ready-made parts', WHO_JEV, Date.now() - alignStart)
    if (aligned.asked.length > 0 || aligned.note.length > 0) {
      result.align = aligned
      result.note += aligned.note
    }
  }
  if (composed.composition !== null && !host.cancelled()) {
    let comp = composed.composition!
    preview(assembleProgram(comp), host, result, started)
    if (unifiedLayouts() && comp.blocks.length > 0 && comp.blocks.every((kind: string): boolean =>
      kind === 'timer' || kind === 'interval_timer' || kind === 'due_items')) {
      // These renderers only need local controls. Do not generate content, or reselect their settings.
      saved.values = comp.blocks.map((kind: string, index: number): Map<string, string> => {
        let values = blockDefaults(kind)
        if (index < comp.layoutValues.length) {
          comp.layoutValues[index].forEach((value: string, key: string) => { values.set(key, value) })
        }
        return values
      })
      let local = new BlockFill()
      local.baseValues = saved.values
      local.values = saved.values
      result.blockFill = local
      result.blocks = comp.blocks
    } else if (comp.blocks.length > 0) {
      let blocks = await planBlocks(saved, host, comp)
      if (host.prepareBlocks !== null && host.resumeBlocks !== null) {
        let sections = await host.prepareBlocks!(blocks)
        saved.sections = sections
        if (sections.writes) {
          saved.blocks = new PreparedBlockRequest(blocks)
          saved.phase = 'blocks'
          return
        }
      }
      await fillAgentBlocks(saved, host, blocks)
    }
    await planRemaining(saved, host, started)
    if (saved.phase === 'hole') { return }
  }
  if (composed.source.length > 0 && checkProgram(composed.source) !== '') {
    saved.phase = 'settle'
    return
  }
  await settleAgent(saved, host)
  saved.phase = 'done'
}

async function planBlocks(saved: PreparedAgent, host: AgentHost, comp: Composition): Promise<BlockRequest> {
  let request = saved.request
  let result = saved.result
  host.status(comp.realData ? 'Looking up real data...' : 'Filling in the sections...')
  let blocks = new BlockRequest()
  blocks.kinds = comp.blocks
  // What the plan fixed for a section that took a part's place (a countdown's length) is told to the section's writer.
  let fixed: string[] = comp.replaced.filter((r: Replaced): boolean => r.detail.length > 0).map((r: Replaced): string => r.need + ': ' + r.detail)
  // The plan's own words for what each section is to hold: the section is written from them, not from the request alone, so
  // that it does not add what the plan did not (a timer's length, another list's worth of items).
  let said: string = comp.sketch.ready.length > 0 ? '\n\nThe plan says the sections are for: ' + comp.sketch.ready.join(' | ') : ''
  blocks.prompt = (fixed.length > 0 ? request.prompt + '\n\nThe plan fixes: ' + fixed.join('; ') : request.prompt) + said
  blocks.realData = comp.realData
  blocks.live = comp.live
  blocks.offset = partCount(comp)
  blocks.compose = (filled: Map<string, string>[], _globals: Map<string, string>): string => assembleProgram(comp, filled)
  // What each section is to offer (a button for each item, a calendar) is read from the request, as the blocks' own route
  // does: the composer counts on the section for what it left out of the plan, and the defaults leave it off.
  if (unifiedLayouts()) {
    blocks.slotValues = comp.layoutValues
  } else if (specsOf(comp.blocks).some((sp: FragmentSpec | null): boolean => sp !== null && sp.slots.length > 0)) {
    let slotStart = Date.now()
    checkAgent(host)
    let slotReply = await host.askJev(buildSlotRequest(request.prompt, comp.blocks))
    checkAgent(host)
    blocks.slotValues = readSlotValues(slotReply, comp.blocks)
    addStage(result.stages, 'What each section offers', WHO_JEV, Date.now() - slotStart)
    let specs = specsOf(comp.blocks)
    let provided: string[] = []
    for (let i = 0; i < specs.length; i++) {
      let spec = specs[i]
      if (spec === null) { continue }
      for (let slot of spec.slots) {
        if (blocks.slotValues[i].get(slot.token) === slot.values[1]) { provided = provided.concat(slot.provides) }
      }
    }
    let gone = dropProvided(comp, provided)
    if (gone.length > 0) { result.note += '; done by the sections: ' + gone.join('; ') }
  }
  return blocks
}

// The first writer was a block writer. Finish any later planning and writing in this run.
async function resumeAgentBlocks(saved: PreparedAgent, host: AgentHost, started: number): Promise<void> {
  let comp = saved.result.composed.composition!
  let blocks = PreparedBlockRequest.restore(saved.blocks!)
  blocks.compose = (filled: Map<string, string>[], _globals: Map<string, string>): string => assembleProgram(comp, filled)
  await fillAgentBlocks(saved, host, blocks)
  await planRemaining(saved, host, started)
  if (saved.phase === 'hole') { await writeCustom(saved, host) }
  await settleAgent(saved, host)
}

async function fillAgentBlocks(saved: PreparedAgent, host: AgentHost, blocks: BlockRequest): Promise<void> {
  let result = saved.result
  let comp = result.composed.composition!
  let fillStart = Date.now()
  let fillTools = toolCount()
  checkAgent(host)
  let fill = saved.sections !== null ? await host.resumeBlocks!(saved.sections, blocks) : await host.fillBlocks(blocks)
  checkAgent(host)
  let fillMs = Date.now() - fillStart
  let named = Math.max(0, fill.searchMs) + Math.max(0, fill.liveMs) + fill.contentMs + fill.holesMs
  // The phone-function lookups a hole makes before the model writes it are the phone's wait, not the model's.
  let holeLookups = Math.min(toolSpanSince(fillTools), fill.holesMs)
  addStage(result.stages, 'Finding a live source', WHO_SEARCH, fill.liveMs, fill.liveNote.substring(0, 300))
  addStage(result.stages, 'Looking up real data', WHO_SEARCH, fill.searchMs)
  addStage(result.stages, 'Text of the sections', WHO_MODEL, fill.contentMs)
  addStage(result.stages, 'Looking up phone functions for the sections', WHO_PHONE, holeLookups)
  addStage(result.stages, 'Functions of the sections', WHO_MODEL, fill.holesMs - holeLookups)
  addStage(result.stages, 'Filling the sections, the rest', WHO_PHONE, fillMs - named, 'checks of what was found')
  result.blocks = comp.blocks
  result.blockFill = fill
  result.note += '; ' + (fill.failed.length > 0 ? fill.failed : fill.note)
  saved.ready = fill.failed.length === 0
  saved.values = fill.values
}

async function planRemaining(saved: PreparedAgent, host: AgentHost, started: number): Promise<void> {
  let request = saved.request
  let result = saved.result
  let comp = result.composed.composition!
  let cancellation = agentCancellation(host)
  let ready = saved.ready
  // The plan, and what nothing ready does in it: one section the model writes into the program the rest makes.
  let plan = screenPlan(comp, saved.values)
  result.screen = plan
  if (ready && comp.blocks.length > 0) { preview(assemblePlan(plan, true), host, result, started) }
  // What was left out because a section is said to do it is checked against the screen the sections make.
  let claimStart = Date.now()
  if (ready && unifiedLayouts() && !host.cancelled()) {
    // Check layout claims and outstanding prose together against the exact program. A timeout,
    // an omitted verdict or a negative answer leaves the writer responsible for that need.
    let owner = plan.components.findIndex((c: PlanComponent): boolean => c.fill === FILL_BLOCK)
    let local = owner < 0
    if (local) { owner = plan.components.findIndex((c: PlanComponent): boolean => c.fill === FILL_PART) }
    let open = plan.toWrite().filter((s: PlanSlot): boolean => !s.phone && !isScene(s.need) && s.id.startsWith('custom.') &&
      !s.need.startsWith('the figure "'))
    let needs = comp.claimed.concat(open.map((s: PlanSlot): string => s.need))
    let verified = owner < 0 ? [] : await claimsDone(needs, request.prompt, assemblePlan(plan, true), host.askJev, cancellation)
    checkAgent(host)
    let missing = comp.claimed.filter((need: string): boolean => verified.indexOf(need) < 0)
    if (missing.length > 0) { putBack(plan, missing) }
    for (let slot of open) {
      if (verified.indexOf(slot.need) >= 0) { plan.fillWith(slot, local ? FILL_PART : FILL_BLOCK, owner, 'verified on the screen') }
    }
    if (needs.length > 0) {
      comp.answers.push('functional.verified=' + verified.length.toString() + ',remaining=' + plan.toWrite().length.toString())
    }
  } else if (ready && comp.claimed.length > 0 && !host.cancelled()) {
    let missing = await claimsUndone(comp.claimed, request.prompt, assemblePlan(plan, true), host.askJev, cancellation)
    checkAgent(host)
    if (missing.length > 0) {
      putBack(plan, missing)
      result.note += '; not done by the sections said to do it: ' + missing.join('; ')
    }
  }
  // What is left to write, read against the screen the sections make: a detail of how a section works or looks (how entries are
  // labelled, what a chart is drawn from) is the section's own, and is not written again.
  if (ready && !unifiedLayouts() && plan.toWrite().length > 0 && !host.cancelled()) {
    // The screen's own parts count as much as the catalogue's sections: a lap list or a clock they draw is not written again.
    let own = plan.components.findIndex((c: PlanComponent): boolean => c.fill === FILL_BLOCK)
    let byPart = own < 0
    if (byPart) { own = plan.components.findIndex((c: PlanComponent): boolean => c.fill === FILL_PART) }
    let open = plan.toWrite().filter((s: PlanSlot): boolean => !s.phone && s.id.startsWith('custom.') && !s.need.startsWith('the figure "'))
    let screenSoFar = assemblePlan(plan, true)
    // A need that names a button the screen already draws is done by it, whatever Jev reads (Shared costs: Remove last, Start over).
    // Any open need, an event's as much as an item's: "the remove-last button is tapped" is an event of the plan.
    let anyOpen = plan.toWrite().filter((s: PlanSlot): boolean => !s.phone)
    let byButton = own < 0 ? [] : buttonsOnScreen(anyOpen.map((s: PlanSlot): string => s.need), screenSoFar)
    for (let s of anyOpen) { if (byButton.indexOf(s.need) >= 0 && open.indexOf(s) < 0) { open.push(s) } }
    // Do not pay for a second verdict on the same source. Recheck if alignment changed it.
    let records = comp.recordLayout
    let asked = open.filter((s: PlanSlot): boolean => byButton.indexOf(s.need) < 0 &&
      !(records !== null && records.checkedSource === screenSoFar && records.claims.indexOf(s.need) >= 0))
    let done = own < 0 || asked.length === 0 ? [] : await claimsDone(asked.map((s: PlanSlot): string => s.need), request.prompt, screenSoFar, host.askJev, cancellation)
    checkAgent(host)
    done = byButton.concat(done)
    if (done.length > 0) {
      for (let slot of open) { if (done.indexOf(slot.need) >= 0) { plan.fillWith(slot, byPart ? FILL_PART : FILL_BLOCK, own, 'already on the screen') } }
      result.note += '; already on the screen: ' + done.join('; ')
    }
  }
  addStage(result.stages, 'Does a section do it already?', WHO_JEV, Date.now() - claimStart)
  if (ready && plan.toWrite().length > 0 && !host.cancelled()) {
    host.status('Writing the rest...')
    checkAgent(host)
    saved.hole = await prepareHole(plan, request.prompt, customInputs(comp), host, [], partsContract(comp))
    saved.phase = 'hole'
  } else if (ready) {
    result.composed.source = assemblePlan(plan)
  }
}

async function writeCustom(saved: PreparedAgent, host: AgentHost): Promise<void> {
  let result = saved.result
  let comp = result.composed.composition!
  let hole = saved.hole!
  let plan = hole.plan
  let writeStart = Date.now()
  let writeTools = toolCount()
  checkAgent(host)
  let written = await resumeHole(hole, host)
  checkAgent(host)
  result.custom = written
  let wrote = Date.now() - writeStart
  let lookups = Math.min(toolSpanSince(writeTools), wrote)
  addStage(result.stages, 'Looking up phone functions', WHO_PHONE, lookups, 'before the model writes')
  addStage(result.stages, 'Model writes the rest', WHO_MODEL, wrote - lookups,
    written !== null ? written.attempts.toString() + ' attempt(s)' : '')
  let ready = plan.toWrite().length === 0
  // Nothing written, only a notice: the inputs kept for what was to be written have nothing to do and are left off.
  if (ready && written !== null && written.section === null && inputsOnlyForCustom(comp).length > 0) {
    plan = withoutDeadInputs(comp, saved.values, plan)
    result.screen = plan
  }
  if (written !== null) {
    result.note += '; ' + (written.section !== null ? 'custom section in ' + written.attempts.toString() + ' attempt(s)' :
      'reported on the screen (' + written.failed + ')')
  }
  if (ready) { result.composed.source = assemblePlan(plan) }
}

async function settleAgent(saved: PreparedAgent, host: AgentHost): Promise<void> {
  let result = saved.result
  let request = saved.request
  let composed = result.composed
  if (composed.source.length > 0) {
    let settleStart = Date.now()
    checkAgent(host)
    let settled = await settleProgram(composed.source, request.prompt, host)
    checkAgent(host)
    addStage(result.stages, 'Compile and run once', WHO_PHONE, settled.checkMs)
    addStage(result.stages, 'Repair by edits', WHO_MODEL, Date.now() - settleStart - settled.checkMs)
    result.checkMs = settled.checkMs
    result.repair = settled.repair
    result.errors = settled.errors
    result.note += settled.note
    composed.source = settled.source
    if (settled.errors.length === 0) {
      result.source = settled.source
      result.vbc2 = settled.vbc2
      // A program the repair edited is no longer the plan's: there is no record of it.
      if (settled.repair === null && composed.composition !== null) { result.record = recordOf(result, composed.composition!, request.prompt) }
    } else {
      result.note += '; ' + settled.errors
    }
  }
  checkAgent(host)
}
