/** Application boundary policies, separate from routing behavior and pipeline selection. */
import { CodeRequest, CodeResponse, CodeRequestHandler, CodeRequestPipelines, CodeRequestRouter } from './routing/CodeRequestRouter'
import { InferenceServer, InferenceExecutionError } from '../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../OperationCancellation'
import { promptCodeRequestPipelines } from './routing/implementations/DefaultCodeRequestRouter'
import { emptyCodeResponse } from './EmptyCodeResponse'

export function createApplicationCodeRequestHandler(server: InferenceServer, cancellation?: OperationCancellation,
    pipelines: CodeRequestPipelines = promptCodeRequestPipelines(true)): CodeRequestHandler {
  let handler = createCodeRequestHandler(server, cancellation, true, pipelines)
  return async <R extends CodeResponse>(request: CodeRequest<R>): Promise<R> => {
    try { return await handler(request) } catch (e) {
      throwIfCancelled(cancellation)
      if (!(e instanceof InferenceExecutionError)) { throw (e as Error) }
      console.warn('VERA-TEMPLATE-CONTENT failed: ' + (e as Error).message)
      return emptyCodeResponse(request)
    }
  }
}

/** Existing caller policy: validation. The router returns pipeline output unchanged. */
export function createCodeRequestHandler(server: InferenceServer, cancellation?: OperationCancellation,
    unwrapSource: boolean = false, pipelines: CodeRequestPipelines = promptCodeRequestPipelines(unwrapSource)): CodeRequestHandler {
  let router = new CodeRequestRouter(server, pipelines, cancellation)
  return async <R extends CodeResponse>(request: CodeRequest<R>): Promise<R> => router.handleCodeRequest(request)
}
