import { compactSectionEligible } from '../CompactSectionRules'
import { SectionInitialPipeline, SectionInitialRequest, SectionInitialResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { completeResponse } from '../../PipelineResponse'
import { sectionSystem, sectionUser } from '../SectionPrompt'

/** Compact section-initial pipeline: the same four-tag contract in a short system prompt. */
export class CompactSectionInitialPipeline implements SectionInitialPipeline {
  async handle(request: SectionInitialRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<SectionInitialResponse> {
    throwIfCancelled(cancellation)
    let compact = compactSectionEligible(request.section)
    let section = request.section
    let system = sectionSystem(section, compact)
    let user = sectionUser(section)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(compact ? Math.min(request.maxOutputTokens, 2000) : request.maxOutputTokens, request.thinking)
    options.label = request.thinking ? 'A compact section, thinking' : 'A compact section'
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new SectionInitialResponse(), suffix, compact ? 'compact-section-v1' : 'production-section-prompts-v1', 'production-section-v1', true)
  }
}
