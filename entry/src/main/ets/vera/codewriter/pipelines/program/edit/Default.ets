import { ProgramEditRequest, ProgramEditResponse, ProgramEditPipeline } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { completeResponse } from '../../PipelineResponse'
import { programEditSystem, programEditUser } from '../ProgramLanguage'

/** Existing prompt implementation of ProgramEditPipeline. Other implementations may use different stages. */
export class PromptProgramEditPipeline implements ProgramEditPipeline {
  private unwrapSource: boolean
  constructor(unwrapSource: boolean = false) { this.unwrapSource = unwrapSource }
  async handle(request: ProgramEditRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<ProgramEditResponse> {
    throwIfCancelled(cancellation)
    let system = programEditSystem(request)
    let user = programEditUser(request.source, request.prompt, request.change)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.temperature = request.sampling.temperature
    options.grammar = request.sampling.grammar
    options.topP = request.sampling.topP
    options.seed = request.sampling.seed
    options.label = request.thinking ? 'A section of its own, thinking' : 'A section of its own'
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new ProgramEditResponse(), suffix, 'production-surface-edit-v1', 'program-edits-or-program-v1', this.unwrapSource)
  }
}
