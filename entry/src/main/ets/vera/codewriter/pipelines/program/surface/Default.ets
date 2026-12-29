import { surfaceLanguage, worldLanguage, surfaceUser } from '../ProgramLanguage'
import { SurfacePipeline, SurfaceRequest, SurfaceResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { completeResponse } from '../../PipelineResponse'

/** Existing prompt implementation of SurfacePipeline. Other implementations may use different stages. */
export class PromptSurfacePipeline implements SurfacePipeline {
  private unwrapSource: boolean
  constructor(unwrapSource: boolean = false) { this.unwrapSource = unwrapSource }
  async handle(request: SurfaceRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<SurfaceResponse> {
    throwIfCancelled(cancellation)
    let system = request.world ? worldLanguage(request.language, request.worldGuide) : surfaceLanguage(request.language, request.guide)
    let user = surfaceUser(request)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.label = request.thinking ? 'A section of its own, thinking' : 'A section of its own'
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new SurfaceResponse(), suffix, 'production-surface-v1', 'whole-program-v1', this.unwrapSource)
  }
}
