import { throwIfCancelled } from '../../OperationCancellation'
import { InferenceToolCall } from '../model/Inference'
import { findUiComponentsByEmbedding } from '../../VeraUiIndex'
import { optionalComponents } from '../../VeraUiCatalog'
import { noteTool } from '../../ToolLog'
import { UI_TOOL_NAME, UI_SEARCH_LIMIT, uiResultsJson } from '../Discovery'
import { ModelTool, ToolContext } from '../ToolContract'
import { argumentOf, declarationFor } from './ToolSupport'

/** find_ui_component over the std/ui catalogue. */
export class UiSearchTool implements ModelTool {
  readonly name: string = UI_TOOL_NAME
  readonly parallelSafe: boolean = true
  private readonly selected: string[]

  constructor(selected: string[]) { this.selected = selected }

  declaration(): Record<string, Object> { return declarationFor(this.name, true) }
  need(call: InferenceToolCall): string { return argumentOf(call.arguments, 'need') }

  async run(call: InferenceToolCall, context: ToolContext): Promise<string> {
    let startedAt = Date.now()
    let need = this.need(call)
    let shown = new Set<string>(this.selected)
    let names: string[] = []
    let note = 'No further component matched. Use what the list already offers.'
    if (this.selected.length === 0) {
      note = 'Every component is already described in the system prompt.'
    } else {
      let found = await findUiComponentsByEmbedding(need, UI_SEARCH_LIMIT, shown)
      throwIfCancelled(context.cancellation)
      if (found !== null) {
        names = found
      } else {
        for (let c of optionalComponents()) { if (!shown.has(c.name)) { names.push(c.name) } }
      }
    }
    console.info('VERA-UI-TOOL round=' + context.round.toString() + ' need="' + need + '" found=[' + names.join(', ') + ']')
    let result = uiResultsJson(names, note)
    noteTool(UI_TOOL_NAME, need, Date.now() - startedAt, true, 'found ' + names.length.toString() + (names.length > 0 ? ': ' + names.join(', ') : ''))
    return result
  }
}
