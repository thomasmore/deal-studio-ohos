import { ProgramRepairPipeline, ProgramRepairRequest, ProgramRepairResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { completeResponse } from '../../PipelineResponse'
import { programRepairSystem, programRepairUser } from '../ProgramLanguage'

/** Existing prompt implementation of ProgramRepairPipeline. Other implementations may use different stages. */
export class PromptProgramRepairPipeline implements ProgramRepairPipeline {
  private unwrapSource: boolean
  constructor(unwrapSource: boolean = false) { this.unwrapSource = unwrapSource }
  async handle(request: ProgramRepairRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<ProgramRepairResponse> {
    throwIfCancelled(cancellation)
    let system = programRepairSystem(request)
    let user = programRepairUser(request.source, request.prompt, request.problem)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.temperature = request.sampling.temperature
    options.grammar = request.sampling.grammar
    options.topP = request.sampling.topP
    options.seed = request.sampling.seed
    options.repair = true
    options.label = request.thinking ? 'A section of its own, thinking' : 'A section of its own'
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new ProgramRepairResponse(), suffix, 'production-program-repair-v1', 'program-edits-v1', this.unwrapSource)
  }
}
