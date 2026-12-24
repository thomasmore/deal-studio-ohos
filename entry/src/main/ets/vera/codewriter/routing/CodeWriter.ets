import { OperationCancellation } from '../../OperationCancellation'
import { createApplicationCodeRequestHandler } from '../CodeRequestHandlers'
import { installedTrainedModelPipelines } from './implementations/InstalledTrainedModelRouter'
import { InferenceOptions, InferencePrompt, InferenceServer, InferenceSuffix } from '../../harness/model/Inference'
import { InferenceResult, ModelGateway } from '../../harness/model/ModelGateway'
import { CodeRequestHandler } from './CodeRequestRouter'

/** Adapts the application gateway result policy to the codewriter router's throwing executor contract. */
class GatewayInferenceServer implements InferenceServer {
  private readonly gateway: ModelGateway

  constructor(gateway: ModelGateway) {
    this.gateway = gateway
  }

  async complete(prompt: InferencePrompt, options: InferenceOptions,
      cancellation?: OperationCancellation): Promise<InferenceSuffix> {
    options.traceSource = 'template'
    let result: InferenceResult = await this.gateway.complete(prompt, options, cancellation)
    if (result.error !== undefined) { console.warn('VERA-TEMPLATE-CONTENT failed: ' + result.error) }
    return result.suffix
  }
}

/** Codewriter entry: local trained pipelines when the phone answers, otherwise the cloud prompt pipelines. */
export function createCodeWriter(gateway: ModelGateway, cancellation: OperationCancellation | undefined): CodeRequestHandler {
  let server = new GatewayInferenceServer(gateway)
  if (gateway.usesLocal()) {
    return createApplicationCodeRequestHandler(server, cancellation, installedTrainedModelPipelines(true))
  }
  return createApplicationCodeRequestHandler(server, cancellation)
}
