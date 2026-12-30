import { SectionEditPipeline, SectionEditRequest, SectionEditResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { completeResponse } from '../../PipelineResponse'
import { sectionSystem, sectionUser, sectionEditUser } from '../SectionPrompt'

/** Existing prompt implementation of SectionEditPipeline. Other implementations may use different stages. */
export class PromptSectionEditPipeline implements SectionEditPipeline {
  private unwrapSource: boolean
  constructor(unwrapSource: boolean = false) { this.unwrapSource = unwrapSource }
  async handle(request: SectionEditRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<SectionEditResponse> {
    throwIfCancelled(cancellation)
    let section = request.section
    let system = sectionSystem(section)
    let user = sectionUser(section)
    user += sectionEditUser(request.previous, request.problem)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.repair = true
    options.label = request.thinking ? 'A section of its own, thinking' : 'A section of its own'
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new SectionEditResponse(), suffix, 'production-section-prompts-v1', 'section-edits-or-section-v1', this.unwrapSource)
  }
}
