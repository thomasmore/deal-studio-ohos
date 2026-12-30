import { OperationCancellation } from '../../OperationCancellation'

/** One role-tagged chat message in the universal prompt shape. */
export function message(role: string, content: string): Record<string, Object> {
  let out: Record<string, Object> = {}
  out['role'] = role
  out['content'] = content
  return out
}

/** One logical prompt for every executor. Messages are complete turns, in order.
 * assistantPrefill is a separate, unfinished assistant answer to continue (null means no prefill).
 * Model role tokens and chat-template application belong to inference execution, never pipelines. */
export class InferencePrompt {
  messages: Record<string, Object>[] = []
  assistantPrefill: string | null = null

  constructor(messages: Record<string, Object>[] = [], assistantPrefill: string | null = null) {
    this.messages = messages
    this.assistantPrefill = assistantPrefill
  }

  /** A system/user pair with an optional unfinished assistant answer. */
  static withSystemUser(system: string, user: string, assistantPrefill: string | null = null): InferencePrompt {
    return new InferencePrompt([message('system', system), message('user', user)], assistantPrefill)
  }

  /** Validate the universal shape; do not silently accept the removed literal/chat protocol. */
  validate(): void {
    if (Object.keys(this).indexOf('kind') >= 0 || Object.keys(this).indexOf('text') >= 0 || !Array.isArray(this.messages) ||
        (this.assistantPrefill !== null && typeof this.assistantPrefill !== 'string')) {
      throw new InferenceUnsupportedError('Expected ordered messages and optional assistant prefill')
    }
    for (let message of this.messages) {
      if (typeof message !== 'object' || message === null || typeof message['role'] !== 'string') {
        throw new InferenceUnsupportedError('Invalid inference message')
      }
    }
  }
}

/** Piece-wise delivery for a streamed request. Callers that need no live text leave observer null. */
export type ToolChoice = 'auto' | 'none'

export class InferenceObserver {
  onText: (piece: string) => void = (_piece: string): void => {}
  onReasoning: (piece: string) => void = (_piece: string): void => {}
  onActivity: () => void = (): void => {}
}

/** Per-inference controls, not workflow inputs. Multi-call pipelines explicitly allocate these for each call. */
export class InferenceOptions {
  maxOutputTokens: number
  thinking: boolean
  temperature: number = 0.2
  /** Generic decoding constraints; adapters reject unsupported controls explicitly. */
  grammar: string = ''
  topP: number | null = null
  seed: number | null = null
  /** Explicit trained-model adapter; null means executor default, empty string means base model. */
  modelAdapter: string | null = null
  /** Tool declarations are data. Inference never selects application tools or executes them. */
  tools: Record<string, Object>[] = []
  toolChoice: ToolChoice = 'auto'
  /** 0 = do not ask for logprobs. */
  topLogprobs: number = 0
  /** Cloud HTTP timeouts. */
  connectTimeoutMs: number = 15000
  readTimeoutMs: number = 300000
  /** End-to-end wait, including queue time on the phone; 0 = transport default. */
  deadlineMs: number = 0
  /** 429 retries handled by the transport; only the callers that opted in. */
  retryLimit: number = 0
  /** Optional streaming delivery; streaming happens either way. */
  observer: InferenceObserver | null = null
  /** Optional Metrics/trace display text; never used for execution or routing. */
  label: string = ''
  /** Edits and repairs may use the same prompt label as an initial request. */
  repair: boolean = false
  /** Stable trace/log source for this request (gen/chat/sketch/template); empty skips turn logging. */
  traceSource: string = ''
  constructor(maxOutputTokens: number, thinking: boolean) {
    this.maxOutputTokens = maxOutputTokens
    this.thinking = thinking
  }

  /** Checks shared by every provider; provider-specific controls stay in the transport. */
  validateCommon(): void {
    if (!Number.isInteger(this.maxOutputTokens) || this.maxOutputTokens < 1) {
      throw new InferenceExecutionError('Invalid inference output allowance')
    }
    if (this.toolChoice !== 'auto' && this.toolChoice !== 'none') {
      throw new InferenceUnsupportedError('Configured chat endpoint supports auto or none tools')
    }
  }

  clone(): InferenceOptions {
    let out = new InferenceOptions(this.maxOutputTokens, this.thinking)
    out.temperature = this.temperature
    out.grammar = this.grammar
    out.topP = this.topP
    out.seed = this.seed
    out.modelAdapter = this.modelAdapter
    out.tools = this.tools.slice()
    out.toolChoice = this.toolChoice
    out.topLogprobs = this.topLogprobs
    out.connectTimeoutMs = this.connectTimeoutMs
    out.readTimeoutMs = this.readTimeoutMs
    out.deadlineMs = this.deadlineMs
    out.retryLimit = this.retryLimit
    out.observer = this.observer
    out.label = this.label
    out.repair = this.repair
    out.traceSource = this.traceSource
    return out
  }
}

/** Reported token counts: -1 means unknown, not zero. */
export class TokenUsage {
  inputTokens: number = -1
  cachedTokens: number = -1
  outputTokens: number = -1
  reasoningTokens: number = -1

  /** Add another request's reported counts into this total. Unknown stays unknown. */
  merge(other: TokenUsage): void {
    if (other.inputTokens >= 0) { this.inputTokens = this.inputTokens < 0 ? other.inputTokens : this.inputTokens + other.inputTokens }
    if (other.cachedTokens >= 0) { this.cachedTokens = this.cachedTokens < 0 ? other.cachedTokens : this.cachedTokens + other.cachedTokens }
    if (other.outputTokens >= 0) { this.outputTokens = this.outputTokens < 0 ? other.outputTokens : this.outputTokens + other.outputTokens }
    if (other.reasoningTokens >= 0) { this.reasoningTokens = this.reasoningTokens < 0 ? other.reasoningTokens : this.reasoningTokens + other.reasoningTokens }
  }
}

/** Moments in one streamed request, as Date.now() values; 0 = never happened. */
export class CompletionTimings {
  sentAt: number = 0
  firstByteAt: number = 0
  firstReasoningAt: number = 0
  lastReasoningAt: number = 0
  firstContentAt: number = 0
  endAt: number = 0
  bodyChars: number = 0

  /** Time until the first byte arrived (reading the prompt). */
  prefillMs(): number {
    return this.firstByteAt > 0 && this.sentAt > 0 ? Math.max(0, this.firstByteAt - this.sentAt) : 0
  }

  /** Time spent reasoning before the first line of content appeared. */
  thinkMs(): number {
    return this.firstContentAt > 0 && this.firstByteAt > 0 ? Math.max(0, this.firstContentAt - this.firstByteAt) : 0
  }

  totalMs(): number {
    return this.endAt > 0 && this.sentAt > 0 ? Math.max(0, this.endAt - this.sentAt) : 0
  }

  copyFrom(other: CompletionTimings): void {
    this.sentAt = other.sentAt
    this.firstByteAt = other.firstByteAt
    this.firstReasoningAt = other.firstReasoningAt
    this.lastReasoningAt = other.lastReasoningAt
    this.firstContentAt = other.firstContentAt
    this.endAt = other.endAt
    this.bodyChars = other.bodyChars
  }
}

export type ExecutionLocation = 'local' | 'cloud'
export type ModelOutcome = 'ok' | 'failed' | 'cancelled' | 'rejected'

/** Telemetry for one model invocation. No aggregation: callers that need totals merge
 * TokenUsage / CompletionTimings separately or keep a list of invocations. */
export class ModelInvocation {
  /** What the call was for, from InferenceOptions.label. */
  purpose: string = ''
  repair: boolean = false
  /** The gateway assigns a position only once a model call starts. */
  dispatch: number = 0
  location: ExecutionLocation = 'cloud'
  model: string = ''
  usage: TokenUsage = new TokenUsage()
  timings: CompletionTimings = new CompletionTimings()
  outcome: ModelOutcome = 'ok'
  httpStatus: number = 0
  error: string = ''

  durationMs(): number { return this.timings.totalMs() }
  isOk(): boolean { return this.outcome === 'ok' }

  /** Copy all fields from another invocation, including wire-restored plain data. */
  copyFrom(other: ModelInvocation): void {
    this.purpose = other.purpose
    this.repair = other.repair === true
    this.dispatch = other.dispatch ?? 0
    this.location = other.location
    this.model = other.model
    this.usage.inputTokens = other.usage.inputTokens
    this.usage.cachedTokens = other.usage.cachedTokens
    this.usage.outputTokens = other.usage.outputTokens
    this.usage.reasoningTokens = other.usage.reasoningTokens
    this.timings.sentAt = other.timings.sentAt
    this.timings.firstByteAt = other.timings.firstByteAt
    this.timings.firstReasoningAt = other.timings.firstReasoningAt
    this.timings.lastReasoningAt = other.timings.lastReasoningAt
    this.timings.firstContentAt = other.timings.firstContentAt
    this.timings.endAt = other.timings.endAt
    this.timings.bodyChars = other.timings.bodyChars
    this.outcome = other.outcome
    this.httpStatus = other.httpStatus
    this.error = other.error
  }

  /** Independent snapshot including nested usage and timing values. */
  clone(): ModelInvocation {
    let out = new ModelInvocation()
    out.copyFrom(this)
    return out
  }
}

export class TokenLogprob {
  token: string
  logprob: number
  constructor(token: string = '', logprob: number = 0) {
    this.token = token
    this.logprob = logprob
  }
}

export class InferenceToolCall {
  id: string = ''
  name: string = ''
  arguments: string = ''
}

/** Raw generated suffix and execution metadata. No code parsing, assembly or workflow validation. */
export class InferenceSuffix {
  text: string | null = null
  finishReason: string = ''
  reasoning: string = ''
  toolCalls: InferenceToolCall[] = []
  invocation: ModelInvocation = new ModelInvocation()
  logprobs: TokenLogprob[] = []
}

/** Execution failure, distinct from pipeline input/rendering/decoding errors. Cancellation is not wrapped. */
export class InferenceExecutionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InferenceExecutionError'
  }
}

/** Input/control semantics cannot be faithfully executed. Never retry, flatten, ignore or switch providers. */
export class InferenceUnsupportedError extends Error {
  constructor(message: string) { super(message); this.name = 'InferenceUnsupportedError' }
}

/** Independent of transport, model framing and CodeRequest. Executors honor all supplied controls
 * and assistant continuation or reject explicitly. Results contain only newly generated output, not the prefill. */
export interface InferenceServer {
  complete(prompt: InferencePrompt, options: InferenceOptions,
    cancellation?: OperationCancellation): Promise<InferenceSuffix>
}
