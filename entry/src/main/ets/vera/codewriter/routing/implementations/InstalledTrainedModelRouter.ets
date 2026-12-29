import { localModelConfig } from '../../../harness/model/local/LocalModelConfig'
import { trainedModelPipelines } from './TrainedModelRouter'
import { CodeRequestPipelines } from '../CodeRequestRouter'

export function installedTrainedModelPipelines(unwrapSource: boolean = false): CodeRequestPipelines {
  return trainedModelPipelines(localModelConfig.release.requestsV2, localModelConfig.release.adapters.map(a => a.name), unwrapSource, localModelConfig.release.formOnly)
}
