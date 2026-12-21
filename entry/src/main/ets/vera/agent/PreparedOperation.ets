/** Operation entries are real production workflows, not a benchmark pipeline language. */
import { AgentHost, checkAgent } from './AgentHost'
import { RouteRequest, prepareScreen, resumeScreen, PreparedScreen, wholeScreenEnabled } from './VeraBuildRoute'
import { AgentRequest, prepareAgent, resumeAgent, PreparedAgent } from './VeraAgent'
import { Composition } from '../VeraComposition'
import { prepareSectionEdit, resumeSectionEdit, PreparedSectionEdit } from './AgentSectionEdit'
import { editProgram } from './AgentSurfaceEdit'
import { writeWidget } from './AgentWidget'
import { settleProgram } from './AgentRepair'
import { copyPrepared } from '../PreparedData'
import { composeEnabled, composePlanEnabled, customSectionsEnabled } from '../VeraCompose'
import { alignIsEnabled, alignIsWide } from './AgentAlign'
import { surfaceRouteEnabled } from './AgentSurface'
import { templateSelectEnabled } from '../VeraTemplateSelectFlag'
import { unifiedLayouts, recordLayoutsEnabled } from '../RecordBench'

export function operationControls(): string {
  return [composeEnabled(), composePlanEnabled(), customSectionsEnabled(), wholeScreenEnabled(),
    alignIsEnabled(), alignIsWide(), surfaceRouteEnabled(), templateSelectEnabled(),
    unifiedLayouts(), recordLayoutsEnabled()].join(',')
}

export class OperationInput {
  entry: string = 'buildScreen'
  prompt: string = ''
  source: string = ''
  change: string = ''
  saved: string = ''
  widget: boolean = false
  composition: Composition | null = null
}
export class PreparedOperation {
  schema: string = 'vera-prepared-operation-v1'
  input: OperationInput = new OperationInput()
  controls: string = ''
  screen: PreparedScreen | null = null
  agent: PreparedAgent | null = null
  section: PreparedSectionEdit | null = null
  language: string = ''
  surfaceGuide: string = ''
  worldGuide: string = ''
  cannot: Map<string, string> = new Map<string, string>()
  looked: Map<string, string> = new Map<string, string>()
}
export async function prepareOperation(input: OperationInput, host: AgentHost): Promise<PreparedOperation> {
  checkAgent(host)
  let out = new PreparedOperation()
  out.input = copyPrepared(input)
  out.controls = operationControls()
  out.language = host.language
  out.surfaceGuide = host.surfaceGuide
  out.worldGuide = host.worldGuide
  if (input.entry === 'buildScreen' || input.entry === 'runAgent') {
    let request = new AgentRequest()
    request.prompt = input.prompt
    request.widget = input.widget
    if (input.entry === 'buildScreen') {
      let route = new RouteRequest()
      route.agent = request
      out.screen = await prepareScreen(route, host)
    } else { out.agent = await prepareAgent(request, host) }
  } else if (input.entry === 'editSection') {
    if (input.composition === null) { throw new Error('Section edit requires composition') }
    out.section = await prepareSectionEdit(input.composition!, input.change, input.prompt, host)
  } else if (['editProgram', 'writeWidget', 'settleProgram'].indexOf(input.entry) < 0) {
    throw new Error('Unsupported prepared operation: ' + input.entry)
  }
  checkAgent(host)
  out.cannot = new Map(host.cannot)
  out.looked = new Map(host.looked)
  return out
}
export async function resumeOperation(prepared: PreparedOperation, host: AgentHost): Promise<Object> {
  if (prepared.schema !== 'vera-prepared-operation-v1') { throw new Error('Unsupported prepared operation schema') }
  if (prepared.controls !== operationControls()) { throw new Error('Prepared operation controls differ from this session') }
  let state = copyPrepared(prepared)
  host.language = state.language
  host.surfaceGuide = state.surfaceGuide
  host.worldGuide = state.worldGuide
  host.cannot = state.cannot
  host.looked = state.looked
  checkAgent(host)
  let input = state.input
  if (input.entry === 'buildScreen') { return resumeScreen(state.screen!, host) }
  if (input.entry === 'runAgent') { return resumeAgent(state.agent!, host) }
  if (input.entry === 'editSection') { return await resumeSectionEdit(state.section!, host) as Object }
  if (input.entry === 'editProgram') { return editProgram(input.source, input.change, input.prompt, host) }
  if (input.entry === 'writeWidget') { return writeWidget(input.source, input.change, input.prompt, input.saved, host) }
  if (input.entry === 'settleProgram') { return settleProgram(input.source, input.prompt, host) }
  throw new Error('Unsupported prepared operation entry')
}
