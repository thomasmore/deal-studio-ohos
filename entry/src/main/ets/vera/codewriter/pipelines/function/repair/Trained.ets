import { FunctionBodiesRepairPipeline, FunctionBodiesRepairRequest, FunctionBodiesRepairResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { localSignatures } from '../../../local/LocalSignatures'
import { completeResponse, LocalPipeline } from '../../PipelineResponse'
import { functionBodiesPrompt, parseFunctionHoleResponse } from '../FunctionBodyFormat'

export class TrainedFunctionBodiesRepairPipeline extends LocalPipeline implements FunctionBodiesRepairPipeline {
  constructor(requestsV2: boolean, adapters: string[], unwrapSource: boolean = false) {
    super(requestsV2, adapters, unwrapSource)
  }
  async handle(request: FunctionBodiesRepairRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<FunctionBodiesRepairResponse> {
    throwIfCancelled(cancellation)
    let prefix = functionBodiesPrompt(request.functionHoles)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.repair = true
    options.label = 'Function bodies for the blocks'
    localSignatures.prepare(prefix, options, '', this.requestsV2)
    options.modelAdapter = this.adapters.indexOf('repair') >= 0 ? 'repair' : ''
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    let result = completeResponse(new FunctionBodiesRepairResponse(), suffix, 'local-trained-production-hole-v1', 'hole-bodies-json-v1', this.unwrapSource)
    result.holeBodies = result.text === null ? null : parseFunctionHoleResponse(result.text, request.functionHoles.holes)
    return result
  }
}
