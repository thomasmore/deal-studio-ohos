/** Platform-independent invocation and continuation semantics. */
import { CodeRequest, CodeResponse, CodeRequestPipelines, CodeRequestHandler, CodeRequestRouter,
  codeRequestKind } from '../codewriter/routing/CodeRequestRouter'
import { InferenceServer, InferencePrompt, InferenceOptions, InferenceSuffix } from '../harness/model/Inference'
import { OperationCancellation, OperationController, throwIfCancelled } from '../OperationCancellation'
import { CodewriterBenchmarkEnvironment } from './BenchmarkEnvironment'
import { PlanningCheckpoint, resumeWriterCheckpoint } from './PlanningCheckpoint'
import { BENCHMARK_CHECKPOINT_SCHEMA } from './BenchmarkProtocol'
import { packPrepared } from '../PreparedData'

export type BenchmarkJournal = (event: Record<string, Object>) => Promise<void>
export type BenchmarkServerFactory = (invocation: number) => InferenceServer

export class BenchmarkStats {
  requests: number = 0
  inferenceCalls: number = 0
}

/** Slots are constructed once per case. Each invocation binds its own observing server,
 * so concurrent requests cannot misattribute inference calls. */
export class BenchmarkPipelineRunner {
  readonly stats: BenchmarkStats = new BenchmarkStats()
  readonly handleCodeRequest: CodeRequestHandler

  constructor(pipelines: CodeRequestPipelines, server: BenchmarkServerFactory,
      journal: BenchmarkJournal, now: () => number, cancellation?: OperationCancellation) {
    this.handleCodeRequest = async <R extends CodeResponse>(request: CodeRequest<R>): Promise<R> => {
      throwIfCancelled(cancellation)
      let seq = this.stats.requests++
      let started = now()
      let requestEvent: Record<string, Object> = { 'event': 'code-request', 'seq': seq, 'requestKind': codeRequestKind(request), 'request': packPrepared(request) as Object }
      await journal(requestEvent)
      let observed = new BenchmarkObservedServer(server(seq), seq, this.stats, journal, now)
      try {
        let answer = await new CodeRequestRouter(observed, pipelines, cancellation).handleCodeRequest(request)
        let responseEvent: Record<string, Object> = { 'event': 'code-response', 'seq': seq, 'ms': now() - started,
          'response': packPrepared(answer) as Object, 'inferenceCalls': observed.calls }
        await journal(responseEvent)
        return answer
      } catch (e) {
        let errorEvent: Record<string, Object> = { 'event': 'code-error', 'seq': seq, 'ms': now() - started, 'error': (e as Error).message }
        await journal(errorEvent)
        throw e as Error
      }
    }
  }
}

class BenchmarkObservedServer implements InferenceServer {
  calls: number = 0
  private server: InferenceServer
  private parent: number
  private stats: BenchmarkStats
  private journal: BenchmarkJournal
  private now: () => number
  constructor(server: InferenceServer, parent: number, stats: BenchmarkStats,
      journal: BenchmarkJournal, now: () => number) {
    this.server = server
    this.parent = parent
    this.stats = stats
    this.journal = journal
    this.now = now
  }

  async complete(prefix: InferencePrompt, options: InferenceOptions, owner?: OperationCancellation): Promise<InferenceSuffix> {
    throwIfCancelled(owner)
    this.calls++
    let seq = this.stats.inferenceCalls++
    let started = this.now()
    let requestEvent: Record<string, Object> = { 'event': 'inference-request', 'seq': seq, 'requestInvocation': this.parent, 'prefix': prefix, 'options': options }
    await this.journal(requestEvent)
    try {
      let suffix = await this.server.complete(prefix, options, owner)
      let responseEvent: Record<string, Object> = { 'event': 'inference-response', 'seq': seq, 'requestInvocation': this.parent, 'ms': this.now() - started, 'suffix': suffix }
      await this.journal(responseEvent)
      return suffix
    } catch (e) {
      let errorEvent: Record<string, Object> = { 'event': 'inference-error', 'seq': seq, 'requestInvocation': this.parent, 'ms': this.now() - started, 'error': (e as Error).message }
      await this.journal(errorEvent)
      throw e as Error
    }
  }
}

export class BenchmarkOutcome {
  checkpointVerified: boolean = true
  served: boolean = false
  route: string = 'operation'
  error: string | null = null
  note: string = ''
  errors: string = ''
  requestInvocations: number = 0
  inferenceCalls: number = 0
  continuationMs: number = 0
  custom: Object | null = null
  source: string = ''
  operationResponse: Object | null = null
}

/** Replay frozen planning decisions, then run the currently configured writer.
 * Request construction and request count are not checkpoint invariants. */
export async function runBenchmarkCheckpoint(checkpoint: PlanningCheckpoint,
    environment: CodewriterBenchmarkEnvironment, runner: BenchmarkPipelineRunner,
    controller: OperationController, now: () => number): Promise<BenchmarkOutcome> {
  if (checkpoint.schema !== BENCHMARK_CHECKPOINT_SCHEMA) { throw new Error('Unsupported benchmark format') }
  let started = now()
  environment.cancelled = (): boolean => controller.isCancelled()
  environment.handleCodeRequest = runner.handleCodeRequest
  let outcome = await resumeWriterCheckpoint(checkpoint, environment, controller)
  let result = new BenchmarkOutcome()
  throwIfCancelled(controller)
  let fields = outcome as Record<string, Object> | null
  if (fields !== null) {
    let agent = fields['agent'] as Record<string, Object> | null
    result.route = typeof fields['kind'] === 'string' ? fields['kind'] as string : 'operation'
    if (agent !== undefined && agent !== null) {
      let composed = agent['composed'] as Record<string, Object> | null
      let source = composed !== null && composed !== undefined ? composed['source'] : ''
      result.source = (source || agent['source'] || '') as string
      result.served = typeof agent['vbc2'] === 'string' && (agent['vbc2'] as string).length > 0
      result.note = (agent['note'] || '') as string
      result.errors = (agent['errors'] || '') as string
      let custom = agent['custom'] as Record<string, Object> | null
      if (custom !== undefined && custom !== null) {
        let summary: Record<string, Object> = { 'attempts': custom['attempts'], 'failed': custom['failed'], 'missed': custom['missed'] }
        result.custom = summary
      }
    } else {
      result.operationResponse = packPrepared(outcome) as Object
      result.note = (fields['reason'] || '') as string
    }
  }
  result.requestInvocations = runner.stats.requests
  result.inferenceCalls = runner.stats.inferenceCalls
  result.continuationMs = now() - started
  return result
}
