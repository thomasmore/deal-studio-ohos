import { SectionInitialPipeline, SectionInitialRequest, SectionInitialResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { localSignatures } from '../../../local/LocalSignatures'
import { completeResponse, LocalPipeline } from '../../PipelineResponse'
import { sectionSystem, sectionUser } from '../SectionPrompt'

export class TrainedSectionInitialPipeline extends LocalPipeline implements SectionInitialPipeline {
  constructor(requestsV2: boolean, adapters: string[], unwrapSource: boolean = false, formOnly: boolean = false) {
    super(requestsV2, adapters, unwrapSource, formOnly)
  }
  async handle(request: SectionInitialRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<SectionInitialResponse> {
    throwIfCancelled(cancellation)
    let section = request.section
    let system = sectionSystem(section)
    let user = sectionUser(section)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.label = request.thinking ? 'A section of its own, thinking' : 'A section of its own'
    localSignatures.prepare(prefix, options, request.section.language, this.requestsV2, this.formOnly)
    let adapter = request.section.previous.length > 0 ? 'refine' : 'first'
    options.modelAdapter = this.adapters.indexOf(adapter) >= 0 ? adapter : ''
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new SectionInitialResponse(), suffix, 'local-trained-production-section-prompts-v1', 'production-section-v1', this.unwrapSource)
  }
}
