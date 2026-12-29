import { BlockCalls } from './SectionFill'
import { CodeRequest, CodeRequestHandler, CodeResponse } from './codewriter/routing/CodeRequestRouter'
import { discoveryToolResult, SEARCH_MIN_SCORE } from './harness/Discovery'
import { InferenceOptions, InferencePrompt, ModelInvocation } from './harness/model/Inference'
import { ModelGateway } from './harness/model/ModelGateway'
import { extractVeraSource } from './codewriter/pipelines/SourceText'
import { createCodeWriter } from './codewriter/routing/CodeWriter'
import { webSearch } from './VeraWebSearch'
import { OperationCancellation, PredicateCancellation, throwIfCancelled } from './OperationCancellation'
import { findSource, SourceFound } from './VeraSourceFind'
import { appSourceCalls } from './SourceAppCalls'
import { traceLookup } from './VeraTiming'

export function appBlockCalls(canSearch: boolean, status: (text: string) => void,
    cancelled: () => boolean, cancellation: OperationCancellation | undefined,
    handleCodeRequest: CodeRequestHandler | undefined, gateway: ModelGateway): BlockCalls {
  let calls = new BlockCalls()
  /** This step's own status line, put back after a search has waited for its model. */
  let shown = ''
  calls.cancelled = (): boolean => cancelled() || (cancellation !== undefined && cancellation.isCancelled())
  let polling: OperationCancellation = new PredicateCancellation(calls.cancelled, cancellation)
  let operation = cancellation !== undefined ? cancellation : polling
  calls.cancellation = operation
  let check = (): void => { throwIfCancelled(polling) }
  if (canSearch) {
    calls.search = async (query: string, chars: number): Promise<string> => {
      check()
      try {
        return await webSearch(query, chars, operation)
      } finally {
        check()
      }
    }
    // The live source finder starts from a search too: without one there is nothing to propose an address from.
    calls.source = async (need: string): Promise<SourceFound> => {
      check()
      try {
        return await findSource(need, appSourceCalls(gateway, operation, calls.invocations))
      } finally {
        check()
      }
    }
  }
  calls.content = async (system: string, user: string, budget: number): Promise<string | null> => {
    check()
    try {
      let options = new InferenceOptions(budget, false)
      options.label = 'Text for the blocks'
      options.traceSource = 'template'
      let result = await gateway.complete(InferencePrompt.withSystemUser(system, user), options, operation)
      calls.invocations.push(result.suffix.invocation.clone())
      if (result.error !== undefined || result.suffix.text === null) { return null }
      return extractVeraSource(result.suffix.text)
    } finally {
      check()
    }
  }
  let ask = handleCodeRequest !== undefined ? handleCodeRequest : createCodeWriter(gateway, operation)
  calls.handleCodeRequest = async <R extends CodeResponse>(request: CodeRequest<R>): Promise<R> => {
    check()
    try {
      let response = await ask(request)
      for (let invocation of response.metadata.invocations) { calls.invocations.push(invocation.clone()) }
      return response
    } finally { check() }
  }
  calls.sdkContext = async (prompt: string): Promise<string> => {
    check()
    try {
      // What the search waits for (its model's download on the first start), then this step's own line again once it is
      // ready ('').
      let waited = false
      let reply = await discoveryToolResult('find_sdk_function', prompt.substring(0, 300), 0, operation,
        (waiting: string): void => {
          if (calls.cancelled()) { return }
          if (waiting.length > 0) { waited = true; status(waiting) } else if (waited) { waited = false; status(shown) }
        }, undefined, SEARCH_MIN_SCORE, gateway.usesLocal())
      traceLookup('find_sdk_function', prompt.substring(0, 300), reply)
      return reply.substring(0, 2500)
    } finally {
      check()
    }
  }
  calls.status = (text: string): void => {
    shown = text
    if (!calls.cancelled()) { status(text) }
  }
  return calls
}
