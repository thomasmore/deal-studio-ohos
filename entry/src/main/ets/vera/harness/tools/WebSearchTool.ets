import { InferenceToolCall } from '../model/Inference'
import { webSearch, SEARCH_TOOL_NAME, SEARCH_CHARS, searchToolSchema } from '../../VeraWebSearch'
import { ModelTool, ToolContext } from '../ToolContract'
import { argumentOf } from './ToolSupport'

/** web_search over Exa, when a key is configured. */
export class WebSearchTool implements ModelTool {
  readonly name: string = SEARCH_TOOL_NAME
  readonly parallelSafe: boolean = true

  declaration(): Record<string, Object> { return searchToolSchema()[0] }
  need(call: InferenceToolCall): string { return argumentOf(call.arguments, 'query', true) }

  async run(call: InferenceToolCall, context: ToolContext): Promise<string> {
    let query = this.need(call)
    context.status('Searching the web: ' + query)
    console.info('VERA-SEARCH-TOOL round=' + context.round.toString() + ' query="' + query + '"')
    return webSearch(query, SEARCH_CHARS, context.cancellation)
  }
}
