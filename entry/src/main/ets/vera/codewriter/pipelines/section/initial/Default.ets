import { SectionInitialPipeline, SectionInitialRequest, SectionInitialResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { completeResponse } from '../../PipelineResponse'
import { sectionSystem, sectionUser } from '../SectionPrompt'

/** Existing prompt implementation of SectionInitialPipeline. Other implementations may use different stages. */
export class PromptSectionInitialPipeline implements SectionInitialPipeline {
  private unwrapSource: boolean
  constructor(unwrapSource: boolean = false) { this.unwrapSource = unwrapSource }
  async handle(request: SectionInitialRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<SectionInitialResponse> {
    throwIfCancelled(cancellation)
    let section = request.section
    let system = sectionSystem(section)
    let user = sectionUser(section)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.label = request.thinking ? 'A section of its own, thinking' : 'A section of its own'
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new SectionInitialResponse(), suffix, 'production-section-prompts-v1', 'production-section-v1', this.unwrapSource)
  }
}
