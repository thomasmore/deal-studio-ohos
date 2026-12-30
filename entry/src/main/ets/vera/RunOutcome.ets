import { AgentResult } from './agent/VeraAgent'
import { PlanComponent, FILL_BLOCK, FILL_EFFECT, FILL_HOLE, FILL_PART } from './ScreenPlan'
import { hybridComposition } from './RunFeatures'
import { RunBreakdown, UsageGroup } from './RunBreakdown'
import { Stage, WHO_PHONE } from './RunStages'
import { ToolCall, toolMs } from './ToolLog'

export class RunOutcome {
  route: string = ''
  reason: string = ''
  preserved: boolean = false
}

/** Hole filling can also return a built-in fragment. Only the writer's fragment has kind `custom`. */
function writtenComponent(component: PlanComponent): boolean {
  return component.fill === FILL_HOLE && component.spec?.kind === 'custom'
}

/** Classify the served program, not the number of model requests spent trying to build it. */
export function generationOutcome(result: AgentResult, metadata: string): RunOutcome {
  let out = new RunOutcome()
  out.route = 'Written'
  if (result.composed.appPlan) {
    out.reason = 'The writer built the shared program for the planned screens.'
    return out
  }
  let needs: string[] = []
  let written = false
  let reused = false
  let screen = result.screen
  if (screen !== null) {
    for (let component of screen.components) {
      let spec = component.spec
      if (spec === null) { continue }
      if (writtenComponent(component)) { written = true }
      if (component.fill === FILL_BLOCK || spec.kind === 'camera_capture') { reused = true }
    }
    // Composer scaffolding can exist without serving a need. Count its filled slots, not the scaffolding itself.
    for (let slot of screen.slots) {
      if (slot.by < 0 || slot.by >= screen.components.length) { continue }
      let component = screen.components[slot.by]
      if (component.spec === null) { continue }
      if (slot.fill === FILL_PART || slot.fill === FILL_EFFECT) { reused = true }
      if (slot.fill === FILL_HOLE && writtenComponent(component) && slot.need.length > 0) { needs.push(slot.need) }
    }
  }
  if (written) {
    if (reused) { out.route = 'Hybrid' }
    if (!reused && result.whole?.section?.kind === 'custom') {
      out.reason = 'The layout could not serve the full request. The writer supplied the whole screen.'
    } else {
      out.reason = needs.length > 0 ? 'Written for this request: ' + needs.join('; ').substring(0, 240) :
        'The writer supplied a custom section.'
    }
  } else if (result.repair) {
    out.route = 'Hybrid'
    out.reason = 'The assembled program needed a code repair.'
  } else if (metadata.length > 0 && hybridComposition(metadata)) {
    out.route = 'Hybrid'
    out.reason = 'A reusable section needed a custom function.'
  } else if (metadata.length > 0 || reused || result.composed.composition) {
    out.route = 'Assembled'
  }
  return out
}

/** These are measured spans, not a division of wall time. Tools can run inside model calls. */
export function addWorkGroups(report: RunBreakdown, tools: ToolCall[], stages: Stage[], compileMs: number): void {
  if (tools.length > 0) {
    let lookups = new UsageGroup()
    lookups.label = 'Tools'
    lookups.calls = tools.length
    lookups.ms = toolMs(tools)
    lookups.failed = tools.filter((t: ToolCall): boolean => !t.ok).length
    report.groups.push(lookups)
  }
  let local = new UsageGroup()
  local.label = 'On device'
  local.ms = compileMs
  for (let stage of stages) {
    if (stage.who === WHO_PHONE) { local.ms += stage.ms }
  }
  if (local.ms > 0) { report.groups.push(local) }
}
