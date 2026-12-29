import { WidgetInitialPipeline, WidgetInitialRequest, WidgetInitialResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { localSignatures } from '../../../local/LocalSignatures'
import { completeResponse, LocalPipeline } from '../../PipelineResponse'
import { widgetSystem, widgetInitialUser } from '../WidgetPrompt'

export class TrainedWidgetInitialPipeline extends LocalPipeline implements WidgetInitialPipeline {
  constructor(requestsV2: boolean, adapters: string[], unwrapSource: boolean = false, formOnly: boolean = false) {
    super(requestsV2, adapters, unwrapSource, formOnly)
  }
  async handle(request: WidgetInitialRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<WidgetInitialResponse> {
    throwIfCancelled(cancellation)
    let system = widgetSystem(request.language)
    let user = widgetInitialUser(request.source, request.prompt, request.change)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.label = request.thinking ? 'A section of its own, thinking' : 'A section of its own'
    localSignatures.prepare(prefix, options, request.language, this.requestsV2, this.formOnly)
    options.modelAdapter = this.adapters.indexOf('first') >= 0 ? 'first' : ''
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new WidgetInitialResponse(), suffix, 'local-trained-production-widget-v1', 'widget-declarations-v1', this.unwrapSource)
  }
}
