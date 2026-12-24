/**
 * The chat widget builder behind pages/ChatPage: one assistant that answers in
 * prose and, when a widget would serve better than a paragraph, proposes one
 * through the propose_widget tool.
 *
 * The proposal is kept apart from the program. ChatPage resolves it and hands
 * its description here; the widget then goes through the same pipeline the
 * Generate screen uses -- the skill prompt, find_sdk_function and
 * find_intent_function, the compiler with its retries -- and comes back as
 * bytecode the renderer can draw inside the conversation. A program therefore
 * never has to be written by the same call that is talking to the person.
 */

import { compileVeraSource, CompileError } from './VeraCompiler'
import { applyRepair, repairPrompt, RepairOutcome } from './VeraRepair'
import { smokeRefinement, appRefinementNote } from './VeraAppRefine'
import { composeEnabled, ComposeResult } from './VeraCompose'
import { AgentRequest, AgentResult } from './agent/VeraAgent'
import { AgentQuestion, PersonAnswer } from './agent/AgentQuestions'
import { buildScreen, RouteRequest, OUTCOME_AGENT, OUTCOME_CANCELLED } from './agent/VeraBuildRoute'
import { appAgentHost } from './agent/AgentAppHost'
import { CodeGenHarness, GenerationRequest } from './harness/CodeGenHarness'
import { ModelGateway } from './harness/model/ModelGateway'
import { GenerateProgress, ToolLoopObserver } from './harness/ToolContract'
import { extractVeraSource } from './codewriter/pipelines/SourceText'
import { WidgetPreviewTracker } from './VeraWidgetPreview'
import { trace, logStep, traceCompile } from './VeraTiming'
import { settings } from './SettingsStore'
import { WidgetBuildContext, widgetContextPrompt } from './VeraWidgetContext'
import { AttemptStat, failureVerdict } from './VeraChatStats'
import { OperationCancellation, isCancelled, throwIfCancelled } from './OperationCancellation'
export { OperationCancellation } from './OperationCancellation'

const MAX_ATTEMPTS: number = 3

export class MiniApp {
  vbc2: string = ''
  source: string = ''
  /** Empty on success; otherwise the last compiler or request error. */
  error: string = ''
  attempts: number = 0
  stats: AttemptStat[] = []
}

export const CHAT_WIDGET_DIRECT: string = 'direct'
export const CHAT_WIDGET_COMPOSED: string = 'composed'
export const CHAT_WIDGET_FAILED: string = 'failed'
export const CHAT_WIDGET_CANCELLED: string = 'cancelled'

/** Input shared by the chat builder entry point and direct widget generation. */
export interface ChatWidgetInput {
  readonly gateway: ModelGateway
  systemPrompt: string
  context: WidgetBuildContext
  cancellation: OperationCancellation | undefined
  cancelled: () => boolean
  onStatus: (status: string) => void
  onPreview: (vbc2: string) => void
  ask: ((question: AgentQuestion) => Promise<PersonAnswer>) | null
}

export class ChatWidgetOutcome {
  kind: string = CHAT_WIDGET_DIRECT
  app: MiniApp = new MiniApp()
  reason: string = ''
}

function recent(names: string[]): string {
  let shown = names.length > 4 ? names.slice(names.length - 4) : names
  return (names.length > 4 ? '..., ' : '') + shown.join(', ')
}

function progressStatus(doing: string, p: GenerateProgress): string {
  if (p.phase === 'thinking') { return doing + ': thinking...' }
  if (p.phase === 'tool') {
    let what = p.tool === 'find_intent_function' ? 'an app action' : p.tool === 'find_sdk_function' ? 'a phone function' : 'a component'
    return doing + ': looking up ' + what + (p.need.length > 0 ? ' for "' + p.need + '"' : '') + '...'
  }
  return p.round > 1 ? doing + ': reading what it found...' : doing + '...'
}

/**
 * What the agent (agent/VeraAgent.ets) builds a chat widget from: the proposal's plain request, as the Generate
 * screen builds from the person's own words -- the brief's labels, buttons and phone calls each became an item
 * to check, and one refusal took the widget down -- else the description, else the message. 'request',
 * 'description' or 'message'; '' when the agent is not to be tried: a revision, a widget built on search
 * results (this turn's, or those of the reply just before: VeraWidgetContext.earlierSearchResults), compose off or
 * no Jev key.
 */
function chatAgentSource(context: WidgetBuildContext): string {
  if (context.source.length > 0 || context.verifiedSearchResults.length > 0 || !composeEnabled() || !settings.hasSelector()) { return '' }
  if (context.request.trim().length > 0) { return 'request' }
  if (context.brief.trim().length > 0) { return 'description' }
  return context.currentRequest.trim().length > 0 ? 'message' : ''
}

/** The agent's request for a chat widget, null when the agent is not to be tried (chatAgentSource). */
export function chatAgentRequest(context: WidgetBuildContext): AgentRequest | null {
  let from = chatAgentSource(context)
  if (from.length === 0) { return null }
  let request = new AgentRequest()
  request.prompt = from === 'request' ? context.request.trim() : (from === 'description' ? context.brief.trim() : context.currentRequest.trim())
  request.widget = true
  return request
}

/**
 * Records what the agent made of a chat widget -- the trace, the attempt in `result`'s stats -- and puts the
 * widget into `result` when served. True when handled: served, or a recognized multi-view failure
 * that must not fall through to flat generation (result.error explains it).
 */
export function recordChatAgent(agent: AgentResult, context: WidgetBuildContext, result: MiniApp): boolean {
  let composed: ComposeResult = agent.composed
  let stat = new AttemptStat()
  stat.attempt = 0
  stat.previewMs = agent.firstPreviewMs
  stat.genMs = composed.sketchMs + composed.jevMs
  stat.compileMs = agent.checkMs
  if (composed.source.length > 0) { traceCompile('compose-widget', 0, composed.source, agent.errors) }
  let fields: Record<string, Object> = {}
  fields['src'] = 'widget'
  fields['served'] = agent.vbc2.length > 0
  fields['note'] = agent.note
  fields['sketchMs'] = composed.sketchMs
  fields['jevMs'] = composed.jevMs
  fields['ms'] = agent.ms
  fields['brief'] = context.brief
  fields['from'] = chatAgentSource(context)
  fields['sketch'] = composed.sketch
  fields['answers'] = composed.answers
  fields['source'] = composed.source
  trace('compose', fields)
  console.info('VERA-COMPOSE widget ' + (agent.vbc2.length > 0 ? 'served' : 'fell through') + ' ' + agent.note)
  stat.success = agent.vbc2.length > 0
  stat.verdict = agent.vbc2.length > 0 ? 'composed' : 'not composed'
  result.stats.push(stat)
  if (agent.vbc2.length === 0) {
    if (composed.appPlan !== null || composed.appPlanFailed) {
      result.error = 'Not built: ' + (agent.errors || agent.note)
      return true // Recognized multi-view failure is terminal, not a flat generation fallback.
    }
    return false
  }
  result.vbc2 = agent.vbc2
  result.source = agent.source
  result.error = ''
  return true
}

/**
 * Direct widget generation: one typed input, the same three-attempt repair loop,
 * compiler checks, smoke run and preview callbacks as before.
 */
export async function generateChatWidget(input: ChatWidgetInput): Promise<MiniApp> {
  let cancellation = input.cancellation
  throwIfCancelled(cancellation)
  let result = new MiniApp()
  let systemPrompt = input.systemPrompt
  if (systemPrompt.trim().length === 0) { result.error = 'Widget resources are not ready.'; return result }
  let context = input.context
  let prompt = widgetContextPrompt(context)
  let previousSource = context.source
  let failedSource = ''
  let feedback = ''
  let repairByEdit = true
  let generation = new CodeGenHarness(input.gateway, true)
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    throwIfCancelled(cancellation)
    result.attempts = attempt
    let doing = attempt === 1 ? 'Building a widget' : 'Fixing the widget (' + attempt.toString() + '/' + MAX_ATTEMPTS.toString() + ')'
    if (!isCancelled(cancellation)) { input.onStatus(doing + '...') }
    let request = new GenerationRequest()
    request.systemPrompt = systemPrompt + appRefinementNote(previousSource)
    request.baseLanguage = systemPrompt
    request.uiTool = false
    request.temperature = 0.2
    let editing = feedback.length > 0 && repairByEdit
    if (feedback.length > 0) {
      request.previousSource = failedSource
      request.repairByEdit = editing
      request.userPrompt = repairPrompt(prompt, feedback, editing, failedSource)
    } else {
      request.previousSource = previousSource
      request.userPrompt = prompt
    }
    let stat = new AttemptStat()
    stat.attempt = attempt
    let text = ''
    let repair = new RepairOutcome()
    let reply = ''
    let finishReason = ''
    let genStart = Date.now()
    let tracker = new WidgetPreviewTracker()
    let observer = new ToolLoopObserver()
    observer.onProgress = (p: GenerateProgress): void => {
      if (isCancelled(cancellation)) { return }
      // A tool round's text is not part of the program the final round writes.
      if (p.phase === 'request' && p.round > 1) { tracker = new WidgetPreviewTracker() }
      input.onStatus(progressStatus(doing, p))
    }
    try {
      let gen = await generation.run(request, (token: string): void => {
        if (isCancelled(cancellation) || editing) { return }  // edit blocks are not a program to preview
        let step = tracker.feed(token)
        if (step.vbc2.length > 0) {
          if (stat.previewMs === 0) { stat.previewMs = Date.now() - genStart }
          input.onPreview(step.vbc2)
        }
        if (step.changed) { input.onStatus(doing + ': writing ' + recent(tracker.declarations())) }
      }, observer, cancellation)
      throwIfCancelled(cancellation)
      reply = gen.finalAnswer
      text = extractVeraSource(gen.finalAnswer)
      if (editing) { repair = applyRepair(failedSource, gen.finalAnswer); text = repair.source }
      stat.inputTokens = gen.usage.inputTokens >= 0 ? gen.usage.inputTokens : 0
      stat.outputTokens = gen.usage.outputTokens >= 0 ? gen.usage.outputTokens : 0
      stat.ttftMs = gen.firstTimings.prefillMs()
      stat.thinkMs = gen.firstTimings.thinkMs()
      stat.cachedTokens = gen.usage.cachedTokens >= 0 ? gen.usage.cachedTokens : 0
      finishReason = gen.finishReason
    } catch (e) {
      throwIfCancelled(cancellation)
      stat.genMs = Date.now() - genStart
      stat.verdict = 'request failed'
      result.stats.push(stat)
      result.error = (e as Error).message
      return result
    }
    throwIfCancelled(cancellation)
    stat.genMs = Date.now() - genStart
    if (editing && repair.source.length === 0) {
      // The edits did not fit the failed source: rewrite it in full next time,
      // against the same diagnostics.
      traceCompile('widget', attempt, reply, 'edit not applied: ' + repair.error)
      stat.verdict = 'edit not applied'
      result.stats.push(stat)
      repairByEdit = false
      result.error = feedback
      continue
    }
    let errors = ''
    let compileStart = Date.now()
    try {
      throwIfCancelled(cancellation)
      let compiled = compileVeraSource(text)
      // As on the Generate screen: run once before serving, and repair a runtime error like a compile error.
      let smokeStart = Date.now()
      let ran = smokeRefinement(compiled, previousSource)
      throwIfCancelled(cancellation)
      logStep('smoke', smokeStart, 'src=widget attempt=' + attempt.toString() + ' ok=' + (ran.length === 0).toString())
      if (ran.length > 0) { throw new Error(ran) }
      result.vbc2 = compiled.vbc2
      result.source = text
      result.error = ''
      stat.compileMs = Date.now() - compileStart
      logStep('compile', compileStart, 'src=widget attempt=' + attempt.toString() + ' ok=true')
      traceCompile('widget', attempt, text, '')
      stat.success = true
      result.stats.push(stat)
      throwIfCancelled(cancellation)
      return result
    } catch (e) {
      throwIfCancelled(cancellation)
      errors = e instanceof CompileError ? e.message : (e as Error).message
    }
    stat.compileMs = Date.now() - compileStart
    logStep('compile', compileStart, 'src=widget attempt=' + attempt.toString() + ' ok=false')
    traceCompile('widget', attempt, text, errors)
    stat.verdict = failureVerdict(errors)
    result.stats.push(stat)
    if (finishReason === 'length') {
      errors = 'The previous attempt was cut off at the output token limit. Return a shorter complete replacement program, not a continuation.\n' + errors
    }
    failedSource = text
    feedback = errors
    // A program cut off at the limit has no end to edit; anything else is
    // repaired by edits.
    repairByEdit = finishReason !== 'length'
    result.error = errors
  }
  throwIfCancelled(cancellation)
  return result
}

function chatCancelled(input: ChatWidgetInput, error?: Error): boolean {
  return input.cancelled() || isCancelled(input.cancellation) ||
    (error !== undefined && error.name === 'OperationCancelledError')
}

/** The one chat widget entry point: route first when applicable, otherwise direct generation. */
export async function buildChatWidget(input: ChatWidgetInput): Promise<ChatWidgetOutcome> {
  let cancelled = (): ChatWidgetOutcome => {
    let out = new ChatWidgetOutcome()
    out.kind = CHAT_WIDGET_CANCELLED
    return out
  }
  if (chatCancelled(input)) { return cancelled() }
  let out = new ChatWidgetOutcome()
  let request = chatAgentRequest(input.context)
  if (request === null) {
    out.kind = CHAT_WIDGET_DIRECT
    try {
      out.app = await generateChatWidget(input)
    } catch (e) {
      if (chatCancelled(input, e as Error)) { return cancelled() }
      throw e as Error
    }
    return out
  }
  try {
    let route = new RouteRequest()
    route.agent = request
    let host = appAgentHost(input.onStatus, input.onPreview, input.cancelled, input.systemPrompt, '', input.cancellation, input.gateway)
    if (input.ask !== null) { host.ask = input.ask }
    let routeOutcome = await buildScreen(route, host)
    if (routeOutcome.kind === OUTCOME_CANCELLED || chatCancelled(input)) { return cancelled() }
    out.app = new MiniApp()
    if (routeOutcome.agent !== null) { recordChatAgent(routeOutcome.agent!, input.context, out.app) }
    if (routeOutcome.kind === OUTCOME_AGENT && out.app.error.length === 0 && out.app.vbc2.length > 0) {
      out.kind = CHAT_WIDGET_COMPOSED
      return out
    }
    out.kind = CHAT_WIDGET_FAILED
    out.reason = routeOutcome.reason
    out.app.error = 'Not built: ' + out.reason
    return out
  } catch (e) {
    if (chatCancelled(input, e as Error)) { return cancelled() }
    throw e as Error
  }
}
