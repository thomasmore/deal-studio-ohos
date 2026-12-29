import { InferenceToolCall } from '../model/Inference'
import { discoveryToolResult, SEARCH_MIN_SCORE } from '../Discovery'
import { ModelTool, ToolContext } from '../ToolContract'
import { argumentOf, declarationFor } from './ToolSupport'

/** One find_sdk_function or find_intent_function tool. */
export class DiscoveryTool implements ModelTool {
  readonly name: string
  readonly parallelSafe: boolean = true
  private readonly unavailable: string | undefined

  constructor(name: string, unavailable?: string) {
    this.name = name
    this.unavailable = unavailable
  }

  declaration(): Record<string, Object> { return declarationFor(this.name, false) }
  need(call: InferenceToolCall): string { return argumentOf(call.arguments, 'need') }

  async run(call: InferenceToolCall, context: ToolContext): Promise<string> {
    let need = this.need(call)
    context.status('Checking phone capabilities: ' + need)
    return discoveryToolResult(this.name, need, context.round, context.cancellation,
      (waiting: string): void => {
        context.waiting(waiting)
        context.status(waiting.length > 0 ? waiting : 'Checking phone capabilities: ' + need)
      }, this.unavailable, SEARCH_MIN_SCORE, context.local)
  }
}
