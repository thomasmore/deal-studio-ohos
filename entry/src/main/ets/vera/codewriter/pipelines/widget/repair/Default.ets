import { WidgetRepairPipeline, WidgetRepairRequest, WidgetRepairResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { completeResponse } from '../../PipelineResponse'
import { widgetSystem, widgetRepairUser } from '../WidgetPrompt'

/** Existing prompt implementation of WidgetRepairPipeline. Other implementations may use different stages. */
export class PromptWidgetRepairPipeline implements WidgetRepairPipeline {
  private unwrapSource: boolean
  constructor(unwrapSource: boolean = false) { this.unwrapSource = unwrapSource }
  async handle(request: WidgetRepairRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<WidgetRepairResponse> {
    throwIfCancelled(cancellation)
    let system = widgetSystem(request.language)
    let user = widgetRepairUser(request.source, request.prompt, request.change, request.previous, request.problem)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.repair = true
    options.label = request.thinking ? 'A section of its own, thinking' : 'A section of its own'
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new WidgetRepairResponse(), suffix, 'production-widget-v1', 'widget-declarations-v1', this.unwrapSource)
  }
}
