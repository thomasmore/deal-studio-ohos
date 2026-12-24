import { ProgramEditPipeline, ProgramEditRequest, ProgramEditResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { localSignatures } from '../../../local/LocalSignatures'
import { collapseState, fillState } from '../../../../LocalPassthrough'
import { applyRepair } from '../../../../VeraRepair'
import { completeResponse, LocalPipeline } from '../../PipelineResponse'
import { programEditSystem, programEditUser } from '../ProgramLanguage'

export class TrainedProgramEditPipeline extends LocalPipeline implements ProgramEditPipeline {
  constructor(requestsV2: boolean, adapters: string[], unwrapSource: boolean = false) {
    super(requestsV2, adapters, unwrapSource)
  }
  async handle(request: ProgramEditRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<ProgramEditResponse> {
    throwIfCancelled(cancellation)
    let useCollapse = this.requestsV2 && request.plain
    let source = useCollapse ? collapseState(request.source) : request.source
    let system = programEditSystem(request)
    let user = programEditUser(source, request.prompt, request.change, useCollapse)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.temperature = request.sampling.temperature
    options.grammar = request.sampling.grammar
    options.topP = request.sampling.topP
    options.seed = request.sampling.seed
    options.label = request.thinking ? 'A section of its own, thinking' : 'A section of its own'
    localSignatures.prepare(prefix, options, request.language, this.requestsV2)
    options.modelAdapter = this.adapters.indexOf('refine') >= 0 ? 'refine' : ''
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    let result = completeResponse(new ProgramEditResponse(), suffix, 'local-trained-production-surface-edit-v1', 'program-edits-or-program-v1', this.unwrapSource)
    if (useCollapse && result.text !== null && result.text.trim().length > 0 && !result.text.trim().startsWith('<cannot>')) {
      let applied = applyRepair(source, result.text)
      // Preserve an unapplicable edit as a failure, never apply it to the canonical source.
      result.text = applied.source.length > 0 ? fillState(applied.source) : ''
      result.applicationError = applied.error
      result.editsApplied = applied.edits
      result.format = 'program'
      result.metadata.outputContract = 'whole-program-v1'
    }
    return result
  }
}
