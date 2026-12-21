import { UIAbility, Want, AbilityConstant, contextConstant } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { AppNavigationSession, AppRouteParams } from '../vera/AppNavigation'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { refreshForms, reconcileProject, removeWidgetState, configureCardRefreshCommittedReader, flushCardRefreshes,
  BACKGROUND_FLUSH_MS, sweepWidgetSnapshots, resolveAppRefreshTarget, configureCardRefreshAppBarrier,
  appRefreshCovers } from '../vera/FormUpdater'
import type { WidgetActionTarget } from '../vera/FormUpdater'
import { store } from '../vera/ProjectStore'
import { formBindings } from '../vera/FormBindings'
import { settings } from '../vera/SettingsStore'
import { localJev } from '../vera/harness/model/decision/LocalJev'
import { AbilityContext, requestCalendarPermissions, requestMicrophonePermission } from '../vera/VeraPermissions'
import { runProbe } from '../vera/IntentProbe'
import { runSdkProbe, requestSdkSearch } from '../vera/VeraSdkProbe'
import { requestBenchmark, runVmSafetyBenchmark } from '../vera/VeraSearchBenchmark'
import { requestSdkEval } from '../vera/VeraSdkEval'
import { setComposeEnabled, setComposePlanEnabled, setCustomSectionsEnabled } from '../vera/VeraCompose'
import { setWholeScreenEnabled } from '../vera/agent/VeraBuildRoute'
import { setSurfaceRouteEnabled } from '../vera/agent/AgentSurface'
import { setRefineEditEnabled } from '../vera/agent/AgentSectionEdit'
import { setAlignEnabled, setAlignWide } from '../vera/agent/AgentAlign'
import { loadCatalogFile } from '../vera/VeraCatalogFile'
import { startPowerKeyProbe } from '../vera/PowerKeyProbe'
import { compileVeraSource } from '../vera/VeraCompiler'
import { util } from '@kit.ArkTS'
import { enableTemplateSelect, disableTemplateSelect } from '../vera/VeraTemplateSelectFlag'
import { setFloorGainOverride } from '../vera/VeraLook3D'
import { startedByApp, presentDevParameters, describeCaller } from '../components/LaunchTrust'
import { StageTrace, StateLifecycleDiag } from '../runtime/trace/StageTrace'
import { InProcessHost } from '../runtime/InProcessHost'
import { widgetBackground, WidgetBackgroundGrant, BackgroundEvent, BackgroundOutcome } from '../runtime/WidgetBackground'
import { localModelRuntime } from '../vera/harness/model/local/LocalModel'
import { localModelConfig } from '../vera/harness/model/local/LocalModelConfig'
import { runCodewriterBenchmarksDevice } from '../vera/benchmarks/DeviceBenchmarkAdapter'
import { registerWidgetActionCall } from '../vera/WidgetActionCall'
import { setRecordBench } from '../vera/RecordBench'

const DOMAIN = 0x0000

class LaunchRoute {
  kind: string = 'home'
  projectId: string = ''
  revision: number = 0
  /** kind 'proof': the compiled program to show. */
  vbc2: string = ''
}

export default class EntryAbility extends UIAbility {
  private pendingRoute: LaunchRoute | null = null
  private lastDestination: LaunchRoute | null = null
  private launchRevision: number = 0
  private contentReady: boolean = false
  private windowStageGeneration: number = 0
  private activeWindowStage: window.WindowStage | null = null
  private routeDrainGeneration: number = -1
  private navigationSession: AppNavigationSession | null = null
  private normalLayoutFullScreen: boolean = false
  private diagnosticForegroundCount: number = 0
  private foreground: boolean = false
  private vmSafetyLaunchMode: string = 'normal'
  private vmSafetyBenchmarkActive: boolean = false
  private vmSafetyBenchmarkTimer: number = -1
  private vmSafetyBenchmarkGeneration: number = 0
  private widgetActionCleanup: (() => void) | null = null
  private uiInitialized: boolean = false
  private initialCallBackgroundPending: boolean = false
  private runtimeMaintenanceInitialized: boolean = false

  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, 'VERA', 'EntryAbility onCreate')
    const callLaunch = launchParam.launchReason === AbilityConstant.LaunchReason.CALL
    if (!callLaunch && this.vmSafetyLaunchRequested(want)) {
      const runId = this.vmSafetyRunId(want)
      this.vmSafetyLaunchMode = runId.length > 0 ? 'benchmark' : 'ignored'
      if (runId.length > 0) { this.scheduleVmSafetyBenchmark(runId) }
      return
    }
    this.initialCallBackgroundPending = callLaunch
    this.initializeRuntime(!callLaunch)
    if (!callLaunch) {
      this.initializeUi(want)
      this.navigateToProject()
    }
  }

  private initializeRuntime(runMaintenance: boolean): void {
    StateLifecycleDiag.emit('MAIN', 'CREATE')
    try {
      this.context.setOnNewWantSkipScenarios(
        contextConstant.Scenarios.SCENARIO_MOVE_MISSION_TO_FRONT |
        contextConstant.Scenarios.SCENARIO_SHOW_ABILITY |
        contextConstant.Scenarios.SCENARIO_BACK_TO_CALLER_ABILITY_WITH_RESULT
      ).catch((e: Error): void => {
        hilog.error(DOMAIN, 'VERA', 'Configure resume launch handling failed: ' + e.message)
      })
    } catch (e) {
      hilog.error(DOMAIN, 'VERA', 'Configure resume launch handling failed: ' + (e as Error).message)
    }
    // Widget launches can reach ProjectPage and refreshForms (onForeground) before Index
    // initialises storage. Both must read the real project directory.
    settings.init(this.context.filesDir)
    store.init(this.context.filesDir)
    formBindings.init(this.context.filesDir)
    AbilityContext.value = this.context
    const host = InProcessHost.get()
    configureCardRefreshCommittedReader((appId: string) => host.committedState(appId))
    configureCardRefreshAppBarrier((projectId: string): Promise<void> => host.whenAppRefreshSettled(projectId))
    host.configureAppRefreshCoverage((appId: string): Promise<boolean> => appRefreshCovers(appId))
    this.widgetActionCleanup = registerWidgetActionCall(this.callee, this.context, host)
    store.setWidgetStateRemovedListener(removeWidgetState)
    store.setLiveVersionChanged((projectId: string): void => {
      reconcileProject(projectId).catch((e: Error): void => {
        hilog.error(DOMAIN, 'VERA', 'Live-version widget reconciliation failed: ' + e.message)
      })
    })
    if (runMaintenance) { this.initializeRuntimeMaintenance() }
  }

  /**
   * Card-wide cache sweeping and reconciliation are not prerequisites for a
   * CALL-launched widget action. Defer them until the process receives UI intent.
   */
  private initializeRuntimeMaintenance(): void {
    if (this.runtimeMaintenanceInitialized) { return }
    this.runtimeMaintenanceInitialized = true
    sweepWidgetSnapshots()
  }

  private initializeUi(want?: Want): void {
    if (this.uiInitialized) { return }
    this.uiInitialized = true
    this.initialCallBackgroundPending = false
    loadCatalogFile(this.context.filesDir)
    localModelConfig.load(this.context)
    localModelRuntime.init(this.context.filesDir)
    startPowerKeyProbe()
    if (want !== undefined && !this.handleRecordBench(want, true)) {
      this.extractProjectId(want)
      this.extractDevParameters(want)
    }
    if (settings.useLocalSelector()) { localJev.prepare() }
    this.fetchLocalModel()
  }

  onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, 'VERA', 'EntryAbility onNewWant')
    if (launchParam.launchReason === AbilityConstant.LaunchReason.CALL) { return }
    this.initializeRuntimeMaintenance()
    if (this.vmSafetyLaunchMode !== 'normal' || this.vmSafetyLaunchRequested(want)) {
      const runId = this.vmSafetyRunId(want)
      if (runId.length > 0) {
        if (this.vmSafetyLaunchMode === 'benchmark' && !this.vmSafetyBenchmarkActive) {
          this.scheduleVmSafetyBenchmark(runId)
        } else {
          hilog.info(DOMAIN, 'VERA', 'VERA-P2 %{public}s', JSON.stringify({
            protocol: 2, runId: runId, event: 'end', outcome: 'busy', restartRequired: this.vmSafetyLaunchMode !== 'benchmark'
          }))
        }
      }
      return
    }
    if (!this.uiInitialized) {
      this.initializeUi(want)
    } else {
      if (this.handleRecordBench(want, false)) { return }
      this.extractProjectId(want)
      this.extractDevParameters(want)
    }
    this.navigateToProject()
  }

  private vmSafetyLaunchRequested(want: Want): boolean {
    if (startedByApp(want) || want.parameters === null || want.parameters === undefined) { return false }
    return Object.keys(want.parameters).indexOf('veraVmSafetyBenchmark') >= 0
  }

  private vmSafetyRunId(want: Want): string {
    if (!this.vmSafetyLaunchRequested(want)) { return '' }
    const runId = (want.parameters as Record<string, Object>)['veraVmSafetyBenchmark']
    return typeof runId === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(runId) && runId.trim() === runId ? runId : ''
  }

  private scheduleVmSafetyBenchmark(runId: string): void {
    const generation = ++this.vmSafetyBenchmarkGeneration
    this.vmSafetyBenchmarkActive = true
    this.vmSafetyBenchmarkTimer = setTimeout(async (): Promise<void> => {
      this.vmSafetyBenchmarkTimer = -1
      if (this.vmSafetyLaunchMode !== 'benchmark' || this.vmSafetyBenchmarkGeneration !== generation) { return }
      try {
        store.init(this.context.filesDir)
        await runVmSafetyBenchmark(runId, (): boolean =>
          this.vmSafetyLaunchMode === 'benchmark' && this.vmSafetyBenchmarkGeneration === generation)
      } catch {
        hilog.error(DOMAIN, 'VERA', 'VERA-P2 %{public}s', JSON.stringify({
          protocol: 2, runId: runId, event: 'end', outcome: 'failed'
        }))
      } finally {
        if (this.vmSafetyBenchmarkGeneration === generation) { this.vmSafetyBenchmarkActive = false }
      }
    }, 1500)
  }

  /** A benchmark launch only selects an arm; it never opens or closes a page or applies other launch parameters. */
  private handleRecordBench(want: Want, coldStart: boolean): boolean {
    if (want.parameters === null || want.parameters === undefined || startedByApp(want)) { return false }
    const value = (want.parameters as Record<string, Object>)['recordBench']
    if (value === undefined || value === null) { return false }
    if (typeof value !== 'string' || (value !== 'B' && value !== 'C' && value !== 'D' && value !== 'off')) {
      hilog.warn(DOMAIN, 'VERA', 'VERA-RECORD-BENCH expected B, C, D or off')
      return true
    }
    if (!coldStart) {
      const stack = this.navigationSession?.pathStack
      if (this.pendingRoute !== null || stack === null || stack === undefined ||
        stack.size() !== 1 || stack.getAllPathName()[0] !== 'library') {
        hilog.warn(DOMAIN, 'VERA', 'VERA-RECORD-BENCH return to App creation home before changing arms')
        return true
      }
    }
    setRecordBench(value)
    hilog.info(DOMAIN, 'VERA', 'VERA-RECORD-BENCH arm ' + value)
    return true
  }

  /**
   * The development launch parameters (keys, server address, probes, benchmarks and
   * behaviour flags, all given as `hdc shell aa start ... --ps name value`) are applied
   * only when no app started this ability. The ability is exported, so any app could
   * otherwise set the server the generated bytecode is fetched from, replace the keys,
   * or run a system-API probe with this app's permissions. The ability manager writes
   * the caller's identity into want.parameters and replaces whatever a caller puts
   * there (see LaunchTrust.ets); a native caller such as the shell has none.
   *
   * The navigation parameters (projectId, launchMode, veraRun) are not affected: the
   * launcher, the widget and shortcuts send those.
   */
  private extractDevParameters(want: Want): void {
    const present: string[] = presentDevParameters(want)
    if (startedByApp(want)) {
      if (present.length > 0) {
        hilog.warn(DOMAIN, 'VERA', 'Ignored development launch parameters (' + present.join(', ') +
          ') from an app caller: ' + describeCaller(want))
      }
      return
    }
    if (present.length > 0) {
      hilog.info(DOMAIN, 'VERA', 'Development launch parameters from a native caller: ' + describeCaller(want))
    }

    if (want.parameters === null || want.parameters === undefined) { return }

    if (present.indexOf('veraVmSafetyBenchmark') >= 0) { return }

    this.extractApiKey(want)
    this.extractApiBase(want)
    this.extractApiModel(want)
    this.extractSelectorKey(want)
    this.extractJevProxy(want)
    let localSelector = want.parameters === undefined || want.parameters === null ? undefined :
      (want.parameters as Record<string, Object>)['localJev']
    if (localSelector === '1' || localSelector === '0') {
      settings.setLocalSelector(localSelector === '1')
      if (settings.useLocalSelector()) { localJev.prepare() }
      hilog.info(DOMAIN, 'VERA', 'Local Jev experimental mode: ' + String(settings.useLocalSelector()))
    }
    this.extractLocalModel(want)
    this.extractExaKey(want)
    this.extractReasoningEffort(want)
    this.extractProbe(want)
    this.extractSdkProbe(want)
    this.extractSdkSearchProbe(want)
    this.extractBenchmark(want)
    this.extractSdkEval(want)
    this.extractCompose(want)
    this.extractTemplateSelect(want)
    this.extractProof(want)
    this.extractWorldFloorGain(want)
    this.extractTrace(want)
    let codewriterRelay = (want.parameters as Record<string, Object>)['codewriterBenchmarks']
    if (typeof codewriterRelay === 'string') {
      runCodewriterBenchmarksDevice(codewriterRelay, this.context.resourceManager).catch((e: Error): void => {
        hilog.error(DOMAIN, 'VERA', 'Codewriter benchmarks launch failed: ' + e.message)
      })
    }
  }

  /**
   * Development only: used to set tracing mode need for data flow debugging
   */
  private extractTrace(want: Want): void {
    const trace = (want.parameters as Record<string, Object>)['stageTrace']
    if (typeof trace !== 'string' || trace.trim().length === 0) { return }
    if (trace === '1' || trace === '0') { StageTrace.configure(trace === '1') }
  }

  /**
   * Development only: runs a hand-written program, so a change to the renderer can be looked at on the phone
   * without waiting for a generation to happen to contain it:
   *
   *   hdc shell aa start -a EntryAbility -b com.vera.probe.dyn --ps proofSource $(base64 -w0 proof.vera)
   *
   * The source is compiled here and opened in the runner on top of whatever is on screen, with no saved state.
   * A source that does not compile is logged (VERA-PROOF) and nothing opens.
   */
  private extractProof(want: Want): void {
    let encoded = (want.parameters as Record<string, Object>)['proofSource']
    if (typeof encoded !== 'string' || encoded.trim().length === 0) { return }
    try {
      let bytes = new util.Base64Helper().decodeSync(encoded.trim())
      let source = util.TextDecoder.create('utf-8').decodeToString(bytes)
      let vbc2 = compileVeraSource(source, 'proof').vbc2
      this.queueRoute('proof', '')
      this.pendingRoute!.vbc2 = vbc2
      hilog.info(DOMAIN, 'VERA', 'VERA-PROOF compiled ' + source.length.toString() + ' chars')
    } catch (e) {
      hilog.error(DOMAIN, 'VERA', 'VERA-PROOF failed: ' + (e as Error).message)
    }
  }

  /**
   * Accepts the cloud API key as a launch parameter, so it never has to be typed
   * on the phone. `deepseekKey` is the historical name (DeepSeek is the default
   * provider); `cloudKey` is the provider-neutral alias for when it is not:
   *
   *   hdc shell aa start -a EntryAbility -b com.vera.probe.dyn \
   *     --ps deepseekKey sk-...
   *   hdc shell aa start -a EntryAbility -b com.vera.probe.dyn \
   *     --ps cloudKey sk-... --ps apiBase https://api.openai.com/v1 --ps apiModel gpt-4o
   *
   * The key itself is never logged -- only the fact that one arrived.
   */
  private extractApiKey(want: Want): void {
    let params = want.parameters as Record<string, Object>
    let key = params['deepseekKey']
    if (key === null || key === undefined || typeof key !== 'string') {
      // Provider-neutral alias; whichever arrives is the same stored key.
      let alt = params['cloudKey']
      if (alt !== null && alt !== undefined && typeof alt === 'string') { key = alt }
    }
    if (key === null || key === undefined || typeof key !== 'string') { return }
    let text = (key as string).trim()
    if (text.length === 0) { return }
    settings.init(this.context.filesDir)
    settings.setApiKey(text)
    hilog.info(DOMAIN, 'VERA', 'Cloud API key updated from launch parameter')
  }

  /**
   * The cloud provider's chat-completions base URL, given the same way as the
   * key. The engine appends /chat/completions itself, so this is the prefix up
   * to that:
   *
   *     --ps apiBase https://api.openai.com/v1
   *
   * Omitted, the default is DeepSeek's. Persisted, so a provider switch survives
   * a restart. The request dialect follows the endpoint/model
   * (SettingsStore.cloudDialect): DeepSeek fields for DeepSeek, `enable_thinking`
   * for DashScope/Alibaba/GLM, and standard OpenAI fields otherwise.
   */
  private extractApiBase(want: Want): void {
    let params = want.parameters as Record<string, Object>
    let url = params['apiBase']
    if (url === null || url === undefined || typeof url !== 'string') { return }
    let text = (url as string).trim()
    if (text.length === 0) { return }
    settings.init(this.context.filesDir)
    settings.setBaseUrl(text)
    hilog.info(DOMAIN, 'VERA', 'API base URL updated from launch parameter')
  }

  /**
   * The model name sent in the chat-completions `model` field, given the same
   * way:
   *
   *     --ps apiModel gpt-4o
   *
   * Omitted, the default is the DeepSeek model. Persisted alongside the base URL
   * so a provider switch carries its model with it.
   */
  private extractApiModel(want: Want): void {
    let params = want.parameters as Record<string, Object>
    let model = params['apiModel']
    if (model === null || model === undefined || typeof model !== 'string') { return }
    let text = (model as string).trim()
    if (text.length === 0) { return }
    settings.init(this.context.filesDir)
    settings.setModel(text)
    hilog.info(DOMAIN, 'VERA', 'API model updated from launch parameter')
  }

  /**
   * The TypeSafe key for the intent selection step, given the same way:
   *     --ps typesafeKey ...
   *
   * Optional: without it every intent in the catalogue goes into the prompt.
   */
  /**
   * The Exa key for the chat's web search, given the same way:
   *     --ps exaKey ...
   *
   * Optional: without it the chat assistant has no search tool. Never logged.
   */
  private extractExaKey(want: Want): void {
    let params = want.parameters as Record<string, Object>
    let key = params['exaKey']
    if (key === null || key === undefined || typeof key !== 'string') { return }
    let text = (key as string).trim()
    if (text.length === 0) { return }
    settings.init(this.context.filesDir)
    settings.setExaKey(text)
    hilog.info(DOMAIN, 'VERA', 'Exa key updated from launch parameter')
  }

  /**
   * How hard the model reasons before a generation, given the same way:
   *     --ps reasoningEffort low
   *
   * DeepSeek has three levels, low, high and max; it accepts other names as
   * aliases (minimal = low; medium, xhigh = high; ultra = max), and its own
   * default is high. `default` goes back to the app's own,
   * DEFAULT_REASONING_EFFORT. Kept across restarts, like the keys, so a
   * benchmark can switch it without a rebuild.
   */
  private extractReasoningEffort(want: Want): void {
    let params = want.parameters as Record<string, Object>
    let value = params['reasoningEffort']
    if (value === null || value === undefined || typeof value !== 'string') { return }
    let text = (value as string).trim()
    if (text.length === 0) { return }
    settings.init(this.context.filesDir)
    settings.setReasoningEffort(text === 'default' ? '' : text)
    hilog.info(DOMAIN, 'VERA', 'reasoning effort set to ' + settings.getReasoningEffort())
  }

  private extractSelectorKey(want: Want): void {
    let params = want.parameters as Record<string, Object>
    let key = params['typesafeKey']
    if (key === null || key === undefined || typeof key !== 'string') { return }
    let text = (key as string).trim()
    if (text.length === 0) { return }
    settings.init(this.context.filesDir)
    settings.setSelectorKey(text)
    hilog.info(DOMAIN, 'VERA', 'TypeSafe key updated from launch parameter')
  }

  /**
   * Development only: the lit floor's gain in ui.World scenes (VeraLook3D.FLOOR_LIGHT_GAIN) for calibrating on the phone:
   *     --ps worldFloorGain 1.55
   * Not stored: it lasts until the process ends.
   */
  private extractWorldFloorGain(want: Want): void {
    if (want.parameters === null || want.parameters === undefined) { return }
    let params = want.parameters as Record<string, Object>
    let v = params['worldFloorGain']
    if (v === null || v === undefined) { return }
    let g = typeof v === 'number' ? (v as number) : Number((v as string).trim())
    setFloorGainOverride(g)
    hilog.info(DOMAIN, 'VERA', 'World floor gain override ' + g.toString())
  }

  /**
   * Whether the composer's selector calls route through the on-device cloud
   * proxy (JevProxy.ets) instead of TypeSafe, given the same way as the key:
   *     --ps jevProxy 1
   * A flag, not a URL: the translation runs in-process, so the cloud
   * base/model/key come from the existing apiBase/apiModel/cloudKey settings.
   * Optional: without it the selector calls go to TypeSafe directly.
   */
  private extractJevProxy(want: Want): void {
    let params = want.parameters as Record<string, Object>
    let url = params['jevProxy']
    if (url === null || url === undefined || typeof url !== 'string') { return }
    let text = (url as string).trim()
    if (text.length === 0) { return }
    settings.init(this.context.filesDir)
    settings.setJevProxy(text)
    hilog.info(DOMAIN, 'VERA', 'Jev proxy flag updated from launch parameter')
  }

  /**
   * Whether every model request is answered on the phone (LocalModel.ets) instead of by the cloud:
   *     --ps localModel 1      (and --ps localModel 0 to go back)
   * Kept like the others. The first time it is on, the model file is downloaded (fetchLocalModel).
   */
  private extractLocalModel(want: Want): void {
    let v = (want.parameters as Record<string, Object>)['localModel']
    if (typeof v !== 'string' || (v as string).trim().length === 0) { return }
    let on = (v as string).trim() === '1'
    settings.init(this.context.filesDir)
    settings.setLocalModel(on)
    hilog.info(DOMAIN, 'VERA', 'On-device model ' + (on ? 'on' : 'off') + ' from launch parameter')
    if (!on) { localModelRuntime.release((): boolean => settings.useLocalModel()) }
    this.fetchLocalModel()
  }

  /** While the on-device model is on and its file is not here yet, it is downloaded once in the background. */
  private fetchLocalModel(): void {
    settings.init(this.context.filesDir)
    if (!settings.useLocalModel() || localModelRuntime.present()) { return }
    localModelRuntime.download(this.context, (status: string): void => { hilog.info(DOMAIN, 'VERA', status) })
  }

  /**
   * Development only: calls one intent named on the command line, so a
   * candidate row can be tried before it is written into the catalogue. See
   * IntentProbe.ets for what it takes and why it lives here.
   *
   * Applied only for a native caller such as `hdc shell aa start` (extractDevParameters).
   */
  private extractProbe(want: Want): void {
    let params = want.parameters as Record<string, Object>
    let target = params['probeTarget']
    if (target === null || target === undefined || typeof target !== 'string') { return }
    let payload = params['probeParams']
    let mode = params['probeMode']
    runProbe((target as string).trim(),
      payload !== null && payload !== undefined && typeof payload === 'string' ? (payload as string) : '',
      mode !== null && mode !== undefined && typeof mode === 'string' ? (mode as string) : 'background')
  }

  /**
   * Development only, same shape as extractProbe: calls one sdk.call target
   * directly against VeraSdkBackend.ets's ADAPTERS, so a new adapter can be
   * tried without going through a real generation. See VeraSdkProbe.ets.
   *
   * Applied only for a native caller such as `hdc shell aa start` (extractDevParameters).
   */
  private extractSdkProbe(want: Want): void {
    let params = want.parameters as Record<string, Object>
    let target = params['probeSdkTarget']
    if (target === null || target === undefined || typeof target !== 'string') { return }
    let payload = params['probeSdkParams']
    runSdkProbe((target as string).trim(),
      payload !== null && payload !== undefined && typeof payload === 'string' ? (payload as string) : '')
  }

  /**
   * Development only: runs find_sdk_function's own embedding search for one
   * `need` string, so a ranking change can be checked without a real
   * generation. Only sets a flag here, same reasoning as extractBenchmark --
   * the search is ready only after GeneratePage.ets's own resource loading
   * started it. See VeraSdkProbe.ets.
   */
  private extractSdkSearchProbe(want: Want): void {
    let params = want.parameters as Record<string, Object>
    let need = params['probeSdkSearch']
    if (need === null || need === undefined || typeof need !== 'string') { return }
    requestSdkSearch((need as string).trim())
  }

  /**
   * Development only, same shape as extractProbe: requests the search
   * timing benchmark (VeraSearchBenchmark.ets) on this launch --
   *
   *   hdc shell aa start -a EntryAbility -b com.vera.probe.dyn \
   *     --ps veraBenchmark 1
   *
   * Only sets a flag here, not run directly: the benchmark needs the search
   * ready, which only happens after GeneratePage.ets's own resource loading,
   * not at this point.
   * GeneratePage.ensureEmbeddingsReady() is what actually calls
   * runSearchBenchmark(), once ready.
   */
  private extractBenchmark(want: Want): void {
    let params = want.parameters as Record<string, Object>
    let flag = params['veraBenchmark']
    if (flag === null || flag === undefined) { return }
    requestBenchmark()
    hilog.info(DOMAIN, 'VERA', 'VERA-BENCH requested from launch parameter')
  }

  /**
   * Development only: dumps find_sdk_function's embedding rankings for the
   * gold `need` strings (VeraSdkEval.ets). Sets a flag here, same as
   * extractBenchmark; GeneratePage.ets runs it once the search is ready.
   *
   *   hdc shell aa start -a EntryAbility -b com.vera.probe.dyn --ps veraSdkEval 1
   */
  private extractSdkEval(want: Want): void {
    let params = want.parameters as Record<string, Object>
    let flag = params['veraSdkEval']
    if (flag === null || flag === undefined) { return }
    requestSdkEval()
    hilog.info(DOMAIN, 'VERA', 'VERA-SDKEVAL requested from launch parameter')
  }

  private extractCompose(want: Want): void {
    let params = want.parameters as Record<string, Object>
    let flag = params['veraCompose']
    if (flag !== null && flag !== undefined) {
      let text = String(flag).trim()
      setComposeEnabled(!(text === '0' || text === 'false' || text === 'off'))
      hilog.info(DOMAIN, 'VERA', 'VERA-COMPOSE ' + text + ' from launch parameter')
    }
    let plan = params['veraComposePlan']
    if (plan !== null && plan !== undefined) {
      let text = String(plan).trim()
      setComposePlanEnabled(!(text === '0' || text === 'false' || text === 'off'))
      hilog.info(DOMAIN, 'VERA', 'VERA-COMPOSE plan ' + text + ' from launch parameter')
    }
    let custom = params['veraCustom']
    if (custom !== null && custom !== undefined) {
      let text = String(custom).trim()
      setCustomSectionsEnabled(!(text === '0' || text === 'false' || text === 'off'))
      hilog.info(DOMAIN, 'VERA', 'VERA-COMPOSE custom sections ' + text + ' from launch parameter')
    }
    let align = params['veraAlign']
    if (align !== null && align !== undefined) {
      let text = String(align).trim()
      setAlignEnabled(!(text === '0' || text === 'false' || text === 'off'))
      setAlignWide(text === 'wide')
      hilog.info(DOMAIN, 'VERA', 'VERA-ROUTE align ' + text + ' from launch parameter')
    }
    let whole = params['veraWhole']
    if (whole !== null && whole !== undefined) {
      let text = String(whole).trim()
      setWholeScreenEnabled(!(text === '0' || text === 'false' || text === 'off'))
      hilog.info(DOMAIN, 'VERA', 'VERA-ROUTE whole screen ' + text + ' from launch parameter')
    }
    let surface = params['veraSurface']
    if (surface !== null && surface !== undefined) {
      let text = String(surface).trim()
      setSurfaceRouteEnabled(!(text === '0' || text === 'false' || text === 'off'))
      hilog.info(DOMAIN, 'VERA', 'VERA-ROUTE surface ' + text + ' from launch parameter')
    }
    let refineEdit = params['veraRefineEdit']
    if (refineEdit !== null && refineEdit !== undefined) {
      let text = String(refineEdit).trim()
      setRefineEditEnabled(!(text === '0' || text === 'false' || text === 'off'))
      hilog.info(DOMAIN, 'VERA', 'VERA-ROUTE refine by edits ' + text + ' from launch parameter')
    }
  }

  /**
   * Jev's structural edits of a composed screen are on by default (VeraTemplateSelectFlag.ets); `--ps veraTemplateSelect 0`
   * switches them off for this session so a refine can be compared with the plain model refine. They also
   * need the TypeSafe key (extractSelectorKey).
   */
  private extractTemplateSelect(want: Want): void {
    let params = want.parameters as Record<string, Object>
    let flag = params['veraTemplateSelect']
    if (flag === null || flag === undefined) { return }
    let text = String(flag).trim()
    if (text === '0' || text === 'false' || text === 'off') {
      disableTemplateSelect()
      hilog.info(DOMAIN, 'VERA', 'VERA-TEMPLATE-SELECT disabled from launch parameter')
    } else {
      enableTemplateSelect()
      hilog.info(DOMAIN, 'VERA', 'VERA-TEMPLATE-SELECT enabled from launch parameter')
    }
  }

  private extractProjectId(want: Want): void {
    if (want.parameters !== null && want.parameters !== undefined) {
      let params = want.parameters as Record<string, Object>
      let formId = params['veraFormId']
      if (typeof formId === 'string' && formId.length > 0) {
        // An unbound live widget's tap: choose the project it shows.
        this.queueRoute('form', formId)
        return
      }
      let id = params['projectId']
      if (typeof id === 'string' && id.trim().length > 0) {
        // A home-screen shortcut runs the project on its own; a widget row (veraRun=1) opens the project and runs its latest
        // version on top of it, or leaves the project open when no version can run.
        let kind = params['launchMode'] === 'runLatest' ? 'shortcut' : (params['veraRun'] === '1' ? 'run' : 'project')
        this.queueRoute(kind, id.trim())
        hilog.info(DOMAIN, 'VERA', 'Launch with projectId: ' + id.trim())
        return
      }
    }
    let homeAction = want.action === 'ohos.want.action.home' || want.action === 'action.system.home'
    let homeEntity = want.entities !== null && want.entities !== undefined &&
      want.entities.indexOf('entity.system.home') >= 0
    let emptyAction = want.action === null || want.action === undefined || want.action.length === 0
    let emptyEntities = want.entities === null || want.entities === undefined || want.entities.length === 0
    let emptyParameters = want.parameters === null || want.parameters === undefined ||
      Object.keys(want.parameters).length === 0
    if (homeAction || homeEntity || (emptyAction && emptyEntities && emptyParameters)) {
      this.queueRoute('home', '')
    }
  }

  private queueRoute(kind: string, projectId: string): void {
    let request = new LaunchRoute()
    request.kind = kind
    request.projectId = projectId
    request.revision = ++this.launchRevision
    this.pendingRoute = request
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    if (this.vmSafetyLaunchMode !== 'normal') { return }
    hilog.info(DOMAIN, 'VERA', 'EntryAbility onWindowStageCreate')
    this.initializeRuntimeMaintenance()
    this.initializeUi()
    this.contentReady = false
    let generation = ++this.windowStageGeneration
    this.activeWindowStage = windowStage
    this.routeDrainGeneration = -1
    this.navigationSession?.invalidate()
    let session = new AppNavigationSession()
    session.onReady = (): void => {
      if (generation !== this.windowStageGeneration) { return }
      this.navigateToProject()
    }
    session.onProjectRefresh = (projectId: string, isCurrent: () => boolean): void => {
      InProcessHost.get().postAppRefresh(projectId,
        (): Promise<WidgetActionTarget | null> => resolveAppRefreshTarget(projectId, isCurrent), isCurrent)
    }
    this.navigationSession = session
    session.setForeground(this.foreground)
    let storage = new LocalStorage()
    storage.setOrCreate('navigationSession', session)
    this.normalLayoutFullScreen = false
    if (this.pendingRoute === null && this.lastDestination !== null) {
      this.queueRoute(this.lastDestination.kind, this.lastDestination.projectId)
      this.pendingRoute!.vbc2 = this.lastDestination.vbc2
    }
    try {
      this.normalLayoutFullScreen = windowStage.getMainWindowSync().getWindowProperties().isLayoutFullScreen
    } catch (e) {
      hilog.error(DOMAIN, 'VERA', 'Read normal window layout failed: ' + (e as Error).message)
    }
    try {
      requestCalendarPermissions(this.context).then((): void => {
        if (generation !== this.windowStageGeneration) { return }
        requestMicrophonePermission(this.context).catch((e: Error): void => {
          hilog.error(DOMAIN, 'VERA', 'Microphone permission request failed: ' + e.message)
        })
      }).catch((e: Error): void => {
        hilog.error(DOMAIN, 'VERA', 'Calendar permission request failed: ' + e.message)
      })
    } catch (e) {
      hilog.error(DOMAIN, 'VERA', 'Permission request failed: ' + (e as Error).message)
    }
    try {
      windowStage.loadContent('pages/AppShell', storage, (err): void => {
        if (generation !== this.windowStageGeneration) { return }
        if (err?.code) {
          hilog.error(DOMAIN, 'VERA', 'loadContent failed')
          return
        }
        hilog.info(DOMAIN, 'VERA', 'loadContent ok')
        this.contentReady = true
        if (this.pendingRoute === null) { this.queueRoute('home', '') }
        this.navigateToProject()
      })
    } catch (e) {
      hilog.error(DOMAIN, 'VERA', 'loadContent failed: ' + (e as Error).message)
    }
  }

  private routeIsCurrent(generation: number, revision: number): boolean {
    return this.contentReady && this.activeWindowStage !== null && this.navigationSession?.pathStack !== null &&
      this.navigationSession?.pathStack !== undefined &&
      generation === this.windowStageGeneration && revision === this.launchRevision
  }

  private async applyWindowMode(mainWindow: window.Window, isolated: boolean,
    generation: number, revision: number): Promise<void> {
    if (!this.routeIsCurrent(generation, revision)) { return }
    try {
      await mainWindow.setWindowLayoutFullScreen(isolated ? true : this.normalLayoutFullScreen)
    } catch (e) {
      hilog.error(DOMAIN, 'VERA', 'Set window layout failed: ' + (e as Error).message)
    }
    if (!this.routeIsCurrent(generation, revision)) { return }
    try {
      if (isolated) {
        await mainWindow.setWindowSystemBarEnable([])
      } else {
        await mainWindow.setWindowSystemBarEnable(['status', 'navigation'])
      }
    } catch (e) {
      hilog.error(DOMAIN, 'VERA', 'Set window system bars failed: ' + (e as Error).message)
    }
    if (!this.routeIsCurrent(generation, revision)) { return }
  }

  private navigateToProject(): void {
    if (this.vmSafetyLaunchMode !== 'normal') { return }
    let generation = this.windowStageGeneration
    if (!this.contentReady || this.activeWindowStage === null || this.pendingRoute === null ||
      this.navigationSession === null || this.navigationSession.pathStack === null ||
      this.routeDrainGeneration === generation) { return }
    this.routeDrainGeneration = generation
    this.drainRoutes(this.activeWindowStage, generation).catch((e: Error): void => {
      hilog.error(DOMAIN, 'VERA', 'Route drain failed: ' + e.message)
    }).finally((): void => {
      if (generation !== this.windowStageGeneration) { return }
      this.routeDrainGeneration = -1
      if (this.pendingRoute !== null) { this.navigateToProject() }
    })
  }

  private async drainRoutes(windowStage: window.WindowStage, generation: number): Promise<void> {
    while (this.contentReady && generation === this.windowStageGeneration && this.pendingRoute !== null) {
      let request = this.pendingRoute
      try {
        let mainWindow = windowStage.getMainWindowSync()
        let ui = mainWindow.getUIContext()
        let session = this.navigationSession
        if (session === null || session.pathStack === null) { return }
        let pathStack = session.pathStack
        let paths: NavPathInfo[] = []
        let isolated = request.kind === 'shortcut'
        let missingProject = false
        if (request.kind === 'proof') {
          let p = new AppRouteParams()
          p.vbc2 = request.vbc2
          paths.push({ name: 'runner', param: p })
        } else if (request.kind === 'form') {
          // A card with no app yet: the page that binds one to it.
          let p = new AppRouteParams()
          p.formId = request.projectId
          paths.push({ name: 'widgetBind', param: p })
        } else if (request.kind !== 'home') {
          store.init(this.context.filesDir)
          let project = store.getProject(request.projectId)
          missingProject = project === null
          if (isolated) {
            let p = new AppRouteParams()
            p.shortcutMode = 'true'
            if (project === null) {
              p.launchError = 'Mini-app no longer exists.'
            } else {
              p.projectId = request.projectId
              let version = store.getLatestRunnableVersion(request.projectId)
              if (version === null) {
                p.launchError = 'Run is unavailable: no version has compiled code.'
              } else {
                p.versionId = version.id
                p.vbc2 = version.vbc2
              }
            }
            paths = [{ name: 'isolatedRunner', param: p }]
          } else if (project !== null) {
            let p = new AppRouteParams()
            p.projectId = request.projectId
            paths.push({ name: 'project', param: p })
            if (request.kind === 'run') {
              let version = store.getLatestRunnableVersion(request.projectId)
              if (version !== null) {
                let run = new AppRouteParams()
                run.projectId = request.projectId
                run.versionId = version.id
                run.vbc2 = version.vbc2
                paths.push({ name: 'runner', param: run })
              }
            }
          }
        }
        if (!this.routeIsCurrent(generation, request.revision)) { continue }
        if (missingProject && !isolated && pathStack.size() > 0) {
          this.pendingRoute = null
          ui.getPromptAction().showToast({ message: 'Mini-app no longer exists.' })
          continue
        }
        await this.applyWindowMode(mainWindow, isolated, generation, request.revision)
        if (!this.routeIsCurrent(generation, request.revision)) { continue }
        if (this.navigationSession !== session || session.pathStack !== pathStack) { return }

        let replaceRoot = request.kind === 'home' || isolated ||
          pathStack.getAllPathName().indexOf('isolatedRunner') >= 0
        let previousSize = pathStack.size()

        if (replaceRoot) {
          pathStack.clear(false)
        }
        try {
          if (!isolated && pathStack.size() === 0) {
            pathStack.pushPath({ name: 'library', param: new AppRouteParams() }, false)
          }
          for (let path of paths) {
            pathStack.pushPath(path, false)
          }
        } catch (e) {
          if (!replaceRoot) {
            if (previousSize > 0) {
              pathStack.popToIndex(previousSize - 1, false)
            } else {
              pathStack.clear(false)
            }
          }
          throw (e as Error)
        }

        if (missingProject && !isolated) {
          let fallback = new LaunchRoute()
          fallback.revision = request.revision
          this.lastDestination = fallback
        } else {
          this.lastDestination = request
        }
        this.pendingRoute = null
        if (missingProject && !isolated) {
          ui.getPromptAction().showToast({ message: 'Mini-app no longer exists.' })
        }
      } catch (e) {
        hilog.error(DOMAIN, 'VERA', 'Navigate launch route failed: ' + (e as Error).message)
        if (!this.routeIsCurrent(generation, request.revision)) { continue }
        this.pendingRoute = null
        let pathStack = this.navigationSession?.pathStack
        if (pathStack !== null && pathStack !== undefined && pathStack.size() === 0) {
          pathStack.pushPath({ name: 'library', param: new AppRouteParams() }, false)
          let fallback = new LaunchRoute()
          fallback.revision = request.revision
          this.lastDestination = fallback
        }
      }
    }
  }

  private invalidateWindowStage(): void {
    this.windowStageGeneration++
    this.contentReady = false
    this.navigationSession?.invalidate()
    this.navigationSession = null
    this.activeWindowStage = null
    this.routeDrainGeneration = -1
    if (this.pendingRoute === null && this.lastDestination !== null) {
      this.queueRoute(this.lastDestination.kind, this.lastDestination.projectId)
      this.pendingRoute!.vbc2 = this.lastDestination.vbc2
    }
  }

  onDestroy(): void {
    setRecordBench('')
    this.widgetActionCleanup?.()
    this.widgetActionCleanup = null
    if (this.vmSafetyLaunchMode !== 'normal') {
      this.vmSafetyLaunchMode = 'destroyed'
      this.vmSafetyBenchmarkGeneration++
      this.vmSafetyBenchmarkActive = false
      if (this.vmSafetyBenchmarkTimer !== -1) {
        clearTimeout(this.vmSafetyBenchmarkTimer)
        this.vmSafetyBenchmarkTimer = -1
      }
      return
    }
    this.invalidateWindowStage()
    this.launchRevision++
    this.pendingRoute = null
    this.lastDestination = null
    hilog.info(DOMAIN, 'VERA', 'EntryAbility onDestroy')
  }

  onWindowStageDestroy(): void {
    if (this.vmSafetyLaunchMode !== 'normal') { return }
    this.invalidateWindowStage()
    hilog.info(DOMAIN, 'VERA', 'EntryAbility onWindowStageDestroy')
  }

  onForeground(): void {
    if (this.vmSafetyLaunchMode !== 'normal') { return }
    this.initializeRuntimeMaintenance()
    this.initialCallBackgroundPending = false
    this.diagnosticForegroundCount++
    StateLifecycleDiag.emit('MAIN', 'FOREGROUND')
    hilog.info(DOMAIN, 'VERA', 'EntryAbility onForeground')
    AppStorage.setOrCreate('veraForeground', true)
    AppStorage.setOrCreate('veraResume', Date.now())
    this.foreground = true
    this.navigationSession?.setForeground(true)
    refreshForms()
  }

  private async checkpointBackground(): Promise<void> {
    const operation = StateLifecycleDiag.operation()
    const started = StateLifecycleDiag.now()
    const foregroundCount = this.diagnosticForegroundCount
    try {
      await widgetBackground.checkpoint(async (grant: WidgetBackgroundGrant | null): Promise<void> => {
        try {
          await InProcessHost.get().checkpointBackground()
        } finally {
          const budget = grant === null ? BACKGROUND_FLUSH_MS : Math.min(BACKGROUND_FLUSH_MS, grant.remainingMs())
          try { await flushCardRefreshes(budget) }
          catch {
            try { hilog.error(DOMAIN, 'VERA', 'Background widget flush failed') } catch {}
          }
        }
      }, (event: BackgroundEvent, outcome: BackgroundOutcome, expired?: boolean): void => {
        if (event === 'BG_BEGIN') {
          StateLifecycleDiag.emit('MAIN', event, operation)
        } else {
          StateLifecycleDiag.emit('MAIN', event, operation, outcome, StateLifecycleDiag.elapsed(started),
            this.diagnosticForegroundCount !== foregroundCount, undefined, expired)
        }
      })
    } catch {
      try { hilog.error(DOMAIN, 'VERA', 'Background state checkpoint failed') } catch {}
    }
  }

  onBackground(): void {
    if (this.vmSafetyLaunchMode !== 'normal') { return }
    hilog.info(DOMAIN, 'VERA', 'EntryAbility onBackground')
    AppStorage.setOrCreate('veraForeground', false)
    this.foreground = false
    this.navigationSession?.setForeground(false)
    if (this.initialCallBackgroundPending) {
      this.initialCallBackgroundPending = false
      return
    }
    this.checkpointBackground()
  }
}
