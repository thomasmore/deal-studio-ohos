import {
  OperationCancellation, OperationController, PredicateCancellation, isCancelled, throwIfCancelled, cancellationError
} from '../../../OperationCancellation'
import { localModelConfig } from './LocalModelConfig'
import { localModelRuntime, LocalModelRuntime } from './LocalModel'
import {
  InferenceExecutionError, InferenceOptions, InferencePrompt, InferenceServer, InferenceSuffix, InferenceUnsupportedError
} from '../Inference'

/** Native on-device llama.cpp transport. Streamed by nature: pieces go to options.observer, the finished
 * answer is returned as an InferenceSuffix. */
export class LocalInferenceServer implements InferenceServer {
  private readonly runtime: LocalModelRuntime
  private readonly onAttempt: (() => void) | null

  constructor(runtime: LocalModelRuntime = localModelRuntime, onAttempt: (() => void) | null = null) {
    this.runtime = runtime
    this.onAttempt = onAttempt
  }

  async complete(prompt: InferencePrompt, options: InferenceOptions,
      cancellation?: OperationCancellation): Promise<InferenceSuffix> {
    throwIfCancelled(cancellation)
    prompt.validate()
    options.validateCommon()
    if (options.thinking) { throw new InferenceUnsupportedError('Trained local chat uses its fixed non-thinking template') }
    if (prompt.assistantPrefill !== null || options.grammar.length > 0) {
      throw new InferenceUnsupportedError('Local chat execution does not support prefill or grammar')
    }
    if (options.topLogprobs > 0) {
      throw new InferenceUnsupportedError('Local chat execution does not report token log probabilities')
    }
    let adapter = options.modelAdapter ?? ''
    if (adapter.length > 0 && !localModelConfig.release.adapters.some((a): boolean => a.name === adapter)) {
      throw new InferenceUnsupportedError('Model adapter is not installed: ' + adapter)
    }
    let payload: Record<string, Object> = {}
    payload['messages'] = prompt.messages
    payload['max_tokens'] = options.maxOutputTokens
    payload['temperature'] = options.temperature
    payload['tool_choice'] = options.toolChoice
    payload['adapter'] = adapter
    if (options.tools.length > 0) { payload['tools'] = options.tools }
    if (options.topP !== null) { payload['top_p'] = options.topP }
    if (options.seed !== null) { payload['seed'] = options.seed }

    let observer = options.observer
    let onShown = (piece: string): void => {
      if (observer !== null && !isCancelled(cancellation)) { observer.onText(piece) }
    }
    if (this.onAttempt !== null) { this.onAttempt() }
    try {
      let suffix = await this.run(payload, onShown, options, cancellation)
      throwIfCancelled(cancellation)
      suffix.invocation.location = 'local'
      return suffix
    } catch (e) {
      throwIfCancelled(cancellation)
      if (e instanceof InferenceExecutionError || e instanceof InferenceUnsupportedError) { throw e as Error }
      throw new InferenceExecutionError((e as Error).message)
    }
  }

  private async run(payload: Record<string, Object>, onShown: (piece: string) => void,
      options: InferenceOptions, cancellation?: OperationCancellation): Promise<InferenceSuffix> {
    let deadlineMs = options.deadlineMs
    let noDeadline = deadlineMs <= 0
    if (noDeadline && cancellation === undefined) {
      return this.runtime.chat(payload, onShown)
    }
    let controller = new OperationController()
    // Keep the caller's predicate checks as well as the cancel signal used to stop native work.
    let nativeCancellation: OperationCancellation = cancellation === undefined ? controller :
      new PredicateCancellation((): boolean => isCancelled(cancellation), controller)
    let unsubscribe: () => void = (): void => {}
    let timer = -1
    try {
      // Race only the caller's wait. The runtime keeps its queue tied to the native job until it settles.
      let answer = this.runtime.chat(payload, (piece: string): void => {
        if (!nativeCancellation.isCancelled()) { onShown(piece) }
      }, nativeCancellation)
      let interrupted = new Promise<InferenceSuffix>((_resolve, reject): void => {
        if (cancellation !== undefined) {
          unsubscribe = cancellation.onCancel((): void => {
            reject(cancellationError())
            controller.cancel()
          })
        }
        if (!noDeadline) {
          timer = setTimeout((): void => {
            reject(new InferenceExecutionError('The on-device model did not answer in ' +
              Math.round(deadlineMs / 1000).toString() + ' s'))
            controller.cancel()
          }, deadlineMs)
        }
      })
      return await Promise.race([answer, interrupted])
    } finally {
      if (timer !== -1) { clearTimeout(timer) }
      unsubscribe()
    }
  }
}
