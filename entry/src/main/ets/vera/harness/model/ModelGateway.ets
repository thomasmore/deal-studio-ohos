import { OperationCancellation, cancellationError, isCancelled, throwIfCancelled } from '../../OperationCancellation'
import { noteService, SERVICE_DEEPSEEK } from '../../ServiceHealth'
import type { SettingsStore } from '../../SettingsStore'
import { logTurn, traceTurn } from '../../VeraTiming'
import { ChatEndpoint, ThinkingDialect } from './cloud/ChatEndpoint'
import { ChatCompletionsTransport, ChatHttpError } from './cloud/ChatCompletionsTransport'
import { LocalInferenceServer } from './local/LocalInferenceServer'
import {
  InferenceOptions, InferencePrompt, InferenceServer, InferenceSuffix, InferenceUnsupportedError, ModelInvocation
} from './Inference'

/** Immutable routing configuration captured when an operation starts. */
export class ModelSettings {
  readonly cloud: ChatEndpoint
  readonly local: boolean
  readonly localModel: string
  readonly exa: boolean

  constructor(store: SettingsStore) {
    this.local = store.useLocalModel()
    this.localModel = this.local ? store.getModel() : ''
    this.exa = store.hasExaKey()
    let model = store.getCloudModel()
    let dialect: ThinkingDialect = store.cloudDialect()
    this.cloud = new ChatEndpoint(store.getBaseUrl(), store.getApiKey(), model, store.providerLabel(false),
      dialect, store.getReasoningEffort())
  }
}

export class InferenceResult {
  error: string | undefined = undefined
  status: number = 0
  suffix: InferenceSuffix = new InferenceSuffix()
  attempts: number = 0
}

export class ModelGateway {
  private readonly settings: ModelSettings
  private nextDispatch: number = 0
  private readonly pending: Set<ModelInvocation> = new Set<ModelInvocation>()

  /** Snapshots of dispatched calls that have no completion callback yet. Each gateway belongs to one run. */
  unfinishedInvocations(): ModelInvocation[] {
    let calls: ModelInvocation[] = []
    this.pending.forEach((invocation: ModelInvocation): void => {
      let call = invocation.clone()
      call.outcome = 'cancelled'
      if (call.timings.endAt === 0) { call.timings.endAt = Date.now() }
      calls.push(call)
    })
    return calls
  }

  private readonly onInvocation: ((source: string, invocation: ModelInvocation) => void) | undefined

  constructor(settings: ModelSettings, onInvocation?: (source: string, invocation: ModelInvocation) => void) {
    this.settings = settings
    this.onInvocation = onInvocation
  }

  /** Preferred target has a configured backend (local enabled, or a cloud key). */
  available(): boolean { return this.settings.local || this.cloudAvailable() }
  cloudAvailable(): boolean { return this.settings.cloud.key.length > 0 }
  cloudBaseUrl(): string { return this.settings.cloud.baseUrl }
  cloudModel(): string { return this.settings.cloud.model }
  usesLocal(): boolean { return this.settings.local }
  hasExaKey(): boolean { return this.settings.exa }

  async complete(prompt: InferencePrompt, options: InferenceOptions,
      cancellation?: OperationCancellation): Promise<InferenceResult> {
    return this.completeOn(this.settings.local, prompt, options, cancellation)
  }

  async completeCloud(prompt: InferencePrompt, options: InferenceOptions,
      cancellation?: OperationCancellation): Promise<InferenceResult> {
    return this.completeOn(false, prompt, options, cancellation)
  }

  private async completeOn(local: boolean, prompt: InferencePrompt, options: InferenceOptions,
      cancellation?: OperationCancellation): Promise<InferenceResult> {
    let startedAt = Date.now()
    let model = local ? this.settings.localModel : this.settings.cloud.model
    let attempts = 0
    // The transport fills usage as it reads the stream. Keep a reference until the
    // result reaches the caller so even a stop between usage and [DONE] is measurable.
    let active = new ModelInvocation()
    let observe = this.onInvocation !== undefined &&
      (options.traceSource === 'sketch' || options.traceSource === 'template' || options.traceSource === 'gen')
    let onAttempt = (call: ModelInvocation): void => {
      attempts++
      // A transport retry of the same invocation replaces the rejected attempt.
      this.pending.delete(active)
      active = call
      call.dispatch = ++this.nextDispatch
      call.model = model
      call.location = local ? 'local' : 'cloud'
      call.purpose = options.label
      call.repair = options.repair
      if (call.timings.sentAt === 0) { call.timings.sentAt = Date.now() }
      if (observe) { this.pending.add(call) }
    }
    let result: InferenceResult
    try {
      throwIfCancelled(cancellation)
      let server: InferenceServer = local ? new LocalInferenceServer(undefined, (): void => onAttempt(new ModelInvocation())) :
        new ChatCompletionsTransport(this.settings.cloud, onAttempt)
      let suffix = await server.complete(prompt, options, cancellation)
      throwIfCancelled(cancellation)
      result = this.completedResult(suffix, local, model, options, attempts, startedAt)
    } catch (e) {
      if (isCancelled(cancellation) || (e as Error).name === 'OperationCancelledError') {
        if (this.pending.delete(active)) {
          let stopped = active.clone()
          stopped.timings.endAt = Date.now()
          this.pending.add(stopped)
        }
        throw cancellationError()
      }
      if (e instanceof InferenceUnsupportedError) { this.pending.delete(active); throw e }
      let message = (e as Error).message
      if (typeof message !== 'string' || message.length === 0) { message = 'Request failed' }
      let status = e instanceof ChatHttpError ? (e as ChatHttpError).status : 0
      noteService(SERVICE_DEEPSEEK, false, message)
      result = this.failedResult(message, status, local, model, options, attempts, startedAt)
      result.suffix.invocation.usage.merge(active.usage)
    }
    this.pending.delete(active)
    result.suffix.invocation.repair = options.repair
    result.suffix.invocation.dispatch = active.dispatch
    let onInvocation = this.onInvocation
    if (onInvocation !== undefined) {
      try {
        onInvocation(options.traceSource, result.suffix.invocation.clone())
      } catch (e) {
        console.warn('Model invocation observer failed: ' + (e as Error).message)
      }
    }
    return result
  }

  private completedResult(suffix: InferenceSuffix, local: boolean, model: string, options: InferenceOptions,
      attempts: number, startedAt: number): InferenceResult {
    let result = new InferenceResult()
    result.suffix = suffix
    result.attempts = Math.max(1, attempts)
    let invocation = suffix.invocation
    invocation.purpose = options.label
    invocation.location = local ? 'local' : 'cloud'
    invocation.model = model
    invocation.outcome = 'ok'
    invocation.error = ''
    if (invocation.timings.endAt === 0) {
      invocation.timings.endAt = invocation.timings.sentAt + (Date.now() - startedAt)
    }
    noteService(SERVICE_DEEPSEEK, true)
    if (options.traceSource.length > 0) {
      logTurn(options.traceSource, suffix)
      traceTurn(options.traceSource, suffix, options.tools.length > 0 && options.toolChoice === 'auto')
    }
    return result
  }

  private failedResult(message: string, status: number, local: boolean, model: string, options: InferenceOptions,
      attempts: number, startedAt: number): InferenceResult {
    let result = new InferenceResult()
    result.error = message
    result.status = status
    result.attempts = attempts
    let invocation = result.suffix.invocation
    invocation.purpose = options.label
    invocation.location = local ? 'local' : 'cloud'
    invocation.model = model
    invocation.outcome = attempts > 0 ? 'failed' : 'rejected'
    invocation.httpStatus = status
    invocation.error = message
    if (invocation.outcome === 'failed') {
      invocation.timings.sentAt = startedAt
      invocation.timings.endAt = Date.now()
    }
    return result
  }
}
