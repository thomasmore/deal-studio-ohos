import { http } from '@kit.NetworkKit'
import { util } from '@kit.ArkTS'
import {
  OperationCancellation, OperationController, PredicateCancellation, isCancelled, throwIfCancelled, cancellationError
} from '../../../OperationCancellation'
import { ChatEndpoint } from './ChatEndpoint'
import {
  InferenceExecutionError, InferenceOptions, InferencePrompt, InferenceServer, InferenceSuffix,
  InferenceToolCall, InferenceUnsupportedError, ModelInvocation, TokenLogprob, TokenUsage
} from '../Inference'

/** HTTP status failure with a normalized error message. */
export class ChatHttpError extends InferenceExecutionError {
  readonly status: number
  constructor(status: number, body: string) {
    super(httpErrorMessage(status, body))
    this.status = status
  }
}

function httpErrorMessage(code: number, body: string): string {
  let detail = ''
  try {
    let obj = JSON.parse(body) as Record<string, Object>
    let err = obj['error']
    if (typeof err === 'string') {
      detail = err as string
    } else if (err !== null && typeof err === 'object') {
      let rec = err as Record<string, Object>
      detail = textOf(rec['message'])
    }
    if (detail.length === 0) {
      let msg = obj['message']
      if (typeof msg === 'string') { detail = msg as string }
    }
    if (detail.length === 0) { detail = obj['title'] as string ?? '' }
  } catch (_e) {
    detail = body.substring(0, 200)
  }
  let prefix = code === 401 ?
    'API key rejected (401). Re-send it with: aa start -a EntryAbility -b com.vera.probe.dyn --ps deepseekKey <key> (or --ps cloudKey <key>)' :
    code === 402 ? 'Provider account out of balance (402)' :
    code === 429 ? 'Rate limited (429), retry in a moment' :
    code === 400 ? 'Request rejected (400)' :
    code >= 500 ? 'Provider server error (' + code + ')' : 'HTTP ' + code
  return detail.length > 0 ? prefix + ' -- ' + detail : prefix
}

function objectOf(value: Object): Record<string, Object> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, Object> : undefined
}

function tokenCount(value: Object): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value as number : -1
}

function textOf(value: Object | undefined): string {
  return typeof value === 'string' ? value as string : ''
}

/** Read the usage object from a streamed chunk. */
function readUsage(value: Object, usage: TokenUsage): void {
  let raw = objectOf(value)
  if (raw === undefined) { return }
  let input = tokenCount(raw['prompt_tokens'])
  if (input >= 0) { usage.inputTokens = input }
  let output = tokenCount(raw['completion_tokens'])
  if (output >= 0) { usage.outputTokens = output }
  let cached = tokenCount(raw['prompt_cache_hit_tokens'])
  if (cached < 0) {
    let details = objectOf(raw['prompt_tokens_details'])
    if (details !== undefined) { cached = tokenCount(details['cached_tokens']) }
  }
  if (cached >= 0) { usage.cachedTokens = cached }
  let detailsOut = objectOf(raw['completion_tokens_details'])
  if (detailsOut !== undefined) {
    let reasoning = tokenCount(detailsOut['reasoning_tokens'])
    if (reasoning >= 0) { usage.reasoningTokens = reasoning }
  }
}

/** Append one provider token-logprob alternative list; supports OpenAI lists and the older token map. */
function appendTokenProbs(value: Object, out: TokenLogprob[]): void {
  if (Array.isArray(value)) {
    for (let entry of value as Object[]) { appendTokenProbs(entry, out) }
    return
  }
  let row = objectOf(value)
  if (row === undefined) { return }
  let token = row['token']
  if (typeof token === 'string') {
    let logprob = row['logprob']
    if (typeof logprob === 'number' && Number.isFinite(logprob)) {
      out.push(new TokenLogprob(token as string, logprob as number))
    }
    return
  }
  for (let key of Object.keys(row)) {
    let logprob = row[key]
    if (typeof logprob === 'number' && Number.isFinite(logprob)) {
      out.push(new TokenLogprob(key, logprob as number))
    }
  }
}

/** Read the first generated token's top-logprobs across provider shapes. */
function readTopLogprobs(value: Object): TokenLogprob[] {
  let logprobs = objectOf(value)
  if (logprobs === undefined) { return [] }
  let out: TokenLogprob[] = []
  let content = logprobs['content']
  if (Array.isArray(content) && content.length > 0) {
    let first = objectOf((content as Object[])[0] as Object)
    if (first !== undefined) { appendTokenProbs(first['top_logprobs'], out) }
  }
  if (out.length === 0) { appendTokenProbs(logprobs['top_logprobs'], out) }
  return out
}

/** One request state; local to one complete() call so overlapping requests never share buffers. */
class StreamState {
  suffix: InferenceSuffix = new InferenceSuffix()
  pending: Map<number, InferenceToolCall> = new Map<number, InferenceToolCall>()
  buffer: string = ''
  rawBody: string = ''
  sawByte: boolean = false
  gotLogprobs: boolean = false
}

/** HTTP POST /chat/completions, always read as Server-Sent Events. */
export class ChatCompletionsTransport implements InferenceServer {
  private readonly endpoint: ChatEndpoint
  private readonly onAttempt: ((call: ModelInvocation) => void) | null

  constructor(endpoint: ChatEndpoint, onAttempt: ((call: ModelInvocation) => void) | null = null) {
    this.endpoint = endpoint
    this.onAttempt = onAttempt
  }

  async complete(prompt: InferencePrompt, options: InferenceOptions,
      cancellation?: OperationCancellation): Promise<InferenceSuffix> {
    throwIfCancelled(cancellation)
    prompt.validate()
    options.validateCommon()
    if (options.modelAdapter !== null) {
      throw new InferenceUnsupportedError('Configured chat endpoint does not support model adapter selection')
    }
    if (options.grammar.length > 0 || options.topP !== null || options.seed !== null) {
      throw new InferenceUnsupportedError('Configured chat endpoint does not support constrained decoding/sampler controls')
    }
    if (this.endpoint.key.length === 0) {
      throw new InferenceExecutionError('No cloud API key. Send one with: aa start -a EntryAbility ' +
        '-b com.vera.probe.dyn --ps deepseekKey <key> (or --ps cloudKey <key>)')
    }

    let deadlineMs = options.deadlineMs
    if (!(deadlineMs > 0) && cancellation === undefined) {
      return this.run(prompt, options)
    }

    let controller = new OperationController()
    let operation = new PredicateCancellation((): boolean => isCancelled(cancellation), controller)
    let unregister: () => void = (): void => {}
    let timer: number | undefined = undefined
    try {
      let interrupted = new Promise<InferenceSuffix>((_resolve, reject): void => {
        if (cancellation !== undefined) {
          unregister = cancellation.onCancel((): void => {
            reject(cancellationError())
            controller.cancel()
          })
        }
        if (deadlineMs > 0) {
          timer = setTimeout((): void => {
            reject(new InferenceExecutionError(this.endpoint.provider + ' request failed: deadline exceeded'))
            controller.cancel()
          }, deadlineMs)
        }
      })
      // Reject the caller and stop whichever part of the workflow is running: HTTP or retry backoff.
      return await Promise.race([this.run(prompt, options, operation), interrupted])
    } finally {
      if (timer !== undefined) { clearTimeout(timer) }
      unregister()
    }
  }

  private async run(prompt: InferencePrompt, options: InferenceOptions,
      cancellation?: OperationCancellation): Promise<InferenceSuffix> {
    let state = new StreamState()
    state.suffix.text = ''
    state.suffix.invocation.location = 'cloud'
    let body = JSON.stringify(this.buildBody(prompt, options))
    state.suffix.invocation.timings.bodyChars = body.length
    let retries = 0
    while (true) {
      throwIfCancelled(cancellation)
      try {
        await this.send(body, state, options, cancellation)
        break
      } catch (e) {
        throwIfCancelled(cancellation)
        if (e instanceof ChatHttpError && (e as ChatHttpError).status === 429 && retries < options.retryLimit) {
          retries++
          await this.wait(500 * Math.pow(2, retries - 1), cancellation)
          this.resetAttempt(state)
          continue
        }
        throw e as Error
      }
    }
    if (state.buffer.length > 0) { this.handleLine(state.buffer.trim(), state, options, cancellation) }
    throwIfCancelled(cancellation)
    state.suffix.invocation.timings.endAt = Date.now()
    for (let call of state.pending.values()) { state.suffix.toolCalls.push(call) }
    return state.suffix
  }

  private resetAttempt(state: StreamState): void {
    let next = new InferenceSuffix()
    next.text = ''
    next.invocation.timings.bodyChars = state.suffix.invocation.timings.bodyChars
    state.suffix = next
    state.pending.clear()
    state.buffer = ''
    state.rawBody = ''
    state.sawByte = false
    state.gotLogprobs = false
  }

  private buildBody(prompt: InferencePrompt, options: InferenceOptions): Record<string, Object> {
    let payload: Record<string, Object> = {}
    payload['model'] = this.endpoint.model
    let messages: Record<string, Object>[] = prompt.messages.slice()
    if (prompt.assistantPrefill !== null) {
      let prefill: Record<string, Object> = {}
      prefill['role'] = 'assistant'
      prefill['content'] = prompt.assistantPrefill
      messages.push(prefill)
    }
    payload['messages'] = messages
    payload['stream'] = true
    let streamOptions: Record<string, Object> = {}
    streamOptions['include_usage'] = true
    payload['stream_options'] = streamOptions
    if (options.topLogprobs > 0) {
      payload['logprobs'] = true
      payload['top_logprobs'] = options.topLogprobs
    }
    if (this.endpoint.dialect === 'deepseek') {
      let thinking: Record<string, Object> = {}
      thinking['type'] = options.thinking ? 'enabled' : 'disabled'
      payload['thinking'] = thinking
      if (options.thinking) { payload['reasoning_effort'] = this.endpoint.reasoningEffort }
    } else if (this.endpoint.dialect === 'dashscope' || this.endpoint.dialect === 'alibaba' ||
        this.endpoint.dialect === 'glm') {
      payload['enable_thinking'] = options.thinking
      if (options.thinking) { payload['reasoning_effort'] = this.endpoint.reasoningEffort }
    } else if (this.endpoint.dialect === 'openai') {
      if (options.thinking) { payload['reasoning_effort'] = this.endpoint.reasoningEffort }
    }
    payload['temperature'] = options.temperature
    payload['max_tokens'] = options.maxOutputTokens
    if (options.tools.length > 0) {
      payload['tools'] = options.tools
      if (options.toolChoice === 'none') { payload['tool_choice'] = 'none' }
    }
    return payload
  }

  private async send(body: string, state: StreamState, options: InferenceOptions,
      cancellation?: OperationCancellation): Promise<void> {
    let client = http.createHttp()
    let closed = false
    let close = (): void => {
      if (closed) { return }
      closed = true
      try { client.off('dataReceive') } catch (_e) {}
      try { client.destroy() } catch (_e) {}
    }
    let unregister: () => void = (): void => {}
    try {
      let decoder = util.TextDecoder.create('utf-8')
      client.on('dataReceive', (chunk: ArrayBuffer): void => {
        if (closed || isCancelled(cancellation)) { return }
        let piece = ''
        try {
          piece = decoder.decodeToString(new Uint8Array(chunk), { stream: true })
        } catch (_e) {
          return
        }
        state.rawBody += piece
        this.feed(piece, state, options, cancellation)
        if (isCancelled(cancellation)) { close() }
      })
      let header: Record<string, string> = {}
      header['Content-Type'] = 'application/json'
      header['Accept'] = 'text/event-stream'
      header['Authorization'] = 'Bearer ' + this.endpoint.key
      let controls: http.HttpRequestOptions = {
        method: http.RequestMethod.POST,
        header: header,
        extraData: body,
        connectTimeout: options.connectTimeoutMs,
        readTimeout: options.readTimeoutMs
      }
      if (cancellation !== undefined) { unregister = cancellation.onCancel(close) }
      throwIfCancelled(cancellation)
      state.suffix.invocation.timings.sentAt = Date.now()
      if (this.onAttempt !== null) { this.onAttempt(state.suffix.invocation) }
      let code = await client.requestInStream(this.endpoint.chatUrl(), controls)
      if (code !== 200) {
        throw new ChatHttpError(code, state.rawBody)
      }
    } catch (e) {
      if (e instanceof ChatHttpError || e instanceof InferenceExecutionError || e instanceof InferenceUnsupportedError) {
        throw e as Error
      }
      throw new InferenceExecutionError(this.endpoint.provider + ' request failed: ' + (e as Error).message)
    } finally {
      close()
      unregister()
    }
  }

  private feed(piece: string, state: StreamState, options: InferenceOptions,
      cancellation?: OperationCancellation): void {
    state.buffer += piece
    let nl = state.buffer.indexOf('\n')
    while (nl >= 0) {
      if (isCancelled(cancellation)) { return }
      let line = state.buffer.substring(0, nl).trim()
      state.buffer = state.buffer.substring(nl + 1)
      this.handleLine(line, state, options, cancellation)
      nl = state.buffer.indexOf('\n')
    }
  }

  private saw(state: StreamState, kind: string, options: InferenceOptions): void {
    let timing = state.suffix.invocation.timings
    let first = !state.sawByte
    let now = Date.now()
    state.sawByte = true
    if (timing.firstByteAt === 0) { timing.firstByteAt = now }
    if (kind === 'reasoning') {
      if (timing.firstReasoningAt === 0) { timing.firstReasoningAt = now }
      timing.lastReasoningAt = now
    }
    if (kind === 'content' && timing.firstContentAt === 0) { timing.firstContentAt = now }
    if (first && options.observer !== null) { options.observer.onActivity() }
  }

  private handleLine(line: string, state: StreamState, options: InferenceOptions,
      cancellation?: OperationCancellation): void {
    if (isCancelled(cancellation) || !line.startsWith('data:')) { return }
    let payload = line.substring(5).trim()
    if (payload.length === 0 || payload === '[DONE]') { return }
    let obj: Record<string, Object>
    try {
      obj = JSON.parse(payload) as Record<string, Object>
    } catch (_e) {
      return
    }
    if (obj === null || typeof obj !== 'object') { return }
    let usage = obj['usage']
    if (usage !== null && usage !== undefined) { readUsage(usage, state.suffix.invocation.usage) }
    let choices = obj['choices']
    if (!Array.isArray(choices) || choices.length === 0) { return }
    let choice = objectOf((choices as Object[])[0] as Object)
    if (choice === undefined) { return }
    let delta = objectOf(choice['delta'])
    if (delta !== undefined) {
      let reasoning = textOf(delta['reasoning_content'])
      if (reasoning.length > 0) {
        this.saw(state, 'reasoning', options)
        state.suffix.reasoning += reasoning
        if (isCancelled(cancellation)) { return }
        if (options.observer !== null) { options.observer.onReasoning(reasoning) }
        if (isCancelled(cancellation)) { return }
      }
      let token = textOf(delta['content'])
      if (token.length > 0) {
        this.saw(state, 'content', options)
        state.suffix.text = (state.suffix.text ?? '') + token
        if (isCancelled(cancellation)) { return }
        if (options.observer !== null) { options.observer.onText(token) }
        if (isCancelled(cancellation)) { return }
      }
      let toolCalls = delta['tool_calls']
      if (Array.isArray(toolCalls) && toolCalls.length > 0) {
        if (isCancelled(cancellation)) { return }
        this.saw(state, 'tool', options)
        for (let raw of toolCalls as Object[]) {
          let tc = objectOf(raw)
          if (tc === undefined) { continue }
          let index = typeof tc['index'] === 'number' ? tc['index'] as number : state.pending.size
          let acc = state.pending.get(index)
          if (acc === undefined) {
            acc = new InferenceToolCall()
            state.pending.set(index, acc)
          }
          let id = textOf(tc['id'])
          if (id.length > 0) { acc.id = id }
          let fn = objectOf(tc['function'])
          if (fn !== undefined) {
            let name = textOf(fn['name'])
            if (name.length > 0) { acc.name = name }
            let args = fn['arguments']
            if (typeof args === 'string') { acc.arguments += args as string }
          }
        }
      }
      this.readLogprobs(delta['logprobs'], state)
    }
    let reason = textOf(choice['finish_reason'])
    if (reason.length > 0) { state.suffix.finishReason = reason }
    this.readLogprobs(choice['logprobs'], state)
  }

  private readLogprobs(value: Object | undefined, state: StreamState): void {
    if (value === null || value === undefined || state.gotLogprobs) { return }
    let probs = readTopLogprobs(value)
    if (probs.length > 0) {
      state.gotLogprobs = true
      state.suffix.logprobs = probs
    }
  }

  private async wait(ms: number, cancellation?: OperationCancellation): Promise<void> {
    let timer: number | undefined = undefined
    let unregister: () => void = (): void => {}
    try {
      await new Promise<void>((resolve, reject): void => {
        timer = setTimeout((): void => { resolve() }, ms)
        if (cancellation !== undefined) {
          unregister = cancellation.onCancel((): void => { reject(cancellationError()) })
        }
      })
    } finally {
      if (timer !== undefined) { clearTimeout(timer) }
      unregister()
    }
  }
}
