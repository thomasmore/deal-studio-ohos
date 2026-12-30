import { ModelInvocation, TokenUsage } from './Inference'

/** Published per-million-token prices for one provider/model at one moment. */
export class ModelRates {
  readonly cachePerMillion: number
  readonly freshPerMillion: number
  readonly outputPerMillion: number

  constructor(cachePerMillion: number, freshPerMillion: number, outputPerMillion: number) {
    this.cachePerMillion = cachePerMillion
    this.freshPerMillion = freshPerMillion
    this.outputPerMillion = outputPerMillion
  }

  /** Cost in USD, or -1 when any token count is unknown. */
  cost(usage: TokenUsage): number {
    for (let value of [usage.inputTokens, usage.cachedTokens, usage.outputTokens,
      this.cachePerMillion, this.freshPerMillion, this.outputPerMillion]) {
      if (!Number.isFinite(value) || value < 0) { return -1 }
    }
    if (usage.cachedTokens > usage.inputTokens) { return -1 }
    let fresh = usage.inputTokens - usage.cachedTokens
    return (usage.cachedTokens * this.cachePerMillion + fresh * this.freshPerMillion +
      usage.outputTokens * this.outputPerMillion) / 1000000
  }
}

export function deepSeekFlashRates(at: number): ModelRates {
  let date = new Date(at)
  let day = date.getUTCDay()
  let hour = date.getUTCHours()
  let peak = day >= 1 && day <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10))
  let multiplier = peak ? 2 : 1
  return new ModelRates(0.003 * multiplier, 0.15 * multiplier, 0.60 * multiplier)
}

export type CloudRatesLookup = (baseUrl: string, model: string, at: number) => ModelRates | null

/** The known tariffs for configured cloud endpoints, keyed by endpoint and model, never by display labels. */
export function configuredCloudRates(baseUrl: string, model: string, at: number): ModelRates | null {
  if (model === 'deepseek-flash' && baseUrl.replace(/\/+$/, '') === 'https://api.deepseek.com') {
    return deepSeekFlashRates(at)
  }
  return null
}

/** Result of pricing one invocation or a set of invocations. */
export class ModelCostEstimate {
  usd: number = -1
  /** True when every invocation in this estimate had a known price (on-device is $0). */
  priced: boolean = false

  merge(other: ModelCostEstimate): void {
    if (other.priced) {
      this.usd = this.usd < 0 ? other.usd : this.usd + other.usd
    } else {
      this.priced = false
    }
  }
}

/** Prices invocations: local calls are always $0; cloud calls use the configured tariff or stay unknown. */
export class ModelPricing {
  /** Tariff snapshot taken when the run starts, so one run's calls are priced on one schedule. */
  private readonly rates: ModelRates | null
  private readonly model: string

  constructor(baseUrl: string, cloudModel: string, clock: () => number = (): number => Date.now(),
      lookup: CloudRatesLookup = configuredCloudRates) {
    this.model = cloudModel
    this.rates = lookup(baseUrl, cloudModel, clock())
  }

  cloudPriced(): boolean { return this.rates !== null }

  /** Cost for raw token counts under this pricing; -1 when the cloud tariff is unknown or tokens unknown. */
  costOfTokens(input: number, cached: number, output: number): number {
    if (input < 0 || cached < 0 || output < 0) { return -1 }
    let rates = this.rates
    if (rates === null) { return -1 }
    let usage = new TokenUsage()
    usage.inputTokens = input
    usage.cachedTokens = cached
    usage.outputTokens = output
    return rates.cost(usage)
  }

  price(invocation: ModelInvocation): ModelCostEstimate {
    let out = new ModelCostEstimate()
    if (invocation.location === 'local') {
      out.usd = 0
      out.priced = true
      return out
    }
    if (invocation.model !== this.model ||
      (invocation.usage.inputTokens === 0 && invocation.usage.outputTokens === 0)) { return out }
    let rates = this.rates
    let usd = rates === null ? -1 : rates.cost(invocation.usage)
    if (usd < 0) {
      out.usd = -1
      out.priced = false
      return out
    }
    out.usd = usd
    out.priced = true
    return out
  }

  priceAll(invocations: ModelInvocation[]): ModelCostEstimate {
    let out = new ModelCostEstimate()
    out.usd = 0
    out.priced = true
    for (let invocation of invocations) { out.merge(this.price(invocation)) }
    return out
  }
}
