import { surfaceLanguage, worldLanguage, surfaceUser } from '../ProgramLanguage'
import { SurfacePipeline, SurfaceRequest, SurfaceResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { localSignatures } from '../../../local/LocalSignatures'
import { completeResponse, LocalPipeline } from '../../PipelineResponse'

export class TrainedSurfacePipeline extends LocalPipeline implements SurfacePipeline {
  constructor(requestsV2: boolean, adapters: string[], unwrapSource: boolean = false) {
    super(requestsV2, adapters, unwrapSource)
  }
  async handle(request: SurfaceRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<SurfaceResponse> {
    throwIfCancelled(cancellation)
    let system = request.world ? worldLanguage(request.language, request.worldGuide) : surfaceLanguage(request.language, request.guide)
    let user = surfaceUser(request)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.label = request.thinking ? 'A section of its own, thinking' : 'A section of its own'
    localSignatures.prepare(prefix, options, request.language, this.requestsV2)
    options.modelAdapter = this.adapters.indexOf('first') >= 0 ? 'first' : ''
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new SurfaceResponse(), suffix, 'local-trained-production-surface-v1', 'whole-program-v1', this.unwrapSource)
  }
}
