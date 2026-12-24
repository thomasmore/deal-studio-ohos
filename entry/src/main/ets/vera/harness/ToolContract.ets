import {
  CompletionTimings, InferenceOptions, InferencePrompt, InferenceToolCall, ModelInvocation, TokenUsage, ToolChoice
} from './model/Inference'
import { OperationCancellation } from '../OperationCancellation'

/** What the loop is doing while no program text is arriving. */
export class GenerateProgress {
  phase: string = ''
  round: number = 0
  tool: string = ''
  need: string = ''
  waiting: string = ''
}

/** Per-run observation hooks for one tool loop execution. */
export class ToolLoopObserver {
  onStatus: (text: string) => void = (_text: string): void => {}
  onProgress: (progress: GenerateProgress) => void = (_progress: GenerateProgress): void => {}
  onToolResult: (round: number, call: InferenceToolCall, need: string, result: string, ms: number) => void =
    (_round: number, _call: InferenceToolCall, _need: string, _result: string, _ms: number): void => {}
  /** Called for every completed or failed attempted model invocation. */
  onInvocation: (invocation: ModelInvocation) => void = (_invocation: ModelInvocation): void => {}
}

export const NO_TOOL_LOOP_OBSERVER: ToolLoopObserver = new ToolLoopObserver()

/** One tool the loop can offer and execute. Parameter extraction belongs to the tool. */
export interface ModelTool {
  readonly name: string
  /** Whether this tool may run concurrently with other tools in the same round. */
  readonly parallelSafe: boolean
  declaration(): Record<string, Object>
  need(call: InferenceToolCall): string
  run(call: InferenceToolCall, context: ToolContext): Promise<string>
}

export class ToolContext {
  round: number = 0
  status: (text: string) => void = (_text: string): void => {}
  waiting: (text: string) => void = (_text: string): void => {}
  cancellation?: OperationCancellation
  local: boolean = false
  needForProgress: string = ''
  /** A tool that completed the turn's work sets this; the loop stops without another model request. */
  stopLoop: boolean = false
}

const TOOL_BUDGET_USED_MESSAGE: string = 'Tool budget is used up. Use the results already returned.'

/** A shared call budget for a group of tools. */
export class ToolGroup {
  readonly name: string
  readonly maxCalls: number | null

  constructor(name: string, maxCalls: number | null = null) {
    if (name.length === 0) { throw new Error('Tool group name must not be empty') }
    if (maxCalls !== null && (!Number.isInteger(maxCalls) || maxCalls < 1)) {
      throw new Error('Invalid call limit for tool group: ' + name)
    }
    this.name = name
    this.maxCalls = maxCalls
  }
}

export interface ToolOptions {
  group?: ToolGroup
  maxCalls?: number
  exhaustedMessage?: string
}

/** One tool registration: the tool with its loop budget and fallback message. */
export class ToolEntry {
  readonly tool: ModelTool
  readonly group: ToolGroup | null
  readonly maxCalls: number | null
  readonly exhaustedMessage: string

  constructor(tool: ModelTool, options: ToolOptions = {}) {
    if (options.maxCalls !== undefined && (!Number.isInteger(options.maxCalls) || options.maxCalls < 1)) {
      throw new Error('Invalid call limit for tool: ' + tool.name)
    }
    this.tool = tool
    this.group = options.group !== undefined ? options.group : null
    this.maxCalls = options.maxCalls !== undefined ? options.maxCalls : null
    this.exhaustedMessage = options.exhaustedMessage !== undefined ? options.exhaustedMessage : TOOL_BUDGET_USED_MESSAGE
  }
}

/** Immutable per-run registry of tools, their groups and their budgets. */
export class ToolBox {
  private readonly items: ToolEntry[] = []

  add(tool: ModelTool, options: ToolOptions = {}): ToolBox {
    if (this.find(tool.name) !== undefined) { throw new Error('Duplicate tool: ' + tool.name) }
    this.items.push(new ToolEntry(tool, options))
    return this
  }

  find(name: string): ToolEntry | undefined {
    for (let entry of this.items) {
      if (entry.tool.name === name) { return entry }
    }
    return undefined
  }

  entries(): ToolEntry[] { return this.items.slice() }
}

export class ToolLoopRequest {
  prompt: InferencePrompt
  options: InferenceOptions
  traceSource: string = ''
  maxRounds: number | null = null
  /** Opt-in closing rounds after maxRounds, each run only while the previous round called tools. */
  closingRounds: ClosingRound[] = []
  parallelTools: boolean = true
  /** A tool that must wait for results from other tools before it runs. */
  toolRequiringSeparateRound: string = ''
  toolChoice: ToolChoice = 'auto'
  unknownToolMessage: string = 'Unknown tool.'
  exhaustedNote: string = ''

  constructor(prompt: InferencePrompt, options: InferenceOptions) {
    this.prompt = prompt
    this.options = options
  }
}

/** One post-budget round: a note, an allowlist of tools (null means all budgeted tools), and an execution cap. */
export class ClosingRound {
  note: string = ''
  allowedTools: string[] | null = null
  toolChoice: ToolChoice = 'auto'
  /** Null means no per-round cap; 0 refuses every call, 1 executes at most one. */
  maxCalls: number | null = null

  constructor(note: string = '', allowedTools: string[] | null = null,
      toolChoice: ToolChoice = 'auto', maxCalls: number | null = null) {
    if (maxCalls !== null && (!Number.isInteger(maxCalls) || maxCalls < 0)) {
      throw new Error('Invalid tool call limit for closing round')
    }
    this.note = note
    this.allowedTools = allowedTools
    this.toolChoice = toolChoice
    this.maxCalls = maxCalls
  }
}

export class ToolLoopResult {
  /** Text of the model response that ended the loop; earlier tool-round text stays in its assistant message. */
  finalAnswer: string = ''
  finishReason: string = ''
  /** Token totals over the successful model calls of the loop. */
  usage: TokenUsage = new TokenUsage()
  /** Timings of the loop's first successful model call: when its first token and reasoning arrived. */
  firstTimings: CompletionTimings = new CompletionTimings()
  toolRounds: number = 0
  /** True when an accepted tool result ended the loop before another model request. */
  stopRequested: boolean = false
}
