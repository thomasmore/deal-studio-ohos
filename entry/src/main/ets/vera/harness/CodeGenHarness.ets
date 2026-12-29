import { extractVeraSource } from '../codewriter/pipelines/SourceText'
import { OperationCancellation, throwIfCancelled } from '../OperationCancellation'
import {
  InferenceObserver, InferenceOptions, InferencePrompt, InferenceSuffix, InferenceToolCall, ModelInvocation, message
} from './model/Inference'
import type { ModelGateway } from './model/ModelGateway'
import {
  ToolLoopRequest, ToolLoopResult, GenerateProgress, ToolBox, ToolLoopObserver, NO_TOOL_LOOP_OBSERVER
} from './ToolContract'
import { DiscoveryTool } from './tools/DiscoveryTool'
import { UiSearchTool } from './tools/UiSearchTool'
import { WebSearchTool } from './tools/WebSearchTool'
import { ToolLoop } from './ToolLoop'
import { SEARCH_NOTE_GEN, MAX_SEARCHES_GEN, traceTool, SDK_TOOL_NAME, INTENT_TOOL_NAME } from './Discovery'
import { localMessages, localAdapterFor } from '../codewriter/local/LocalPrompt'
import { localSignatures } from '../codewriter/local/LocalSignatures'
import { localModelConfig } from './model/local/LocalModelConfig'

// TODO(dslynko): reconsider the value of the constant regarding local models
const GENERATION_MAX_TOKENS: number = 32768
const MAX_TOOL_ROUNDS: number = 4
const EXHAUSTED_NOTE: string = 'The lookup budget is used up. Do not call or write out any tool call. ' +
  'Write the complete program now from the results you already have; where something is still unknown, ' +
  'use what the catalogue offers and show the limitation in the app.'

/** Input to the code-generation workflow; task-specific, not a model-layer request. */
export class GenerationRequest {
  systemPrompt: string = ''
  /** Base code language, not appended widget or refinement rules. */
  baseLanguage: string = ''
  userPrompt: string = ''
  maxTokens: number = GENERATION_MAX_TOKENS
  temperature: number = 0.2
  previousSource: string = ''
  /** previousSource failed to compile and the reply is SEARCH/REPLACE edits to it (VeraRepair), returned raw. */
  repairByEdit: boolean = false
  /** The model may not call tools (search, SDK lookup) for this request; they stay defined so the cached prompt prefix still matches. */
  toolsOff: boolean = false
  /** std/ui components the system prompt describes; empty means all of them. */
  uiSelected: string[] = []
  /** Offer find_ui_component to the model. */
  uiTool: boolean = true
}

function initialCodeMessages(request: GenerationRequest, canSearch: boolean): Record<string, Object>[] {
  let messages: Record<string, Object>[] = []
  if (request.systemPrompt.length > 0) {
    messages.push(message('system', (canSearch ? SEARCH_NOTE_GEN : '') + request.systemPrompt))
  }
  if (request.previousSource.length > 0) {
    messages.push(message('assistant', request.previousSource))
    messages.push(message('user', request.repairByEdit ? request.userPrompt :
      'Return a complete replacement of the program above. Preserve unrelated behavior and compatible state field names and types. ' +
      'Use source code only, without a patch, explanation, or continuation. Apply this request and any repair diagnostics: ' + request.userPrompt))
  } else { messages.push(message('user', request.userPrompt)) }
  return messages
}

/** Application code generation over the shared task-agnostic tool loop. */
export class CodeGenHarness {
  private readonly gateway: ModelGateway
  private readonly thinking: boolean

  constructor(gateway: ModelGateway, thinking: boolean) {
    this.gateway = gateway
    this.thinking = thinking
  }

  async run(request: GenerationRequest, onToken: (token: string) => void,
      observer: ToolLoopObserver = NO_TOOL_LOOP_OBSERVER,
      cancellation?: OperationCancellation): Promise<ToolLoopResult> {
    throwIfCancelled(cancellation)
    let state = JSON.parse(JSON.stringify(request)) as GenerationRequest
    if (!this.gateway.available()) {
      throw new Error('No cloud API key. Send one with: aa start -a EntryAbility -b com.vera.probe.dyn --ps deepseekKey <key> (or --ps cloudKey <key>)')
    }
    let canSearch = this.gateway.hasExaKey()
    let local = this.gateway.usesLocal()
    let messages = initialCodeMessages(state, canSearch)
    let adapter = ''
    if (local) {
      messages = localMessages(messages, state.baseLanguage.length > 0 ? [state.baseLanguage] : [], localModelConfig.release.formOnly)
      if (localModelConfig.release.requestsV2) { messages = localSignatures.withSignatures(messages) }
      adapter = localAdapterFor(messages, localModelConfig.release.adapters.map((a): string => a.name))
    }
    let toolBox = new ToolBox()
      .add(new DiscoveryTool(SDK_TOOL_NAME))
      .add(new DiscoveryTool(INTENT_TOOL_NAME))
    if (state.uiTool) { toolBox.add(new UiSearchTool(state.uiSelected)) }
    if (canSearch) { toolBox.add(new WebSearchTool(), { maxCalls: MAX_SEARCHES_GEN }) }
    let options = new InferenceOptions(state.maxTokens, this.thinking && !local)
    options.temperature = state.temperature
    options.label = 'gen'
    if (local) { options.modelAdapter = adapter }
    let textObserver: InferenceObserver = new InferenceObserver()
    textObserver.onText = (piece: string): void => { onToken(piece) }
    options.observer = textObserver
    let traceSource = 'gen'
    let loopRequest = new ToolLoopRequest(new InferencePrompt(messages), options)
    loopRequest.maxRounds = MAX_TOOL_ROUNDS
    loopRequest.traceSource = traceSource
    loopRequest.exhaustedNote = EXHAUSTED_NOTE
    loopRequest.toolChoice = (state.repairByEdit || state.toolsOff) ? 'none' : 'auto'
    let forwarded: ToolLoopObserver = new ToolLoopObserver()
    forwarded.onStatus = (text: string): void => { observer.onStatus(text) }
    forwarded.onProgress = (progress: GenerateProgress): void => { observer.onProgress(progress) }
    forwarded.onInvocation = (invocation: ModelInvocation): void => { observer.onInvocation(invocation) }
    forwarded.onToolResult = (round: number, call: InferenceToolCall, need: string, result: string, ms: number): void => {
      traceTool(traceSource, round, call.name, need, Date.now() - ms, result)
      observer.onToolResult(round, call, need, result, ms)
    }
    let conv = new ToolLoop(this.gateway, toolBox, forwarded)
    let out = await conv.run(loopRequest, cancellation)
    throwIfCancelled(cancellation)
    out.finalAnswer = state.repairByEdit ? out.finalAnswer.trim() : extractVeraSource(out.finalAnswer)
    return out
  }
}
