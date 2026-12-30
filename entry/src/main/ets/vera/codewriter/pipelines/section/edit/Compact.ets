import { compactSectionEligible } from '../CompactSectionRules'
import { SectionEditPipeline, SectionEditRequest, SectionEditResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { completeResponse } from '../../PipelineResponse'
import { sectionSystem, sectionUser, sectionEditUser } from '../SectionPrompt'

/** Compact section-edit pipeline: compact contract plus the same edit-by-blocks rules. */
export class CompactSectionEditPipeline implements SectionEditPipeline {
  async handle(request: SectionEditRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<SectionEditResponse> {
    throwIfCancelled(cancellation)
    let compact = compactSectionEligible(request.section)
    let section = request.section
    let system = sectionSystem(section, compact)
    let user = sectionUser(section)
    user += sectionEditUser(request.previous, request.problem)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(compact ? Math.min(request.maxOutputTokens, 2000) : request.maxOutputTokens, request.thinking)
    options.repair = true
    options.label = request.thinking ? 'A compact section edit, thinking' : 'A compact section edit'
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new SectionEditResponse(), suffix, compact ? 'compact-section-edit-v1' : 'production-section-prompts-v1', 'section-edits-or-section-v1', true)
  }
}
