import { InferenceSuffix } from '../../harness/model/Inference'
import { CodeResponse, copyInferenceMetrics } from '../routing/CodeRequestRouter'
import { extractVeraSource } from './SourceText'

/** Shared release and adapter configuration for trained pipelines. */
export class LocalPipeline {
  protected readonly requestsV2: boolean
  protected readonly adapters: string[]
  protected readonly unwrapSource: boolean
  protected readonly formOnly: boolean

  constructor(requestsV2: boolean, adapters: string[], unwrapSource: boolean = false, formOnly: boolean = false) {
    this.requestsV2 = requestsV2
    this.adapters = adapters
    this.unwrapSource = unwrapSource
    this.formOnly = formOnly
  }
}

/** Fill one operation response from its inference suffix and stamp its provenance. */
export function completeResponse<R extends CodeResponse>(result: R, suffix: InferenceSuffix, template: string,
    outputContract: string, unwrapSource: boolean): R {
  result.text = suffix.text
  result.finishReason = suffix.finishReason
  copyInferenceMetrics(result.metadata, suffix)
  result.metadata.template = template
  result.metadata.outputContract = outputContract
  if (unwrapSource && result.text !== null) {
    result.text = extractVeraSource(result.text)
  }
  return result
}
