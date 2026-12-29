/**
 * What the agent needs from whoever runs it: the two model calls, and where its progress goes. The Generate
 * screen and the chat each make one (appAgentHost in AgentAppHost.ets); the host harness makes its own with
 * fetch, so the agent itself imports no UI and no network client and runs under node unchanged.
 */

import { OperationCancellation, PredicateCancellation, throwIfCancelled, cancellationError } from '../OperationCancellation'
import { SketchAsk, JevAsk } from '../VeraCompose'
import { blockDefaults } from '../VeraTemplateContent'
import { BlockRequest, BlockFill, PreparedSections } from '../SectionFill'
import { CodeRequestHandler } from '../codewriter/routing/CodeRequestRouter'
import { AgentQuestion, PersonAnswer } from './AgentQuestions'
import { callShowsParams } from '../SdkCallShape'
import { ModelInvocation } from '../harness/model/Inference'

/** The catalogue's defaults for every section: what a host with no model to ask gives. */
export async function defaultBlockFill(request: BlockRequest): Promise<BlockFill> {
  let fill = new BlockFill()
  for (let kind of request.kinds) { fill.values.push(blockDefaults(kind)) }
  fill.note = 'content=default'
  return fill
}

/**
 * What one hole was and how it ended, for the record (AgentHost.onHole): holes that recur across requests are what the
 * catalogue should grow -- a need written over and over is a block waiting to be made.
 */
export class HoleRecord {
  prompt: string = ''
  /** 'sketch' or 'layout': the plan the hole was in. */
  origin: string = ''
  /** The whole screen as the hole. */
  whole: boolean = false
  needs: string[] = []
  /** For each need: something the phone or another app does. */
  phone: boolean[] = []
  /** written: did every need; partial: served, missing some; reported: a notice in its place; known: refused by an earlier hole. */
  outcome: string = ''
  attempts: number = 0
  thought: boolean = false
  ms: number = 0
  missed: string[] = []
  /** The writer's sentence when it said it cannot, or why it failed. */
  why: string = ''
  /** The section as written: fields, functions and view. */
  code: string = ''
  /** The phone functions the writer was shown for the phone needs (the lookups' answers), '' for none. */
  lookup: string = ''
  /** The whole program with the section in it, as it was checked; '' when none was written. For the host's records only. */
  program: string = ''
}

export class AgentHost {
  /** Model invocations returned by the operations this host performed. */
  invocations: ModelInvocation[] = []
  /** The plan: the cloud model with thinking off, one JSON object. */
  askPlan: SketchAsk = async (_system: string, _user: string, _onText: (soFar: string) => void, _think: boolean): Promise<string | null> => null
  /** Jev's choices for a plan. */
  askJev: JevAsk = async (_body: string): Promise<string> => ''
  /** One line for the person: what the agent is doing now. */
  status: (text: string) => void = (_text: string): void => {}
  /** A compiled picture of the screen while it is being made. */
  preview: (vbc2: string) => void = (_vbc2: string): void => {}
  /** The content, real data and holes of the sections the plan asked for. */
  fillBlocks: (request: BlockRequest) => Promise<BlockFill> = defaultBlockFill
  /** Paired production seam; null retains compatibility with hosts supplying an atomic fillBlocks. */
  prepareBlocks: ((request: BlockRequest) => Promise<PreparedSections>) | null = null
  resumeBlocks: ((prepared: PreparedSections, request: BlockRequest) => Promise<BlockFill>) | null = null
  /** One injected writing function for every kind, initial attempt, repair and fallback. */
  handleCodeRequest: CodeRequestHandler | null = null
  /**
   * Make widget's checks of a program with its widget (AgentWidget.checkWidgetProgram): '' when it passes, else why not. Null runs
   * them where they are called; the app runs them off the UI thread (WidgetCheckTask), since they play the app's clock.
   */
  checkWidget: ((base: string, source: string, saved: string) => Promise<string>) | null = null
  /**
   * The phone's functions for something the phone or another app is to do: what find_intent_function and find_sdk_function
   * answer for the need, as text with each result's call; '' when nothing can be looked up (then nothing is called).
   * `again` asks a second time just under the cutoff when the first look found nothing: for a need the plan says the phone
   * does, and for a change, which is looked up once and never again.
   */
  lookup: (need: string, again: boolean) => Promise<string> = async (_need: string, _again: boolean): Promise<string> => ''
  /**
   * Whether a target a section already calls is still on this phone: an SDK function with an adapter, an intent the phone
   * still has. A section being changed keeps only those calls (AgentCustom.ets). Every target, for a host that cannot tell.
   */
  callable: (target: string) => boolean = (_target: string): boolean => true
  /** The language as generation is shown it (the skill prompt with the UI catalogue), for the custom section. */
  language: string = ''
  /** How a full-canvas program is written (rawfile vera-surface-skill.txt), for a game; '' sends every request to the agent. */
  surfaceGuide: string = ''
  /** How a 3D program is written on a ui.World (rawfile vera-world-skill.txt); '' writes every game flat, on a surface. */
  worldGuide: string = ''
  /** Asks the person a blocking question: an answer's index, their own words, or null for the default (the default host never asks). */
  ask: (question: AgentQuestion) => Promise<PersonAnswer> = async (_question: AgentQuestion): Promise<PersonAnswer> => null
  /**
   * What this request's holes already learned, so a later, wider hole does not repeat it: each phone need a writer said
   * it cannot do, with its sentence for the person, and each lookup made.
   */
  cannot: Map<string, string> = new Map<string, string>()
  looked: Map<string, string> = new Map<string, string>()
  /** Every written hole and how it ended, for the record (the app's trace, the host runner's log). */
  onHole: (record: HoleRecord) => void = (_record: HoleRecord): void => {}
  /** True once the person has asked to stop. */
  cancelled: () => boolean = (): boolean => false
  cancellation?: OperationCancellation
}

export function agentCancellation(host: AgentHost): OperationCancellation {
  return new PredicateCancellation((): boolean => host.cancelled(), host.cancellation)
}

/** How much of a lookup's answer the writer is shown, in characters. */
export const LOOKUP_CHARS: number = 8000

/** How many intents the writer is always shown room for, however long the SDK's answer is. */
export const LOOKUP_MIN_INTENTS: number = 4

function text(record: Record<string, Object>, key: string): string {
  let v = record[key]
  return typeof v === 'string' ? v as string : ''
}

/**
 * One result of find_sdk_function or find_intent_function as one line, saying all its record does without the JSON:
 *   intent: [kind] sdk.call(...) -- description (with its parameters' types, values and required-ness)
 *   SDK:    sdk.call(...) -> returnType -- description Parameters: params
 * An SDK result's target is the call's first argument; its parameter list is left out only when the call shows every
 * parameter and its type (callShowsParams), so an adapter's optional parameters, allowed values and defaults stay. Its
 * "implemented" mark is left out: find_sdk_function returns only functions that are. A record of any other shape is
 * shown as its JSON. A line break inside a text (an example in a parameter's description) is written as a space, so a
 * result is always one line.
 */
export function recordLine(record: Record<string, Object>): string {
  return recordText(record).replace(/\s*\n\s*/g, ' ')
}

function recordText(record: Record<string, Object>): string {
  let call = text(record, 'call')
  let description = text(record, 'description')
  let kind = text(record, 'kind')
  let target = text(record, 'target')
  if (call.length > 0 && kind.length > 0 && target.length === 0) {
    return '[' + kind + '] ' + call + (description.length > 0 ? ' -- ' + description : '')
  }
  if (call.length > 0 && target.length > 0 && kind.length === 0 && call.indexOf('"' + target + '"') >= 0) {
    let params = text(record, 'params')
    let returns = text(record, 'returnType')
    return call + (returns.length > 0 ? ' -> ' + returns : '') + (description.length > 0 ? ' -- ' + description : '') +
      (params.length > 0 && !callShowsParams(target, params, call) ? ' Parameters: ' + params : '')
  }
  return JSON.stringify(record)
}

/** The records of an answer ({"results": [...]}) as lines, or null when it is not one: '' (a lookup cache's miss) or an error. */
function answerLines(answer: string): string[] | null {
  let parsed: Object | null = null
  try {
    parsed = JSON.parse(answer) as Object
  } catch (_e) {
    return null
  }
  if (parsed === null || typeof parsed !== 'object') { return null }
  let results = (parsed as Record<string, Object>)['results']
  if (!Array.isArray(results)) { return null }
  return (results as Object[]).map((r: Object): string =>
    r !== null && typeof r === 'object' && !Array.isArray(r) ? recordLine(r as Record<string, Object>) : JSON.stringify(r))
}

/** The part of one answer that fits: its header and whole lines; '' when none fits. */
class FittedAnswer {
  text: string = ''
  shown: number = 0
}

/**
 * The lines of one answer that fit in `room` characters with its header, whole, in order. An answer that is not
 * records (the search's error) is shown as it is when it fits; '' (nothing to show) is left out.
 */
function fittedAnswer(header: string, answer: string, room: number): FittedAnswer {
  let out = new FittedAnswer()
  let lines = answerLines(answer)
  if (lines === null) {
    let said = answer.trim()
    if (said.length > 0 && header.length + said.length <= room) { out.text = header + said }
    return out
  }
  let kept: string[] = []
  let used = header.length
  for (let line of lines) {
    let more = line.length + (kept.length > 0 ? 1 : 0)
    if (used + more > room) { break }
    kept.push(line)
    used += more
  }
  out.text = kept.length > 0 ? header + kept.join('\n') : ''
  out.shown = kept.length
  return out
}

/** The room the first `count` lines of `answer` take with `header`, whole, at most `cap`. */
function roomFor(header: string, answer: string, count: number, cap: number): number {
  let lines = answerLines(answer)
  if (lines === null) {
    let said = answer.trim()
    return said.length > 0 ? Math.min(cap, header.length + said.length) : 0
  }
  if (lines.length === 0 || count <= 0) { return 0 }
  let used = header.length
  let first = lines.slice(0, count)
  for (let i = 0; i < first.length; i++) {
    let more = first[i].length + (i > 0 ? 1 : 0)
    if (used + more > cap) { break }
    used += more
  }
  return used
}

const SDK_HEADER = 'find_sdk_function:\n'
const INTENT_HEADER = 'find_intent_function:\n'

/**
 * What host.lookup answers for a need: find_sdk_function's results, then find_intent_function's, one line each
 * (recordLine), in at most LOOKUP_CHARS characters, each cut after the last line that fits whole. The SDK's answer goes first but leaves room for the first
 * LOOKUP_MIN_INTENTS intents (at most half the window), so a long SDK answer never hides every intent; room either leaves
 * unused goes to the other. An answer of which no record is shown is left out, not shown empty: empty would say nothing
 * was found.
 */
export function lookupText(sdk: string, intent: string): string {
  let reserve = roomFor(INTENT_HEADER, intent, LOOKUP_MIN_INTENTS, Math.floor(LOOKUP_CHARS / 2))
  let first = fittedAnswer(SDK_HEADER, sdk, LOOKUP_CHARS - (reserve > 0 ? reserve + 1 : 0))
  let room = LOOKUP_CHARS - first.text.length - (first.text.length > 0 ? 1 : 0)
  let second = fittedAnswer(INTENT_HEADER, intent, room)
  return [first.text, second.text].filter((t: string): boolean => t.length > 0).join('\n')
}

export function checkAgent(host: AgentHost): void {
  throwIfCancelled(host.cancellation)
  if (host.cancelled()) { throw cancellationError() }
}
