import { InferenceToolCall } from '../model/Inference'
import { ModelTool, ToolContext } from '../ToolContract'
import { functionTool, integerProperty, stringProperty, toolParameters } from './ToolSchema'

export const PROPOSE_WIDGET_TOOL: string = 'propose_widget'

/** The largest accepted proposal payload, counted as canonical JSON so provider formatting does not matter. */
export const MAX_WIDGET_PROPOSAL: number = 8192

/** One validated request for a new widget or a revision of an existing one. */
export class WidgetProposal {
  mode: string = 'create'
  targetMessageId: number = 0
  request: string = ''
  description: string = ''
}

/** The result of handing a proposal to the page: accepted means it was queued synchronously. */
export class WidgetProposalOutcome {
  accepted: boolean = false
  result: string = ''
}

/** What the parser found in one tool-call argument string. */
export class WidgetProposalParse {
  proposal: WidgetProposal = new WidgetProposal()
  error: string = ''
}

/** ChatPage supplies this; the tool itself knows nothing about the page, build queue, or UI state. */
export type WidgetProposalHandler = (proposal: WidgetProposal) => WidgetProposalOutcome

/** JSON.parse silently keeps the last duplicate key; the handoff has always rejected them. */
function duplicateProposalKeys(text: string): boolean {
  let keys: string[] = []
  let depth = 0
  let start = -1
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    let c = text.charAt(i)
    if (start >= 0) {
      if (escaped) { escaped = false }
      else if (c === '\\') { escaped = true }
      else if (c === '"') {
        if (depth === 1 && text.substring(i + 1).trim().startsWith(':')) {
          let key: string = ''
          try { key = JSON.parse(text.substring(start, i + 1)) as string } catch (_e) { return true }
          if (keys.indexOf(key) >= 0) { return true }
          keys.push(key)
        }
        start = -1
      }
    } else if (c === '"') { start = i }
    else if (c === '{' || c === '[') { depth++ }
    else if (c === '}' || c === ']') { depth-- }
  }
  return false
}

/**
 * Parse and validate one propose_widget argument object: a required non-empty description, an optional request, create/refine mode, and a positive
 * safe-integer target only for refine. No value is truncated; an oversized canonical payload is rejected whole.
 */
export function parseWidgetProposal(argumentsJson: string): WidgetProposalParse {
  let out = new WidgetProposalParse()
  let raw = argumentsJson.trim()
  if (raw.length === 0) { out.error = 'Empty widget proposal.'; return out }
  if (duplicateProposalKeys(raw)) { out.error = 'Invalid widget proposal: duplicate field.'; return out }
  let value: Record<string, Object> = {}
  try {
    let parsed = JSON.parse(raw) as Object
    if (parsed === null || Array.isArray(parsed) || typeof parsed !== 'object') {
      out.error = 'Invalid widget proposal: expected an object.'; return out
    }
    value = parsed as Record<string, Object>
  } catch (_e) {
    out.error = 'Invalid widget proposal: malformed JSON.'; return out
  }
  let descriptionValue = value['description']
  if (typeof descriptionValue !== 'string') { out.error = 'Invalid widget proposal: description must be a string.'; return out }
  let description = descriptionValue as string
  if (description.trim().length === 0) { out.error = 'Empty widget description.'; return out }
  let modeValue = value['mode']
  if (modeValue !== 'create' && modeValue !== 'refine') {
    out.error = 'Invalid widget proposal: mode must be create or refine.'; return out
  }
  let mode = modeValue as string
  let request = ''
  if (value['request'] !== undefined) {
    if (typeof value['request'] !== 'string') { out.error = 'Invalid widget proposal: request must be a string.'; return out }
    request = (value['request'] as string).trim()
  }
  let target = 0
  let targetValue = value['targetMessageId']
  if (mode === 'refine') {
    if (typeof targetValue !== 'number' || !Number.isSafeInteger(targetValue as number) || (targetValue as number) <= 0) {
      out.error = 'A revision needs a valid targetMessageId.'; return out
    }
    target = targetValue as number
  } else if (targetValue !== undefined) {
    out.error = 'A new widget cannot have a targetMessageId.'; return out
  }
  let canonical: Record<string, Object> = {}
  canonical['request'] = request
  canonical['description'] = description
  canonical['mode'] = mode
  if (mode === 'refine') { canonical['targetMessageId'] = target }
  if (JSON.stringify(canonical).length > MAX_WIDGET_PROPOSAL) {
    out.error = 'Widget proposal exceeds 8192 characters.'; return out
  }
  out.proposal.mode = mode
  out.proposal.targetMessageId = target
  out.proposal.request = request
  out.proposal.description = description
  return out
}

/** The chat-only tool that hands one validated widget proposal to ChatPage. */
export class ProposeWidgetTool implements ModelTool {
  readonly name: string = PROPOSE_WIDGET_TOOL
  /** Accepting a proposal ends the turn; it must never compete with another call in the same batch. */
  readonly parallelSafe: boolean = false
  private readonly handler: WidgetProposalHandler

  constructor(handler: WidgetProposalHandler) { this.handler = handler }

  declaration(): Record<string, Object> {
    let properties: Record<string, Object> = {}
    properties['request'] = stringProperty('One or two plain sentences saying what the widget is for, in the person\'s words: what it works out, shows or does, every number it starts from, and anything it does on the phone. Nothing about layout, labels or which phone function to call.')
    properties['description'] = stringProperty('English widget brief with controls, values, units, constraints, visual preferences and verified image addresses. For a revision, describe the whole widget as it should be after the change.')
    properties['mode'] = stringProperty('create for an independent new widget; refine to change an existing ready widget named by targetMessageId.', ['create', 'refine'])
    properties['targetMessageId'] = integerProperty('Required for refine, forbidden for create: the messageId of an earlier ready widget shown as "[widget messageId=N, status=ready: ...]". Never guess this target.')
    return functionTool(PROPOSE_WIDGET_TOOL, 'Propose one widget for the person. The widget is queued immediately and built in the background; this ends the tool round. Use only when a widget materially helps or when data reads better as a table or chart. Do not call it for an ordinary prose answer, do not call it more than once, and put a brief complete user-facing sentence before the call when helpful.', toolParameters(properties, ['description', 'mode']))
  }

  need(call: InferenceToolCall): string {
    let parsed = parseWidgetProposal(call.arguments)
    if (parsed.error.length > 0) { return '' }
    let brief = parsed.proposal.description.trim()
    let short = brief.length > 120 ? brief.substring(0, 120) : brief
    return parsed.proposal.mode + ': ' + short
  }

  async run(call: InferenceToolCall, context: ToolContext): Promise<string> {
    let parsed = parseWidgetProposal(call.arguments)
    if (parsed.error.length > 0) {
      console.info('VERA-CHAT propose_widget rejected: ' + parsed.error)
      return 'Widget proposal rejected: ' + parsed.error
    }
    let outcome = this.handler(parsed.proposal)
    if (outcome.accepted) {
      context.stopLoop = true
      return outcome.result.length > 0 ? outcome.result : 'queued'
    }
    let rejected = outcome.result.length > 0 ? outcome.result : 'Widget proposal rejected.'
    console.info('VERA-CHAT propose_widget rejected: ' + rejected)
    return rejected
  }
}
