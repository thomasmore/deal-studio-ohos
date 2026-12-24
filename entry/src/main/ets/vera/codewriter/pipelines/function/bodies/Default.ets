import { FunctionBodiesPipeline, FunctionBodiesRequest, FunctionBodiesResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { completeResponse } from '../../PipelineResponse'
import { functionBodiesPrompt, parseFunctionHoleResponse } from '../FunctionBodyFormat'

/** Existing prompt implementation of FunctionBodiesPipeline. Other implementations may use different stages. */
export class PromptFunctionBodiesPipeline implements FunctionBodiesPipeline {
  private unwrapSource: boolean
  constructor(unwrapSource: boolean = false) { this.unwrapSource = unwrapSource }
  async handle(request: FunctionBodiesRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<FunctionBodiesResponse> {
    throwIfCancelled(cancellation)
    let prefix = functionBodiesPrompt(request.functionHoles)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.label = 'Function bodies for the blocks'
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    let result = completeResponse(new FunctionBodiesResponse(), suffix, 'production-hole-v1', 'hole-bodies-json-v1', this.unwrapSource)
    result.holeBodies = result.text === null ? null : parseFunctionHoleResponse(result.text, request.functionHoles.holes)
    return result
  }
}
