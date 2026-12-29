import { webSearch, SEARCH_CHARS } from './VeraWebSearch'
import { httpGetText, SourceResponse } from './VeraSource'
import { SourceCalls } from './VeraSourceFind'
import { OperationCancellation } from './OperationCancellation'
import { InferenceOptions, InferencePrompt, ModelInvocation } from './harness/model/Inference'
import { ModelGateway } from './harness/model/ModelGateway'
import { extractVeraSource } from './codewriter/pipelines/SourceText'

/** The finder's calls on the phone: the search, one short model request with thinking off, and the GET the program will make. */
export function appSourceCalls(gateway: ModelGateway, cancellation?: OperationCancellation, invocations?: ModelInvocation[]): SourceCalls {
  let calls = new SourceCalls()
  calls.search = (query: string): Promise<string> => webSearch(query, SEARCH_CHARS, cancellation)
  calls.askJson = async (system: string, user: string): Promise<string | null> => {
    let options = new InferenceOptions(1200, false)
    options.label = 'Live source'
    options.traceSource = 'template'
    let result = await gateway.complete(InferencePrompt.withSystemUser(system, user), options, cancellation)
    if (invocations !== undefined) { invocations.push(result.suffix.invocation.clone()) }
    if (result.error !== undefined || result.suffix.text === null) { return null }
    return extractVeraSource(result.suffix.text)
  }
  calls.get = (url: string): Promise<SourceResponse> => httpGetText(url)
  return calls
}
