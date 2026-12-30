import { ModelInvocation } from './harness/model/Inference'
import { ModelCostEstimate, ModelPricing } from './harness/model/Pricing'
import { VersionMetrics } from './VersionMetrics'

export class RunTelemetry {
  pricing: ModelPricing
  /** Cumulative across every request this page session made. */
  totals: VersionMetrics = new VersionMetrics()
  /** This run alone. */
  current: VersionMetrics = new VersionMetrics()
  /** Writer invocations (including failed attempted calls) in this run. */
  writerCalls: number = 0
  /** Side invocations in this run, in dispatch order. */
  sideInvocations: ModelInvocation[] = []
  writerInvocations: ModelInvocation[] = []
  private allInvocations: ModelInvocation[] = []
  private runModel: string = ''
  private local: boolean = false
  private priced: boolean = false

  constructor(pricing: ModelPricing = new ModelPricing('', '')) {
    this.pricing = pricing
  }

  /** Start a new run and accumulate it into totals. */
  beginRun(pricing: ModelPricing, model: string, provider: string, local: boolean): void {
    this.pricing = pricing
    this.runModel = model
    this.local = local
    let cloudPriced = pricing.cloudPriced()
    this.priced = local || cloudPriced
    this.writerCalls = 0
    this.sideInvocations = []
    this.writerInvocations = []
    this.allInvocations = []
    this.current = new VersionMetrics()
    this.current.provider = provider
    this.current.model = model
    this.current.runs = 1
    this.current.partial = !this.priced
    let totals = this.totals
    if (totals.runs === 0) {
      totals.provider = provider
      totals.model = model
    } else {
      if (totals.provider !== provider) { totals.provider = 'Mixed' }
      if (totals.model !== model) { totals.model = 'Mixed' }
    }
    totals.runs++
    if (!this.priced) { totals.partial = true }
  }

  /** Clear cumulative totals (New on the page). */
  resetTotals(): void { this.totals = new VersionMetrics() }

  /** Restore cumulative totals from a saved version/base. */
  setTotals(metrics: VersionMetrics): void { this.totals = metrics }

  /** A writer attempt started (not an invocation; selectors are recorded at their shared boundary). */
  beginAttempt(): void {
    this.totals.attempts++
    this.current.attempts++
  }

  private measuredTotal(total: number, value: number): number {
    return value < 0 ? total : Math.max(0, total) + value
  }

  /** A call answered by another model than the run's: the run, and the totals, are a mix of the two. */
  private noteMetricModel(model: string): void {
    if (model.length === 0 || model === this.runModel) { return }
    this.current.model = 'Mixed'
    this.totals.model = 'Mixed'
  }

  markPartial(): void {
    this.totals.partial = true
    this.current.partial = true
  }

  private addUsageAndCost(input: number, cached: number, output: number, cost: ModelCostEstimate): void {
    let totals = this.totals
    let run = this.current
    totals.inputTokens = this.measuredTotal(totals.inputTokens, input)
    totals.cacheHitTokens = this.measuredTotal(totals.cacheHitTokens, cached)
    totals.outputTokens = this.measuredTotal(totals.outputTokens, output)
    run.inputTokens = this.measuredTotal(run.inputTokens, input)
    run.cacheHitTokens = this.measuredTotal(run.cacheHitTokens, cached)
    run.outputTokens = this.measuredTotal(run.outputTokens, output)
    if (cost.priced && cost.usd >= 0) {
      totals.estimatedUsd = this.measuredTotal(totals.estimatedUsd, cost.usd)
      run.estimatedUsd = this.measuredTotal(run.estimatedUsd, cost.usd)
    } else {
      this.markPartial()
    }
    if (input < 0 || cached < 0 || output < 0) { this.markPartial() }
  }

  private record(invocation: ModelInvocation, writer: boolean): void {
    // A stopped stream can already have returned usage. A preflight refusal cannot.
    if (invocation.outcome === 'rejected' || (invocation.outcome === 'cancelled' && !invocation.dispatch)) { return }
    let copy = invocation.clone()
    if (writer) {
      this.writerCalls++
      this.writerInvocations.push(copy)
    } else {
      this.sideInvocations.push(copy)
      if (copy.dispatch > 0) {
        this.sideInvocations.sort((a: ModelInvocation, b: ModelInvocation): number => a.dispatch - b.dispatch)
      }
    }
    this.allInvocations.push(copy)
    let usage = invocation.usage
    let known = usage.inputTokens > 0 || usage.outputTokens > 0
    let input = known ? usage.inputTokens : -1
    let cached = known && usage.cachedTokens >= 0 ? usage.cachedTokens : -1
    let output = known ? usage.outputTokens : -1
    if (invocation.outcome !== 'ok') { this.markPartial() }
    this.noteMetricModel(invocation.model)
    this.addUsageAndCost(input, cached, output, this.pricing.price(invocation))
  }

  /** Record writer calls returned by one generation attempt, including a failed attempted call. */
  recordWriter(invocations: ModelInvocation[]): void {
    for (let invocation of invocations) { this.record(invocation, true) }
  }

  /** Record side-operation calls. */
  recordSide(invocations: ModelInvocation[]): void {
    for (let invocation of invocations) { this.record(invocation, false) }
  }

  /** Add selector usage and tariff to both totals and the current run. */
  recordSelectors(input: number, cached: number, output: number, usd: number, partial: boolean): void {
    for (let metrics of [this.totals, this.current]) {
      metrics.inputTokens = this.measuredTotal(metrics.inputTokens, input)
      metrics.cacheHitTokens = this.measuredTotal(metrics.cacheHitTokens, cached)
      metrics.outputTokens = this.measuredTotal(metrics.outputTokens, output)
      metrics.estimatedUsd = this.measuredTotal(metrics.estimatedUsd, usd)
    }
    if (partial) { this.markPartial() }
  }

  finishRun(elapsedMs: number): void {
    this.totals.elapsedMs += elapsedMs
    this.current.elapsedMs = elapsedMs
  }

  price(invocation: ModelInvocation): ModelCostEstimate { return this.pricing.price(invocation) }
  writerCost(): ModelCostEstimate { return this.pricing.priceAll(this.writerInvocations) }
  allCost(): ModelCostEstimate { return this.pricing.priceAll(this.allInvocations) }
  allPriced(): boolean { return this.priced && this.allCost().priced }

  /** Cost for a historical token total shown on the page under the current run's tariff. */
  costOfTokens(input: number, cached: number, output: number): number {
    return this.local ? 0 : this.pricing.costOfTokens(input, cached, output)
  }
}
