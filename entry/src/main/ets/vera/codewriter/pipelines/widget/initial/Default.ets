import { WidgetInitialRequest, WidgetInitialResponse, WidgetInitialPipeline } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { completeResponse } from '../../PipelineResponse'
import { widgetSystem, widgetInitialUser } from '../WidgetPrompt'

/** Existing prompt implementation of WidgetInitialPipeline. Other implementations may use different stages. */
export class PromptWidgetInitialPipeline implements WidgetInitialPipeline {
  private unwrapSource: boolean
  constructor(unwrapSource: boolean = false) { this.unwrapSource = unwrapSource }
  async handle(request: WidgetInitialRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<WidgetInitialResponse> {
    throwIfCancelled(cancellation)
    let system = widgetSystem(request.language)
    let user = widgetInitialUser(request.source, request.prompt, request.change)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.label = request.thinking ? 'A section of its own, thinking' : 'A section of its own'
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new WidgetInitialResponse(), suffix, 'production-widget-v1', 'widget-declarations-v1', this.unwrapSource)
  }
}
