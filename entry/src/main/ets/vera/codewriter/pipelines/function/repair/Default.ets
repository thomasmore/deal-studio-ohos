import { FunctionBodiesRepairPipeline, FunctionBodiesRepairRequest, FunctionBodiesRepairResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { completeResponse } from '../../PipelineResponse'
import { functionBodiesPrompt, parseFunctionHoleResponse } from '../FunctionBodyFormat'

/** Existing prompt implementation of FunctionBodiesRepairPipeline. Other implementations may use different stages. */
export class PromptFunctionBodiesRepairPipeline implements FunctionBodiesRepairPipeline {
  private unwrapSource: boolean
  constructor(unwrapSource: boolean = false) { this.unwrapSource = unwrapSource }
  async handle(request: FunctionBodiesRepairRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<FunctionBodiesRepairResponse> {
    throwIfCancelled(cancellation)
    let prefix = functionBodiesPrompt(request.functionHoles)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.repair = true
    options.label = 'Function bodies for the blocks'
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    let result = completeResponse(new FunctionBodiesRepairResponse(), suffix, 'production-hole-v1', 'hole-bodies-json-v1', this.unwrapSource)
    result.holeBodies = result.text === null ? null : parseFunctionHoleResponse(result.text, request.functionHoles.holes)
    return result
  }
}
