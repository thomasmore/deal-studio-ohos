import { OperationCancellation, throwIfCancelled } from '../OperationCancellation'
import { InferenceExecutionError, InferenceObserver, InferenceOptions, InferencePrompt, InferenceSuffix, InferenceToolCall, message } from './model/Inference'
import type { ModelGateway } from './model/ModelGateway'
import {
  ClosingRound, GenerateProgress, ToolBox, ToolContext, ToolEntry, ToolLoopObserver, ToolLoopRequest, ToolLoopResult,
  NO_TOOL_LOOP_OBSERVER
} from './ToolContract'

function toolResultMessage(id: string, content: string): Record<string, Object> {
  let m: Record<string, Object> = {}
  m['role'] = 'tool'
  m['tool_call_id'] = id
  m['content'] = content
  return m
}

function assistantToolCallMessage(calls: InferenceToolCall[], reasoning: string, content: string): Record<string, Object> {
  let rawCalls: Record<string, Object>[] = []
  for (let tc of calls) {
    let fn: Record<string, Object> = {}
    fn['name'] = tc.name
    fn['arguments'] = tc.arguments
    let call: Record<string, Object> = {}
    call['id'] = tc.id
    call['type'] = 'function'
    call['function'] = fn
    rawCalls.push(call)
  }
  let m: Record<string, Object> = {}
  m['role'] = 'assistant'
  m['content'] = content
  if (reasoning.length > 0) { m['reasoning_content'] = reasoning }
  m['tool_calls'] = rawCalls
  return m
}

class ToolCallBatch {
  results: string[] = []
  stopped: boolean = false
}

/** Shared streamed request + tool loop. The transport picks the target; this class picks nothing. */
export class ToolLoop {
  private readonly gateway: ModelGateway
  private readonly toolBox: ToolBox
  private readonly observer: ToolLoopObserver

  constructor(gateway: ModelGateway, toolBox: ToolBox, observer: ToolLoopObserver = NO_TOOL_LOOP_OBSERVER) {
    this.gateway = gateway
    this.toolBox = toolBox
    this.observer = observer
  }

  async run(request: ToolLoopRequest, cancellation?: OperationCancellation): Promise<ToolLoopResult> {
    throwIfCancelled(cancellation)
    let out = new ToolLoopResult()
    let messages: Record<string, Object>[] = request.prompt.messages.slice()
    let toolCounts = new Map<string, number>()
    let groupCounts = new Map<string, number>()
    let round = 0
    let stillAsking = false
    while (request.maxRounds === null || round < request.maxRounds) {
      throwIfCancelled(cancellation)
      round++
      let options = request.options.clone()
      options.tools = this.declarations(toolCounts, groupCounts, null)
      options.toolChoice = request.toolChoice
      let suffix = await this.completeRound(messages, options, round, request, cancellation)
      this.mergeSuffix(out, suffix)
      if (suffix.finishReason !== 'tool_calls' || suffix.toolCalls.length === 0) {
        stillAsking = false
        break
      }
      stillAsking = true
      let stopped = await this.dispatchRound(suffix, round, messages, toolCounts, groupCounts, request,
        null, null, out, cancellation)
      if (stopped) { stillAsking = false; break }
    }
    if (stillAsking && request.maxRounds !== null) {
      if (request.closingRounds.length > 0) {
        for (let closing of request.closingRounds) {
          if (!stillAsking) { break }
          throwIfCancelled(cancellation)
          round++
          if (closing.note.length > 0) { messages.push(message('system', closing.note)) }
          let options = request.options.clone()
          options.tools = this.declarations(toolCounts, groupCounts, closing.allowedTools)
          options.toolChoice = request.toolChoice === 'none' ? 'none' : closing.toolChoice
          let suffix = await this.completeRound(messages, options, round, request, cancellation)
          this.mergeSuffix(out, suffix)
          if (suffix.finishReason !== 'tool_calls' || suffix.toolCalls.length === 0) {
            stillAsking = false
            break
          }
          let stopped = await this.dispatchRound(suffix, round, messages, toolCounts, groupCounts, request,
            closing.allowedTools, closing.maxCalls, out, cancellation)
          if (stopped) { stillAsking = false; break }
          stillAsking = true
        }
      } else {
        throwIfCancelled(cancellation)
        round++
        let options = request.options.clone()
        if (request.exhaustedNote.length > 0) { messages.push(message('user', request.exhaustedNote)) }
        options.tools = this.declarations(toolCounts, groupCounts, null)
        options.toolChoice = 'none'
        let suffix = await this.completeRound(messages, options, round, request, cancellation)
        this.mergeSuffix(out, suffix)
      }
    }
    return out
  }

  /** One model round that requested tools: dispatch them, append results, and report whether a tool ended the turn. */
  private async dispatchRound(suffix: InferenceSuffix, round: number, messages: Record<string, Object>[],
      toolCounts: Map<string, number>, groupCounts: Map<string, number>, request: ToolLoopRequest,
      allowedTools: string[] | null, maxCalls: number | null, out: ToolLoopResult,
      cancellation?: OperationCancellation): Promise<boolean> {
    out.toolRounds++
    messages.push(assistantToolCallMessage(suffix.toolCalls, suffix.reasoning, suffix.text ?? ''))
    let calls = suffix.toolCalls
    let toolStarted = Date.now()
    let names: string[] = []
    for (let call of calls) { names.push(call.name) }
    let batch = await this.runCalls(calls, round, toolCounts, groupCounts, request, allowedTools, maxCalls, cancellation)
    throwIfCancelled(cancellation)
    for (let i = 0; i < calls.length; i++) { messages.push(toolResultMessage(calls[i].id, batch.results[i])) }
    this.status('')
    console.info('VERA-T step tools ms=' + (Date.now() - toolStarted).toString() + ' src=' +
      (request.traceSource.length > 0 ? request.traceSource : 'model') + ' round=' + round.toString() + ' calls=' + names.join(','))
    if (batch.stopped) { out.stopRequested = true }
    return batch.stopped
  }

  /** One streamed request; every round (including the forced final one) uses this path. */
  private async completeRound(messages: Record<string, Object>[], options: InferenceOptions, round: number,
      request: ToolLoopRequest, cancellation?: OperationCancellation): Promise<InferenceSuffix> {
    let progress = new GenerateProgress()
    progress.phase = 'request'
    progress.round = round
    this.report(progress)
    let inferenceObserver = options.observer
    let thinkingReported = false
    let wrapped: InferenceObserver = new InferenceObserver()
    wrapped.onText = (piece: string): void => {
      if (inferenceObserver !== null) { inferenceObserver.onText(piece) }
    }
    wrapped.onReasoning = (piece: string): void => {
      if (!thinkingReported) {
        thinkingReported = true
        let p = new GenerateProgress()
        p.phase = 'thinking'
        p.round = round
        this.report(p)
      }
      if (inferenceObserver !== null) { inferenceObserver.onReasoning(piece) }
    }
    wrapped.onActivity = (): void => {
      if (inferenceObserver !== null) { inferenceObserver.onActivity() }
    }
    options.observer = wrapped
    options.traceSource = request.traceSource
    let prompt = new InferencePrompt(messages)
    let result = await this.gateway.complete(prompt, options, cancellation)
    let invocation = result.suffix.invocation.clone()
    this.observe((): void => { this.observer.onInvocation(invocation) })
    let error = result.error
    if (error !== undefined) { throw new InferenceExecutionError(error) }
    return result.suffix
  }

  private mergeSuffix(out: ToolLoopResult, suffix: InferenceSuffix): void {
    if (out.firstTimings.sentAt === 0 && out.firstTimings.endAt === 0 && out.firstTimings.bodyChars === 0) {
      out.firstTimings.copyFrom(suffix.invocation.timings)
    }
    out.usage.merge(suffix.invocation.usage)
    out.finishReason = suffix.finishReason
    out.finalAnswer = suffix.text ?? ''
  }

  /** Build the declarations for the tools that still have budget, preserving tool order. */
  private declarations(toolCounts: Map<string, number>, groupCounts: Map<string, number>,
      allowedTools: string[] | null): Record<string, Object>[] {
    let out: Record<string, Object>[] = []
    for (let entry of this.toolBox.entries()) {
      if (allowedTools !== null && allowedTools.indexOf(entry.tool.name) < 0) { continue }
      if (!this.hasBudget(entry, toolCounts, groupCounts)) { continue }
      out.push(entry.tool.declaration())
    }
    return out
  }

  private hasBudget(entry: ToolEntry, toolCounts: Map<string, number>, groupCounts: Map<string, number>): boolean {
    if (entry.maxCalls !== null && (toolCounts.get(entry.tool.name) ?? 0) >= entry.maxCalls) { return false }
    if (entry.group !== null && entry.group.maxCalls !== null &&
        (groupCounts.get(entry.group.name) ?? 0) >= entry.group.maxCalls) { return false }
    return true
  }

  private async runCalls(calls: InferenceToolCall[], round: number, toolCounts: Map<string, number>,
      groupCounts: Map<string, number>, request: ToolLoopRequest, allowedTools: string[] | null,
      maxCalls: number | null, cancellation?: OperationCancellation): Promise<ToolCallBatch> {
    let batch = new ToolCallBatch()
    let refused: string[] = []
    let dispatched = 0
    for (let call of calls) {
      let entry = this.toolBox.find(call.name)
      if (allowedTools !== null && allowedTools.indexOf(call.name) < 0) {
        refused.push('Tool not available in this round.')
        continue
      }
      if (entry !== undefined && !this.hasBudget(entry, toolCounts, groupCounts)) {
        refused.push(entry.exhaustedMessage)
        continue
      }
      if (maxCalls !== null && dispatched >= maxCalls) {
        refused.push('No more tool calls are allowed in this round.')
        continue
      }
      refused.push('')
      dispatched++
      if (entry !== undefined) {
        toolCounts.set(entry.tool.name, (toolCounts.get(entry.tool.name) ?? 0) + 1)
        if (entry.group !== null) { groupCounts.set(entry.group.name, (groupCounts.get(entry.group.name) ?? 0) + 1) }
      }
    }
    let separate = request.toolRequiringSeparateRound
    if (separate.length > 0) {
      let hasOtherTool = false
      for (let i = 0; i < calls.length; i++) {
        let name = calls[i].name
        if (refused[i].length === 0 && name !== separate && this.toolBox.find(name) !== undefined) {
          hasOtherTool = true
          break
        }
      }
      if (hasOtherTool) {
        for (let i = 0; i < calls.length; i++) {
          if (refused[i].length === 0 && calls[i].name === separate) {
            refused[i] = 'Wait for the other tool results, then call this tool again in a separate round.'
          }
        }
      }
    }
    let contexts: ToolContext[] = []
    for (let i = 0; i < calls.length; i++) {
      let context = new ToolContext()
      context.round = round
      context.cancellation = cancellation
      context.local = this.gateway.usesLocal()
      context.status = (text: string): void => { this.status(text) }
      context.waiting = (text: string): void => {
        let p = new GenerateProgress()
        p.phase = text.length > 0 ? 'search' : 'tool'
        p.round = round
        p.tool = calls[i].name
        p.need = context.needForProgress
        p.waiting = text
        this.report(p)
      }
      contexts.push(context)
    }
    let results: string[] = new Array<string>(calls.length)
    let canParallel = request.parallelTools && maxCalls === null
    if (canParallel) {
      for (let call of calls) {
        let entry = this.toolBox.find(call.name)
        if (entry !== undefined && !entry.tool.parallelSafe) { canParallel = false; break }
      }
    }
    if (canParallel) {
      let pending: Promise<void>[] = []
      for (let i = 0; i < calls.length; i++) {
        let index = i
        pending.push(Promise.resolve().then(async (): Promise<void> => {
          results[index] = await this.executeCall(calls[index], refused[index], contexts[index], request, cancellation)
        }))
      }
      await Promise.all(pending)
      batch.results = results
      for (let i = 0; i < contexts.length; i++) { if (contexts[i].stopLoop) { batch.stopped = true } }
      return batch
    }
    for (let i = 0; i < calls.length; i++) {
      throwIfCancelled(cancellation)
      if (batch.stopped) {
        results[i] = 'Not run: the turn ended.'
        continue
      }
      results[i] = await this.executeCall(calls[i], refused[i], contexts[i], request, cancellation)
      if (contexts[i].stopLoop) { batch.stopped = true }
    }
    batch.results = results
    return batch
  }

  private async executeCall(call: InferenceToolCall, refused: string, context: ToolContext,
      request: ToolLoopRequest, cancellation?: OperationCancellation): Promise<string> {
    if (refused.length > 0) { return refused }
    throwIfCancelled(cancellation)
    let entry = this.toolBox.find(call.name)
    let tool = entry !== undefined ? entry.tool : undefined
    let need = tool !== undefined ? tool.need(call) : ''
    context.needForProgress = need
    let progress = new GenerateProgress()
    progress.phase = 'tool'
    progress.round = context.round
    progress.tool = call.name
    progress.need = need
    this.report(progress)
    let startedAt = Date.now()
    let result = ''
    if (tool === undefined) {
      result = request.unknownToolMessage
    } else {
      result = await tool.run(call, context)
    }
    throwIfCancelled(cancellation)
    let ms = Date.now() - startedAt
    this.observe((): void => { this.observer.onToolResult(context.round, call, need, result, ms) })
    return result
  }

  private report(progress: GenerateProgress): void {
    this.observe((): void => { this.observer.onProgress(progress) })
  }

  private status(text: string): void {
    this.observe((): void => { this.observer.onStatus(text) })
  }

  private observe(action: () => void): void {
    try {
      action()
    } catch (e) {
      console.warn('VERA-T observer failed: ' + (e as Error).message)
    }
  }
}
