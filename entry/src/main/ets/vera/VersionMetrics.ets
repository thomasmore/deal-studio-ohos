/** Persisted model-usage metrics for a version or page session. */
export class VersionMetrics {
  provider: string = ''
  model: string = ''
  elapsedMs: number = 0
  runs: number = 0
  attempts: number = 0
  inputTokens: number = -1
  cacheHitTokens: number = -1
  outputTokens: number = -1
  estimatedUsd: number = -1
  partial: boolean = true
}
