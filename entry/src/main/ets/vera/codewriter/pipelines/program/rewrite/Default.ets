import { ProgramRewritePipeline, ProgramRewriteRequest, ProgramRewriteResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { completeResponse } from '../../PipelineResponse'
import { programRewriteUser } from '../ProgramLanguage'

/** Existing prompt implementation of ProgramRewritePipeline. Other implementations may use different stages. */
export class PromptProgramRewritePipeline implements ProgramRewritePipeline {
  private unwrapSource: boolean
  constructor(unwrapSource: boolean = false) { this.unwrapSource = unwrapSource }
  async handle(request: ProgramRewriteRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<ProgramRewriteResponse> {
    throwIfCancelled(cancellation)
    let system = request.language
    let user = programRewriteUser(request.source, request.prompt, request.change, request.phone)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.label = request.thinking ? 'A section of its own, thinking' : 'A section of its own'
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new ProgramRewriteResponse(), suffix, 'production-program-rewrite-v1', 'whole-program-v1', this.unwrapSource)
  }
}
