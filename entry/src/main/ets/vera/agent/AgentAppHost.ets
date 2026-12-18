import { CodeRequest, CodeResponse } from '../codewriter/routing/CodeRequestRouter'
import { AgentHost, HoleRecord, checkAgent, agentCancellation, lookupText } from './AgentHost'
import { BlockCalls, BlockRequest, BlockFill, PreparedSections, fillSections, prepareSections, resumeSections } from '../SectionFill'
import { appBlockCalls } from '../SectionFillApp'
import { createCodeWriter } from '../codewriter/routing/CodeWriter'
import { askSelector } from '../harness/model/DecisionModel'
import { discoveryToolResult, SEARCH_MIN_SCORE, SEARCH_MIN_SCORE_AGAIN } from '../harness/Discovery'
import { InferenceObserver, InferenceOptions, InferencePrompt } from '../harness/model/Inference'
import { ModelGateway } from '../harness/model/ModelGateway'
import { modelUnreachableError } from '../ModelUnreachable'
import { isSdkTargetImplemented } from '../VeraSdkBackend'
import { poolTargetsIfBuilt } from '../VeraIntentIndex'
import { settings } from '../SettingsStore'
import { trace, traceLookup } from '../VeraTiming'
import { OperationCancellation } from '../OperationCancellation'
import { NEEDS_PROMPT } from '../NeedsPlan'
import { checkWidgetProgramOffMain } from './WidgetCheckTask'

// TODO(dslynko): reconsider `AgentHost`
export function appAgentHost(status: (text: string) => void, preview: (vbc2: string) => void,
    cancelled: () => boolean = (): boolean => false, language: string = '', surfaceGuide: string = '',
    cancellation: OperationCancellation | undefined, gateway: ModelGateway, recordNeedsPrompt: string = ''): AgentHost {
  let host = new AgentHost()
  /** The route's own status line, put back after a search has waited for its model. */
  let shown = ''
  host.cancellation = cancellation
  host.cancelled = (): boolean => cancelled() || (cancellation !== undefined && cancellation.isCancelled())
  let operation = cancellation !== undefined ? cancellation : agentCancellation(host)
  host.askPlan = async (system: string, user: string, onText: (soFar: string) => void, think: boolean): Promise<string | null> => {
    checkAgent(host)
    try {
      let prompt = recordNeedsPrompt.length > 0 && system === NEEDS_PROMPT ? recordNeedsPrompt : system
      let options = new InferenceOptions(think ? 12000 : 3000, think)
      options.temperature = 0
      options.label = think ? 'Plan of needs, thinking' : 'Plan of needs'
      options.traceSource = 'sketch'
      let soFar = ''
      let planObserver: InferenceObserver = new InferenceObserver()
      planObserver.onText = (piece: string): void => {
        soFar += piece
        if (!host.cancelled()) { onText(soFar) }
      }
      options.observer = planObserver
      let result = await gateway.completeCloud(InferencePrompt.withSystemUser(prompt, user), options, operation)
      host.invocations.push(result.suffix.invocation.clone())
      let error = result.error
      if (error !== undefined) {
        if (!gateway.cloudAvailable()) { return null }
        throw modelUnreachableError(error)
      }
      return result.suffix.text
    } finally {
      checkAgent(host)
    }
  }
  host.askJev = async (body: string): Promise<string> => {
    checkAgent(host)
    try {
      // Recheck cloud selection in case settings changed during generation.
      if (recordNeedsPrompt.length > 0 &&
        (!settings.hasSelectorKey() || settings.useLocalSelector() || settings.useJevProxy())) { return '' }
      return await askSelector(body, settings.getSelectorKey(), operation, gateway)
    } finally {
      checkAgent(host)
    }
  }
  // Block filling uses its own writer so its invocations are collected in `calls.invocations` once and then
  // into `host.invocations` here; passing `host.handleCodeRequest` would record the same calls into host twice.
  let blockCalls = (): BlockCalls =>
    appBlockCalls(gateway.hasExaKey(), host.status, host.cancelled, operation, undefined, gateway)
  host.fillBlocks = async (request: BlockRequest): Promise<BlockFill> => {
    checkAgent(host)
    let calls = blockCalls()
    try {
      return await fillSections(request, calls)
    } finally {
      for (let invocation of calls.invocations) { host.invocations.push(invocation.clone()) }
      checkAgent(host)
    }
  }
  host.prepareBlocks = async (request: BlockRequest): Promise<PreparedSections> => {
    let calls = blockCalls()
    try {
      return await prepareSections(request, calls)
    } finally {
      for (let invocation of calls.invocations) { host.invocations.push(invocation.clone()) }
    }
  }
  host.resumeBlocks = async (prepared: PreparedSections, request: BlockRequest): Promise<BlockFill> => {
    let calls = blockCalls()
    try {
      return await resumeSections(prepared, request, calls)
    } finally {
      for (let invocation of calls.invocations) { host.invocations.push(invocation.clone()) }
    }
  }
  host.language = language
  // Make widget plays the app's clock to check the card: off the UI thread, or a game that never rests freezes the app.
  host.checkWidget = checkWidgetProgramOffMain
  host.surfaceGuide = surfaceGuide
  let writer = createCodeWriter(gateway, operation)
  host.handleCodeRequest = async <R extends CodeResponse>(request: CodeRequest<R>): Promise<R> => {
    checkAgent(host)
    try {
      let response = await writer(request)
      for (let invocation of response.metadata.invocations) { host.invocations.push(invocation.clone()) }
      return response
    } finally {
      checkAgent(host)
    }
  }
  // An SDK function with an adapter, or an intent this phone is known to still have (poolTargetsIfBuilt: the registry's own
  // targets, and a catalogue row only while the registry names its intent); while the pool is not built (the search not
  // ready) or the registry was never read, what cannot be told is kept, as before.
  host.callable = (target: string): boolean => {
    if (isSdkTargetImplemented(target)) { return true }
    let pool = poolTargetsIfBuilt()
    return pool === null || pool.has(target)
  }
  host.lookup = async (need: string, again: boolean = false): Promise<string> => {
    checkAgent(host)
    let asked = need.substring(0, 300)
    // What the search waits for (its model's download on the first start), then, once it is ready (''), the route's own
    // line again: the route says what it does next only when it next does something.
    let waited = false
    let waiting = (text: string): void => {
      if (host.cancelled()) { return }
      if (text.length > 0) { waited = true; status(text) } else if (waited) { waited = false; status(shown) }
    }
    let local = gateway.usesLocal()
    let find = async (name: string, round: number, minScore: number): Promise<string> => {
      let found = await discoveryToolResult(name, asked, round, operation, waiting, undefined, minScore, local)
      traceLookup(name, asked, found)
      return found
    }
    try {
      let sdk = await find('find_sdk_function', 0, SEARCH_MIN_SCORE)
      checkAgent(host)
      let intent = await find('find_intent_function', 0, SEARCH_MIN_SCORE)
      let text = lookupText(sdk, intent)
      // Nothing near a need the plan says the phone does, or near a change (AgentSectionEdit.ets, AgentSurfaceEdit.ets):
      // ask again just under the cutoff (SEARCH_MIN_SCORE_AGAIN), which is where the measurement found working
      // capabilities sitting. The writer is asked once and never looks again, so an empty answer here is the end of it;
      // for every other need the cutoff stands, noise and all. The on-device model's shorter lists hold on both asks
      // (LOCAL_SEARCH_LIMIT: 8 of each, not 16).
      if (text.length === 0 && again) {
        sdk = await find('find_sdk_function', 1, SEARCH_MIN_SCORE_AGAIN)
        checkAgent(host)
        intent = await find('find_intent_function', 1, SEARCH_MIN_SCORE_AGAIN)
        text = lookupText(sdk, intent)
      }
      return text
    } finally {
      checkAgent(host)
    }
  }
  host.onHole = (r: HoleRecord): void => {
    if (host.cancelled()) { return }
    let fields: Record<string, Object> = {}
    fields['prompt'] = r.prompt
    fields['origin'] = r.origin
    fields['whole'] = r.whole
    fields['needs'] = r.needs
    fields['phone'] = r.phone
    fields['outcome'] = r.outcome
    fields['attempts'] = r.attempts
    fields['thought'] = r.thought
    fields['ms'] = r.ms
    fields['missed'] = r.missed
    fields['why'] = r.why
    fields['code'] = r.code
    fields['lookup'] = r.lookup
    trace('hole', fields)
  }
  host.status = (text: string): void => {
    shown = text
    if (!host.cancelled()) { status(text) }
  }
  host.preview = (vbc2: string): void => { if (!host.cancelled()) { preview(vbc2) } }
  return host
}
