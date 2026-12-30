import type { ModelInvocation } from './harness/model/Inference'
import type { ModelPricing } from './harness/model/Pricing'
import type { SelectorCall } from './SelectorMetrics'

/** A whole-program attempt. Usage and genMs cover all of its model turns, not compilation. */
export class AttemptMetrics {
  attempt: number = 0
  ttftMs: number = 0
  genMs: number = 0
  compileMs: number = 0
  inputTokens: number = 0
  outputTokens: number = 0
  cacheHitTokens: number = 0
  thinking: boolean = false
  thinkMs: number = 0
  finishReason: string = ''
  failLayer: string = ''
  failCode: string = ''
  success: boolean = false
}

export class UsageGroup {
  label: string = ''
  model: string = ''
  calls: number = 0
  /** Sum of measured durations, not exclusive wall time across groups. */
  ms: number = -1
  input: number = -1
  cached: number = -1
  output: number = -1
  usd: number = -1
  /** -1 means no measurement; partial groups may still contain measured subtotals. */
  partial: boolean = false
  /** Recorded failures: for selectors this is failed invocations, not failed HTTP attempts. */
  failed: number = 0
}

export class RunBreakdown {
  // The caller knows the outcome, not the usage records.
  route: string = 'Failed'
  reason: string = ''
  features: string[] = []
  preserved: boolean = false
  groups: UsageGroup[] = []
  writerCalls: number = 0
  /** Measured output tokens for code requests, including reasoning if billed as output. */
  writerOutput: number = 0
  costKnown: boolean = true
}

function sideLabel(purpose: string): string {
  // These are ModelInvocation.purpose values from the gateway.
  // Most default/trained pipelines reuse their labels for both first passes and repairs.
  switch (purpose) {
    case 'Plan of needs':
    case 'Plan of needs, thinking':
      return 'Planner'
    case 'Text for the blocks':
    case 'Live source':
      return 'Content'
    case 'A compact section edit':
    case 'A compact section edit, thinking':
    case 'A compact section rewrite':
    case 'A compact section rewrite, thinking':
      return 'Repair'
    case 'A section of its own':
    case 'A section of its own, thinking':
    case 'A compact section':
    case 'A compact section, thinking':
    case 'Function bodies for the blocks':
    case 'gen':
      return 'Writer'
    default:
      return 'Other'
  }
}

function groupFor(run: RunBreakdown, label: string, model: string): UsageGroup {
  for (let group of run.groups) {
    if (group.label === label && group.model === model) { return group }
  }
  let group = new UsageGroup()
  group.label = label
  group.model = model
  run.groups.push(group)
  return group
}

function measured(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

function addMeasured(total: number, value: number): number {
  return measured(value) ? Math.max(0, total) + value : total
}

function completeUsage(input: number, cached: number, output: number): boolean {
  return measured(input) && measured(cached) && cached <= input && measured(output)
}

function record(run: RunBreakdown, group: UsageGroup, calls: number, ms: number, input: number,
    cached: number, output: number, usd: number, failed: number, partial: boolean, costPartial: boolean = false): void {
  group.calls += calls
  group.ms = addMeasured(group.ms, ms)
  group.input = addMeasured(group.input, input)
  group.cached = addMeasured(group.cached, cached)
  group.output = addMeasured(group.output, output)
  group.usd = addMeasured(group.usd, usd)
  group.failed += failed
  if (partial || !measured(ms) || !completeUsage(input, cached, output) || !measured(usd)) { group.partial = true }
  if (costPartial || !measured(usd)) { run.costKnown = false }
  if (group.label === 'Writer' || group.label === 'Repair') {
    if (run.writerCalls === 0) { run.writerOutput = -1 }
    run.writerCalls += calls
    run.writerOutput = addMeasured(run.writerOutput, output)
  }
}

// Account from the same per-request records and frozen tariff as the version totals.
// A tool round is a separate model request. Do not also count the attempt summary.
export function breakDown(side: ModelInvocation[], selectors: SelectorCall[], writers: ModelInvocation[],
    pricing: ModelPricing): RunBreakdown {
  let run = new RunBreakdown()
  let add = (call: ModelInvocation, writer: boolean): void => {
    let label = call.repair ? 'Repair' : (writer ? 'Writer' : sideLabel(call.purpose))
    let group = groupFor(run, label, call.model)
    let usage = call.usage
    let known = usage.inputTokens > 0 || usage.outputTokens > 0
    let input = known ? usage.inputTokens : -1
    let cached = known ? usage.cachedTokens : -1
    let output = known ? usage.outputTokens : -1
    let cost = pricing.price(call)
    let usd = cost.priced ? cost.usd : -1
    let ms = call.timings.sentAt > 0 && call.timings.endAt > 0 ? call.durationMs() : -1
    record(run, group, 1, ms, input, cached, output, usd, call.outcome === 'failed' ? 1 : 0,
      label === 'Other' || !call.isOk())
  }
  for (let call of side) { add(call, false) }
  for (let call of writers) { add(call, true) }
  for (let call of selectors) {
    let group = groupFor(run, 'Selector', call.model)
    let local = call.backend === 'local-experimental'
    let calls = local ? 1 : call.requests
    // A missing key can leave an invocation without any paid request. No bill for that invocation.
    let usd = local || calls === 0 ? 0 : call.estimatedUsd
    let failed = call.finished && !call.cancelled && !call.ok ? 1 : 0
    record(run, group, calls, call.ms, call.inputTokens, call.cacheHitTokens, call.outputTokens,
      usd, failed, call.partial || !call.finished || call.cancelled,
      !local && calls > 0 && (call.partial || !call.finished || call.cancelled))
  }
  return run
}
