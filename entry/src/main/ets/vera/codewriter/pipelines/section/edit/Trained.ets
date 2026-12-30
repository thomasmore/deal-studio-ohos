import { SectionEditPipeline, SectionEditRequest, SectionEditResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { localSignatures } from '../../../local/LocalSignatures'
import { completeResponse, LocalPipeline } from '../../PipelineResponse'
import { sectionSystem, sectionUser, sectionEditUser } from '../SectionPrompt'

export class TrainedSectionEditPipeline extends LocalPipeline implements SectionEditPipeline {
  constructor(requestsV2: boolean, adapters: string[], unwrapSource: boolean = false, formOnly: boolean = false) {
    super(requestsV2, adapters, unwrapSource, formOnly)
  }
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
    localSignatures.prepare(prefix, options, request.section.language, this.requestsV2, this.formOnly)
    options.modelAdapter = this.adapters.indexOf('repair') >= 0 ? 'repair' : ''
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new SectionEditResponse(), suffix, 'local-trained-production-section-prompts-v1', 'section-edits-or-section-v1', this.unwrapSource)
  }
}
