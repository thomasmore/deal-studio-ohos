import { compactSectionEligible } from '../CompactSectionRules'
import { SectionRewritePipeline, SectionRewriteRequest, SectionRewriteResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { completeResponse } from '../../PipelineResponse'
import { sectionSystem, sectionUser, sectionRewriteUser } from '../SectionPrompt'

/** Compact section-rewrite pipeline: compact contract, rewrite the whole section. */
export class CompactSectionRewritePipeline implements SectionRewritePipeline {
  async handle(request: SectionRewriteRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<SectionRewriteResponse> {
    throwIfCancelled(cancellation)
    let compact = compactSectionEligible(request.section)
    let section = request.section
    let system = sectionSystem(section, compact)
    let user = sectionUser(section)
    user += sectionRewriteUser(request.previous, request.problem)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(compact ? Math.min(request.maxOutputTokens, 2000) : request.maxOutputTokens, request.thinking)
    options.repair = true
    options.label = request.thinking ? 'A compact section rewrite, thinking' : 'A compact section rewrite'
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new SectionRewriteResponse(), suffix, compact ? 'compact-section-rewrite-v1' : 'production-section-prompts-v1', 'production-section-v1', true)
  }
}
