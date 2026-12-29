import { ProgramRewritePipeline, ProgramRewriteRequest, ProgramRewriteResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { localSignatures } from '../../../local/LocalSignatures'
import { completeResponse, LocalPipeline } from '../../PipelineResponse'
import { programRewriteUser } from '../ProgramLanguage'

export class TrainedProgramRewritePipeline extends LocalPipeline implements ProgramRewritePipeline {
  constructor(requestsV2: boolean, adapters: string[], unwrapSource: boolean = false) {
    super(requestsV2, adapters, unwrapSource)
  }
  async handle(request: ProgramRewriteRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<ProgramRewriteResponse> {
    throwIfCancelled(cancellation)
    let system = request.language
    let user = programRewriteUser(request.source, request.prompt, request.change, request.phone)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.label = request.thinking ? 'A section of its own, thinking' : 'A section of its own'
    localSignatures.prepare(prefix, options, request.language, this.requestsV2)
    options.modelAdapter = this.adapters.indexOf('refine') >= 0 ? 'refine' : ''
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new ProgramRewriteResponse(), suffix, 'local-trained-production-program-rewrite-v1', 'whole-program-v1', this.unwrapSource)
  }
}
