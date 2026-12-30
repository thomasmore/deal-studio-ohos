import { WidgetRepairPipeline, WidgetRepairRequest, WidgetRepairResponse } from '../../../routing/CodeRequestRouter'
import { InferenceServer, InferenceOptions, InferencePrompt } from '../../../../harness/model/Inference'
import { OperationCancellation, throwIfCancelled } from '../../../../OperationCancellation'
import { localSignatures } from '../../../local/LocalSignatures'
import { completeResponse, LocalPipeline } from '../../PipelineResponse'
import { widgetSystem, widgetRepairUser } from '../WidgetPrompt'

export class TrainedWidgetRepairPipeline extends LocalPipeline implements WidgetRepairPipeline {
  constructor(requestsV2: boolean, adapters: string[], unwrapSource: boolean = false, formOnly: boolean = false) {
    super(requestsV2, adapters, unwrapSource, formOnly)
  }
  async handle(request: WidgetRepairRequest, inference: InferenceServer,
      cancellation?: OperationCancellation): Promise<WidgetRepairResponse> {
    throwIfCancelled(cancellation)
    let system = widgetSystem(request.language)
    let user = widgetRepairUser(request.source, request.prompt, request.change, request.previous, request.problem)
    let prefix = InferencePrompt.withSystemUser(system, user)
    let options = new InferenceOptions(request.maxOutputTokens, request.thinking)
    options.repair = true
    options.label = request.thinking ? 'A section of its own, thinking' : 'A section of its own'
    localSignatures.prepare(prefix, options, request.language, this.requestsV2, this.formOnly)
    options.modelAdapter = this.adapters.indexOf('repair') >= 0 ? 'repair' : ''
    let suffix = await inference.complete(prefix, options, cancellation)
    throwIfCancelled(cancellation)
    return completeResponse(new WidgetRepairResponse(), suffix, 'local-trained-production-widget-v1', 'widget-declarations-v1', this.unwrapSource)
  }
}
