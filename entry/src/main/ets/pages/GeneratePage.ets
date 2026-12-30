import { copyText } from '../components/Clipboard'
import { common } from '@kit.AbilityKit'
import { KeyboardAvoidMode, window } from '@kit.ArkUI'
import { Version, store } from '../vera/ProjectStore'
import { VersionMetrics } from '../vera/VersionMetrics'
import { AppRouteParams, returnToLibrary } from '../vera/AppNavigation'
import { formBindings, refreshFormBindings } from '../vera/FormBindings'
import { publishLiveWidget, bindLiveForm, WIDGET_ADDED } from '../vera/LiveWidgetPublish'
import { FormBindingRefreshError } from '../vera/FormBindingTransport'
import { refreshProjectListForms } from '../vera/FormUpdater'
import { widgetRefinementPrompt, widgetRepairNote } from '../vera/VeraWidgetRefine'
import { veraStateStamp } from '../vera/VeraStateStamp'
import { WidgetPreview } from '../components/WidgetPreview'
import { hasWidgetFunction } from '../vera/WidgetStatus'
import { loadRawfileText } from '../vera/RawfileText'
import { compileVeraSource, CompileError, preservesStateTypes, spliceWidget, appUsesWidgetError, carryWidget, withoutWidget, widgetRefinementError } from '../vera/VeraCompiler'
import { applyRepair, repairPrompt } from '../vera/VeraRepair'
import { smokeRun } from '../vera/VeraSmoke'
import { appRefinementNote, refinementKept, removedAppScreens, smokeRefinement, sourceScreenIds } from '../vera/VeraAppRefine'
import { logMark, logStep, initTrace, trace, traceCompile } from '../vera/VeraTiming'
import { CodeGenHarness, GenerationRequest } from '../vera/harness/CodeGenHarness'
import { ModelGateway, ModelSettings } from '../vera/harness/model/ModelGateway'
import { ModelInvocation } from '../vera/harness/model/Inference'
import { ModelPricing } from '../vera/harness/model/Pricing'
import { RunTelemetry } from '../vera/RunTelemetry'
import { ToolLoopResult, ToolLoopObserver, GenerateProgress } from '../vera/harness/ToolContract'
import { OperationController, throwIfCancelled } from '../vera/OperationCancellation'
import { VeraPreview, VeraPreviewController } from '../components/VeraPreview'
import { settings } from '../vera/SettingsStore'
import { localJev } from '../vera/harness/model/decision/LocalJev'
import { recordBenchArm } from '../vera/RecordBench'
import { settingsMenuItem } from '../components/SettingsEntry'
import { withoutWidgetRequests } from '../vera/ProjectText'
import { consent } from '../vera/VeraConsentStore'
import { describeCatalogForPrompt } from '../vera/VeraUiCatalog'
import { ensureUiEmbeddings } from '../vera/VeraUiIndex'
import { localSignatures } from '../vera/codewriter/local/LocalSignatures'
import { localModelConfig } from '../vera/harness/model/local/LocalModelConfig'
import { ensureCapabilities, searchReady, searchSucceeded } from '../vera/VeraCapabilities'
import { loadCatalogFile } from '../vera/VeraCatalogFile'
import { modelSupportNote } from '../vera/VeraEmbeddings'
import { RunLogRecord, appendRunLog } from '../vera/VeraRunLog'
import { AttemptMetrics, breakDown } from '../vera/RunBreakdown'
import { generationOutcome, addWorkGroups } from '../vera/RunOutcome'
import { runFeatures } from '../vera/RunFeatures'
import { RunInsights } from '../components/RunInsights'
import { benchmarkRequested, runSearchBenchmark } from '../vera/VeraSearchBenchmark'
import { sdkSearchRequested, runSdkSearchProbe } from '../vera/VeraSdkProbe'
import { selectUiForPrompt, UI_TOOL_NOTE } from '../vera/VeraUiSelect'
import { sdkEvalRequested, runSdkEval } from '../vera/VeraSdkEval'
import { composeEnabled, ComposeResult } from '../vera/VeraCompose'
import { AgentRequest, AgentResult } from '../vera/agent/VeraAgent'
import { appAgentHost } from '../vera/agent/AgentAppHost'
import { drawsSurface, editSurfaceProgram, editProgram, rewriteProgram, SurfaceEdit } from '../vera/agent/AgentSurfaceEdit'
import { editSection, writtenSectionAt, refineEditEnabled, SectionEdit } from '../vera/agent/AgentSectionEdit'
import { writeWidget, WidgetWrite, WIDGET_ASK } from '../vera/agent/AgentWidget'
import { validateWidgetOffMain } from '../vera/agent/WidgetCheckTask'
import { WidgetSuggestion, firstSuggestions, changeSuggestions } from '../vera/agent/WidgetSuggest'
import { sameCard } from '../vera/VeraLiveWidget'
import { surfaceRouteEnabled } from '../vera/agent/AgentSurface'
import { AgentQuestion, PersonAnswer } from '../vera/agent/AgentQuestions'
import { QuestionCard } from '../components/QuestionCard'
import { SymbolGlyphModifier } from '@kit.ArkUI'
import { ChatStarters, APP_STARTERS } from '../components/ChatStarters'
import { IconPicker, APP_ICONS } from '../components/IconPicker'
import { projectIconResource } from '../vera/ProjectIcons'
import { suggestAppName, suggestAppIcon } from '../vera/AppName'
import { app, PrimaryButton, TonalButton, QuietButton } from '../components/AppStyle'
import { MetricCard, MetricTile, MetricChip, MetricLine } from '../components/MetricCard'
import { buildScreen, RouteRequest, RouteOutcome, OUTCOME_AGENT, OUTCOME_CANCELLED, OUTCOME_NOT_BUILT } from '../vera/agent/VeraBuildRoute'
import { templateSelectEnabled } from '../vera/VeraTemplateSelectFlag'
import { ToolCall, ToolTotal, toolCalls, resetToolLog, toolTotals, toolMs } from '../vera/ToolLog'
import { ServiceNote, serviceNotes, resetServiceHealth, describeService, silent, serviceTrouble } from '../vera/ServiceHealth'
import { Stage, addStage, appMs, yourMs, byWho, WHO_MODEL, WHO_JEV, WHO_SEARCH, WHO_PHONE, WHO_YOU } from '../vera/RunStages'
import { SelectorCall, selectorCalls, selectorTotals, selectorStages, selectorLabel } from '../vera/SelectorMetrics'
import { compositionFromJson, compositionToJson, rebuilds, Composition, EditResult } from '../vera/VeraComposition'
import { editLayout } from '../vera/LayoutEdit'
import { initialLayoutSnapshot, validateLayoutCarry } from '../vera/LayoutState'
import { askSelector } from '../vera/harness/model/DecisionModel'

const MAX_RETRIES: number = 3
/** How long a new app opened full screen keeps the run's line over it. */
const READY_NOTE_MS: number = 4000

// The lower half of the screen is one pane at a time: the running program,
// its source, or the numbers behind the run.
/** The picture a new app starts with; the Save window lets it be changed. */
const DEFAULT_APP_ICON: string = APP_ICONS[0]
const TAB_PREVIEW: string = 'preview'
/** The fold button, in full screen: the same size and place folded and unfolded. */
const FOLD_SIZE: number = 44
/** What a program is given under it when the fold button lies over it: the button, its margin and a little more. */
const FOLD_ROOM: number = 76
const TAB_CODE: string = 'code'
const TAB_METRICS: string = 'metrics'
/** The program's home-screen widget, drawn as the card draws it (WidgetPreview). */
const TAB_WIDGET: string = 'widget'

/** One generation or refinement, kept after the next one starts. */
class RunRecord {
  request: string = ''
  attempts: AttemptMetrics[] = []
  compiled: boolean = false
  delta: SourceDelta = new SourceDelta()
}

/**
 * What the screen held before a request ran: the program and the requests that made it. An edited request is run again on
 * it, in place of the request it replaces (GeneratePage.rewriteRequest).
 */
class RequestBase {
  layoutStateActive: boolean = false
  layoutSnapshot: string = ''
  /** Seed of the accepted result, distinct from the earlier state this request started with. */
  acceptedSeed: string = ''
  compiledSource: string = ''
  compiledVbc2: string = ''
  compositionJson: string = ''
  templateKinds: string[] = []
  requestHistory: string = ''
  acceptedRequest: string = ''
  acceptedComposition: string = ''
  acceptedOrigin: string = ''
  acceptedMetrics: VersionMetrics | null = null
  modelWrote: boolean = false
  /** The base of the request that made this program, so that an edit after an edit still has one. */
  before: RequestBase | null = null
}

/** The round button of the request box (GeneratePage.roundButton), passed whole so that its state is followed. */
class RoundButtonSpec {
  symbol: string = ''
  enabled: boolean = true
  tap: () => void = () => {}
}

/** Everything spent since the last fresh generation, refinements included. */
class RunTotals {
  runs: number = 0
  attempts: number = 0
  ms: number = 0
  llmMs: number = 0
  compileMs: number = 0
  inputTokens: number = 0
  cacheHitTokens: number = 0
  outputTokens: number = 0
}

/** How far a refinement moved the program it started from. */
class SourceDelta {
  added: number = 0
  removed: number = 0
  keptPercent: number = 0
  measured: boolean = false
}

/**
 * The compiler groups diagnostics by the layer that raises them, and the
 * leading digit says which: E1 comes from the parser, E2 from names and types.
 * The distinction is the useful one -- a program rejected by the parser missed
 * the syntax, one rejected later reads fine and means the wrong thing.
 */
function codeOf(errors: string): string {
  let m = errors.match(/[ER]\d{4}/)
  return m === null ? '' : m[0]
}

function layerOf(errors: string): string {
  if (errors.indexOf('The program compiled, but') >= 0) { return 'runtime' }
  let code = codeOf(errors)
  if (code.length === 0) { return 'compile' }
  let layer = code.substring(1, 2)
  if (layer === '1') { return 'parser' }
  if (layer === '2') { return 'names & types' }
  return 'layer E' + layer
}

function diffLines(before: string, after: string): SourceDelta {
  let delta = new SourceDelta()
  if (before.length === 0) { return delta }
  let oldLines: string[] = []
  for (let line of before.split('\n')) {
    let t = line.trim()
    if (t.length > 0) { oldLines.push(t) }
  }
  let newLines: string[] = []
  for (let line of after.split('\n')) {
    let t = line.trim()
    if (t.length > 0) { newLines.push(t) }
  }
  // Line multisets rather than a real diff: this answers "how much of the old
  // program survived" without running a diff algorithm on the phone.
  let counts = new Map<string, number>()
  for (let line of oldLines) {
    let n = counts.get(line)
    counts.set(line, (n === undefined ? 0 : n) + 1)
  }
  let kept = 0
  for (let line of newLines) {
    let n = counts.get(line)
    if (n !== undefined && n > 0) {
      kept += 1
      counts.set(line, n - 1)
    } else {
      delta.added += 1
    }
  }
  delta.removed = oldLines.length - kept
  delta.keptPercent = oldLines.length > 0 ? Math.round(kept * 100 / oldLines.length) : 0
  delta.measured = true
  return delta
}

class GeneratePageParams extends AppRouteParams {
  prompt: string = ''
  run: string = ''
}

@Component
export struct GeneratePage {
  params: AppRouteParams = new AppRouteParams()
  private disposed: boolean = false

  @Consume('navPathStack') pathStack: NavPathStack

  @State projectId: string = ''
  @State baseVersionId: string = ''
  @State prompt: string = ''
  /** Set by the home screen when it sent the request rather than only filling the box. */
  private runOnOpen: boolean = false
  /** The prompt and the catalogue are read; a request sent before that waits for it (runOnOpen). */
  private resourcesLoaded: boolean = false
  /** What a service that did not answer cost this run (ServiceHealth.ets), shown under the status. */
  @State troubleNote: string = ''
  @State requestHistory: string = ''
  @State baseVersionNumber: number = 0
  @State nextVersionNumber: number = 1
  @State baseError: string = ''
  @State generatedSource: string = ''
  @State status: string = ''
  @State @Watch('threadMoved') generating: boolean = false
  @State recordBench: string = ''
  // The model the picker last selected. The subtitle and chip highlights read
  // this instead of settings.getModel() directly so that tapping a chip (which
  // changes the stored model at runtime) re-renders them -- settings is not
  // @State, so a method that only reads it does not re-evaluate when the model
  // changes. Kept in sync in aboutToAppear, checkDeepSeek and the chip onClick.
  @State selectedModel: string = ''
  // Whether the composer's selector calls route through the on-device cloud
  // proxy (JevProxy.ets) instead of TypeSafe. Like selectedModel, this mirrors a
  // settings field into @State so the toggle re-renders: settings is not @State,
  // so a method that only reads useJevProxy() does not re-evaluate when it
  // flips. Kept in sync in aboutToAppear, checkDeepSeek and the toggle onClick.
  @State jevProxyOn: boolean = false
  // What the USB-network VPN last reported (UsbNet.ets), read once a second while Advanced is open (syncUsbNetPoll).
  /** The timer that takes the run's line off the full screen (openWhole); -1 when none. */
  private readyNoteTimer: number = -1
  @State attempt: number = 0
  @State compiled: boolean = false
  @State compileErrors: string = ''
  /** Completed requests in this editing session, including failures and replacements. */
  @State metricHistory: RunLogRecord[] = []
  @State metricSelection: number = -1
  @State metricUsageOpen: boolean = false
  /** Only a history entry added after the request started matches the live diagnostic cards. */
  @State metricHistoryAtStart: number = 0
  @State lastTemplatePick: string = ''
  private metricScroll: Scroller = new Scroller()
  private metricRoute: string = ''
  private metricReason: string = ''
  private metricPreserved: boolean = false
  private removalWaitStarted: number = 0
  private removalWaitMs: number = 0
  private metricFeatures: string[] = []
  /** The small model calls of this run (text for blocks, function bodies, second opinion, UI choice), for the Metrics tab. */
  @State sideCalls: ModelInvocation[] = []
  @State selectorMetrics: SelectorCall[] = []
  /** Where the time of this run went, stage by stage (RunStages.ets): the Metrics tab's first card. */
  @State stages: Stage[] = []
  /** Which of Jev, Exa and DeepSeek answered in this run and which did not: the Metrics tab's last card. */
  @State services: ServiceNote[] = []
  /** What the composer left out of the last screen, and why (ComposeResult.dropped), for the Metrics tab. */
  @State leftOut: string[] = []
  /** Latest snapshot of the app-wide lookup log, for live diagnostics only. */
  @State tools: ToolCall[] = []
  /** Whether the tool calls card shows every call or only its total: closed until tapped. */
  @State toolsOpen: boolean = false
  /** The Metrics pane's real width, measured: a percentage inside the Scroll resolves against a wider box than the one drawn. */
  @State metricsWidth: number = 0
  @State @Watch('showCorner') compiledVbc2: string = ''
  /** The running preview's state as it last changed; not @State, as writing it must not redraw the page. */
  private liveState: string = ''
  /** Sticky for this edit chain: a source rewrite may lose the recipe but not the person's records. */
  private layoutStateActive: boolean = false
  /** A controller and its snapshot callback belong to one mounted layout preview only. */
  @State layoutPreviewId: number = 0
  private previewController: VeraPreviewController = new VeraPreviewController()
  @State snapshotting: boolean = false
  private snapshotRequestId: number = 0
  /** What the next compiled program starts from (VeraPreview.seedState): the state at the moment a refine was asked for. */
  @State carriedState: string = ''
  /**
   * The widget's bytecode and the saved state its card checks last passed with ('' for none). Save checks the widget again over
   * the state saved by then; when that is the same, the run that plays its taps (seconds for a game) is not made twice.
   */
  private widgetPassed: string = ''
  /** The run's own line ("Ready in 8.3 s") over a new app just opened full screen, for a few seconds. */
  @State readyNote: boolean = false
  /**
   * A picture of the screen drawn from the composer's sketch while the real program is still on its way:
   * it builds up as the sketch streams in, and stays up through a fallback generation. Taps are off;
   * it is never saved, and the finished program replaces it.
   */
  @State previewVbc2: string = ''
  @State previewNote: string = ''
  /** A blocking question from the agent (agent/AgentQuestions.ets), shown above the preview until it is answered. */
  @State questionText: string = ''
  @State questionOptions: string[] = []
  @State questionFallback: number = 0
  /** Answers the open question: an index, the person's own words, or null for its default. */
  private answerQuestion: ((answer: PersonAnswer) => void) | null = null
  private questionWaitStarted: number | null = null
  private questionWaitMs: number = 0
  @State compiledSource: string = ''
  @State refinePrompt: string = ''
  /** Set when changing the section and editing the program both failed: the next refineWithModel rewrites the whole program. */
  private rewriteNext: boolean = false
  @State program: RunTotals = new RunTotals()
  @State delta: SourceDelta = new SourceDelta()
  // Every run of this program, oldest first. A refinement used to wipe the
  // numbers of the generation it was refining, which is exactly the comparison
  // worth having.
  @State runs: RunRecord[] = []
  @State composerOpen: boolean = false
  /** The soft keyboard is up (the page shrank): the header gives its room to the preview. See build(). */
  @State keyboardOpen: boolean = false
  /** The request box itself has the focus (as against a field of the program). */
  @State composerFocused: boolean = false
  /** The window the keyboard's height is heard from, and the listener, to stop listening when the page goes. */
  private keyboardWindow: window.Window | null = null
  private keyboardListener: (height: number) => void = (height: number) => {
    if (this.disposed) { return }
    let open = height > 0
    if (open !== this.keyboardOpen) { this.keyboardOpen = open }
  }
  /** The full request history, shown under the one-line request when it is tapped. */
  @State historyOpen: boolean = false
  /** How to set up what is missing (a key); shown where the preview would be, not in the status line. */
  @State setupHint: string = ''
  /** Save compares both the program and the layout data with the last saved version. */
  @State savedVbc2: string = ''
  private savedLayoutSnapshot: string = ''
  @State layoutStateDirty: boolean = false
  @State saving: boolean = false
  /** The window that asks for a new app's name, open from the first Save; the name is what it offers or what was typed. */
  @State naming: boolean = false
  @State saveName: string = ''
  @State saveIcon: string = DEFAULT_APP_ICON
  /** The pictures to choose from, shown under the name once the picture is tapped. */
  @State iconsOpen: boolean = false
  /** The window that asks whether to save before leaving with a result that is not saved. */
  @State leaving: boolean = false
  /** Set when Save was chosen in the leaving window: the page closes once the save is done. */
  private leaveAfterSave: boolean = false
  /** Set by Widget on an app that is not saved yet: once it is (a new app is named first), the widget screen opens. */
  private widgetAfterSave: boolean = false
  /** Set just before the page closes itself, so that the back press it causes is not asked about again. */
  private closing: boolean = false
  @State tab: string = TAB_PREVIEW
  /** What the one box holds, the settings and the details are open. */
  @State draft: string = ''
  /** The box holds an edit of the last request: sending it runs it again on what was there before it (rewriteRequest). */
  @State rewriting: boolean = false
  /** The program alone over the whole screen, with the box under it; see fullscreenPane. */
  @State fullscreen: boolean = false
  /** The full-screen corner buttons stepped aside while the program is read further down (VeraPreview onReadingDown). */
  @State cornerHidden: boolean = false
  /** Full screen with the request box folded away; see composer. */
  @State composerHidden: boolean = false
  /** True while another destination covers this page; flows to VeraPreview so its surface frame loop stops underneath. */
  @State destinationHidden: boolean = false
  /** The result card's request line is open to the whole history of requests. */
  @State requestOpen: boolean = false
  private scroller: Scroller = new Scroller()
  @State attempts: AttemptMetrics[] = []
  @State totalMs: number = 0
  private systemPrompt: string = ''
  /** The skill with std/ui spliced in. */
  private promptTemplate: string = ''
  /** The skill before {{UI_CATALOG}} is filled in, so each request can choose what to describe. */
  private skillText: string = ''
  /** How a game is written on a ui.Surface (rawfile vera-surface-skill.txt), for the route; '' when it did not load. */
  private surfaceGuide: string = ''
  /** How a 3D program is written on a ui.World (rawfile vera-world-skill.txt); '' when it did not load (3D is then written flat). */
  private worldGuide: string = ''
  /** Components the current system prompt describes; empty means all of them. */
  private uiSelected: string[] = []
  private previousSource: string = ''
  private makeWidget: boolean = false
  private widgetBase: string = ''
  /** The app preview's state when the Widget tab was opened: what the widget preview draws. */
  @State widgetSeed: string = ''
  /** The project's name, for the card's frame (a live card does not show it). */
  private widgetTitle: string = 'App'
  /** Home-screen cards that show this project: the widget screen's button adds one when there are none. */
  @State widgetCards: number = 0
  @State widgetCardsState: 'loading' | 'ready' | 'unavailable' = 'loading'
  private widgetCardsGeneration: number = 0
  /** A card placed with no app yet, opened from WidgetBindPage: the widget made here is put on it. */
  private bindFormId: string = ''
  /** Why the last widget was not made, in the model's and the checks' words; '' when it was. */
  @State widgetFailure: string = ''
  @State widgetFailureOpen: boolean = false
  /** The last thing asked of the widget screen, for Try again. */
  private widgetAsk: string = ''
  /** What a tapped suggestion says on its chip, for the version list: its ask is the model's instruction, not the person's words. */
  private chipLabel: string = ''
  private requestLabel: string = ''
  /** Adding the card: the system dialog may take a while, and a second tap must not add two. */
  @State widgetAdding: boolean = false
  /** checkWidgetSave is running the card's checks in a worker: Save waits for them. */
  @State widgetChecking: boolean = false
  @State widgetStateLoading: boolean = false
  /** What to do next when the card could not be added here (a launcher with no add dialog, an error). */
  @State widgetNote: string = ''
  /** Set once the card was put on the home screen from this page: the button then says so. */
  @State widgetPlacedHere: boolean = false
  /** The program before the last widget request: what the new card is compared with. */
  private widgetBeforeVbc2: string = ''
  private widgetBeforeHad: boolean = false
  /**
   * Redo (opened so from the project page): the next widget is written from nothing, on the program without the one
   * it has (withoutWidget), with the first widget's requests. The widget there stays on screen and on the card until a new
   * one is made and kept; after that, requests change the new one.
   */
  @State widgetFresh: boolean = false
  /** widgetChangeNote's answer for widgetChangeFor, which takes a run of the widget to work out. */
  private widgetChangeFor: string = ''
  private widgetChangeText: string = ''
  /** widgetSuggestions' answer for widgetChipsFor, which takes a parse of the program. */
  private widgetChipsFor: string = ''
  private widgetChips: WidgetSuggestion[] = []
  /** A new app was just saved: offer it a home-screen widget, once. */
  @State widgetOffer: boolean = false
  /** The next repair asks for SEARCH/REPLACE edits (VeraRepair); false after edits failed to apply. */
  private repairByEdit: boolean = true
  /** The section kinds of the last composed screen, kept with a saved version as its origin; empty after a scratch run. */
  private templateKinds: string[] = []
  /**
   * The composition record (VeraComposition.ets) of the program on screen while it is a composed screen the
   * model has not rewritten. A typed change can rebuild its owned parts from the saved plan.
   * Empty after a scratch or model-finished program.
   */
  private compositionJson: string = ''
  /** True once a model-written program compiled in this generation; the saved origin then says "+model". */
  private modelWrote: boolean = false
  /** Bumped by every Generate, refine and Stop, so a run that was stopped knows it is stale when a new one resets cancelRequested. */
  private runId: number = 0
  private genStartTime: number = 0
  private cancelRequested: boolean = false
  private activeOperation: OperationController = new OperationController()
  /** Cancelled when the page goes, so its wait for the search (ensureEmbeddingsReady) does not outlive it. */
  private pageLife: OperationController = new OperationController()
  /** Optional operation writer injection; unset preserves the selected mode's production default. */
  private lastRequest: string = ''
  private failedSource: string = ''
  private pendingHistory: string = ''
  private pendingRequest: string = ''
  private acceptedRequest: string = ''
  /** What was on the screen when the running request started, and when the accepted one did; null when unknown. */
  private pendingBase: RequestBase | null = null
  private acceptedBase: RequestBase | null = null
  private acceptedComposition: string = ''
  private acceptedOrigin: string = ''
  private acceptedMetrics: VersionMetrics | null = null
  private screenRemovalAsked: boolean = false
  private allowedScreenRemovals: string[] = []
  /** Model invocation accounting and pricing for this page session. */
  private telemetry: RunTelemetry = new RunTelemetry(new ModelPricing('', ''))
  private metricRunId: number = -1
  private runGateway: ModelGateway | null = null
  private metricPendingRuns: Set<number> = new Set<number>()
  private metricStaleRuns: Set<number> = new Set<number>()

  private beginOperation(): OperationController {
    this.activeOperation.cancel()
    this.settleQuestion(null)
    this.activeOperation = new OperationController()
    return this.activeOperation
  }

  private modelRequestHistory(): string {
    return this.makeWidget && this.widgetFresh ? withoutWidgetRequests(this.requestHistory) : this.requestHistory
  }

  private prepareRequest(ask: string, replacement: RequestBase | null = null): void {
    this.finishMetrics(this.runId)
    this.metricRoute = ''
    this.metricReason = ''
    this.metricPreserved = false
    this.metricFeatures = []
    this.questionWaitMs = 0
    this.removalWaitStarted = 0
    this.removalWaitMs = 0
    this.metricSelection = -1
    this.metricUsageOpen = false
    this.metricHistoryAtStart = this.metricHistory.length
    this.lastTemplatePick = ''
    this.pendingBase = replacement ?? this.currentBase()
    if (this.makeWidget && this.widgetFresh) { this.previousSource = withoutWidget(this.compiledSource) }
    this.screenRemovalAsked = false
    this.allowedScreenRemovals = []
    this.pendingRequest = ask
    let history = replacement !== null ? replacement.requestHistory : this.modelRequestHistory()
    this.pendingHistory = history.length > 0 ? history + '\n\nRefinement:\n' + ask : ask
    let run = this.runId + 1
    this.metricRunId = run
    this.sideCalls = []
    let config = new ModelSettings(settings)
    this.runGateway = new ModelGateway(config, (source: string, invocation: ModelInvocation): void => {
      if (source === 'sketch' || source === 'template') { this.recordSideInvocation(run, invocation) }
    })
    let pricing = new ModelPricing(config.cloud.baseUrl, config.cloud.model)
    this.telemetry.beginRun(pricing, config.local ? config.localModel : config.cloud.model,
      config.local ? 'On-device' : config.cloud.provider, config.local)
  }

  private async metricWork<T>(run: number, work: () => Promise<T>): Promise<T> {
    let totals = this.telemetry.totals
    this.metricPendingRuns.add(run)
    try {
      return await work()
    } finally {
      this.metricPendingRuns.delete(run)
      if (this.metricStaleRuns.delete(run)) { totals.partial = true }
    }
  }

  private beginMetricAttempt(run: number): void {
    if (this.metricRunId !== run) { return }
    this.telemetry.beginAttempt()
  }

  /** Record one writer invocation as it completes, before a later round can fail or be cancelled. */
  private recordWriterInvocation(run: number, invocation: ModelInvocation): void {
    if (this.metricRunId !== run) { return }
    if (this.attempt > 1) { invocation.repair = true }
    this.telemetry.recordWriter([invocation])
  }

  /** Record a side invocation while the run that started it still owns the metrics. */
  private recordSideInvocation(run: number, invocation: ModelInvocation): void {
    if (this.metricRunId !== run) { return }
    this.telemetry.recordSide([invocation])
    this.sideCalls = this.telemetry.sideInvocations.slice()
  }

  private finishMetrics(run: number): void {
    if (this.metricRunId !== run) { return }
    if (this.runGateway !== null) {
      // A stopped stream may already have reported usage before its completion callback.
      for (let call of this.runGateway.unfinishedInvocations()) {
        if (call.purpose === 'gen') { this.recordWriterInvocation(run, call) }
        else { this.recordSideInvocation(run, call) }
      }
    }
    if (this.questionWaitStarted !== null) { this.settleQuestion(null) }
    if (this.questionWaitMs > 0) {
      this.stages.push(new Stage('Your answers', WHO_YOU, this.questionWaitMs))
    }
    this.finishRemovalWait()
    if (this.removalWaitMs > 0) {
      this.stages.push(new Stage('Confirm screen removal', WHO_YOU, this.removalWaitMs))
    }
    this.tools = toolCalls()
    this.selectorMetrics = selectorCalls(this.activeOperation)
    this.stages = selectorStages(this.stages, this.selectorMetrics)
    this.services = serviceNotes()
    this.troubleNote = serviceTrouble()
    let selectors = selectorTotals(this.selectorMetrics)
    if (selectors.calls > 0) {
      // Selector usage has its own tariff; never price TypeSafe tokens as writer tokens.
      this.telemetry.recordSelectors(selectors.inputTokens, selectors.cacheHitTokens, selectors.outputTokens,
        selectors.estimatedUsd, selectors.partial)
    }
    let elapsed = this.appElapsed(Date.now() - this.genStartTime)
    this.telemetry.finishRun(elapsed)
    this.writeRunLog()
    this.metricRunId = -1
    this.runGateway = null
  }

  /** The figures are approximate: say so on the version totals and in the run log alike. */
  private markMetricsPartial(): void {
    this.telemetry.markPartial()
  }

  /**
   * Append one record to {filesDir}/vera/run-log.jsonl now that this run's
   * metrics are final. Best-effort: a logging failure is swallowed so it can
   * never break a generation. Called once per run from finishMetrics.
   */
  private writeRunLog(): void {
    try {
      // The run's own figures, not the page session's cumulative ones: two
      // requests of 100 input tokens each must log 100 then 100, not 100 then
      // 200, or summing the file double-counts every token, attempt and cost.
      let run = this.telemetry.current
      let rec = new RunLogRecord()
      rec.ts = Date.now()
      rec.prompt = this.pendingRequest
      rec.mode = 'deepseek'
      rec.provider = run.provider
      rec.model = run.model
      // A refused refinement leaves the previous program compiled. It did not build a new one.
      rec.compiled = this.metricRoute.length > 0
      rec.path = !rec.compiled ? 'not-built' :
        (this.modelWrote ? 'generate' : (this.compositionJson.length > 0 ? 'compose' : 'generate'))
      rec.verdict = this.status
      rec.elapsedMs = run.elapsedMs
      rec.attempts = run.attempts
      let selectors = selectorTotals(this.selectorMetrics)
      let report = breakDown(this.telemetry.sideInvocations, this.selectorMetrics,
        this.telemetry.writerInvocations, this.telemetry.pricing)
      report.route = rec.compiled ? this.metricRoute : (this.cancelRequested ? 'Cancelled' : 'Failed')
      report.reason = rec.compiled ? this.metricReason : this.status
      report.preserved = rec.compiled && this.metricPreserved
      if (rec.compiled && this.compositionJson.length > 0) {
        report.features = this.metricFeatures.length > 0 ? this.metricFeatures :
          runFeatures(this.compositionJson, this.pendingBase?.compositionJson ?? '')
      }
      // ToolLog is app-wide; it cannot tell which calls belong to this request.
      addWorkGroups(report, [], this.stages, this.runCompileMs())
      rec.breakdown = report
      rec.writerCalls = report.writerCalls
      rec.selectorCalls = this.selectorMetrics
      rec.selectorMs = selectors.ms
      rec.selectorHttpRequests = selectors.requests
      rec.localSelectorCalls = selectors.localCalls
      rec.modelCalls = this.telemetry.writerCalls + this.telemetry.sideInvocations.length + selectors.requests + selectors.localCalls
      rec.inputTokens = run.inputTokens
      rec.cacheHitTokens = run.cacheHitTokens
      rec.outputTokens = run.outputTokens
      rec.estimatedUsd = run.estimatedUsd
      rec.partial = run.partial || !report.costKnown
      this.metricHistory = [...this.metricHistory, rec]
      appendRunLog(this.hostContext().filesDir, rec)
    } catch (e) {
      console.warn('VERA-RUNLOG write failed: ' + (e as Error).message)
    }
  }

  private copyMetrics(metrics: VersionMetrics): VersionMetrics {
    let copy = new VersionMetrics()
    copy.provider = metrics.provider
    copy.model = metrics.model
    copy.elapsedMs = metrics.elapsedMs
    copy.runs = metrics.runs
    copy.attempts = metrics.attempts
    copy.inputTokens = metrics.inputTokens
    copy.cacheHitTokens = metrics.cacheHitTokens
    copy.outputTokens = metrics.outputTokens
    copy.estimatedUsd = metrics.estimatedUsd
    copy.partial = metrics.partial
    return copy
  }

  /** Ordinary edits do not own a migration. Refuse them before replacing the accepted source or history. */
  private carryLayoutInto(program: string, source: string, replacement: RequestBase | null = null): boolean {
    const base = replacement !== null ? replacement.compiledSource : this.compiledSource
    const snapshot = replacement !== null ? replacement.layoutSnapshot : this.carriedState
    if (snapshot.length === 0) { return true }
    let next = preservesStateTypes(base, source) ? validateLayoutCarry(program, snapshot) : null
    if (next === null || next.length === 0) {
      this.generatedSource = this.compiledSource
      this.compiled = this.compiledVbc2.length > 0
      this.status = 'Could not preserve your data for this change. The original app is unchanged.'
      this.generating = false
      this.totalMs = Date.now() - this.genStartTime
      this.finishMetrics(this.runId)
      return false
    }
    this.carriedState = next
    this.metricPreserved = true
    return true
  }

  private acceptRequest(route: string): void {
    this.metricRoute = route
    if (!this.makeWidget && !this.recordBench && (this.layoutStateActive ||
        (this.compositionJson.length > 0 && compositionFromJson(this.compositionJson)?.layoutRecipe))) {
      this.layoutStateActive = true
      this.updateLiveState(this.carriedState)
      this.previewController = new VeraPreviewController()
      this.layoutPreviewId++
    }
    this.requestHistory = this.pendingHistory
    this.acceptedRequest = this.pendingRequest
    this.acceptedBase = this.pendingBase
    if (this.layoutStateActive && this.acceptedBase !== null) { this.acceptedBase!.acceptedSeed = this.carriedState }
    this.acceptedComposition = this.compositionJson
    this.acceptedOrigin = this.originLabel()
    this.totalMs = Math.max(0, Date.now() - this.genStartTime)
    this.finishMetrics(this.runId)
    this.acceptedMetrics = this.copyMetrics(this.telemetry.totals)
  }

  /** A new app has no project yet, so it has no versions; the id is empty until the first Save. */
  private versionCount(): number {
    return this.projectId.length === 0 ? 0 : store.listVersions(this.projectId).length
  }

  /** A run began or ended: the end of the thread is where the new card is. */
  private threadMoved(): void {
    this.scrollDown()
  }

  private updateLiveState(encoded: string): void {
    this.liveState = encoded
    this.layoutStateDirty = this.layoutStateActive && encoded.length > 0 && encoded !== this.savedLayoutSnapshot
  }

  private previewSnapshot(controller: VeraPreviewController): (encoded: string) => void {
    return (encoded: string): void => {
      if (this.disposed || this.previewController !== controller) { return }
      this.updateLiveState(encoded)
    }
  }

  private startNew(): void {
    this.snapshotRequestId++
    this.snapshotting = false
    this.previewController = new VeraPreviewController()
    this.savedVbc2 = ''
    this.savedLayoutSnapshot = ''
    this.layoutStateDirty = false
    this.layoutStateActive = false
    this.historyOpen = false
    this.liveState = ''
    this.carriedState = ''
    this.baseVersionId = ''
    this.baseVersionNumber = 0
    this.baseError = ''
    this.previousSource = ''
    this.requestHistory = ''
    this.pendingHistory = ''
    this.pendingRequest = ''
    this.acceptedRequest = ''
    this.pendingBase = null
    this.acceptedBase = null
    this.rewriting = false
    this.acceptedComposition = ''
    this.acceptedOrigin = ''
    this.acceptedMetrics = null
    this.telemetry.resetTotals()
    this.metricHistory = []
    this.metricSelection = -1
    this.metricUsageOpen = false
    this.metricHistoryAtStart = 0
    this.lastTemplatePick = ''
    this.metricRunId = -1
    this.runGateway = null
    this.compiledSource = ''
    this.compiledVbc2 = ''
    this.generatedSource = ''
    this.compositionJson = ''
    this.templateKinds = []
    this.modelWrote = false
    this.previewVbc2 = ''
    this.previewNote = ''
    this.compiled = false
    this.compileErrors = ''
    this.prompt = ''
    this.refinePrompt = ''
    this.lastRequest = ''
    this.composerOpen = true
    this.nextVersionNumber = this.versionCount() + 1
  }

  private hostContext(): common.Context {
    let context = this.getUIContext().getHostContext()
    if (context === undefined) {
      this.status = 'Generate host context is unavailable'
      throw new Error(this.status)
    }
    return context
  }

  private protectsLayoutState(version: Version): boolean {
    return version.preserveLayoutState || version.composition.length > 0
  }

  /** A non-absent snapshot that cannot be restored must not become an empty seed. */
  private async loadVersionState(project: string, version: Version, strict: boolean): Promise<string> {
    const saved = await store.loadState(project, version.id, veraStateStamp(version.vbc2), 0, strict)
    if (strict && saved.length > 0 && validateLayoutCarry(version.vbc2, saved) === null) {
      throw new Error('The saved data does not fit this version.')
    }
    return saved
  }

  /** Both widget creation and a recipe-backed edit start from the stamped state of the selected version. */
  private async loadWidgetState(version: Version): Promise<void> {
    const widget = this.makeWidget
    const controller = this.previewController
    const project = this.projectId
    const run = this.runId
    const current = (): boolean => !this.disposed && project === this.projectId && version.id === this.baseVersionId &&
      run === this.runId && this.compiledVbc2 === version.vbc2 && widget === this.makeWidget &&
      controller === this.previewController && (widget || this.layoutStateActive)
    this.widgetStateLoading = true
    try {
      const saved = await this.loadVersionState(project, version, !widget || this.protectsLayoutState(version))
      if (!current()) { return }
      this.carriedState = saved
      if (widget) {
        this.widgetSeed = saved
      } else {
        this.savedLayoutSnapshot = saved.length > 0 ? saved : initialLayoutSnapshot(version.vbc2)
        this.updateLiveState(saved)
      }
    } catch (e) {
      if (current()) { this.baseError = 'Could not load app state: ' + (e as Error).message }
    } finally {
      this.widgetStateLoading = false
    }
  }

  aboutToAppear(): void {
    let widgetStateReady: Promise<void> = Promise.resolve()
    this.recordBench = recordBenchArm()
    let params = this.params as GeneratePageParams
    if (this.projectId !== params.projectId) {
      this.widgetCardsState = 'loading'
      this.widgetCards = 0
      this.widgetPlacedHere = false
    }
    this.projectId = params.projectId
    this.baseVersionId = params.baseVersionId
    this.prompt = params.prompt || ''
    this.draft = this.prompt
    this.runOnOpen = (params.run || '').length > 0 && this.prompt.trim().length > 0
    this.makeWidget = params.makeWidget === '1'
    let context = this.hostContext()
    store.init(context.filesDir)
    let versions = this.projectId.length > 0 ? store.listVersions(this.projectId) : []
    this.nextVersionNumber = versions.length + 1
    if (this.baseVersionId.length > 0) {
      let v = store.getVersion(this.projectId, this.baseVersionId)
      let index = versions.findIndex((version: Version): boolean => version.id === this.baseVersionId)
      if (v !== null && v.source.length > 0 && index >= 0) {
        this.baseVersionNumber = versions.length - index
        this.previousSource = v.source
        this.requestHistory = v.prompt
        this.compositionJson = v.composition
        this.templateKinds = v.origin.replace('+model', '').split(',').filter((kind: string): boolean => kind.length > 0)
        this.modelWrote = v.origin.endsWith('+model')
        // The saved program stands in the thread as the result to change, already saved.
        if (v.vbc2.length > 0) {
          this.compiledSource = v.source
          this.generatedSource = v.source
          this.compiledVbc2 = v.vbc2
          this.savedVbc2 = v.vbc2
          this.compiled = true
          this.acceptedRequest = v.lastPrompt.length > 0 ? v.lastPrompt : v.note
          this.acceptedComposition = v.composition
          this.acceptedOrigin = v.origin
          this.status = 'Version ' + this.baseVersionNumber.toString()
        }
        if (this.makeWidget) {
          // An app that draws its own screen with widget(state) would change with a new widget: refused before any is made.
          let usesWidget = appUsesWidgetError(v.source)
          if (usesWidget.length > 0) { this.baseError = usesWidget }
          // The person says what the widget shows; the app and the widget start from the data the app has saved.
          let project = store.getProject(this.projectId)
          if (project !== null) { this.widgetTitle = project.name }
          widgetStateReady = this.loadWidgetState(v)
          this.tab = TAB_WIDGET
          // Redo, from the project page: the widget there is not shown to the model (withoutWidget).
          this.widgetFresh = params.widgetFresh === '1' && hasWidgetFunction(v.source)
          this.widgetBase = this.widgetFresh ? withoutWidget(v.source) : v.source
          this.bindFormId = params.formId || ''
          this.refreshWidgetCards()
        } else if (this.recordBench.length === 0 && this.protectsLayoutState(v)) {
          // A retired renderer invalidates only the recipe, never the saved state or the source.
          this.layoutStateActive = true
          if (v.vbc2.length === 0) { this.baseError = 'The selected version has no compiled program.' }
          else { widgetStateReady = this.loadWidgetState(v) }
        }
      } else {
        this.baseError = 'The selected version is unavailable or has no source. Return to the version list.'
      }
    }
    settings.init(context.filesDir)
    this.selectedModel = settings.getModel()
    this.jevProxyOn = settings.useJevProxy()
    initTrace(context.filesDir)
    // Shrink the page for the keyboard instead of panning it: panning slides
    // the preview up under the title bar, and with the refine field pinned at
    // the bottom the page has to give up height, not move.
    this.getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.RESIZE)
    // Whether the keyboard is up is the window's to say. Reading it from the page's height took any lasting drop -- a turn
    // to landscape, a fold, split screen -- for an open keyboard, for good.
    window.getLastWindow(context).then((win: window.Window) => {
      if (this.disposed) { return }
      this.keyboardWindow = win
      win.on('keyboardHeightChange', this.keyboardListener)
    }).catch((e: Error) => { console.warn('VERA keyboard listener unavailable: ' + e.message) })
    Promise.all([this.loadResources(), widgetStateReady]).then((): void => {
      // The request came with "send it": it goes now that the prompt and the catalogue are loaded.
      if (!this.disposed && this.runOnOpen) {
        this.runOnOpen = false
        this.doGenerate()
        if (this.generating) { this.draft = '' }
      }
    }).catch((_e: Error): void => {})
  }

  aboutToDisappear(): void {
    this.disposed = true
    this.pageLife.cancel()
    this.snapshotRequestId++
    this.snapshotting = false
    if (this.readyNoteTimer >= 0) {
      clearTimeout(this.readyNoteTimer)
      this.readyNoteTimer = -1
    }
    if (this.generating) {
      this.stopGeneration()
    } else {
      this.finishMetrics(this.runId)
      this.cancelRequested = true
      this.runId++
      this.settleQuestion(null)
      this.activeOperation.cancel()
    }
    if (this.keyboardWindow !== null) {
      try { this.keyboardWindow.off('keyboardHeightChange', this.keyboardListener) } catch (_e) { /* the window is already gone */ }
      this.keyboardWindow = null
    }
  }

  // The key can arrive from a launch parameter while this page sits in the
  // foreground, so re-read it whenever the page comes back into view.
  private destinationShown(): void {
    if (this.disposed) { return }
    this.destinationHidden = false
    if (this.makeWidget) { this.refreshWidgetCards() }
    if (this.generating) { return }
    // The model and the selector are chosen on the Settings page, which may have been open over this one.
    this.checkDeepSeek()
  }

  private async loadResources(): Promise<void> {
    try {
      let context = this.hostContext()
      let mgr = context.resourceManager
      // The phone's own intent rows (VeraCatalogFile), loaded here as well as in
      // EntryAbility: this page can be reached in a process that started
      // somewhere else, and a search pool built without the file would offer
      // fewer intents than the phone has.
      consent.init(context.filesDir)
      let extra = loadCatalogFile(context.filesDir)
      if (extra.problems.length > 0) {
        console.warn('VERA-CATALOG rejected ' + extra.rejected.toString() + ' rows: ' +
          extra.problems.join('; '))
      }
      let skill = await loadRawfileText(mgr, 'vera-skill.txt')
      if (this.disposed) { return }
      // The UI catalogue is generated rather than written out in the rawfile,
      // so the prompt cannot describe a component the compiler rejects or the
      // renderer cannot draw; it is the same for every request, so it is
      // spliced in once. Intents are not spliced at all: find_intent_function
      // (harness/Discovery.ets, VeraIntentIndex.ets) looks them up when the model
      // decides it needs one.
      this.skillText = skill
      try {
        let surfaceGuide = await loadRawfileText(mgr, 'vera-surface-skill.txt')
        if (this.disposed) { return }
        this.surfaceGuide = surfaceGuide
      } catch (e) {
        console.warn('VERA-SURFACE no guide, games go to the agent: ' + (e as Error).message)
      }
      try {
        let worldGuide = await loadRawfileText(mgr, 'vera-world-skill.txt')
        if (this.disposed) { return }
        this.worldGuide = worldGuide
      } catch (e) {
        console.warn('VERA-SURFACE no world guide, 3D is written flat: ' + (e as Error).message)
      }
      try {
        // What the on-device model's signatures are picked by (LocalSignatures.ets); nothing else reads it.
        localSignatures.setRequestIndexText(await loadRawfileText(mgr, 'local-requests.json'))
      } catch (e) {
        console.warn('VERA-LOCAL no request index: ' + (e as Error).message)
      }
      if (this.disposed) { return }
      this.promptTemplate = skill
        .replace('{{UI_CATALOG}}', describeCatalogForPrompt())
        .replace('{{UI_TOOL_NOTE}}\n', '')
      // Chat and Generate share index readiness and background embedding work.
      ensureCapabilities(context)
      this.ensureEmbeddingsReady()
      this.systemPrompt = this.promptTemplate
      this.status = 'Resources loaded'
    } catch (e) {
      if (this.disposed) { return }
      this.status = 'Failed to load resources: ' + (e as Error).message
    }
    this.resourcesLoaded = true
    this.checkDeepSeek()
  }

  private checkDeepSeek(): void {
    this.selectedModel = settings.getModel()
    this.jevProxyOn = settings.useJevProxy()
    if (settings.useLocalModel() && !settings.hasCloudKey()) {
      // Changes are the phone's, so the screen is not shut; a new one is refused in doGenerate.
      this.status = this.noPlanKeyLine()
      this.setupHint = this.keyHint()
    } else if (settings.hasApiKey()) {
      // A stub build cannot load the embedding model, so discovery falls back to
      // keywords; that belongs next to the provider line, which is what stays up.
      let note = modelSupportNote()
      let line = 'Ready \u00B7 key ' + settings.maskedKey()
      // joinSentence keeps the punctuation single whether or not the note is
      // present: modelSupportNote ends with '.', the selector note does not.
      line = this.joinSentence(line, note)
      line = this.joinSentence(line, this.selectorNote())
      this.status = line
      this.setupHint = ''
    } else {
      this.status = 'No ' + settings.providerLabel(settings.useLocalModel()) + ' key set'
      this.setupHint = this.keyHint()
    }
  }

  private noPlanKeyLine(): string { return 'No cloud key: changes are made on the phone, a new screen needs the key for its plan' }

  private keyHint(): string {
    return 'The key is given when the app is started, and kept after that:\n' +
      'hdc shell aa start -a EntryAbility -b com.vera.probe.dyn --ps deepseekKey <key>\n' +
      '(or --ps cloudKey <key> --ps apiBase <url> --ps apiModel <model> for another provider)'
  }

  /**
   * A short suffix for the DeepSeek status line saying which selector answers
   * the composer's choice/noul questions: the on-device cloud proxy (JevProxy),
   * the real TypeSafe key, or none -- which is why the agent route and the
   * structural-edit path are gated off (hasSelector). Reads the @State copy so
   * it re-renders when the proxy toggle flips.
   */
  private selectorNote(): string {
    if (settings.useLocalSelector()) { return 'Selector: local experimental / ' + localJev.statusNote() }
    if (this.jevProxyOn) { return 'Selector: cloud proxy' }
    if (settings.hasSelectorKey()) { return 'Selector: TypeSafe' }
    return 'No selector (agent route off)'
  }

  /**
   * Join `more` onto `base` as a new sentence with exactly one separator: a
   * space when base already ends a sentence (. ! ?), else ". ". The provider
   * note and modelSupportNote end with a period and the selector note does not,
   * so a plain ". " join would double it; this keeps the line readable either
   * way.
   */
  private joinSentence(base: string, more: string): string {
    if (base.length === 0 || more.length === 0) { return base + more }
    let last = base.charAt(base.length - 1)
    if (last === '.' || last === '!' || last === '?') { return base + ' ' + more }
    return base + '. ' + more
  }

  /**
   * The component index and the development hooks, once the search is ready (its model is theirs too). A preparation that
   * failed is tried again by the next search (VeraCapabilities.begin); this then waits for the one that works, so the
   * component index is built whenever the model comes.
   */
  private async ensureEmbeddingsReady(): Promise<void> {
    let context = this.hostContext()
    try {
      await searchReady()
    } catch (e) {
      console.warn('VERA-CAPABILITIES ' + (e as Error).message)
      if (!await searchSucceeded(this.pageLife)) { return }  // the page went first
    }
    if (this.disposed) { return }
    ensureUiEmbeddings(context.filesDir)
    if (benchmarkRequested()) {
      await runSearchBenchmark()
    }
    let search = sdkSearchRequested()
    if (search !== null) {
      await runSdkSearchProbe(search)
    }
    if (sdkEvalRequested()) {
      await runSdkEval(context.resourceManager)
    }
  }

  private resetRunMetrics(): void {
    this.attempt = 1
    this.attempts = []
    this.totalMs = 0
    this.sideCalls = []
    this.selectorMetrics = []
    this.stages = []
    this.services = []
    this.leftOut = []
    resetServiceHealth()
    this.troubleNote = ''
    this.tools = []
    resetToolLog()
  }

  private doGenerate(): void {
    if (this.disposed || this.prompt.trim().length === 0 || this.baseError.length > 0 || this.generating || this.snapshotting ||
        this.saving || this.widgetStateLoading) { return }
    // Sent before the prompt and the catalogue were read: it goes when they are (aboutToAppear).
    if (!this.resourcesLoaded) { this.runOnOpen = true; return }
    if (this.recordBench.length > 0) {
      let blocked = this.recordBenchBlocker()
      if (blocked.length > 0) { this.status = blocked; return }
    }
    if (settings.useLocalSelector() && !localJev.isReady()) {
      this.status = 'Local selector unavailable: ' + localJev.statusNote()
      return
    }
    if (this.compiledSource.length > 0) { this.previousSource = this.compiledSource }
    // The plan of a new screen is the cloud's even when the model on the phone answers the rest (modelGateway.completeCloud).
    if (!settings.hasApiKey() || (this.previousSource.length === 0 && !settings.hasCloudKey())) {
      this.checkDeepSeek()
      return
    }
    this.prepareRequest(this.prompt.trim())
    let operation = this.beginOperation()
    this.generating = true
    this.generatedSource = ''
    this.compiled = false
    this.compileErrors = ''
    this.resetRunMetrics()
    this.previewVbc2 = ''
    this.previewNote = ''
    this.settleQuestion(null)
    this.cancelRequested = false
    this.failedSource = ''
    if (this.previousSource.length === 0) {
      this.modelWrote = false
      this.templateKinds = []
      this.compositionJson = ''
    }
    this.runId++
    this.program = new RunTotals()
    this.delta = new SourceDelta()
    this.runs = []
    this.startRun(this.prompt.trim())
    this.genStartTime = Date.now()
    logMark('gen-start', 'chars=' + this.prompt.trim().length.toString())
    let startFields: Record<string, Object> = {}
    startFields['prompt'] = this.prompt.trim()
    startFields['refining'] = this.previousSource.length > 0
    startFields['effort'] = settings.getReasoningEffort()
    startFields['cloudJev'] = settings.hasSelectorKey() && !settings.useLocalSelector() && !settings.useJevProxy()
    startFields['model'] = settings.getModel()
    if (this.recordBench.length > 0) {
      startFields['recordBench'] = this.recordBench
      startFields['compactPlanner'] = true
      startFields['recordLayout'] = true
    }
    trace('gen-start', startFields)
    this.lastRequest = this.prompt.trim()
    // No pre-generation intent selection step any more: find_intent_function
    // and find_sdk_function (harness/Discovery.ets) are looked up by the model
    // itself, mid-generation, the first time either is worth calling.
    this.status = 'Generating (attempt 1/' + MAX_RETRIES + ')...'
    // A new screen goes through the route (agent/VeraBuildRoute.ets): the agent, then the whole screen as one hole; what
    // neither builds comes back as not built, and the model then writes the whole program.
    // Not on top of a saved program: with previousSource set this is a change to it (the model edits it).
    let route = new RouteRequest()
    if (this.previousSource.length === 0 && settings.hasSelector()) {
      if (composeEnabled()) {
        route.agent = new AgentRequest()
        route.agent.prompt = this.prompt.trim()
      }
    }
    // A screen that shows a figure of the real world as it is now is built like any other: the plan names it a live figure and
    // the live_figure section fetches it (LiveBlock.ets).
    if (route.agent !== null) {
      let run = this.runId
      this.tryRoute(this.prompt.trim(), route, operation).catch((e: Error): void => {
        // Past the route (showing what it built): the run still ends, so the screen is not left generating.
        console.error('VERA-ROUTE showing the outcome failed: ' + (e.stack ?? String(e)))
        if (run !== this.runId || operation.isCancelled()) { return }
        this.generating = false
        this.status = 'Not built: ' + (e.message ?? String(e))
        this.traceEnd('not built: ' + (e.message ?? String(e)))
        this.finishMetrics(run)
      })
      return
    }
    this.startAttemptOne(this.prompt.trim(), operation)
  }

  private recordBenchBlocker(): string {
    if (this.projectId.length > 0 || this.baseVersionId.length > 0 || this.makeWidget ||
      this.compiledSource.length > 0 || this.previousSource.length > 0) {
      return 'Record benchmark: start a new app from App creation home.'
    }
    if (settings.useLocalModel() || !settings.hasCloudKey() ||
      settings.useLocalSelector() || !settings.hasSelectorKey() || settings.useJevProxy()) {
      return 'Record benchmark requires cloud generation, a TypeSafe key, and the Jev proxy off.'
    }
    if (!composeEnabled()) { return 'Record benchmark requires composition to be enabled.' }
    return ''
  }

  private async tryRoute(userPrompt: string, route: RouteRequest, operation: OperationController): Promise<void> {
    if (this.disposed || operation.isCancelled()) { return }
    let run = this.runId
    this.markMetricsPartial()
    const typeSafeSelectorOnly: boolean = this.recordBench.length > 0 || (!settings.useLocalModel() &&
      settings.hasSelectorKey() && !settings.useLocalSelector() && !settings.useJevProxy() && !this.makeWidget)
    let host = appAgentHost((s: string): void => { if (run === this.runId) { this.status = s } }, (vbc2: string): void => {
      if (run !== this.runId || this.cancelRequested) { return }
      this.previewVbc2 = vbc2
      this.previewNote = 'Sketching the screen...'
    }, (): boolean => run !== this.runId || this.cancelRequested, this.promptTemplate, this.surfaceGuide, operation,
      this.runGateway!, typeSafeSelectorOnly)
    host.worldGuide = this.worldGuide
    host.ask = (question: AgentQuestion): Promise<PersonAnswer> => this.askPerson(question, run, operation)
    // Count agent requests for the paired trace. SelectorMetrics already counts model calls.
    let askJevForRun = host.askJev
    let jevCalls = 0
    host.askJev = async (body: string): Promise<string> => {
      jevCalls++
      return askJevForRun(body)
    }
    let outcome: RouteOutcome
    try {
      outcome = await this.metricWork(run, (): Promise<RouteOutcome> => buildScreen(route, host))
    } catch (e) {
      if (run !== this.runId || operation.isCancelled()) { return }
      // A fault the route did not turn into an outcome: the run ends not built, with why, instead of staying on its status line.
      console.error('VERA-ROUTE failed: ' + ((e as Error).stack ?? String(e)))
      outcome = new RouteOutcome()
      outcome.kind = OUTCOME_NOT_BUILT
      outcome.reason = (e as Error).message ?? String(e)
    }
    if (run !== this.runId || operation.isCancelled()) { return }
    if (outcome.kind === OUTCOME_CANCELLED) {
      this.cancelRequested = true
      this.status = 'Stopped'
      this.generating = false
      this.markMetricsPartial()
      this.finishMetrics(run)
      return
    }
    if (outcome.agent !== null) {
      this.traceAgent(outcome.agent!, jevCalls)
      // The page measures prompt wait through Stop, even when the agent returns no stages.
      this.stages = this.stages.concat(outcome.agent!.stages.filter((stage: Stage): boolean => stage.who !== WHO_YOU))
    }
    if (outcome.kind === OUTCOME_AGENT) {
      this.showAgent(outcome.agent!)
      return
    }
    // Nothing built it: no generation from scratch, the reason is shown, to be seen and fixed.
    this.totalMs = Date.now() - this.genStartTime
    this.generating = false
    this.status = 'Not built (' + (this.totalMs / 1000).toFixed(1) + ' s): ' + outcome.reason
    if (this.previewVbc2.length > 0) { this.previewNote = 'Preview from the sketch only — the app was not built' }
    this.traceEnd('not built: ' + outcome.reason)
    this.finishMetrics(run)
  }

  private traceAgent(result: AgentResult, jevCalls: number): void {
    let composed: ComposeResult = result.composed
    if (composed.source.length > 0) { traceCompile('compose', 0, composed.source, result.errors) }
    let fields: Record<string, Object> = {}
    fields['served'] = result.vbc2.length > 0
    fields['note'] = result.note
    fields['sketchMs'] = composed.sketchMs
    fields['firstPreviewMs'] = result.firstPreviewMs
    fields['previews'] = result.previews
    fields['initialJevMs'] = composed.jevMs
    fields['jevMs'] = selectorTotals(selectorCalls(this.activeOperation)).ms
    fields['agentJevCalls'] = jevCalls
    fields['ms'] = result.ms
    fields['sketch'] = composed.sketch
    fields['answers'] = composed.answers
    fields['source'] = composed.source
    trace('compose', fields)
    console.info('VERA-COMPOSE ' + (result.vbc2.length > 0 ? 'served' : 'fell through') + ' ' + result.note)
  }

  private showAgent(result: AgentResult): void {
    let hadProgram = this.compiledVbc2.length > 0
    let composed: ComposeResult = result.composed
    this.generatedSource = result.source
    this.compiledSource = result.source
    this.compiledVbc2 = result.vbc2
    // Keep only records that reproduce the served screen. The recipe is optional.
    this.compositionJson = result.record !== null ? compositionToJson(result.record!) : ''
    if (result.record !== null) { this.templateKinds = result.record!.kinds() }
    this.compiled = true
    this.compileErrors = ''
    this.composerOpen = false
    this.tab = TAB_PREVIEW
    this.generating = false
    this.totalMs = Date.now() - this.genStartTime
    // The time the person took to answer a question of the plan is theirs: said apart, not counted as the app's.
    let waited: number = this.questionWaitMs
    // Where the time went (the plan, the choosing, the sketch) is on the Metrics tab, not in this line.
    this.status = 'Ready in ' + (this.appElapsed(this.totalMs) / 1000).toFixed(1) + ' s' +
      (waited > 0 ? ' (and ' + (waited / 1000).toFixed(1) + ' s waiting for your answer)' : '') +
      (composed.dropped.length > 0 ? ' · ' + composed.dropped.length.toString() + (composed.dropped.length === 1 ? ' part' : ' parts') +
        ' not included (Metrics)' : '')
    // Which, and why, on the Metrics tab: the line has room for the count only, and only the count left a person missing a figure
    // with no way to see which (review of #46).
    this.leftOut = composed.dropped.slice()
    let endFields: Record<string, Object> = {}
    endFields['ok'] = true
    endFields['attempt'] = 0
    endFields['totalMs'] = this.totalMs
    endFields['waitedMs'] = waited
    endFields['via'] = 'compose'
    endFields['dropped'] = composed.dropped.join('; ')
    trace('gen-end', endFields)
    // Accept now that compiled, status and compositionJson are final, so the
    // finishMetrics call inside acceptRequest writes the run log with the run's
    // true outcome instead of the mid-run 'Composing...' state.
    const outcome = generationOutcome(result, this.compositionJson)
    this.metricReason = outcome.reason
    if (this.compositionJson.length > 0 && !result.record?.layoutRecipe && composed.composition) {
      this.metricFeatures = runFeatures(this.compositionJson, '', composed.composition)
    }
    this.acceptRequest(outcome.route)
    this.closeRun(true, 0)
    if (!hadProgram) { this.openWhole(true) }
  }

  /**
   * Chooses which std/ui components the system prompt describes for this
   * request, then makes the first attempt. Any failure on the way (embeddings
   * not ready) describes the whole catalogue. The choice is made once and kept for
   * the retries, which only rewrite the user prompt.
   */
  private async startAttemptOne(userPrompt: string, operation: OperationController,
      label: string = 'Generating', plan: string = ''): Promise<void> {
    if (this.disposed || operation.isCancelled()) { return }
    let run = this.runId
    this.systemPrompt = this.promptTemplate
    this.uiSelected = []
    if (this.skillText.length > 0) {
      this.status = 'Choosing UI components...'
      let selectStartedAt = Date.now()
      let selected = await this.metricWork(run,
        (): Promise<Set<string> | null> => selectUiForPrompt(userPrompt, this.previousSource))
      logStep('ui-select', selectStartedAt)
      if (run !== this.runId || this.cancelRequested || operation.isCancelled()) { return }
      if (selected === null) {
        console.info('VERA-UI-SELECT fallback to the whole catalogue')
      } else {
        let names: string[] = []
        selected.forEach((n: string) => { names.push(n) })
        this.uiSelected = names
        this.systemPrompt = this.skillText
          .replace('{{UI_CATALOG}}', describeCatalogForPrompt(selected))
          .replace('{{UI_TOOL_NOTE}}\n', UI_TOOL_NOTE)
        let uiFields: Record<string, Object> = {}
        uiFields['described'] = names
        uiFields['promptChars'] = this.systemPrompt.length
        uiFields['fullChars'] = this.promptTemplate.length
        trace('ui-select', uiFields)
        console.info('VERA-UI-SELECT described=' + names.length.toString() +
          ' promptChars=' + this.systemPrompt.length.toString() + ' fullChars=' + this.promptTemplate.length.toString())
      }
    }
    this.status = label + ' (attempt 1/' + MAX_RETRIES + ')...'
    let history = this.modelRequestHistory()
    let contextPrompt = history.length > 0 ?
      'Version request history:\n' + history + '\n\nCurrent change request:\n' + userPrompt : userPrompt
    this.runAttempt(plan.length > 0 ? contextPrompt + '\n\n' + plan : contextPrompt, '', operation)
  }

  /** The one place the loop asks the model. Everything after it -- compile, collect diagnostics, retry -- follows from its answer. */
  private async callModel(request: GenerationRequest, onToken: (token: string) => void, run: number,
      operation: OperationController): Promise<ToolLoopResult> {
    throwIfCancelled(operation)
    // One model request, whether it is the first attempt or a repair after a compile error.
    // Initial generation, refinement, and retries share reasoning and output settings.
    await ensureCapabilities(this.hostContext())
    if (run !== this.runId || this.cancelRequested || operation.isCancelled()) { return new ToolLoopResult() }
    let generation = new CodeGenHarness(this.runGateway!, true)
    // A tool waiting for the search to be ready (its model downloads on the first start) says so in the status line,
    // and gives the line back when it is done.
    let saved = false
    let shownBefore = ''
    let shownWaiting = ''
    let observer = new ToolLoopObserver()
    observer.onProgress = (progress: GenerateProgress): void => {
      if (run !== this.runId) { return }
      if (progress.phase === 'search') {
        if (!saved) { saved = true; shownBefore = this.status }
        this.status = progress.waiting
        shownWaiting = progress.waiting
      } else if (saved) {
        // Given back only if nothing else wrote the line meanwhile.
        if (this.status === shownWaiting) { this.status = shownBefore }
        saved = false
      }
    }
    observer.onInvocation = (invocation: ModelInvocation): void => {
      this.recordWriterInvocation(run, invocation)
    }
    return await generation.run(request, onToken, observer, operation)
  }

  /**
   * '' when a change made by the section, by edits or written again may be kept: it changed something (a model that
   * hands back the program as it was has not made the change, and the next way is tried), no screen is lost without the
   * person's say, every screen left still runs (refinementKept); else why not. null when the run was given up meanwhile.
   */
  private async screensKept(source: string, base: string, run: number, operation: OperationController): Promise<string | null> {
    if (source.trim() === base.trim()) { return 'the program came back as it was' }
    let problem = await refinementKept(base, compileVeraSource(source),
      (removed: string[]): Promise<string[]> => this.confirmScreenRemovals(removed))
    if (this.disposed || run !== this.runId || operation.isCancelled()) { return null }
    return problem
  }

  /** Ask at most once per request; approval covers only the exact ids shown, never later removals. */
  private async confirmScreenRemovals(removed: string[]): Promise<string[]> {
    if (removed.length === 0 || this.screenRemovalAsked) { return this.allowedScreenRemovals }
    this.screenRemovalAsked = true
    let run = this.runId
    this.removalWaitStarted = Date.now()
    // The model cannot authorize losing unrelated views. Only the person may allow this structural change.
    try {
      let answer = await this.getUIContext().getPromptAction().showDialog({
        title: 'Remove app screens?',
        message: 'This change removes these screens: ' + removed.join(', ') + '. Allow this only if you asked to remove or combine them.',
        buttons: [{ text: 'Keep screens', color: '#334155' }, { text: 'Allow removal', color: '#B91C1C' }]
      })
      if (!this.disposed && run === this.runId && !this.cancelRequested && answer.index === 1) {
        this.allowedScreenRemovals = removed.slice()
      }
    } catch (_e) { /* Dismissing the dialog never permits a removal. */ }
    if (run === this.runId) { this.finishRemovalWait() }
    return this.allowedScreenRemovals
  }

  private appElapsed(total: number): number {
    return Math.max(0, total - this.questionWaitMs - this.removalWaitMs)
  }

  /** A rewrite may clear the stage list, but it does not start a new request. */
  private finishRemovalWait(): void {
    if (this.removalWaitStarted > 0) {
      this.removalWaitMs += Math.max(0, Date.now() - this.removalWaitStarted)
      this.removalWaitStarted = 0
    }
  }

  private async runAttempt(userPrompt: string, errorFeedback: string, operation: OperationController): Promise<void> {
    if (operation.isCancelled()) { return }
    let run = this.runId
    this.generatedSource = ''
    let metrics = new AttemptMetrics()
    metrics.attempt = this.attempt

    let language = this.systemPrompt + (this.makeWidget ? '\n\n' + widgetRefinementPrompt() : '') + appRefinementNote(this.previousSource)
    if (errorFeedback.length === 0) { this.repairByEdit = true }
    let editing = errorFeedback.length > 0 && this.repairByEdit
    let request = new GenerationRequest()
    request.systemPrompt = language
    request.baseLanguage = this.promptTemplate
    request.uiSelected = this.uiSelected
    request.uiTool = this.uiSelected.length > 0
    request.temperature = 0.2
    // Diagnostics must refer to the failed candidate, never the last accepted source.
    request.previousSource = errorFeedback.length > 0 ? this.failedSource : this.previousSource
    request.repairByEdit = editing
    request.userPrompt = errorFeedback.length > 0 ?
      repairPrompt(userPrompt, errorFeedback, editing, this.failedSource) : userPrompt

    let genStart = Date.now()
    let firstTokenAt = 0
    let genResult: ToolLoopResult
    this.beginMetricAttempt(run)
    try {
      genResult = await this.metricWork(run, (): Promise<ToolLoopResult> => this.callModel(request, (token: string) => {
        if (run !== this.runId || this.cancelRequested || operation.isCancelled()) { return }
        if (firstTokenAt === 0) { firstTokenAt = Date.now() }
        this.generatedSource += token
      }, run, operation))
      if (run !== this.runId || operation.isCancelled()) { return }
      if (genResult.finalAnswer.length > 0) {
        this.generatedSource = genResult.finalAnswer
      }
    } catch (e) {
      if (run !== this.runId || operation.isCancelled()) { return }
      this.markMetricsPartial()
      metrics.genMs = Date.now() - genStart
      metrics.failLayer = 'request'
      this.attempts = [...this.attempts, metrics]
      this.totalMs = Date.now() - this.genStartTime
      this.addToProgram(metrics)
      this.traceEnd('request: ' + (e as Error).message)
      this.status = 'Generation failed: ' + (e as Error).message
      this.generating = false
      this.finishMetrics(run)
      return
    }
    metrics.genMs = Date.now() - genStart
    metrics.ttftMs = firstTokenAt > 0 ? firstTokenAt - genStart : 0
    if (this.cancelRequested) {
      this.attempts = [...this.attempts, metrics]
      this.totalMs = Date.now() - this.genStartTime
      this.status = 'Stopped'
      this.generating = false
      this.markMetricsPartial()
      this.finishMetrics(run)
      return
    }
    metrics.inputTokens = genResult.usage.inputTokens >= 0 ? genResult.usage.inputTokens : 0
    metrics.outputTokens = genResult.usage.outputTokens >= 0 ? genResult.usage.outputTokens : 0
    metrics.cacheHitTokens = genResult.usage.cachedTokens >= 0 ? genResult.usage.cachedTokens : 0
    metrics.finishReason = genResult.finishReason
    metrics.thinking = true
    // Prefill from the engine rather than the token callback: the callback
    // only fires on visible content, so with reasoning on it would report
    // the thinking time as waiting.
    let prefill = genResult.firstTimings.prefillMs()
    if (prefill > 0) { metrics.ttftMs = prefill }
    metrics.thinkMs = genResult.firstTimings.thinkMs()

    if (editing && this.generatedSource.trim().length > 0) {
      let repair = applyRepair(this.failedSource, this.generatedSource)
      if (repair.source.length === 0) {
        // The edits did not fit the failed source: the next attempt rewrites it
        // in full, against the same diagnostics and the same failed text.
        traceCompile('generate', this.attempt, this.generatedSource, 'edit not applied: ' + repair.error)
        metrics.failLayer = 'edit'
        this.attempts = [...this.attempts, metrics]
        this.addToProgram(metrics)
        if (this.attempt < MAX_RETRIES) {
          this.repairByEdit = false
          this.attempt++
          this.status = 'Edit did not apply, rewriting (attempt ' + this.attempt + '/' + MAX_RETRIES + ')...'
          await this.runAttempt(userPrompt, errorFeedback, operation)
        } else {
          this.totalMs = Date.now() - this.genStartTime
          this.traceEnd('compile')
          this.status = 'Compilation failed after ' + MAX_RETRIES + ' attempts'
          this.generating = false
          this.finishMetrics(run)
        }
        return
      }
      this.generatedSource = repair.source
    }

    if (this.generatedSource.trim().length === 0) {
      metrics.failLayer = 'empty'
      this.traceEnd('empty')
      this.status = 'Generation produced empty output'
      this.generating = false
      this.attempts = [...this.attempts, metrics]
      this.totalMs = Date.now() - this.genStartTime
      this.addToProgram(metrics)
      this.finishMetrics(run)
      return
    }

    // A widget is added to the saved program as it is: only the widget and what it adds are taken from the reply.
    if (this.makeWidget) { this.generatedSource = spliceWidget(this.widgetBase, this.generatedSource) }

    this.status = 'Compiling (attempt ' + this.attempt + '/' + MAX_RETRIES + ')...'
    let vbc2 = ''
    let errors = ''
    let compileStart = Date.now()
    try {
      let result = compileVeraSource(this.generatedSource.trim())
      // Run once before serving: a program that compiles can still stop at its first tap, and that is
      // repaired here like a compile error rather than found on the screen.
      let smokeStart = Date.now()
      let removed = removedAppScreens(this.previousSource, result)
      const pause = Date.now()
      let allowed = await this.confirmScreenRemovals(removed)
      if (this.disposed || run !== this.runId || operation.isCancelled()) { return }
      const waited = Date.now() - pause
      compileStart += waited
      smokeStart += waited
      errors = smokeRefinement(result, this.previousSource, allowed)
      if (errors.length === 0 && this.makeWidget) {
        errors = await validateWidgetOffMain(this.widgetBase, this.generatedSource.trim(), result.vbc2)
      }
      logStep('smoke', smokeStart, 'src=generate attempt=' + this.attempt.toString() + ' ok=' + (errors.length === 0).toString())
      vbc2 = errors.length === 0 ? result.vbc2 : ''
    } catch (e) {
      if (e instanceof CompileError) {
        errors = e.message
      } else {
        errors = (e as Error).message
      }
    }
    if (errors.length > 0 && this.makeWidget) { errors = widgetRepairNote(errors) }
    metrics.compileMs = Date.now() - compileStart
    logStep('compile', compileStart, 'src=generate attempt=' + this.attempt.toString() + ' ok=' + (errors.length === 0).toString())
    traceCompile('generate', this.attempt, this.generatedSource.trim(), errors)

    // A program cut off at the token ceiling fails to parse somewhere near its
    // end. Saying so is worth more to the next attempt than the parse error,
    // which describes the cut rather than the mistake.
    if (errors.length > 0 && genResult.finishReason === 'length') {
      errors = 'The previous attempt was cut off at the output token limit before the program ended, so it did not parse. Write a shorter program.\n' + errors
    }

    if (errors.length === 0 && vbc2.length > 0) {
      if (this.layoutStateActive && !this.carryLayoutInto(vbc2, this.generatedSource)) { return }
      let hadProgram = this.compiledVbc2.length > 0
      metrics.success = true
      this.attempts = [...this.attempts, metrics]
      this.addToProgram(metrics)
      this.totalMs = Date.now() - this.genStartTime
      // Source and bytecode are kept as a pair: the next failed attempt
      // overwrites generatedSource, and Save must not pair that broken text
      // with the bytecode of the program still on screen.
      this.delta = diffLines(this.previousSource, this.generatedSource.trim())
      let current = this.currentRun()
      if (current !== null) { current!.delta = this.delta }
      this.compiledVbc2 = vbc2
      this.compiledSource = this.generatedSource.trim()
      this.refinePrompt = ''
      this.getUIContext().animateTo({ duration: 250, curve: Curve.EaseInOut }, () => { this.composerOpen = false })
      // Only when the program first appears: yanking the pane away from
      // someone reading the source or the numbers is worse than leaving it.
      if (!hadProgram) { this.tab = TAB_PREVIEW }
      this.compiled = true
      this.compileErrors = ''
      if (this.makeWidget) { this.widgetFresh = false }
      this.modelWrote = true
      this.compositionJson = ''
      this.status = 'Compiled successfully on attempt ' + this.attempt
      if (!hadProgram) { this.openWhole(true) }
      logMark('gen-compiled', 'attempt=' + this.attempt.toString())
      let endFields: Record<string, Object> = {}
      endFields['ok'] = true
      endFields['attempt'] = this.attempt
      endFields['totalMs'] = this.totalMs
      trace('gen-end', endFields)
      // Accept now that compiled, status, modelWrote and compositionJson are
      // final, so finishMetrics writes the run log with the run's true outcome
      // instead of the mid-run 'Compiling (attempt N/3)...' state.
      this.acceptRequest(this.previousSource.length > 0 ? 'Rewrite' : 'Written')
      this.closeRun(false, this.attempt)
      this.generating = false
      return
    }

    metrics.failLayer = layerOf(errors)
    metrics.failCode = codeOf(errors)
    this.attempts = [...this.attempts, metrics]
    this.addToProgram(metrics)
    this.compileErrors = errors
    if (this.attempt < MAX_RETRIES) {
      // runAttempt clears generatedSource on entry, so the broken text has to
      // be kept now if the next attempt is to see it.
      this.failedSource = this.generatedSource.trim()
      // A program cut off at the limit has no end to edit; anything else is
      // repaired by edits.
      this.repairByEdit = genResult.finishReason !== 'length'
      this.attempt++
      this.status = (metrics.failLayer === 'runtime' ? 'Stopped on its first run' : 'Compile failed') +
        ', retrying (attempt ' + this.attempt + '/' + MAX_RETRIES + ')...'
      await this.runAttempt(userPrompt, errors, operation)
    } else {
      this.totalMs = Date.now() - this.genStartTime
      this.generating = false
      this.traceEnd('compile')
      this.status = (metrics.failLayer === 'runtime' ? 'Still stopping on its first run' : 'Compilation failed') +
        ' after ' + MAX_RETRIES + ' attempts'
      this.finishMetrics(run)
    }
  }

  /** The trace's closing event for a generation that ended without a program. */
  private traceEnd(failure: string): void {
    let fields: Record<string, Object> = {}
    fields['ok'] = false
    fields['attempt'] = this.attempt
    fields['failure'] = failure
    trace('gen-end', fields)
    this.closeRun(false, this.attempt)
  }

  /**
   * Collect the technical details without attributing unmeasured time to the phone or model.
   */
  private closeRun(byAgent: boolean, attempts: number): void {
    let ms = this.totalMs > 0 ? this.totalMs : Date.now() - this.genStartTime
    this.selectorMetrics = selectorCalls(this.activeOperation)
    this.stages = selectorStages(this.stages, this.selectorMetrics)
    let stages = this.stages.slice()
    if (!byAgent) {
      addStage(stages, 'Program requests', WHO_MODEL, this.runLlmMs(), attempts.toString() + ' attempt(s)')
    }
    this.stages = stages
    this.services = serviceNotes()
    this.troubleNote = serviceTrouble()
    this.tools = toolCalls()
  }

  private addToProgram(metrics: AttemptMetrics): void {
    let record = this.currentRun()
    if (record !== null) {
      record!.attempts = [...record!.attempts, metrics]
      record!.compiled = metrics.success
      this.runs = [...this.runs]
    }
    let totals = new RunTotals()
    totals.runs = this.program.runs
    totals.attempts = this.program.attempts + 1
    totals.ms = this.program.ms + metrics.genMs + metrics.compileMs
    totals.llmMs = this.program.llmMs + metrics.genMs
    totals.compileMs = this.program.compileMs + metrics.compileMs
    totals.inputTokens = this.program.inputTokens + metrics.inputTokens
    totals.cacheHitTokens = this.program.cacheHitTokens + metrics.cacheHitTokens
    totals.outputTokens = this.program.outputTokens + metrics.outputTokens
    this.program = totals
  }

  private startRun(request: string): void {
    let record = new RunRecord()
    record.request = request
    this.runs = [...this.runs, record]
    this.startRunTotals()
  }

  private currentRun(): RunRecord | null {
    return this.runs.length > 0 ? this.runs[this.runs.length - 1] : null
  }

  private startRunTotals(): void {
    let totals = new RunTotals()
    totals.runs = this.program.runs + 1
    totals.attempts = this.program.attempts
    totals.ms = this.program.ms
    totals.llmMs = this.program.llmMs
    totals.compileMs = this.program.compileMs
    totals.inputTokens = this.program.inputTokens
    totals.cacheHitTokens = this.program.cacheHitTokens
    totals.outputTokens = this.program.outputTokens
    this.program = totals
  }

  private runCost(): number {
    let cost = this.telemetry.writerCost()
    return cost.usd >= 0 ? cost.usd : 0
  }

  private formatUsd(value: number): string {
    if (value < 0) { return 'unknown' }
    if (value === 0) { return '$0' }
    if (value < 0.00001) { return '<$0.00001' }
    if (value < 0.0001) { return '$' + value.toFixed(5) }
    if (value < 0.01) { return '$' + value.toFixed(4) }
    return '$' + value.toFixed(3)
  }

  private attemptVerdict(a: AttemptMetrics): string {
    if (a.success) { return a.thinking ? '✓ think' : '✓' }
    if (a.failLayer === 'request') { return '✗ request failed' }
    if (a.failLayer === 'empty') { return '✗ empty answer' }
    let verdict = '✗ ' + a.failLayer
    if (a.failCode.length > 0) { verdict += ' ' + a.failCode }
    if (a.finishReason === 'length') { verdict += ' · cut off at the token limit' }
    return verdict
  }

  private runVerdict(): string {
    if (this.generating) { return 'running attempt ' + this.attempt }
    if (this.metricRoute.length > 0) { return 'compiled on attempt ' + this.attempt }
    return 'failed after ' + this.attempts.length + ' attempts'
  }

  /** Everything except the run on screen, newest first. */
  private pastRuns(): RunRecord[] {
    let past: RunRecord[] = []
    for (let i = this.runs.length - 2; i >= 0; i--) { past.push(this.runs[i]) }
    return past
  }

  private indexOfRun(record: RunRecord): number {
    for (let i = 0; i < this.runs.length; i++) {
      if (this.runs[i] === record) { return i }
    }
    return 0
  }

  private runMs(record: RunRecord): number {
    let ms = 0
    for (let a of record.attempts) { ms += a.genMs + a.compileMs }
    return ms
  }

  private pastRunSummary(record: RunRecord): string {
    let summary = record.attempts.length + (record.attempts.length === 1 ? ' attempt · ' : ' attempts · ')
    summary += this.formatMs(this.runMs(record))
    let input = 0
    let cached = 0
    let output = 0
    for (let a of record.attempts) {
      input += a.inputTokens
      cached += a.cacheHitTokens
      output += a.outputTokens
    }
    summary += ' · ~' + this.formatUsd(this.telemetry.costOfTokens(input, cached, output))
    if (record.delta.measured) {
      summary += ' · +' + record.delta.added + ' −' + record.delta.removed + ' lines'
    }
    return summary
  }

  private programSpentLabel(): string {
    return '~' + this.formatUsd(
      this.telemetry.costOfTokens(this.program.inputTokens, this.program.cacheHitTokens, this.program.outputTokens))
  }

  /** Wall time inside the model across this run, retries included. */
  private runLlmMs(): number {
    let ms = 0
    for (let a of this.attempts) { ms += a.genMs }
    return ms
  }

  private runCompileMs(): number {
    let ms = 0
    for (let a of this.attempts) { ms += a.compileMs }
    return ms
  }

  private writeMs(a: AttemptMetrics): number {
    let ms = a.genMs - a.ttftMs - a.thinkMs
    return ms > 0 ? ms : 0
  }

  /**
   * Over everything after the prompt was read. Reasoning tokens are billed as
   * output and take real time, so dividing by the writing phase alone would
   * report a speed the model never reached.
   */
  private speedLabel(a: AttemptMetrics): string {
    let workMs = a.genMs - a.ttftMs
    if (workMs <= 0 || a.outputTokens === 0) { return '—' }
    return Math.round(a.outputTokens * 1000 / workMs) + ' tok/s'
  }

  private hasResult(): boolean {
    return this.compiledVbc2.length > 0 && this.compiledSource.length > 0
  }

  /**
   * Sends the change request together with the program currently on screen.
   * The existing refine path does the rest: previousSource goes over as the
   * assistant's own last turn, so the model edits that program instead of
   * writing a new one, and a failed attempt still gets the three compiler
   * retries.
   */
  private async doRefine(replacement: RequestBase | null = null): Promise<void> {
    if (this.recordBench.length > 0) {
      this.status = 'Record benchmark: discard this result and start a new app from App creation home.'
      return
    }
    let ask = this.refinePrompt.trim()
    if (this.disposed || ask.length === 0 || this.compiledSource.length === 0 || this.generating || this.snapshotting ||
        this.saving || this.widgetStateLoading || this.baseError.length > 0) { return }
    // What the person typed is what the widget shows; the instructions for a widget are the system prompt's (widgetRefinementPrompt).
    if (this.makeWidget) { ask = WIDGET_ASK + ask }
    // What the person typed into the preview is kept through the refine. The widget screen draws no app preview: what it
    // carries is the saved data it was opened with.
    if (!this.makeWidget) {
      let controller = this.previewController
      let run = this.runId
      let project = this.projectId
      let version = this.baseVersionId
      let program = this.compiledVbc2
      let source = this.compiledSource
      let request = ++this.snapshotRequestId
      let current = (): boolean => !this.disposed && request === this.snapshotRequestId && run === this.runId &&
        controller === this.previewController && project === this.projectId && version === this.baseVersionId &&
        program === this.compiledVbc2 && source === this.compiledSource
      this.snapshotting = true
      try {
        let snapshot = await controller.flushAndSnapshot()
        if (!current()) { return }
        if (this.layoutStateActive && !snapshot) { throw new Error('No current snapshot') }
        this.carriedState = snapshot.length > 0 ? snapshot : this.liveState
        if (this.layoutStateActive) { this.updateLiveState(this.carriedState) }
      } catch (e) {
        if (current()) { this.status = 'Could not capture app state: ' + (e as Error).message }
        return
      } finally {
        if (request === this.snapshotRequestId) { this.snapshotting = false }
      }
    }
    // Only the cloud TypeSafe selector may change a resolved layout.
    // Make widget is not a structural edit: only the model, told what a widget may add, writes it.
    if (settings.useLocalSelector() && !localJev.isReady()) {
      this.status = 'Local selector unavailable: ' + localJev.statusNote()
      return
    }
    // Never install a historical base just to try a replacement. A newer preview may contain
    // user data that did not exist then. Keep both that preview and its controller until acceptance.
    if (replacement !== null) {
      if (!replacement.layoutStateActive || !replacement.layoutSnapshot || replacement.acceptedSeed !== this.carriedState ||
          !refineEditEnabled() || drawsSurface(replacement.compiledSource)) {
        this.status = 'Cannot replace this request without risking your data. Send a new change instead.'
        return
      }
      this.rewriting = false
    }
    const metadata = replacement !== null ? replacement.compositionJson : this.compositionJson
    if (!this.makeWidget && metadata.length > 0 && templateSelectEnabled() &&
        !settings.useLocalSelector() && !settings.useJevProxy() && settings.hasSelectorKey()) {
      this.tryStructuralEdit(ask, replacement)
      return
    }
    if (replacement !== null) { this.refineByEdits(ask, undefined, replacement); return }
    this.refineWithModel(ask)
  }

  private async tryStructuralEdit(ask: string, replacement: RequestBase | null = null): Promise<void> {
    let record = compositionFromJson(replacement !== null ? replacement.compositionJson : this.compositionJson)
    if (record === null || record.layoutRecipe.length === 0) {
      if (replacement !== null) { this.refineByEdits(ask, undefined, replacement); return }
      this.refineWithModel(ask)
      return
    }
    this.prepareRequest(ask, replacement)
    let operation = this.beginOperation()
    this.generating = true
    this.cancelRequested = false
    let run = ++this.runId
    this.resetRunMetrics()
    this.genStartTime = Date.now()
    this.markMetricsPartial()
    this.status = 'Checking whether this changes the structure...'
    let gateway = this.runGateway!
    let result: EditResult
    const layoutStages: Stage[] = []
    try {
      const base = replacement !== null ? replacement.compiledSource : this.compiledSource
      const snapshot = replacement !== null ? replacement.layoutSnapshot : this.carriedState
      result = await this.metricWork(run, (): Promise<EditResult> => editLayout(ask, record!, base,
        snapshot, (body: string): Promise<string> => askSelector(body, settings.getSelectorKey(), operation, gateway), operation, layoutStages))
    } catch (e) {
      if (run !== this.runId || operation.isCancelled()) { return }
      this.status = 'Could not change the structure: ' + (e as Error).message
      this.generating = false
      this.finishMetrics(run)
      return
    }
    // Stop bumps runId too, and has already said Stopped.
    if (run !== this.runId || operation.isCancelled()) { return }
    this.lastTemplatePick = result.note
    if (layoutStages.length > 0) { this.stages = this.stages.concat(layoutStages) }
    if (!result.applied) { this.metricReason = result.note }
    if (result.unsafe) {
      this.status = result.note
      this.generating = false
      this.finishMetrics(run)
      return
    }
    if (!result.applied || result.composition === null) {
      if (replacement !== null) { this.refineByEdits(ask, operation, replacement); return }
      this.refineWithModel(ask, operation)
      return
    }
    this.startRun(ask)
    this.lastRequest = ask
    this.previousSource = this.compiledSource
    this.carriedState = result.migratedState
    this.generatedSource = result.source
    this.compiledSource = result.source
    this.compiledVbc2 = result.vbc2
    this.compositionJson = compositionToJson(result.composition!)
    this.templateKinds = result.composition!.kinds()
    this.compiled = true
    this.compileErrors = ''
    this.generating = false
    this.refinePrompt = ''
    this.totalMs = Date.now() - this.genStartTime
    this.status = 'Changed the structure: ' + result.note
    // Accept after compiled and status are final, so the run log records the
    // structural change's true outcome instead of the mid-run 'Checking...'.
    this.metricPreserved = result.migratedState.length > 0 && (this.pendingBase?.layoutSnapshot ?? '').length > 0
    this.acceptRequest('Structural edit')
  }

  /** Rejections from fire-and-forget refine routes must close their own request, not the next one. */
  private failRefinement(run: number, error: Error): void {
    if (this.disposed || run !== this.runId || this.metricRunId !== run) { return }
    this.generating = false
    this.totalMs = Date.now() - this.genStartTime
    this.status = 'Could not apply this change. The app is unchanged.'
    if (this.makeWidget) { this.widgetFailure = error.message || this.status }
    this.markMetricsPartial()
    this.finishMetrics(run)
  }

  private refineWithModel(ask: string, continuingOperation?: OperationController): void {
    let continuing = continuingOperation !== undefined
    if (continuingOperation !== undefined && continuingOperation.isCancelled()) { return }
    // Refine from the last program that compiled, not from generatedSource --
    // a failed attempt leaves its broken text in there.
    this.previousSource = this.compiledSource
    // A game or a scene is changed by edits, with its guide, and played before it is served (AgentSurfaceEdit.ets).
    if (!this.makeWidget && surfaceRouteEnabled() && drawsSurface(this.compiledSource)) {
      this.editSurface(ask, continuingOperation)
      return
    }
    // Any other program: its written section changed, else edits of the whole program; only when neither passes, the whole
    // rewrite below (AgentSectionEdit.ets, AgentSurfaceEdit.ets's editProgram).
    if (!this.makeWidget && refineEditEnabled() && !this.rewriteNext) {
      this.refineByEdits(ask, continuingOperation)
      return
    }
    this.rewriteNext = false
    // A widget is written on its own and spliced into the program, which is not written again (AgentWidget.ets).
    if (this.makeWidget) {
      this.makeWidgetAlone(ask)
      return
    }
    if (!continuing) { this.prepareRequest(ask) }
    let operation = continuingOperation !== undefined ? continuingOperation : this.beginOperation()
    this.generating = true
    this.compiled = false
    this.compileErrors = ''
    this.resetRunMetrics()
    this.cancelRequested = false
    if (!continuing) { this.runId++ }
    this.failedSource = ''
    this.delta = new SourceDelta()
    this.startRun(ask)
    if (!continuing) { this.genStartTime = Date.now() }
    this.lastRequest = ask
    this.status = 'Refining (attempt 1/' + MAX_RETRIES + ')...'
    this.startAttemptOne(ask, operation, 'Refining')
  }

  /**
   * A change to any other program: the section the model wrote changed (the rest of the screen untouched), else edits of
   * the whole program, each checked before it is served. When neither passes, the whole rewrite as before.
   */
  private async refineByEdits(ask: string, continuingOperation?: OperationController,
      replacement: RequestBase | null = null): Promise<void> {
    let continuing = continuingOperation !== undefined
    if (continuingOperation !== undefined && continuingOperation.isCancelled()) { return }
    if (!continuing) { this.prepareRequest(ask, replacement) }
    let operation = continuingOperation !== undefined ? continuingOperation : this.beginOperation()
    this.generating = true
    this.cancelRequested = false
    let run = continuing ? this.runId : ++this.runId
    if (!continuing) { this.resetRunMetrics(); this.genStartTime = Date.now() }
    this.markMetricsPartial()
    let host = appAgentHost((text: string): void => { if (run === this.runId) { this.status = text } },
      (_vbc2: string): void => {}, (): boolean => run !== this.runId || this.cancelRequested,
      this.promptTemplate, this.surfaceGuide, operation, this.runGateway!)
    host.worldGuide = this.worldGuide
    let gateway = this.runGateway!
    const base = replacement !== null ? replacement.compiledSource : this.compiledSource
    const history = replacement !== null ? replacement.requestHistory : this.requestHistory
    const metadata = replacement !== null ? replacement.compositionJson : this.compositionJson
    let record: Composition | null = metadata.length > 0 ? compositionFromJson(metadata) : null
    let source = ''
    let vbc2 = ''
    let composition = ''
    let how = ''
    let route = 'Rewrite'
    let failed = ''
    let cannot = ''
    try {
      if (record !== null && writtenSectionAt(record!) >= 0 && rebuilds(record, base)) {
        let changed: SectionEdit | null = await this.metricWork(run,
          (): Promise<SectionEdit | null> => editSection(record!, ask, history, host))
        if (run !== this.runId || operation.isCancelled()) { return }
        let refused = changed !== null && changed!.source.length > 0 ? await this.screensKept(changed!.source, base, run, operation) : ''
        if (refused === null) { return }
        if (changed !== null && changed!.source.length > 0 && refused.length > 0) {
          failed = 'the section change: ' + refused
        } else if (changed !== null && changed!.source.length > 0) {
          source = changed!.source
          vbc2 = changed!.vbc2
          composition = compositionToJson(changed!.composition!)
          route = 'Section edit'
          how = 'by changing the section'
        } else if (changed !== null) {
          failed = changed!.written.failed
          cannot = changed!.written.cannot
        }
      }
      if (source.length === 0 && cannot.length === 0) {
        let made: SurfaceEdit = await this.metricWork(run, (): Promise<SurfaceEdit> => editProgram(base, ask, history, host))
        if (run !== this.runId || operation.isCancelled()) { return }
        let refused = made.source.length > 0 ? await this.screensKept(made.source, base, run, operation) : ''
        if (refused === null) { return }
        if (made.source.length > 0 && refused.length > 0) {
          failed = (failed.length > 0 ? failed + '; ' : '') + refused
        } else if (made.source.length > 0) {
          source = made.source
          vbc2 = made.vbc2
          if (made.edits > 0) { route = 'Source edit' }
          how = made.edits > 0 ? 'by ' + made.edits.toString() + ' edit(s)' : 'written again'
        } else {
          failed = (failed.length > 0 ? failed + '; ' : '') + made.failed
          cannot = made.cannot
        }
      }
      // The model on the phone: the whole program written again as it was trained to, not the rewrite below, whose
      // request (the whole skill) is past its context. Only for a release that writes one that passes (LocalModelRelease.rewrites).
      if (source.length === 0 && cannot.length === 0 && gateway.usesLocal() && localModelConfig.release.rewrites && !drawsSurface(base)) {
        let again: SurfaceEdit = await this.metricWork(run, (): Promise<SurfaceEdit> => rewriteProgram(base, ask, history, host))
        if (run !== this.runId || operation.isCancelled()) { return }
        let refused = again.source.length > 0 ? await this.screensKept(again.source, base, run, operation) : ''
        if (refused === null) { return }
        if (again.source.length > 0 && refused.length > 0) {
          failed = (failed.length > 0 ? failed + '; ' : '') + 'written again: ' + refused
        } else if (again.source.length > 0) {
          source = again.source
          vbc2 = again.vbc2
          how = 'written again'
        } else {
          failed = (failed.length > 0 ? failed + '; ' : '') + 'written again: ' + again.failed
        }
      }
    } catch (e) {
      if (run !== this.runId || operation.isCancelled()) { return }
      this.failRefinement(run, e as Error)
      return
    }
    let fields: Record<string, Object> = {}
    fields['change'] = ask
    fields['how'] = how
    fields['failed'] = failed
    fields['cannot'] = cannot
    fields['source'] = source
    trace('refine-edit', fields)
    if (source.length === 0 && cannot.length > 0) {
      // Said it cannot: the app stays as it was, with the sentence for the person; a whole rewrite would only fake it.
      this.generating = false
      this.totalMs = Date.now() - this.genStartTime
      this.markMetricsPartial()
      this.status = cannot
      this.finishMetrics(run)
      return
    }
    if (source.length === 0 && (replacement !== null || (gateway.usesLocal() && !drawsSurface(base)))) {
      // A replacement may not fall through to a rewrite of the currently displayed (different) program.
      // The model on the phone does not hand over to the cloud, and the whole rewrite below is past its context: the app
      // stays as it was, saying why.
      this.generating = false
      this.totalMs = Date.now() - this.genStartTime
      this.markMetricsPartial()
      this.status = 'Not changed: ' + failed
      this.finishMetrics(run)
      return
    }
    if (source.length === 0) {
      // Neither way passed: the whole rewrite, in this same operation.
      this.metricReason = (this.metricReason + ' Targeted edits did not pass the checks.').trim()
      this.rewriteNext = true
      this.refineWithModel(ask, operation)
      return
    }
    this.generating = false
    this.totalMs = Date.now() - this.genStartTime
    if (this.layoutStateActive && !this.carryLayoutInto(vbc2, source, replacement)) { return }
    this.startRun(ask)
    this.lastRequest = ask
    this.previousSource = base
    this.generatedSource = source
    this.compiledSource = source
    this.compiledVbc2 = vbc2
    this.compositionJson = composition
    this.modelWrote = true
    this.compiled = true
    this.compileErrors = ''
    this.refinePrompt = ''
    this.status = 'Changed in ' + (this.appElapsed(this.totalMs) / 1000).toFixed(1) + ' s ' + how
    if (!this.metricReason && !record?.layoutRecipe) {
      this.metricReason = 'The previous program had no reusable layout recipe.'
    }
    this.acceptRequest(route)
  }

  /**
   * A change to a program that draws on a ui.Surface: edits made with the guide it was written with, played before they
   * are served. One that does not pass leaves the program on the screen as it was, saying why.
   */
  private async editSurface(ask: string, continuingOperation?: OperationController): Promise<void> {
    let continuing = continuingOperation !== undefined
    if (continuingOperation !== undefined && continuingOperation.isCancelled()) { return }
    if (!continuing) { this.prepareRequest(ask) }
    let operation = continuingOperation !== undefined ? continuingOperation : this.beginOperation()
    this.generating = true
    this.cancelRequested = false
    let run = continuing ? this.runId : ++this.runId
    if (!continuing) { this.resetRunMetrics(); this.genStartTime = Date.now() }
    this.markMetricsPartial()
    let host = appAgentHost((text: string): void => { if (run === this.runId) { this.status = text } },
      (_vbc2: string): void => {}, (): boolean => run !== this.runId || this.cancelRequested,
      this.promptTemplate, this.surfaceGuide, operation, this.runGateway!)
    host.worldGuide = this.worldGuide
    let base = this.compiledSource
    let made: SurfaceEdit
    try {
      made = await this.metricWork(run,
        (): Promise<SurfaceEdit> => editSurfaceProgram(base, ask, this.requestHistory, host))
    } catch (e) {
      if (run !== this.runId || operation.isCancelled()) { return }
      this.failRefinement(run, e as Error)
      return
    }
    if (run !== this.runId || operation.isCancelled()) { return }
    let fields: Record<string, Object> = {}
    fields['change'] = ask
    fields['game'] = made.game
    fields['attempts'] = made.attempts
    fields['rounds'] = made.rounds
    fields['edits'] = made.edits
    fields['ms'] = made.ms
    fields['failed'] = made.failed
    fields['lines'] = base.split('\n').length
    fields['source'] = made.source
    trace('surface-edit', fields)
    this.generating = false
    this.totalMs = Date.now() - this.genStartTime
    if (made.source.length === 0) {
      this.markMetricsPartial()
      this.status = 'Could not make this change, the app is as it was: ' + made.failed
      this.finishMetrics(run)
      return
    }
    if (this.layoutStateActive && !this.carryLayoutInto(made.vbc2, made.source)) { return }
    this.startRun(ask)
    this.lastRequest = ask
    this.previousSource = base
    this.generatedSource = made.source
    this.compiledSource = made.source
    this.compiledVbc2 = made.vbc2
    // The program is no longer what the record rebuilds.
    this.compositionJson = ''
    this.modelWrote = true
    this.compiled = true
    this.compileErrors = ''
    this.refinePrompt = ''
    this.status = 'Changed in ' + (this.appElapsed(this.totalMs) / 1000).toFixed(1) + ' s' +
      (made.edits > 0 ? ' by ' + made.edits.toString() + ' edit(s)' : ', written again') +
      (made.rounds > 0 ? ', ' + made.rounds.toString() + ' repair round(s)' : '') + ', played before serving'
    // Accept after compiled and status are final: the run log records the
    // surface change's true outcome instead of the mid-run status.
    this.acceptRequest(made.edits > 0 ? 'Source edit' : 'Rewrite')
  }

  /**
   * Make widget: only the widget is written, and spliced into the program on the screen, which stays as it is. One that
   * does not pass leaves the program as it was, saying why.
   */
  private async makeWidgetAlone(ask: string): Promise<void> {
    this.prepareRequest(ask)
    this.generating = true
    this.cancelRequested = false
    let run = ++this.runId
    let operation = this.beginOperation()
    this.resetRunMetrics()
    this.genStartTime = Date.now()
    this.markMetricsPartial()
    let host = appAgentHost((text: string): void => { if (run === this.runId) { this.status = text } },
      (_vbc2: string): void => {}, (): boolean => run !== this.runId || this.cancelRequested,
      this.promptTemplate, this.surfaceGuide, operation, this.runGateway!)
    // Redo: neither the old widget nor what it was asked to show goes to the model, or it makes the same one again.
    let base = this.widgetFresh ? withoutWidget(this.compiledSource) : this.compiledSource
    let madeFor = this.modelRequestHistory()
    console.info('VERA-WIDGET ' + (this.widgetFresh ? 'redo' : 'refine') + ' base widget=' + hasWidgetFunction(base).toString() +
      ' history widget asks=' + (madeFor.split(WIDGET_ASK).length - 1).toString())
    let shows = ask.startsWith(WIDGET_ASK) ? ask.substring(WIDGET_ASK.length) : ask
    let made: WidgetWrite
    try {
      made = await this.metricWork(run,
        (): Promise<WidgetWrite> => writeWidget(base, shows, madeFor, this.carriedState, host))
    } catch (e) {
      this.failRefinement(run, e as Error)
      return
    }
    if (run !== this.runId) { return }
    let fields: Record<string, Object> = {}
    fields['shows'] = shows
    fields['attempts'] = made.attempts
    fields['ms'] = made.ms
    fields['failed'] = made.failed
    fields['written'] = made.written
    trace('widget-write', fields)
    this.generating = false
    this.totalMs = Date.now() - this.genStartTime
    if (made.source.length === 0) {
      this.markMetricsPartial()
      this.status = 'Could not make this widget, the app is as it was'
      this.widgetFailure = made.failed.length > 0 ? made.failed : 'No answer passed the checks.'
      this.finishMetrics(run)
      return
    }
    this.startRun(ask)
    this.lastRequest = ask
    this.previousSource = base
    this.generatedSource = made.source
    this.compiledSource = made.source
    this.compiledVbc2 = made.vbc2
    this.widgetPassed = made.vbc2 + '\u0000' + this.carriedState
    this.compositionJson = ''
    this.modelWrote = true
    this.compiled = true
    this.compileErrors = ''
    this.refinePrompt = ''
    this.widgetSeed = this.liveState.length > 0 ? this.liveState : this.carriedState
    this.widgetFresh = false
    this.tab = TAB_WIDGET
    this.status = 'Widget written in ' + (this.totalMs / 1000).toFixed(1) + ' s' +
      (made.attempts > 1 ? ', on answer ' + made.attempts.toString() : '')
    // Accept after compiled and status are final: the run log records the
    // widget run's true outcome instead of the mid-run status.
    this.metricReason = 'Only the widget was written.'
    this.acceptRequest('Section edit')
  }

  /** The open question goes with its default: stopping or starting again must not leave the agent waiting. */
  private settleQuestion(given: PersonAnswer): void {
    let answer = this.answerQuestion
    this.answerQuestion = null
    let started: number | null = this.questionWaitStarted
    this.questionWaitStarted = null
    if (started !== null) { this.questionWaitMs += Math.max(0, Date.now() - started) }
    this.questionText = ''
    this.questionOptions = []
    if (answer !== null) { answer(given) }
  }

  /** Puts the agent's question on the screen; the promise settles with the person's tap. */
  private askPerson(question: AgentQuestion, run: number, operation: OperationController): Promise<PersonAnswer> {
    if (this.disposed || this.cancelRequested || run !== this.runId || operation.isCancelled()) {
      return Promise.resolve(null)
    }
    this.settleQuestion(null)
    return new Promise<PersonAnswer>((resolve: (answer: PersonAnswer) => void) => {
      this.questionText = question.text
      this.questionOptions = question.options
      this.questionFallback = question.fallback
      this.questionWaitStarted = Date.now()
      this.answerQuestion = resolve
    })
  }

  private stopGeneration(): void {
    if (this.snapshotting) {
      this.snapshotRequestId++
      this.snapshotting = false
      this.status = 'Stopped'
    }
    if (!this.generating) { return }
    let run = this.runId
    this.markMetricsPartial()
    this.settleQuestion(null)
    this.cancelRequested = true
    this.runId++
    this.activeOperation.cancel()
    this.generating = false
    this.totalMs = Date.now() - this.genStartTime
    this.status = 'Stopped'
    // Finish after the terminal status is set, so the run log says 'Stopped'
    // rather than the last mid-run line. The record is already marked partial
    // above; late invocations cannot change the finished run or a newer run.
    if (this.metricPendingRuns.has(run)) { this.metricStaleRuns.add(run) }
    this.finishMetrics(run)
  }

  /** Save: a new app is named first, an app that already exists takes the result as its next version. */
  private async doSave(): Promise<void> {
    if (this.recordBench.length > 0) { return }
    if (this.disposed || this.generating || this.saving || this.widgetAdding || this.widgetChecking || this.widgetStateLoading ||
        this.compiledSource.length === 0 || !this.hasResult() || this.isSaved()) { return }
    if (this.projectId.length === 0) {
      this.saveName = suggestAppName(this.compiledSource, this.acceptedRequest)
      let icon = suggestAppIcon(this.saveName, this.acceptedRequest)
      this.saveIcon = icon.length > 0 && APP_ICONS.indexOf(icon) >= 0 ? icon : DEFAULT_APP_ICON
      this.iconsOpen = false
      this.naming = true
      return
    }
    if (this.makeWidget) {
      await this.saveWidget()
      return
    }
    if (await this.commitSave()) { this.afterSave() } else { this.leaveAfterSave = false; this.widgetAfterSave = false }
  }

  /** Save for a widget: its checks first, off the UI thread when what they found at Generate no longer holds (checkWidgetSave). */
  private async saveWidget(): Promise<void> {
    if (this.saving || this.widgetChecking || this.widgetAdding) { return }
    if (await this.checkWidgetSave() && await this.commitSave()) { this.afterSave() } else { this.leaveAfterSave = false; this.widgetAfterSave = false }
  }

  /**
   * The state a widget is saved with: the base version's saved state, read at Save, not at Generate, so widget/app taps during
   * generation are not lost. null when the app changed under the widget (status says so).
   */
  private async widgetSaveState(): Promise<string | null> {
    const project = this.projectId
    const version = this.baseVersionId
    const program = this.compiledVbc2
    const source = this.compiledSource
    const run = this.runId
    let base = store.getVersion(project, version)
    let latest = store.getLatestVersion(project)
    if (base === null || latest === null || latest.id !== base.id || program.length === 0) {
      this.status = 'The app changed while this widget was being made. Make the widget again.'
      return null
    }
    let saved = await this.loadVersionState(project, base, this.protectsLayoutState(base))
    if (this.disposed || this.generating || run !== this.runId || project !== this.projectId ||
        version !== this.baseVersionId || program !== this.compiledVbc2 || source !== this.compiledSource) { return null }
    latest = store.getLatestVersion(project)
    if (latest === null || latest.id !== base.id || latest.vbc2 !== base.vbc2) {
      this.status = 'The app changed while this widget was being made. Make the widget again.'
      return null
    }
    return saved
  }

  /**
   * Before a widget is saved: the card's checks for the state it is saved with, in a TaskPool worker (WidgetCheckTask) when the
   * ones made at Generate were for another state -- a tap on the app or the card meanwhile. They play every tap to rest, which
   * for a game that never rests froze the UI thread. What passes is remembered (widgetPassed), so commitSave finds it.
   */
  private async checkWidgetSave(): Promise<boolean> {
    if (!this.makeWidget) { return true }
    if (this.widgetChecking || this.saving || this.widgetStateLoading || this.disposed || this.generating ||
        this.compiledSource.length === 0 || !this.hasResult()) { return false }
    this.widgetChecking = true
    const project = this.projectId
    const version = this.baseVersionId
    const program = this.compiledVbc2
    const source = this.compiledSource
    const base = this.widgetBase
    const run = this.runId
    const current = (): boolean => !this.disposed && !this.generating && run === this.runId &&
      project === this.projectId && version === this.baseVersionId && program === this.compiledVbc2 &&
      source === this.compiledSource && base === this.widgetBase
    try {
      let preserved = await this.widgetSaveState()
      if (preserved === null || !current()) { return false }
      let key = program + '\u0000' + preserved
      if (this.widgetPassed === key || widgetRefinementError(base, source).length > 0) { return true }
      this.status = 'Checking the widget...'
      let validation = await validateWidgetOffMain(base, source, program, preserved)
      if (!current()) { return false }
      if (validation.length > 0) { this.compileErrors = validation; this.status = 'Widget not saved'; return false }
      this.widgetPassed = key
      return true
    } catch (e) {
      if (current()) { this.status = 'Widget check failed: ' + (e as Error).message }
      return false
    } finally {
      this.widgetChecking = false
    }
  }

  /**
   * Widget, from the app on screen: the app is kept first (a new one is named, a changed one becomes its next version),
   * since the card on the home screen draws a saved version; then the widget screen opens on it. One tap, with the name
   * asked for if it has none, where Save and then Make widget were two.
   */
  private startWidget(): void {
    if (this.recordBench.length > 0) { return }
    if (this.disposed || this.generating || this.saving || !this.hasResult() || this.makeWidget) { return }
    let refused = appUsesWidgetError(this.compiledSource)
    if (refused.length > 0) {
      try { this.getUIContext().getPromptAction().showToast({ message: 'A widget cannot be added to this app.' }) } catch (e) {
        console.error('Show widget toast failed: ' + (e as Error).message)
      }
      return
    }
    this.widgetOffer = false
    if (this.projectId.length > 0 && this.isSaved()) { this.openWidgetFromOffer(); return }
    this.widgetAfterSave = true
    this.doSave()
  }

  /** The name was confirmed: the project is made now, with the default picture, and the result is its first version. */
  private async confirmName(): Promise<void> {
    if (this.recordBench.length > 0) { return }
    if (this.disposed || !this.naming || this.generating || this.saving || !this.hasResult()) { return }
    let name = this.saveName.trim()
    if (name.length === 0) { return }
    let project = store.createProject(name, this.saveIcon)
    this.projectId = project.id
    this.naming = false
    if (await this.commitSave()) {
      // A new app, just saved: the moment to say it can live on the home screen too.
      this.widgetOffer = !this.leaveAfterSave && !this.widgetAfterSave && !hasWidgetFunction(this.compiledSource) &&
        appUsesWidgetError(this.compiledSource).length === 0
      this.afterSave()
    } else { this.leaveAfterSave = false; this.widgetAfterSave = false }
  }

  private cancelName(): void {
    this.naming = false
    this.leaveAfterSave = false
    this.widgetAfterSave = false
  }

  private afterSave(): void {
    if (this.widgetAfterSave) {
      this.widgetAfterSave = false
      this.openWidgetFromOffer()
      return
    }
    if (this.leaveAfterSave) {
      this.leaveAfterSave = false
      this.close()
    }
  }

  private close(): void {
    if (this.disposed || this.closing) { return }
    this.closing = true
    this.pathStack.pop()
  }

  /** A result that no version holds yet: the one thing Save can keep. */
  private hasUnsavedResult(): boolean {
    return this.hasResult() && !this.isSaved()
  }

  /**
   * Whether leaving would throw something away: an unsaved result, a request typed into either box, or
   * a generation still running. A request typed is work done, even if nothing was generated from it.
   */
  private hasUnsavedWork(): boolean {
    return this.hasUnsavedResult() || this.draft.trim().length > 0 || this.generating
  }

  /**
   * Back with work that was never saved asks first, instead of dropping it. A screen with nothing on it,
   * or with everything saved, goes straight back.
   */
  private handleBack(): boolean {
    if (this.closing) { return false }
    // The naming window is on top: Back closes it and keeps the result, instead of leaving the page with it.
    if (this.naming) { this.cancelName(); return true }
    if (this.leaving) { this.leaving = false; return true }
    // Through the same way out as the button, so what was typed into the program goes with it.
    if (this.fullscreen) { this.setFullscreen(false); return true }
    if (this.hasUnsavedWork()) {
      this.leaving = true
      return true
    }
    return false
  }

  private leaveSave(): void {
    this.leaving = false
    if (this.generating) { this.stopGeneration() }
    this.leaveAfterSave = true
    this.doSave()
  }

  /** Whether the result was saved: a widget that does not keep the app as it was is refused. */
  private async commitSave(): Promise<boolean> {
    if (this.layoutStateActive && (this.snapshotting || this.baseError.length > 0)) { return false }
    if (this.recordBench.length > 0) { return false }
    if (this.disposed || this.generating || this.saving || this.widgetChecking || this.widgetStateLoading ||
        this.compiledSource.length === 0 || !this.hasResult() || this.isSaved()) { return false }
    this.saving = true
    const controller = this.previewController
    const layout = this.layoutStateActive
    const project = this.projectId
    const version = this.baseVersionId
    const run = this.runId
    let program = this.compiledVbc2
    let source = this.compiledSource
    const current = (): boolean => !this.disposed && !this.generating && run === this.runId &&
      (!layout || (this.layoutStateActive && controller === this.previewController)) &&
      project === this.projectId && version === this.baseVersionId && program === this.compiledVbc2 && source === this.compiledSource
    try {
      let note = this.makeWidget && this.requestLabel.length > 0 ? WIDGET_ASK + this.requestLabel : this.acceptedRequest
      if (note.length > 100) { note = note.substring(0, 100) + '...' }
      let preserved = ''
      if (this.makeWidget) {
        let state = await this.widgetSaveState()
        if (state === null || !current()) { return false }
        preserved = state
        let preservation = widgetRefinementError(this.widgetBase, source)
        if (preservation.length > 0) { this.compileErrors = preservation; this.status = 'Widget not saved'; return false }
        if (this.widgetPassed !== program + '\u0000' + preserved) {
          this.status = 'The app changed while the widget was checked. Save again.'
          return false
        }
      }
      let base: Version | null = version.length > 0 ? store.getVersion(project, version) : null
      let needsCards: boolean = !this.makeWidget && base !== null && hasWidgetFunction(base.source) &&
        !hasWidgetFunction(source)
      let cards: number | null = 0
      if (needsCards) {
        try { cards = await this.readWidgetCards(project) }
        catch (e) {
          cards = null
          console.warn('Read widget bindings for save failed: ' + ((e as Error)?.message ?? String(e)))
        }
      }
      if (!current()) { return false }
      if (layout) {
        // Only a live, flushed snapshot is authoritative. Never seed the new version from a stale notification.
        preserved = await controller.flushAndSnapshot()
        if (!current()) { return false }
        if (preserved.length === 0) { throw new Error('Could not capture the current app state.') }
      }
      let widgetLost = !this.makeWidget && this.keepWidget(cards)
      program = this.compiledVbc2
      source = this.compiledSource
      if (layout) {
        let checked = validateLayoutCarry(program, preserved)
        if (checked === null || checked.length === 0) { throw new Error('The current data does not fit this version.') }
        preserved = checked
        this.carriedState = preserved
        this.updateLiveState(preserved)
      }
      const number = this.nextVersionNumber
      const protectState = layout || (this.makeWidget && base !== null && this.protectsLayoutState(base))
      const saved = await store.createVersion(project, source, program, note,
        this.requestHistory, this.acceptedOrigin, this.acceptedComposition, this.acceptedRequest, version,
        this.acceptedMetrics, preserved, veraStateStamp(program), protectState)
      refreshProjectListForms()
      if (!current()) { return false }
      this.baseVersionId = saved.id
      if (this.makeWidget) { this.widgetBase = source }
      this.baseVersionNumber = number
      this.nextVersionNumber = this.versionCount() + 1
      this.savedVbc2 = program
      if (layout) {
        this.savedLayoutSnapshot = preserved
        this.layoutStateDirty = this.liveState !== preserved
      }
      this.status = 'Saved as version ' + this.baseVersionNumber.toString()
      if (widgetLost) {
        this.status += cards === null ? '. Existing home-screen cards may show "Open app"' :
          '. It has no widget: your home-screen card shows "Open app"'
      }
      try {
        this.getUIContext().getPromptAction().showToast({ message: this.status })
      } catch (e) {
        console.error('Show save toast failed: ' + (e as Error).message)
      }
      return true
    } catch (e) {
      if (current()) { this.status = 'Save failed: ' + (e as Error).message }
      return false
    } finally {
      this.saving = false
    }
  }

  /**
   * A change written without the widget the base had, while a card shows it: the base's widget is put back (carryWidget),
   * if the program still compiles and runs with it. Whether the widget is lost all the same.
   */
  private keepWidget(cards: number | null): boolean {
    let base = this.baseVersionId.length > 0 ? store.getVersion(this.projectId, this.baseVersionId) : null
    if (base === null || !hasWidgetFunction(base.source) || hasWidgetFunction(this.compiledSource)) { return false }
    if (cards === 0) { return false }
    let next = carryWidget(this.compiledSource, base.source)
    try {
      let compiled = compileVeraSource(next)
      if (smokeRun(compiled).length === 0) {
        this.compiledSource = next
        this.generatedSource = next
        this.compiledVbc2 = compiled.vbc2
        return false
      }
    } catch (e) {
      console.warn('Carry widget failed: ' + (e as Error).message)
    }
    return true
  }

  private isSaved(): boolean {
    return this.hasResult() && this.compiledVbc2 === this.savedVbc2 && !this.layoutStateDirty
  }

  /** The saved version's origin: the kinds of the composed screen it began as, "+model" when the model finished or rewrote it. */
  private originLabel(): string {
    let kinds = this.templateKinds.filter((k: string): boolean => k !== 'none')
    if (kinds.length === 0) { return '' }
    let label = kinds.join(',')
    if (this.modelWrote) { label = label + '+model' }
    return label
  }

  private formatMs(ms: number): string {
    if (ms < 1000) return ms + 'ms'
    let secs = (ms / 1000).toFixed(1)
    return secs + 's'
  }

  /** The open tab is the tinted one; the others are the page's own colour, so the row reads as one control. */
  private tabTint(name: string): string {
    return this.tab === name ? app.primaryFill : app.secondaryFill
  }

  private tabInk(name: string): string {
    return this.tab === name ? app.primaryInk : app.inkSoft
  }

  private canGenerate(): boolean {
    if (this.baseError.length > 0) { return false }
    return settings.hasApiKey()
  }

  private totalCacheHitTokens(): number {
    let total = 0
    for (let a of this.attempts) total += a.cacheHitTokens
    return total
  }

  private totalInputTokens(): number {
    let total = 0
    for (let a of this.attempts) total += a.inputTokens
    return total
  }

  /** Every model call of the run: the program's own attempts and the small calls (plan, text, functions, sections). */
  private allInputTokens(): number { return this.totalInputTokens() + this.sideInput(this.sideCalls) }
  private allCachedTokens(): number { return this.totalCacheHitTokens() + this.sideCached(this.sideCalls) }
  private allOutputTokens(): number { return this.totalOutputTokens() + this.sideOutput(this.sideCalls) }
  private allFreshTokens(): number { return Math.max(0, this.allInputTokens() - this.allCachedTokens()) }
  private allModelMs(): number { return this.runLlmMs() + this.sideMs(this.sideCalls) }
  /** The writer's turns and the cloud's side calls; what the phone answered costs nothing. */
  private allCost(): number {
    let cost = this.telemetry.allCost()
    return cost.usd >= 0 ? cost.usd : 0
  }
  /** Every call of the run has a known cost: the phone's, and the cloud's at known rates. */
  private allPriced(): boolean { return this.telemetry.allPriced() }

  /** Output tokens per second over every model call, the wait for the first token included: what the person lived through. */
  private allSpeed(): string {
    let ms = this.allModelMs()
    return ms > 0 && this.allOutputTokens() > 0 ? Math.round(this.allOutputTokens() * 1000 / ms) + ' tok/s' : '\u2014'
  }

  private allCachePercentNote(): string {
    if (this.allCachedTokens() === 0 || this.allInputTokens() === 0) { return 'nothing reused' }
    return 'reused by DeepSeek, ' + Math.round(this.allCachedTokens() * 100 / this.allInputTokens()) + '%'
  }

  private totalOutputTokens(): number {
    let total = 0
    for (let a of this.attempts) total += a.outputTokens
    return total
  }

  private sideInput(calls: ModelInvocation[]): number { let n = 0; for (let c of calls) { n += Math.max(0, c.usage.inputTokens) } return n }
  private sideCached(calls: ModelInvocation[]): number { let n = 0; for (let c of calls) { n += Math.max(0, c.usage.cachedTokens) } return n }
  private sideOutput(calls: ModelInvocation[]): number { let n = 0; for (let c of calls) { n += Math.max(0, c.usage.outputTokens) } return n }
  private sideMs(calls: ModelInvocation[]): number { let n = 0; for (let c of calls) { n += c.durationMs() } return n }
  /** The colour of whoever did the work in a stage: the model that writes, Jev, the web search, the phone, the person. */
  whoTone(who: string): string {
    if (who === WHO_MODEL) { return app.warningInk }
    if (who === WHO_JEV) { return app.primary }
    if (who === WHO_SEARCH) { return '#7B3FE4' }
    if (who === WHO_PHONE) { return app.successInk }
    return app.inkMuted
  }

  /** One model call without its time (that is on the line's right): what it read, wrote, how fast, what it cost. */
  private callDetail(call: ModelInvocation): string {
    if (!call.isOk()) { return 'failed' }
    let usage = call.usage
    if (usage.inputTokens < 0 || usage.outputTokens < 0) { return 'usage unknown' }
    let input = Math.max(0, usage.inputTokens)
    let cached = Math.max(0, usage.cachedTokens)
    let output = Math.max(0, usage.outputTokens)
    let ms = call.durationMs()
    let cost = this.telemetry.price(call)
    return input + ' in' + (cached > 0 ? ' (' + cached + ' cached)' : '') + ' \u00B7 ' +
      output + ' out' + (ms > 0 && output > 0 ? ' (' + Math.round(output * 1000 / ms) + ' tok/s)' : '') +
      (call.location === 'local' ? ' \u00B7 on the phone' : (cost.priced ?
        ' \u00B7 ~' + this.formatUsd(cost.usd) : ' · cost unknown'))
  }

  private selectorDetail(call: SelectorCall): string {
    let cost = call.backend === 'local-experimental' ? '$0 API cost' :
      (call.estimatedUsd >= 0 ? '~' + this.formatUsd(call.estimatedUsd) : 'cost unknown')
    let usage = call.backend === 'local-experimental' ? '' :
      (' · ' + (call.inputTokens >= 0 ? call.inputTokens.toString() : '?') + ' input / ' +
      (call.outputTokens >= 0 ? call.outputTokens.toString() : '?') + ' output tokens')
    return call.answered.toString() + '/' + call.questions.toString() + ' questions answered · ' +
      call.requests.toString() + ' HTTP request(s) · ' + cost + usage +
      (call.partial ? ' (partial)' : '') + (call.cancelled ? ' · cancelled' :
      (!call.ok ? ' · ' + call.error : ''))
  }

  @LocalBuilder
  selectorPanel() {
    MetricCard({ title: 'Selector calls', value: this.formatMs(selectorTotals(this.selectorMetrics).ms) }) {
      Text('Separate from cloud planning and code writing. Local inference has no model API charge.')
        .fontSize(11).fontColor(app.inkMuted).width('100%')
      ForEach(this.selectorMetrics, (call: SelectorCall, index: number) => {
        MetricLine({ title: selectorLabel(call.backend), right: this.formatMs(call.ms),
          detail: this.selectorDetail(call), bad: !call.ok })
      }, (call: SelectorCall, index: number) => index.toString())
    }
  }

  /** The head figure of the services card, and its colour: whether anyone in this run did not answer. */
  private servicesSummary(): string {
    let down = 0
    let some = 0
    for (let n of this.services) {
      if (silent(n)) { down++ } else if (n.failed > 0) { some++ }
    }
    if (down > 0) { return down + ' not answering' }
    if (some > 0) { return some + ' with failures' }
    return 'all answered'
  }

  private servicesTone(): string {
    let some = false
    for (let n of this.services) {
      if (silent(n)) { return app.dangerInk }
      if (n.failed > 0) { some = true }
    }
    return some ? app.warningInk : app.successInk
  }

  private stageElapsedLabel(): string {
    if (this.metricHistory.length <= this.metricHistoryAtStart) { return '' }
    const elapsed = this.metricHistory[this.metricHistory.length - 1].elapsedMs
    return Number.isFinite(elapsed) && elapsed >= 0 ? this.formatMs(elapsed) : ''
  }

  /** The header is measured wall time; the bars use the recorded stage sum, not the header. */
  @LocalBuilder
  stagesPanel() {
    MetricCard({ title: 'Where the time went', value: this.stageElapsedLabel() }) {
      Text((this.stageElapsedLabel().length > 0 ? 'Wall time excludes time waiting for your answers. ' : '') +
        (this.stages.length > 0 ? 'Stages can overlap.' : 'No stages recorded.'))
        .fontSize(11).fontColor(app.inkMuted).width('100%')
      if (yourMs(this.stages) > 0) {
        Text(this.formatMs(yourMs(this.stages)) + ' waiting for your answers, not counted')
          .fontSize(11).fontColor(app.inkMuted).width('100%')
      }
      // Who spent it: one chip each, in the order they first appear in the run.
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(byWho(this.stages), (w: Stage) => {
          MetricChip({ text: w.who + ' ' + this.formatMs(w.ms), color: this.whoTone(w.who) })
        }, (w: Stage) => w.who)
      }
      .width('100%')
      ForEach(this.stages, (st: Stage, index: number) => {
        this.stageRow(st, appMs(this.stages))
      }, (st: Stage, index: number) => index.toString() + st.name)
    }
  }

  @LocalBuilder
  editCheckPanel() {
    MetricCard({ title: 'Structure edit check', value: '' }) {
      Text(this.lastTemplatePick).fontSize(11).fontColor(app.warningInk).width('100%')
    }
  }

  private selectMetricRequest(index: number): void {
    const selection = index === this.metricHistory.length - 1 ? -1 : index
    if (selection === this.metricSelection) { return }
    this.metricSelection = selection
    this.metricUsageOpen = selection >= 0
    if (this.hasResult()) {
      this.metricScroll.scrollEdge(Edge.Top)
    } else {
      this.scroller.scrollEdge(Edge.Top)
    }
  }

  @Builder
  requestInsights(showWallTime: boolean) {
    RunInsights({ history: this.metricHistory, selected: this.metricSelection, showWallTime: showWallTime,
      sourceDelta: this.metricSelection < 0 && this.metricHistory.length > this.metricHistoryAtStart &&
        this.attempts.length > 0 && this.delta.measured && this.metricHistory[this.metricHistory.length - 1].compiled ?
        '+' + this.delta.added + ' −' + this.delta.removed + ' lines · ' + this.delta.keptPercent + '% kept' : '',
      usageOpen: this.metricUsageOpen, onToggleUsage: (): void => { this.metricUsageOpen = !this.metricUsageOpen } })
  }

  @Builder
  requestHistoryPanel() {
    RunInsights({ history: this.metricHistory, selected: this.metricSelection, historyOnly: true,
      onSelect: (index: number): void => { this.selectMetricRequest(index) } })
  }

  @Builder
  latestRequestButton() {
    Button('Show latest request')
      .attributeModifier(new QuietButton())
      .width('96%').constraintSize({ minHeight: 44 }).fontSize(13)
      .onClick(() => { this.selectMetricRequest(this.metricHistory.length - 1) })
  }

  @LocalBuilder
  stageRow(st: Stage, total: number) {
    Column({ space: 3 }) {
      Row({ space: 6 }) {
        Text(st.name).fontSize(12).fontColor(app.inkStrong).layoutWeight(1).maxLines(2)
        Text(st.who).fontSize(10).fontColor(this.whoTone(st.who))
        Text(this.formatMs(st.ms)).fontSize(12).fontWeight(FontWeight.Medium).fontColor(app.inkStrong)
      }
      .width('100%')
      Stack({ alignContent: Alignment.Start }) {
        Row().width('100%').height(4).backgroundColor(app.lineSoft).borderRadius(2)
        Row()
          .width(st.who === WHO_YOU || total <= 0 ? '0%' : Math.max(1, Math.min(100, Math.round(st.ms * 100 / total))).toString() + '%')
          .height(4)
          .backgroundColor(this.whoTone(st.who))
          .borderRadius(2)
      }
      .width('100%')
      Text((st.who === WHO_YOU ? 'not counted' : (total > 0 ? Math.round(st.ms * 100 / total).toString() + '% of recorded stage time' : '')) +
        (st.note.length > 0 ? ' \u00B7 ' + st.note : ''))
        .fontSize(10).fontColor(app.inkMuted).width('100%').maxLines(2)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  /**
   * What the model calls of the run read and wrote: tokens in, reused from the cache, paid for in full, and out; the speed and
   * the cost over all of them; then each call on a line of its own. The program's own attempts and the small calls (the plan,
   * the sections' text and functions, a section the model writes) count together.
   */
  @LocalBuilder
  tokensPanel() {
    MetricCard({ title: 'Planning, content and code', value: this.allPriced() ? '~' + this.formatUsd(this.allCost()) : '' }) {
      Row({ space: 8 }) {
        MetricTile({ label: 'Input', value: this.allInputTokens() + ' tokens', note: 'rules, request, old code' }).layoutWeight(1)
        MetricTile({ label: 'Cached', value: this.allCachedTokens() + ' tokens', note: this.allCachePercentNote() }).layoutWeight(1)
      }
      .width('100%')
      Row({ space: 8 }) {
        MetricTile({ label: 'Fresh', value: this.allFreshTokens() + ' tokens', note: 'input at full price' }).layoutWeight(1)
        MetricTile({ label: 'Output', value: this.allOutputTokens() + ' tokens', note: 'text, code and reasoning' }).layoutWeight(1)
      }
      .width('100%')
      Row({ space: 8 }) {
        MetricTile({ label: 'Speed', value: this.allSpeed(), note: 'output over the time of all calls' }).layoutWeight(1)
        MetricTile({ label: 'Calls', value: (this.telemetry.writerCalls + this.sideCalls.length).toString(), note: 'excluding selectors' }).layoutWeight(1)
      }
      .width('100%')
      ForEach(this.sideCalls, (call: ModelInvocation, index: number) => {
        MetricLine({ title: call.purpose.length > 0 ? call.purpose : 'model', right: this.formatMs(call.durationMs()), detail: this.callDetail(call), bad: !call.isOk() })
      }, (call: ModelInvocation, index: number) => index.toString() + call.purpose)
    }
  }

  /** App-wide lookup diagnostics, not attributed to the selected request. */
  @LocalBuilder
  toolsPanel() {
    MetricCard({
      title: 'App-wide tool log',
      value: this.tools.length === 0 ? 'none' : this.tools.length + ' \u00B7 ' + this.formatMs(toolMs(this.tools)),
      chevron: this.tools.length === 0 ? '' : (this.toolsOpen ? '\u25B2' : '\u25BC'),
      onHead: (): void => {
        if (this.tools.length > 0) { this.getUIContext().animateTo({ duration: 200, curve: Curve.EaseInOut }, () => { this.toolsOpen = !this.toolsOpen }) }
      }
    }) {
      Text(this.tools.length === 0 ? 'No entries in the shared tool log.' : 'Entries may include calls from other requests.')
        .fontSize(11).fontColor(app.inkMuted).width('100%')
      if (this.toolsOpen && this.tools.length > 0) {
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(toolTotals(this.tools), (t: ToolTotal) => {
            MetricChip({ text: t.tool + ' \u00D7' + t.count + ' \u00B7 ' + this.formatMs(t.ms) + (t.failed > 0 ? ' \u00B7 ' + t.failed + ' failed' : ''),
              color: t.failed > 0 ? app.dangerInk : app.inkSoft })
          }, (t: ToolTotal) => t.tool)
        }
        .width('100%')
        ForEach(this.tools, (c: ToolCall, index: number) => {
          MetricLine({ title: c.tool, right: this.formatMs(c.ms), ask: c.query.length > 0 ? '"' + c.query + '"' : '',
            detail: (c.ok ? '' : 'FAILED: ') + c.note, bad: !c.ok })
        }, (c: ToolCall, index: number) => index.toString() + c.tool)
      }
    }
  }

  /**
   * Who answered: one line per service the run called (Jev, Exa, DeepSeek), red when it answered nothing, amber when some calls
   * failed. What a slow or fallen-back run owes to a service that was not there reads here, with what it said.
   */
  @LocalBuilder
  servicesPanel() {
    MetricCard({ title: 'Services', value: this.servicesSummary(), valueColor: this.servicesTone() }) {
      ForEach(this.services, (n: ServiceNote) => {
        Row({ space: 8 }) {
          Text(silent(n) ? '\u2716' : (n.failed > 0 ? '!' : '\u2714'))
            .fontSize(12)
            .fontColor(silent(n) ? app.dangerInk : (n.failed > 0 ? app.warningInk : app.successInk))
          Text(describeService(n))
            .fontSize(12)
            .fontColor(silent(n) ? app.dangerInk : (n.failed > 0 ? app.warningInk : app.inkStrong))
            .layoutWeight(1)
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
      }, (n: ServiceNote) => n.service)
    }
  }

  /** What the screen does not include of the plan, one line each with why: "Day length": the itinerary's own times. */
  @LocalBuilder
  leftOutPanel() {
    MetricCard({ title: 'Not included', value: this.leftOut.length.toString() }) {
      ForEach(this.leftOut, (line: string) => {
        Text(leftOutLine(line))
          .fontSize(12)
          .fontColor(app.inkStrong)
          .width('100%')
      }, (line: string, index: number) => index.toString() + line)
    }
  }

  /**
   * The program the model wrote itself (a run the agent did not serve, or a refine): how long it took, what the compiler cost,
   * each attempt, and the runs before it.
   */
  @LocalBuilder
  attemptsPanel() {
    MetricCard({ title: 'Model writes the program', value: this.formatMs(this.runLlmMs()) }) {
      Row({ space: 8 }) {
        MetricTile({ label: 'Writing', value: this.formatMs(this.runLlmMs()), note: this.runVerdict() }).layoutWeight(1)
        MetricTile({ label: 'On device', value: this.formatMs(this.runCompileMs()), note: 'compiler only' }).layoutWeight(1)
      }
      .width('100%')
      Row({ space: 8 }) {
        MetricTile({ label: 'Cost', value: this.telemetry.writerCost().priced ? '~' + this.formatUsd(this.runCost()) : 'Unknown',
          note: 'incl. failed attempts' }).layoutWeight(1)
        MetricTile({ label: 'Attempts', value: this.attempts.length.toString(), note: 'of ' + MAX_RETRIES }).layoutWeight(1)
      }
      .width('100%')
      if (this.delta.measured) {
        Row({ space: 8 }) {
          MetricTile({ label: 'Changed', value: '+' + this.delta.added + ' \u2212' + this.delta.removed + ' lines', note: 'against the previous version' }).layoutWeight(1)
          MetricTile({ label: 'Kept', value: this.delta.keptPercent + '%', note: 'of the previous lines' }).layoutWeight(1)
        }
        .width('100%')
      }
      ForEach(this.attempts, (a: AttemptMetrics) => {
        MetricLine({ title: '#' + a.attempt + ' attempt', right: this.formatMs(a.genMs), detail: this.attemptVerdict(a), bad: !a.success })
        // Three disjoint phases of one model call, then the compiler: they add up to the time of the attempt.
        Row({ space: 8 }) {
          MetricTile({ label: 'Wait', value: a.ttftMs > 0 ? this.formatMs(a.ttftMs) : '\u2014', note: 'until first token' }).layoutWeight(1)
          if (a.thinkMs > 0) {
            MetricTile({ label: 'Think', value: this.formatMs(a.thinkMs), note: 'reasoning' }).layoutWeight(1)
          }
          MetricTile({ label: 'Write', value: this.formatMs(this.writeMs(a)), note: 'streaming code' }).layoutWeight(1)
        }
        .width('100%')
        Row({ space: 8 }) {
          MetricTile({ label: 'Compile', value: a.compileMs > 0 ? this.formatMs(a.compileMs) : '\u2014', note: 'on device' }).layoutWeight(1)
          MetricTile({ label: 'Speed', value: this.speedLabel(a), note: 'output after the wait' }).layoutWeight(1)
        }
        .width('100%')
      })
      if (this.program.runs > 1) {
        Row({ space: 8 }) {
          MetricTile({ label: 'Runs', value: this.program.runs + '', note: 'generation and refines' }).layoutWeight(1)
          MetricTile({ label: 'Spent', value: this.programSpentLabel(), note: this.program.attempts + ' model calls in all' }).layoutWeight(1)
        }
        .width('100%')
        Row({ space: 8 }) {
          MetricTile({ label: 'LLM wall', value: this.formatMs(this.program.llmMs), note: 'whole program' }).layoutWeight(1)
          MetricTile({ label: 'On device', value: this.formatMs(this.program.compileMs), note: 'whole program' }).layoutWeight(1)
        }
        .width('100%')
        Text('Earlier runs').fontSize(11).fontColor(app.inkMuted).width('100%')
        ForEach(this.pastRuns(), (record: RunRecord) => {
          MetricLine({ title: '#' + (this.indexOfRun(record) + 1) + (this.indexOfRun(record) === 0 ? ' generated' : ' refined'),
            right: record.compiled ? '\u2714' : '\u2716', ask: record.request.length > 0 ? record.request : '(no request)',
            detail: this.pastRunSummary(record), bad: !record.compiled })
        })
      }
    }
  }

  /** The first Save of a new app: its name, offered from the program and open to change. */
  @Builder
  nameOverlay() {
    Column() {
      Column() {
        Text('Save app').fontSize(20).fontWeight(FontWeight.Bold).margin({ bottom: 6 }).width('100%')
        Text('Tap the picture to change it. Name and picture can be changed later too.')
          .fontSize(13).fontColor(app.inkMuted).margin({ bottom: 16 }).width('100%')
        // The picture and the name side by side, as they will sit in the list.
        Row({ space: 12 }) {
          Stack({ alignContent: Alignment.BottomEnd }) {
            Image(projectIconResource(this.saveIcon)).width(48).height(48).objectFit(ImageFit.Contain)
            Column() {
              SymbolGlyph($r('sys.symbol.pencil_tip')).fontSize(11).fontColor([app.primaryInk])
            }
            .width(20).height(20)
            .justifyContent(FlexAlign.Center)
            .backgroundColor(app.surface)
            .borderRadius(10)
            .shadow({ radius: 2, color: '#30000000', offsetY: 1 })
          }
          .onClick(() => { this.iconsOpen = !this.iconsOpen })
          TextInput({ placeholder: 'App name', text: this.saveName })
            .onChange((value: string) => { this.saveName = value })
            .onSubmit(() => { this.confirmName() })
            .defaultFocus(true)
            .selectAll(true)
            .layoutWeight(1)
            .height(44)
        }
        .width('100%')
        if (this.iconsOpen) {
          Column() {
            IconPicker({ selected: this.saveIcon, onPick: (icon: string): void => { this.saveIcon = icon; this.iconsOpen = false } })
          }
          .width('100%')
          .margin({ top: 12 })
        }
        Row({ space: 12 }) {
          Button('Cancel')
            .attributeModifier(new QuietButton())
            .layoutWeight(1)
            .onClick(() => { this.cancelName() })
          Button('Save')
            .attributeModifier(new PrimaryButton())
            .layoutWeight(1)
            .enabled(this.saveName.trim().length > 0)
            .onClick(() => { this.confirmName() })
        }
        .width('100%')
        .margin({ top: 20 })
      }
      .width('90%')
      .padding(24)
      .backgroundColor(app.surface)
      .borderRadius(16)
      .shadow({ radius: 8, color: '#30000000' })
      // A tap inside the card is the card's, not a tap on the dimming behind it.
      .onClick(() => {})
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .backgroundColor('#50000000')
    .onClick(() => { this.cancelName() })
  }

  /** Back with a result that is not saved: save it, drop it, or stay. */
  @Builder
  leaveOverlay() {
    Column() {
      Column() {
        // With a result there is something to save; with only a request typed, or a run under way, there is not.
        Text(this.hasUnsavedResult() ? (this.makeWidget ? (this.widgetCardsState !== 'ready' && this.bindFormId.length === 0 ?
          'Save this widget?' : this.widgetCards > 0 && this.bindFormId.length === 0 ? 'Update the widget on your home screen?' :
          'Add this widget to your home screen?') : 'Save this app?') :
          'Leave without generating?')
          .fontSize(20).fontWeight(FontWeight.Bold).margin({ bottom: 6 }).width('100%')
        Text(this.hasUnsavedResult() ?
          (this.projectId.length === 0 || this.makeWidget ? 'It is not saved yet. Leaving now discards it.' :
            'This version is not saved yet. Leaving now discards it.') :
          (this.generating ? 'A program is still being built. Leaving now stops it.' :
            'What you typed has not been used yet. Leaving now discards it.'))
          .fontSize(13).fontColor(app.inkMuted).margin({ bottom: 20 }).width('100%')
        if (this.recordBench.length === 0 && this.hasUnsavedResult() && this.makeWidget) {
          // Save and put it on the home screen; leaves once the card is there.
          Button(this.widgetActionLabel())
            .attributeModifier(new PrimaryButton())
            .width('100%')
            .enabled(this.widgetCardsState !== 'loading' || this.bindFormId.length > 0)
            .onClick(() => { this.leaving = false; this.addToHomeScreen(true) })
          if ((this.widgetCardsState !== 'ready' || this.widgetCards === 0) && this.bindFormId.length === 0) {
            Button('Save only')
              .attributeModifier(new QuietButton())
              .width('100%')
              .margin({ top: 12 })
              .onClick(() => { this.leaveSave() })
          }
        } else if (this.hasUnsavedResult()) {
          Button(this.recordBench.length > 0 ? 'Benchmark results are not saved' : 'Save')
            .attributeModifier(new PrimaryButton())
            .width('100%')
            .enabled(this.recordBench.length === 0)
            .onClick(() => { this.leaveSave() })
        }
        Row({ space: 12 }) {
          Button('Discard')
            .attributeModifier(new QuietButton())
            .layoutWeight(1)
            .onClick(() => { this.leaving = false; if (this.generating) { this.stopGeneration() } this.close() })
          Button('Keep editing')
            .attributeModifier(new QuietButton())
            .layoutWeight(1)
            .onClick(() => { this.leaving = false })
        }
        .width('100%')
        .margin({ top: this.hasUnsavedResult() ? 12 : 0 })
      }
      .width('90%')
      .padding(24)
      .backgroundColor(app.surface)
      .borderRadius(16)
      .shadow({ radius: 8, color: '#30000000' })
      .onClick(() => {})
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .backgroundColor('#50000000')
    .onClick(() => { this.leaving = false })
  }

  /** While a run is going: what it is doing now, the agent's question if it asks one, and the sketch of the screen. */
  @Builder
  buildCard() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        LoadingProgress().width(18).height(18)
        Text(this.status.length > 0 ? this.status : 'Building...')
          .fontSize(13).fontColor(app.inkSoft).layoutWeight(1).maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      if (this.pendingRequest.length > 0) {
        Text(this.pendingRequest).fontSize(13).fontColor(app.inkMuted).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
      }
      if (this.questionText.length > 0) {
        QuestionCard({ question: this.questionText, options: this.questionOptions, fallback: this.questionFallback,
          onPick: (index: number): void => { this.settleQuestion(index) },
          onTyped: (text: string): void => { this.settleQuestion(text) } })
      }
      if (this.previewVbc2.length > 0) {
        Text(this.previewNote).fontSize(12).fontColor(app.warningInk).width('100%')
        // As tall as the screen it shows, as in Chat: the list scrolls it, and the parts Jev chose are not cut off below a fixed box.
        VeraPreview({ previewOnly: true, vbc2: this.previewVbc2, embedded: true })
          .width('100%')
          .borderRadius(12)
          .clip(true)
          .opacity(0.6)
      }
    }
    .width('100%')
    .padding(12)
    .backgroundColor(app.surface)
    .borderRadius(14)
  }

  /** The compiler's words, what a service that did not answer cost, and what is missing to set up; nothing when there is none. */
  @Builder
  failureDetails() {
    if (this.compileErrors.length > 0) {
      Scroll() {
        Text(this.compileErrors).fontSize(11).fontFamily('monospace').fontColor(app.danger).width('100%').padding(8)
      }
      .width('100%')
      .constraintSize({ maxHeight: 140 })
      .backgroundColor(app.dangerFill)
      .borderRadius(8)
    }
    if (this.troubleNote.length > 0) {
      Text(this.troubleNote).fontSize(12).fontColor(app.warningInk).width('100%')
    }
    if (this.setupHint.length > 0) {
      Text(this.setupHint).fontSize(11).fontColor(app.inkMuted).width('100%').copyOption(CopyOptions.LocalDevice)
    }
  }

  /** A run that gave no program: why, the compiler's words, and what a service that did not answer cost. */
  @Builder
  failedCard() {
    Column({ space: 8 }) {
      if (this.metricSelection < 0) {
        Text(this.status.length > 0 ? this.status : 'Nothing was built')
          .fontSize(13).fontColor(app.warningInk).width('100%').copyOption(CopyOptions.LocalDevice)
        if (this.pendingRequest.length > 0) {
          Row({ space: 4 }) {
            Text(this.pendingRequest).fontSize(13).fontColor(app.inkSoft).maxLines(3)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
            this.requestAction('sys.symbol.square_on_square_fill', true, () => { copyText(this.getUIContext(), this.pendingRequest) })
            this.requestAction('sys.symbol.square_and_pencil', true, () => { this.editFailedRequest() })
          }
          .width('100%')
        }
        this.failureDetails()
      }
      if (this.metricHistory.length > 0) { this.requestInsights(true) }
      if (this.previewVbc2.length > 0 && !this.hasResult()) {
        Text(this.previewNote).fontSize(12).fontColor(app.warningInk).width('100%')
        VeraPreview({ previewOnly: true, vbc2: this.previewVbc2, embedded: true })
          .width('100%').borderRadius(12).clip(true).opacity(0.6)
      }
      if (this.metricHistory.length > 0) { this.requestHistoryPanel() }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(12)
    .backgroundColor(app.surface)
    .borderRadius(14)
  }

  /**
   * The one box: the first message asks for an app, the ones after it ask for a change to it. It floats over the page as a
   * rounded card with a shadow and a margin on every side, so that it reads as something laid over the program and not as
   * its bottom edge. One round button on its right does whatever is next: send, or stop while a run is going. In full
   * screen a button at its left folds the box away, and the button that brings it back is that same button, in the same
   * place.
   */
  @Builder
  composer() {
    Column({ space: 4 }) {
    if (this.rewriting) {
      Row({ space: 4 }) {
        Text('Editing the request: sending builds it again in its place')
          .fontSize(12).fontColor(app.inkMuted).layoutWeight(1).maxLines(2)
          .padding({ left: 10 })
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(16).fontColor([app.inkMuted])
        }
        .width(28)
        .height(28)
        .backgroundColor(Color.Transparent)
        .onClick(() => { this.cancelRequestEdit() })
      }
      .width('100%')
    }
    Row({ space: 8 }) {
      if (this.fullscreen && this.hasResult()) {
        this.foldButton(true)
      }
      TextInput({ placeholder: this.makeWidget ? (hasWidgetFunction(this.compiledSource) ?
        (this.widgetFresh ? 'What should the new widget show?' : 'Change something...') : 'What should it show?') :
        (this.hasResult() || this.baseVersionId.length > 0 ? 'What to change?' : 'Describe the app you want...'),
        text: this.draft })
        .onChange((value: string) => { this.draft = value })
        .onSubmit(() => { this.send() })
        // The box is enabled again when a run ends and takes the focus back; that must not open the keyboard over the
        // result. A tap on the box still does.
        .enableKeyboardOnFocus(false)
        .onFocus(() => { this.composerFocused = true })
        .onBlur(() => { this.composerFocused = false })
        .layoutWeight(1)
        .height(44)
        .fontSize(16)
        .backgroundColor(Color.Transparent)
        .enabled(!this.generating && !this.snapshotting && this.baseError.length === 0)
      this.actionButton()
    }
    .width('100%')
    }
    .width('calc(100% - 24vp)')
    .margin({ left: 12, right: 12, top: 8, bottom: 10 })
    .padding(6)
    .backgroundColor(app.surface)
    .borderRadius(30)
    .border({ width: 1, color: app.line })
    .shadow({ radius: 16, color: '#33000000', offsetY: -2 })
  }

  /** A small round button beside a request: copy it, or edit it. */
  @Builder
  requestAction(symbol: string, enabled: boolean, tap: () => void) {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph($r(symbol)).fontSize(18).fontColor([app.inkSoft])
    }
    .width(36)
    .height(36)
    .backgroundColor(app.background)
    .opacity(enabled ? 1 : 0.4)
    .enabled(enabled)
    .onClick(tap)
  }

  /** The round button on the right of the box; see composer. */
  @Builder
  actionButton() {
    if (this.generating || this.snapshotting) {
      this.roundButton({ symbol: 'sys.symbol.square_fill', enabled: true, tap: () => { this.stopGeneration() } })
    } else {
      this.roundButton({ symbol: 'sys.symbol.arrow_up', enabled: this.draft.trim().length > 0 && this.canGenerate(),
        tap: () => { this.send() } })
    }
  }

  /**
   * One object literal, not separate arguments: a @Builder's arguments passed by value are read once, and the send button
   * then stayed as dim and as disabled as it was over the empty box whatever was typed into it.
   */
  @Builder
  roundButton(spec: RoundButtonSpec) {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph($r(spec.symbol)).fontSize(22).fontColor([app.onPrimary])
    }
    .width(44)
    .height(44)
    .backgroundColor(app.primary)
    .opacity(spec.enabled ? 1 : 0.4)
    .enabled(spec.enabled)
    .onClick(spec.tap)
  }

  /**
   * Folds the box away in full screen, and brings it back: one button with the arrow turned over. Both places are the same
   * point of the screen, so a second tap undoes the first without the hand moving.
   */
  @Builder
  foldButton(fold: boolean) {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph($r(fold ? 'sys.symbol.chevron_down' : 'sys.symbol.chevron_up')).fontSize(18).fontColor([app.secondaryInk])
    }
    .width(FOLD_SIZE)
    .height(FOLD_SIZE)
    .backgroundColor(app.secondaryFill)
    // Over the program it needs a shadow to be seen; in the box it sits on the box.
    .shadow(fold ? { radius: 0 } : { radius: 8, color: '#40000000', offsetY: 2 })
    .onClick(() => { this.composerHidden = fold })
  }

  /** The title bar's buttons: the program full screen once there is one, the settings, a new app. */
  private barMenus(): NavigationMenuItem[] {
    let items: NavigationMenuItem[] = []
    // The widget screen has one thing to do besides the connection: New belongs to making an app.
    if (this.makeWidget) { return [settingsMenuItem(this.pathStack)] }
    if (this.hasResult() && !this.generating && !this.makeWidget) {
      items.push({
        value: 'Full screen',
        symbolIcon: new SymbolGlyphModifier($r('sys.symbol.arrow_up_left_and_arrow_down_right')),
        action: () => { this.setFullscreen(true) }
      })
    }
    items.push(settingsMenuItem(this.pathStack))
    items.push({
      value: 'New',
      symbolIcon: new SymbolGlyphModifier($r('sys.symbol.plus')),
      action: () => { this.confirmNew() }
    })
    return items
  }

  /**
   * A new app opens over the whole screen: in the pane under the request it had a third of the height and was read through
   * a slot (the Try one of these demos). Only a new one: a change keeps whichever view the person was in. The run's line stays
   * over it for a few seconds; the collapse button and Back return to the pane, where the line, Code and Metrics are.
   */
  private async openWhole(firstPresentation: boolean = false): Promise<void> {
    if (this.disposed || this.snapshotting || this.fullscreen) { return }
    if (firstPresentation) {
      this.cornerHidden = false
      this.tab = TAB_PREVIEW
      this.composerHidden = false
      this.fullscreen = true
    } else {
      let pending = this.setFullscreen(true)
      let request = this.snapshotRequestId
      if (!await pending || this.disposed || request !== this.snapshotRequestId || !this.fullscreen) { return }
    }
    this.readyNote = true
    // The line of an earlier run goes with its own timer, not this run's line with it.
    if (this.readyNoteTimer >= 0) { clearTimeout(this.readyNoteTimer) }
    this.readyNoteTimer = setTimeout(() => { this.readyNoteTimer = -1; this.readyNote = false }, READY_NOTE_MS)
  }

  /** A new program starts at its top: the corner buttons show again (a short one may never scroll to bring them back). */
  showCorner(): void { this.cornerHidden = false }

  /** A seed is read on mount, not when the async load completes. Never mount an unseeded saved layout. */
  private layoutPreviewKeys(): number[] {
    if (this.layoutStateActive && (this.widgetStateLoading || this.baseError.length > 0)) { return [] }
    return [this.layoutPreviewId]
  }

  /** What was typed into the program goes with it to the other view, which draws a program of its own. */
  private async setFullscreen(on: boolean): Promise<boolean> {
    if (this.layoutStateActive && (this.saving || this.widgetStateLoading)) { return false }
    if (this.disposed || this.snapshotting) { return false }
    // Read-only benchmark previews never start a live session to snapshot.
    if (this.recordBench.length > 0) {
      this.tab = TAB_PREVIEW
      this.composerHidden = false
      this.fullscreen = on
      return true
    }
    let controller = this.previewController
    let run = this.runId
    let project = this.projectId
    let version = this.baseVersionId
    let program = this.compiledVbc2
    let source = this.compiledSource
    let request = ++this.snapshotRequestId
    let current = (): boolean => !this.disposed && request === this.snapshotRequestId && run === this.runId &&
      controller === this.previewController && project === this.projectId && version === this.baseVersionId &&
      program === this.compiledVbc2 && source === this.compiledSource
    this.snapshotting = true
    try {
      let snapshot = await controller.flushAndSnapshot()
      if (!current()) { return false }
      if (this.layoutStateActive && !snapshot) { throw new Error('No current snapshot') }
      this.cornerHidden = false
      this.carriedState = snapshot.length > 0 ? snapshot : this.liveState
      if (this.layoutStateActive) {
        this.updateLiveState(this.carriedState)
        this.previewController = new VeraPreviewController()
        this.layoutPreviewId++
      }
      this.tab = TAB_PREVIEW
      this.composerHidden = false
      this.fullscreen = on
      return true
    } catch (e) {
      if (current()) { this.status = 'Could not capture app state: ' + (e as Error).message }
      return false
    } finally {
      if (request === this.snapshotRequestId) { this.snapshotting = false }
    }
  }

  /**
   * Full screen: nothing but the program, and the box under it for the next request. While a change is being made the
   * program stays as it was, with what the run is doing in a small label over it, and the agent's question under it.
   */
  @Builder
  fullscreenPane() {
    Column() {
      Stack({ alignContent: Alignment.TopEnd }) {
        // With the box folded, the round button lies over the bottom corner: the program gets room to scroll clear of it.
        ForEach(this.layoutPreviewKeys(), (id: number) => {
          VeraPreview({ controller: this.previewController, previewOnly: this.recordBench.length > 0,
            vbc2: this.compiledVbc2, seedState: this.carriedState, destinationHidden: this.destinationHidden,
            bottomRoom: this.composerHidden ? FOLD_ROOM : 0,
            onStateSnapshot: this.previewSnapshot(this.previewController),
            // The two round buttons lie over the program's corner: on the way down they would cover its rows (a stop's
            // Navigate button, measured on Istanbul layover), so they step aside and come back on the way up.
            onReadingDown: (down: boolean): void => { this.getUIContext().animateTo({ duration: 180 }, () => { this.cornerHidden = down }) } })
            .width('100%')
            .height('100%')
            .enabled(!this.layoutStateActive || (!this.generating && !this.saving && !this.snapshotting))
        }, (id: number): string => id.toString())
        Row({ space: 8 }) {
          // Save without leaving full screen: a name is asked for the first time, as ever; greyed out once it is saved.
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.save'))
              .fontSize(18).fontColor([this.isSaved() ? app.inkDisabled : app.primaryInk])
          }
          .width(36)
          .height(36)
          .backgroundColor(app.surface)
          .shadow({ radius: 4, color: '#26000000', offsetY: 1 })
          .enabled(this.recordBench.length === 0 && !this.generating && !this.isSaved())
          .opacity(this.generating ? 0.5 : 1)
          .onClick(() => { this.doSave() })
          // Keeps the app, then the widget screen: the card on the home screen is made from a saved version.
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.square_grid_2x2')).fontSize(18).fontColor([app.primaryInk])
          }
          .width(36)
          .height(36)
          .backgroundColor(app.surface)
          .shadow({ radius: 4, color: '#26000000', offsetY: 1 })
          .enabled(this.recordBench.length === 0 && !this.generating)
          .opacity(this.generating ? 0.5 : 1)
          .accessibilityText('Make a widget')
          .onClick(() => { this.startWidget() })
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.arrow_down_right_and_arrow_up_left')).fontSize(18).fontColor([app.secondaryInk])
          }
          .width(36)
          .height(36)
          .backgroundColor(app.surface)
          .shadow({ radius: 4, color: '#26000000', offsetY: 1 })
          .onClick(() => { this.setFullscreen(false) })
        }
        .margin({ top: 8, right: 8 })
        .opacity(this.cornerHidden ? 0 : 1)
        .translate({ y: this.cornerHidden ? -56 : 0 })
        .hitTestBehavior(this.cornerHidden ? HitTestMode.None : HitTestMode.Default)
        if (this.generating || !this.compiled || this.readyNote) {
          Row({ space: 8 }) {
            if (this.generating) { LoadingProgress().width(16).height(16) }
            Text(this.status.length > 0 ? this.status : 'Working...')
              .fontSize(12).fontColor(this.generating ? app.inkSoft : (this.compiled ? app.successInk : app.warningInk)).maxLines(3)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .padding({ left: 10, right: 10, top: 6, bottom: 6 })
          .backgroundColor(app.surface)
          .borderRadius(12)
          .shadow({ radius: 4, color: '#26000000', offsetY: 1 })
          // Left of the collapse button, not over it.
          .constraintSize({ maxWidth: '75%' })
          .margin({ top: 12, right: 100 })
        }
        if (this.composerHidden) {
          // Where the fold button was in the box: margin 12 and the box's border and padding in, margin 10 and the same up.
          Column() { this.foldButton(false) }
            .position({ left: 19, bottom: 17 })
        }
      }
      .width('100%')
      .layoutWeight(1)
      .clip(true)
      if (this.questionText.length > 0) {
        QuestionCard({ question: this.questionText, options: this.questionOptions, fallback: this.questionFallback,
          onPick: (index: number): void => { this.settleQuestion(index) },
          onTyped: (text: string): void => { this.settleQuestion(text) } })
          .margin({ left: 12, right: 12, top: 8 })
      }
    }
    .width('100%')
    .layoutWeight(1)
  }

  /**
   * Make widget: the card as the home screen will draw it, ready-made requests under it, and the one thing to do next --
   * put it on the home screen. The code is on the project page, under the version it is saved as.
   */
  @Builder
  widgetPane() {
    Column({ space: 10 }) {
      Stack() {
        // Redo shows the empty card: the old widget is what is being replaced, not the start of the new one.
        if (hasWidgetFunction(this.compiledSource) && !this.widgetFresh) {
          WidgetPreview({ vbc2: this.compiledVbc2, seedState: this.widgetSeed, title: this.widgetTitle })
            .width('100%')
            .height('100%')
            .opacity(this.generating ? 0.5 : 1)
        } else {
          Column({ space: 10 }) {
            if (this.generating) {
              LoadingProgress().width(28).height(28)
            }
            Text(this.generating ? 'Making the widget...' :
              (this.widgetFresh ? 'Your new widget appears here' : 'Your widget appears here'))
              .fontSize(13).fontColor(app.inkMuted).textAlign(TextAlign.Center)
          }
          .width(172)
          .height(172)
          .justifyContent(FlexAlign.Center)
          .borderRadius(20)
          .border({ width: 1.5, color: app.lineStrong, style: BorderStyle.Dashed })
        }
      }
      .width('100%')
      .layoutWeight(1)

      if (this.generating) {
        Row({ space: 8 }) {
          LoadingProgress().width(16).height(16)
          Text(this.status.length > 0 ? this.status : 'Making the widget...')
            .fontSize(13).fontColor(app.inkSoft).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      } else if (this.widgetFailed()) {
        this.widgetFailureCard()
      } else if (this.widgetChangeNote().length > 0) {
        Text(this.widgetChangeNote() === 'same' ? 'Looks the same as before. Try saying what to change.' :
          (this.widgetChangeNote() === 'made' ? '\u2713 Widget made' : '\u2713 Updated'))
          .fontSize(13)
          .fontColor(this.widgetChangeNote() === 'same' ? app.warningInk : app.successInk)
          .padding({ left: 12, right: 12, top: 4, bottom: 4 })
          .borderRadius(12)
          .backgroundColor(this.widgetChangeNote() === 'same' ? app.warningFill : app.successFill)
      }

      if (!this.generating) {
        Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Center }) {
          ForEach(this.widgetSuggestions(), (suggestion: WidgetSuggestion) => {
            Button(suggestion.label)
              .attributeModifier(new QuietButton())
              .height(32).fontSize(13)
              .margin(4)
              .enabled(this.canGenerate() && this.baseError.length === 0)
              .onClick(() => { this.sendWidget(suggestion.ask, suggestion.label) })
          }, (suggestion: WidgetSuggestion) => suggestion.label)
        }
        .width('100%')
      }

      this.widgetAction()
    }
    .width('100%')
    .layoutWeight(1)
    .alignItems(HorizontalAlign.Center)
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
  }

  /** After a new app's first save: one tap to its widget, one to say no. */
  @Builder
  widgetOfferCard() {
    Column() {
      Row({ space: 12 }) {
        SymbolGlyph($r('sys.symbol.square_grid_2x2')).fontSize(22).fontColor([app.primaryInk])
        Column({ space: 2 }) {
          Text('Put it on your home screen?').fontSize(14).fontWeight(FontWeight.Medium).fontColor(app.inkStrong)
          Text('A small card with what matters most.').fontSize(12).fontColor(app.inkMuted)
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        Button('Make widget')
          .attributeModifier(new TonalButton())
          .height(32).fontSize(13)
          .onClick(() => { this.openWidgetFromOffer() })
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(14).fontColor([app.inkMuted])
        }
        .width(28)
        .height(28)
        .backgroundColor(Color.Transparent)
        .onClick(() => { this.widgetOffer = false })
      }
      .width('100%')
      .padding(12)
      .backgroundColor(app.surface)
      .borderRadius(12)
      .shadow({ radius: 4, color: '#1A000000', offsetY: 1 })
    }
    .width('100%')
    .padding({ left: 12, right: 12, bottom: 4 })
  }

  /** Done: the project's page, where the widget now reads "On home screen" -- not the screen the app was made on. */
  private finishWidget(): void {
    let names = this.pathStack.getAllPathName()
    if (names.length >= 2 && names[names.length - 2] === 'project') { this.close(); return }
    if (this.disposed || this.closing || this.projectId.length === 0) { this.close(); return }
    let p = new AppRouteParams()
    p.projectId = this.projectId
    this.closing = true
    this.pathStack.replacePath({ name: 'project', param: p })
  }

  /** The widget screen, in place of this one: the app is saved, and Back from the widget goes where Back from here did. */
  private openWidgetFromOffer(): void {
    if (this.generating || this.projectId.length === 0 || !this.isSaved()) { return }
    this.widgetOffer = false
    let p = new AppRouteParams()
    p.projectId = this.projectId
    p.baseVersionId = this.baseVersionId
    p.makeWidget = '1'
    this.closing = true
    this.pathStack.replacePath({ name: 'generate', param: p })
  }

  /** Why the widget was not made, in plain words first; the checks' own words a tap away. */
  @Builder
  widgetFailureCard() {
    Column({ space: 6 }) {
      Text('Couldn\'t make that one. Try simpler wording or pick a suggestion.')
        .fontSize(13).fontColor(app.warningInk).width('100%')
      Row({ space: 16 }) {
        Text(this.widgetFailureOpen ? 'Hide details' : 'Details \u203A')
          .fontSize(12).fontColor(app.inkMuted)
          .onClick(() => { this.widgetFailureOpen = !this.widgetFailureOpen })
        if (this.widgetAsk.length > 0) {
          Text('Try again').fontSize(12).fontColor(app.primaryInk)
            .onClick(() => { this.sendWidget(this.widgetAsk, this.requestLabel) })
        }
      }
      .width('100%')
      if (this.widgetFailureOpen) {
        Text(this.widgetFailureText()).fontSize(11).fontColor(app.inkSoft).fontFamily('monospace')
          .maxLines(12).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          .copyOption(CopyOptions.LocalDevice)
      }
    }
    .width('100%')
    .padding(10)
    .backgroundColor(app.warningFill)
    .borderRadius(10)
  }

  /** The widget screen's one button: put the card on the home screen, or say it is there. */
  @Builder
  widgetAction() {
    if (hasWidgetFunction(this.compiledSource) && !this.generating && !this.widgetFresh) {
      Column({ space: 8 }) {
        if (this.isSaved() && this.widgetCardsState === 'ready' && this.bindFormId.length === 0 &&
          (this.widgetCards > 0 || this.widgetPlacedHere)) {
          Button('\u2713 On home screen')
            .attributeModifier(new TonalButton())
            .width('100%')
            .enabled(false)
          Text('Done').fontSize(14).fontColor(app.primaryInk).onClick(() => { this.finishWidget() })
        } else {
          Button(this.widgetChecking ? 'Checking...' : this.widgetAdding ? 'Adding...' : this.widgetActionLabel())
            .attributeModifier(new PrimaryButton())
            .width('100%')
            .enabled(!this.widgetAdding && !this.widgetChecking &&
              (this.widgetCardsState !== 'loading' || this.bindFormId.length > 0))
            .onClick(() => { this.addToHomeScreen(false) })
          if (!this.isSaved() && (this.widgetCardsState !== 'ready' || this.widgetCards === 0) && this.bindFormId.length === 0) {
            Text('Save without adding').fontSize(13).fontColor(app.inkMuted).onClick(() => { this.doSave() })
          }
        }
        if (this.widgetNote.length > 0) {
          Text(this.widgetNote).fontSize(13).fontColor(app.inkSoft).textAlign(TextAlign.Center).width('100%')
        }
      }
      .width('100%')
    }
  }

  /** The program that runs, over the whole space: its status and Save on top, then Preview, Code or Metrics. */
  @Builder
  resultPane() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Column({ space: 2 }) {
          // One line of status: the button beside it already says whether this is saved.
          Text(this.resultNote().length > 0 ? this.resultNote() : (this.isSaved() ? 'Saved' : 'Ready'))
            .fontSize(15).fontWeight(FontWeight.Medium)
            .fontColor(this.compiled ? app.successInk : app.inkStrong).maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        Button('Widget')
          .attributeModifier(new TonalButton())
          .fontSize(13)
          .height(34)
          .enabled(this.recordBench.length === 0 && !this.generating)
          .onClick(() => { this.startWidget() })
        Button(this.isSaved() ? 'Saved' : 'Save')
          .attributeModifier(new PrimaryButton())
          .fontSize(13)
          .height(34)
          .enabled(this.recordBench.length === 0 && !this.generating && !this.isSaved())
          .onClick(() => { this.doSave() })
      }
      .width('100%')

      // What was asked, in one line; tapped, every request that led here.
      if (this.acceptedRequest.length > 0) {
        Row({ space: 4 }) {
          Text(this.shownRequest(this.requestOpen && this.requestHistory.length > 0 ? this.requestHistory : this.acceptedRequest))
            .fontSize(13)
            .fontColor(app.inkSoft)
            .maxLines(this.requestOpen ? 12 : 1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            // Selecting text takes the tap, so only the open history can be copied; closed, the tap opens it.
            .copyOption(this.requestOpen ? CopyOptions.LocalDevice : CopyOptions.None)
          if (this.requestExpands()) {
            SymbolGlyph($r(this.requestOpen ? 'sys.symbol.chevron_up' : 'sys.symbol.chevron_down')).fontSize(20).fontColor([app.inkMuted])
          }
          this.requestAction('sys.symbol.square_on_square_fill', true, () => { copyText(this.getUIContext(), this.acceptedRequest) })
          if (this.acceptedBase !== null) {
            this.requestAction('sys.symbol.square_and_pencil', !this.generating, () => { this.editRequest() })
          }
        }
        .width('100%')
        .constraintSize({ minHeight: 40 })
        .alignItems(this.requestOpen ? VerticalAlign.Top : VerticalAlign.Center)
        .onClick(() => { if (this.requestExpands()) { this.requestOpen = !this.requestOpen } })
      }

      if ((this.tab !== TAB_METRICS || this.metricSelection < 0) && this.generatedSource.trim() !== this.compiledSource.trim()) {
        Text('The last attempt was not applied. Save keeps the previous successful code and version request.')
          .fontSize(12).fontColor(app.warningInk).width('100%')
        // And why: the program that stays is the old one, and its errors are the only place to read them.
        this.failureDetails()
      }

      Row({ space: 6 }) {
        this.tabButton('Preview', TAB_PREVIEW)
        this.tabButton('Code', TAB_CODE)
        this.tabButton('Metrics', TAB_METRICS)
        if (this.showsWidgetTab()) {
          this.tabButton('Widget', TAB_WIDGET)
        }
      }
      .width('100%')

      Stack() {
        // Kept built under the other tabs, hidden, so what was typed into the running program is still there on return.
        ForEach(this.layoutPreviewKeys(), (id: number) => {
          VeraPreview({ controller: this.previewController, previewOnly: this.recordBench.length > 0,
            vbc2: this.compiledVbc2, seedState: this.carriedState, destinationHidden: this.destinationHidden,
            onStateSnapshot: this.previewSnapshot(this.previewController) })
            .width('100%')
            .height('100%')
            .visibility(this.tab === TAB_PREVIEW ? Visibility.Visible : Visibility.Hidden)
            .enabled(!this.layoutStateActive || (!this.generating && !this.saving && !this.snapshotting))
        }, (id: number): string => id.toString())
        if (this.tab === TAB_WIDGET) {
          WidgetPreview({ vbc2: this.compiledVbc2, seedState: this.widgetSeed, title: this.widgetTitle })
            .width('100%')
            .height('100%')
        } else if (this.tab !== TAB_PREVIEW) {
          Column({ space: 8 }) {
            if (this.tab === TAB_METRICS && this.metricSelection >= 0) { this.latestRequestButton() }
            Scroll(this.metricScroll) {
              this.detailsPanel()
            }
            .width('100%')
            .layoutWeight(1)
            .align(Alignment.Top)
            .scrollBar(BarState.Off)
            .padding({ top: 8, bottom: 8, left: 4, right: 4 })
          }
          .width('100%')
          .height('100%')
        }
      }
      .width('100%')
      .layoutWeight(1)
      .backgroundColor(app.surface)
      .borderRadius(12)
      .clip(true)
      .border({ width: 1, color: app.line })
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
  }

  /** One of the card's tabs. */
  @Builder
  tabButton(label: string, name: string) {
    Button(label)
      .type(ButtonType.Capsule).fontSize(12).height(30).layoutWeight(1)
      .fontWeight(this.tab === name ? FontWeight.Medium : FontWeight.Normal)
      .backgroundColor(this.tabTint(name)).fontColor(this.tabInk(name))
      .onClick(() => {
        // The widget is drawn over what the app preview holds now.
        if (name === TAB_WIDGET) { this.widgetSeed = this.liveState.length > 0 ? this.liveState : this.carriedState }
        this.tab = name
      })
  }

  /** Make widget, or a program that already has one. */
  private showsWidgetTab(): boolean {
    return this.makeWidget || hasWidgetFunction(this.compiledSource)
  }

  /** The source or the figures of the run, under the tab that was chosen. */
  @Builder
  detailsPanel() {
    Column({ space: 8 }) {
      if (this.tab === TAB_METRICS) {
        Column({ space: 10 }) {
          if (this.metricSelection < 0) {
            if (this.stages.length > 0 || this.metricHistory.length > 0) { this.stagesPanel() }
            if (this.metricHistory.length > 0) { this.requestInsights(false) }
            if (this.selectorMetrics.length > 0) { this.selectorPanel() }
            if (this.lastTemplatePick.length > 0) { this.editCheckPanel() }
            if (this.attempts.length > 0) { this.attemptsPanel() }
            if (this.sideCalls.length > 0 || this.attempts.length > 0) { this.tokensPanel() }
            if (this.stages.length > 0 || this.attempts.length > 0 || this.tools.length > 0) { this.toolsPanel() }
            if (this.services.length > 0) { this.servicesPanel() }
            if (this.leftOut.length > 0) { this.leftOutPanel() }
            if (this.metricHistory.length === 0 && this.attempts.length === 0 && this.stages.length === 0) {
              Text('No run yet').fontSize(13).fontColor(app.inkDisabled).width('100%').textAlign(TextAlign.Center).padding({ top: 12 })
            }
          } else {
            this.requestInsights(true)
          }
          if (this.metricHistory.length > 0) { this.requestHistoryPanel() }
        }
        // The measured width, so that the cards (92% of it) are centred in the pane drawn and not in the wider box a percentage
        // resolves against; before the first measure the percentage stands in.
        .width(this.metricsWidth > 0 ? this.metricsWidth : '100%')
        .alignItems(HorizontalAlign.Center)
        .onAreaChange((_old: Area, area: Area): void => {
          let w = Number(area.width)
          if (w > 0 && Math.abs(w - this.metricsWidth) > 0.5) { this.metricsWidth = w }
        })
      } else {
        // Lines are not wrapped: a wrapped line of code reads as two, and an indent is what shows its nesting.
        Button('Copy code')
          .attributeModifier(new QuietButton())
          .height(32).fontSize(12)
          .margin({ left: 10, top: 6, bottom: 4 })
          .alignSelf(ItemAlign.Start)
          .onClick(() => { copyText(this.getUIContext(), this.compiledSource) })
        Scroll() {
          Text(this.compiledSource)
            .fontSize(12).fontFamily('monospace').fontColor(app.inkStrong).padding(10)
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .align(Alignment.TopStart)
        .width('100%')
        .backgroundColor(app.background)
        .borderRadius(10)
      }
    }
    .width('100%')
  }

  /** Sends what was typed: a request for an app while there is none, a change to it once there is. */
  private currentBase(): RequestBase {
    let base = new RequestBase()
    base.compiledSource = this.compiledSource
    base.compiledVbc2 = this.compiledVbc2
    base.compositionJson = this.compositionJson
    base.layoutStateActive = this.layoutStateActive
    if (this.layoutStateActive) { base.layoutSnapshot = this.carriedState }
    base.templateKinds = this.templateKinds.slice()
    base.requestHistory = this.requestHistory
    base.acceptedRequest = this.acceptedRequest
    base.acceptedComposition = this.acceptedComposition
    base.acceptedOrigin = this.acceptedOrigin
    base.acceptedMetrics = this.acceptedMetrics
    base.modelWrote = this.modelWrote
    base.before = this.acceptedBase
    return base
  }

  /**
   * Puts back what was on the screen before the last accepted request, so that the edit of it sent now runs in its place: a
   * change on the version before it, or a new app when it was the first request.
   */
  private restoreBase(base: RequestBase): void {
    if (base.compiledSource.length === 0) { this.previewController = new VeraPreviewController() }
    this.compiledSource = base.compiledSource
    this.compiledVbc2 = base.compiledVbc2
    this.generatedSource = base.compiledSource
    this.compositionJson = base.compositionJson
    this.templateKinds = base.templateKinds.slice()
    this.requestHistory = base.requestHistory
    this.acceptedRequest = base.acceptedRequest
    this.acceptedComposition = base.acceptedComposition
    this.acceptedOrigin = base.acceptedOrigin
    this.acceptedMetrics = base.acceptedMetrics
    this.telemetry.setTotals(base.acceptedMetrics !== null ? this.copyMetrics(base.acceptedMetrics) : new VersionMetrics())
    this.modelWrote = base.modelWrote
    this.acceptedBase = base.before
    this.requestOpen = false
    if (base.compiledSource.length === 0) {
      // A new app: nothing to change and nothing typed into it to carry over.
      this.previousSource = ''
      this.carriedState = ''
      this.liveState = ''
    }
  }

  /** The last request, into the box to be edited and sent again in its place. */
  private editRequest(): void {
    if (this.generating || this.acceptedBase === null) { return }
    this.draft = this.acceptedRequest
    this.rewriting = true
    this.fullscreen = false
  }

  private cancelRequestEdit(): void {
    if (this.snapshotting) {
      this.snapshotRequestId++
      this.snapshotting = false
      this.refinePrompt = ''
    }
    this.rewriting = false
    this.draft = ''
  }

  /** A request that built nothing, into the box: sending it is a new try on the screen as it is. */
  private editFailedRequest(): void {
    if (this.generating) { return }
    this.draft = this.pendingRequest
    this.rewriting = false
  }

  /** Cards on the home screen that show this project. */
  private async readWidgetCards(projectId: string): Promise<number> {
    await refreshFormBindings(this.hostContext())
    return formBindings.formsFor(projectId).length
  }

  private async refreshWidgetCards(): Promise<void> {
    const projectId: string = this.projectId
    const generation: number = ++this.widgetCardsGeneration
    if (this.widgetCardsState !== 'ready') { this.widgetCardsState = 'loading' }
    let cards: number
    try { cards = await this.readWidgetCards(projectId) } catch (e) {
      if (!this.disposed && projectId === this.projectId && generation === this.widgetCardsGeneration) {
        this.widgetCardsState = 'unavailable'
      }
      console.error('Read widget bindings failed: ' + (e as Error).message)
      return
    }
    if (this.disposed || projectId !== this.projectId || generation !== this.widgetCardsGeneration) { return }
    this.widgetCards = cards
    this.widgetCardsState = 'ready'
  }

  /**
   * The launcher's widget list adds the card in the form's own process (formBindings.takeOffer): watched for a minute, so
   * the button says it is there once it is.
   */
  private watchForCard(): void {
    let tries: number = 0
    const projectId: string = this.projectId
    let tick = async (): Promise<void> => {
      if (this.disposed || projectId !== this.projectId) { return }
      await this.refreshWidgetCards()
      if (this.disposed || projectId !== this.projectId) { return }
      if (this.widgetCardsState === 'ready' && this.widgetCards > 0) {
        this.widgetPlacedHere = true; this.widgetNote = ''; return
      }
      tries++
      if (tries < 60) { setTimeout(tick, 1000) }
    }
    setTimeout(tick, 1000)
  }

  /** The first widget is asked for in one tap; one that is there, changed in one. */
  private widgetSuggestions(): WidgetSuggestion[] {
    let key = (this.widgetFresh ? 'fresh:' : 'change:') + this.compiledSource
    if (this.widgetChipsFor !== key) {
      this.widgetChipsFor = key
      this.widgetChips = hasWidgetFunction(this.compiledSource) && !this.widgetFresh ? changeSuggestions(this.compiledSource) :
        firstSuggestions(withoutWidget(this.compiledSource))
    }
    return this.widgetChips
  }

  /**
   * What the last request did to the card: made it, changed it, or left it looking as it was -- the last one says so,
   * since a request the card cannot show otherwise reads as nothing having happened.
   */
  private widgetChangeNote(): string {
    if (this.widgetBeforeVbc2.length === 0 || this.compiledVbc2 === this.widgetBeforeVbc2 ||
      !hasWidgetFunction(this.compiledSource)) { return '' }
    if (this.widgetChangeFor !== this.compiledVbc2) {
      this.widgetChangeFor = this.compiledVbc2
      this.widgetChangeText = !this.widgetBeforeHad ? 'made' :
        (sameCard(this.widgetBeforeVbc2, this.compiledVbc2, this.widgetSeed) ? 'same' : 'updated')
    }
    return this.widgetChangeText
  }

  /** A suggestion or Try again: sent as if typed into the box. */
  private sendWidget(ask: string, label: string = ''): void {
    if (this.generating || this.snapshotting || this.saving || this.widgetStateLoading) { return }
    this.chipLabel = label
    this.draft = ask
    this.send()
  }

  /** The last request built nothing: the model's checks said no, or the reply did not compile. */
  private widgetFailed(): boolean {
    if (this.widgetFailure.length > 0) { return true }
    return this.runs.length > 0 && (!this.compiled || this.generatedSource.trim() !== this.compiledSource.trim())
  }

  private widgetFailureText(): string {
    if (this.widgetFailure.length > 0) { return this.widgetFailure }
    return this.compileErrors.length > 0 ? this.compileErrors : this.status
  }

  private widgetActionLabel(): string {
    if (this.bindFormId.length > 0) { return 'Show on this card' }
    if (this.widgetCardsState === 'loading') { return 'Checking cards...' }
    if (this.widgetCardsState === 'unavailable') { return 'Retry card status' }
    if (this.widgetCards > 0) { return 'Update widget' }
    return 'Add to home screen'
  }

  /**
   * Save the widget, and put it on the home screen: on the card it was opened for, or a new one when there are none.
   */
  private async addToHomeScreen(leave: boolean): Promise<void> {
    if (this.disposed || this.generating || this.saving || this.widgetAdding || this.widgetChecking || this.widgetStateLoading) { return }
    if (this.bindFormId.length === 0 && this.widgetCardsState !== 'ready') {
      await this.refreshWidgetCards()
      return
    }
    this.widgetAdding = true
    this.widgetNote = ''
    const project = this.projectId
    const run = this.runId
    let placed = false
    try {
      if (!this.isSaved() && !(await this.checkWidgetSave() && await this.commitSave())) { return }
      if (this.disposed || this.generating || project !== this.projectId || run !== this.runId) { return }
      if (this.bindFormId.length > 0) {
        await bindLiveForm(this.bindFormId, project)
        if (this.disposed || project !== this.projectId || run !== this.runId) { return }
        this.bindFormId = ''
        this.widgetAdding = false
        returnToLibrary(this.pathStack)
        return
      }
      const cards: number = await this.readWidgetCards(project)
      if (this.disposed || project !== this.projectId || run !== this.runId) { return }
      if (cards === 0) {
        let message = await publishLiveWidget(project)
        if (this.disposed || project !== this.projectId || run !== this.runId) { return }
        placed = message === WIDGET_ADDED
        if (!placed) { this.widgetNote = message; this.watchForCard() }
      } else {
        placed = true
      }
    } catch (e) {
      this.widgetNote = e instanceof FormBindingRefreshError ? e.message : 'Could not add the widget: ' + (e as Error).message
    } finally {
      this.widgetAdding = false
    }
    if (this.disposed) { return }
    this.refreshWidgetCards()
    this.widgetPlacedHere = this.widgetPlacedHere || placed
    if (leave && placed) { this.close() }
  }

  private async send(): Promise<void> {
    let text = this.draft.trim()
    if (this.disposed || text.length === 0 || this.generating || this.snapshotting || this.saving || this.widgetStateLoading) { return }
    this.widgetOffer = false
    this.requestLabel = this.chipLabel
    this.chipLabel = ''
    if (this.makeWidget) {
      this.widgetAsk = text
      this.widgetBeforeVbc2 = this.compiledVbc2
      this.widgetBeforeHad = hasWidgetFunction(this.compiledSource) && !this.widgetFresh
      this.widgetFailure = ''
      this.widgetFailureOpen = false
      this.widgetNote = ''
    }
    const replacement = this.rewriting && this.layoutStateActive ? this.acceptedBase : null
    if (this.rewriting && replacement === null) {
      this.rewriting = false
      if (this.acceptedBase !== null) { this.restoreBase(this.acceptedBase!) }
    }
    if (this.hasResult()) {
      this.refinePrompt = text
      let controller = this.previewController
      let project = this.projectId
      let pending = this.doRefine(replacement)
      let request = this.snapshotRequestId
      await pending
      if (this.disposed || request !== this.snapshotRequestId || controller !== this.previewController || project !== this.projectId) { return }
    } else {
      this.prompt = text
      this.doGenerate()
    }
    // Emptied only once the request has gone: with no key or no model it did not, and the words stay to be sent
    // when that is put right.
    if ((this.generating || this.runOnOpen) && this.draft.trim() === text) { this.draft = '' }
    this.scrollDown()
  }

  /** A request as the person reads it: Make widget's wording for the model ("The home-screen widget should show: ") is "Widget: ". */
  private shownRequest(text: string): string {
    return text.split(WIDGET_ASK).join('Widget: ')
  }

  /** The request line has more to show when there is a history of requests or the text does not fit on one line. */
  private requestExpands(): boolean {
    return (this.requestHistory.length > 0 && this.requestHistory !== this.acceptedRequest) || this.acceptedRequest.length > 34
  }

  /** What the card says under its title: the run's own last words, or the version when nothing has run yet. */
  private resultNote(): string {
    return this.runs.length > 0 ? this.status : (this.baseVersionNumber > 0 ? 'Version ' + this.baseVersionNumber.toString() : '')
  }

  private scrollDown(): void {
    setTimeout(() => { if (!this.disposed) { this.scroller.scrollEdge(Edge.Bottom) } }, 80)
  }

  /** New starts the thread over; with a result that was never saved it asks first. */
  private confirmNew(): void {
    if (this.generating || this.saving || this.widgetStateLoading) { return }
    if (!this.hasUnsavedResult()) {
      this.startFresh()
      return
    }
    this.getUIContext().showAlertDialog({
      title: 'Start a new app?',
      message: 'The app on screen is not saved and will be lost.',
      primaryButton: { value: 'Cancel', action: () => {} },
      secondaryButton: { value: 'Start new', fontColor: app.danger, action: () => { this.startFresh() } }
    })
  }

  private startFresh(): void {
    if (this.saving || this.widgetStateLoading) { return }
    // "New" means a new app: it is no longer a version of the project this page was opened from.
    this.projectId = ''
    // Nor a widget for it.
    this.makeWidget = false
    this.widgetCardsState = 'loading'
    this.widgetCards = 0
    this.widgetPlacedHere = false
    this.widgetBase = ''
    this.startNew()
    this.runs = []
    this.program = new RunTotals()
    this.resetRunMetrics()
    this.status = ''
    this.draft = ''
    this.tab = TAB_PREVIEW
    this.fullscreen = false
    this.requestOpen = false
    this.composerOpen = false
    this.scroller.scrollEdge(Edge.Top)
  }

  /** The thread is a list of turns: the person's requests, and under the last one what is being built or was built. */
  build() {
    NavDestination() {
      Stack() {
        Column() {
          if (this.baseError.length > 0 && !this.fullscreen) {
            Text(this.baseError).fontSize(13).fontColor(app.dangerInk).width('100%').padding({ left: 16, right: 16, top: 8 })
          }
          // A program that runs takes the whole space between the bar and the box, as the whole of the screen it is; before
          // and while it is built, and when it was not, the page is a thread of cards.
          if (this.makeWidget && this.baseError.length === 0 && this.hasResult()) {
            this.widgetPane()
          } else if (this.fullscreen && this.hasResult()) {
            this.fullscreenPane()
          } else if (!this.generating && this.hasResult()) {
            this.resultPane()
          } else {
            if (!this.generating && this.metricSelection >= 0) { this.latestRequestButton() }
            List({ space: 10, scroller: this.scroller }) {
              // Nothing asked for yet: ready-made requests to start from, as an empty chat has. A tap sends one.
              if (this.runs.length === 0 && this.metricHistory.length === 0 && !this.generating &&
                  this.baseVersionId.length === 0 && !this.hasResult()) {
                ListItem() {
                  ChatStarters({ en: APP_STARTERS, flat: true, onPick: (prompt: string): void => {
                    if (this.generating) { return }
                    this.prompt = prompt
                    this.doGenerate()
                  } })
                }
                if (this.setupHint.length > 0) {
                  ListItem() {
                    Text(this.setupHint).fontSize(12).fontColor(app.inkMuted).padding({ left: 4, right: 4 })
                      .copyOption(CopyOptions.LocalDevice)
                  }
                }
              }
              if (this.generating) {
                ListItem() { this.buildCard() }
              } else if ((this.runs.length > 0 || this.metricHistory.length > 0) && !this.compiled) {
                ListItem() { this.failedCard() }
              }
            }
            .layoutWeight(1)
            .width('100%')
            .padding({ left: 12, right: 12, top: 8, bottom: 8 })
            .scrollBar(BarState.Off)
          }

          // Full screen can fold the box away, leaving the program the whole screen; a round button brings it back.
          // While a field of the program has the keyboard, the box would only take room from the program.
          if (this.widgetOffer && !this.generating && !this.makeWidget) {
            this.widgetOfferCard()
          }
          if (!(this.fullscreen && this.composerHidden && this.hasResult()) &&
            !(this.keyboardOpen && !this.composerFocused && this.hasResult())) {
            this.composer()
          }
        }
        .width('100%')
        .height('100%')
        .backgroundColor(app.background)
        if (this.naming) {
          this.nameOverlay()
        }
        if (this.leaving) {
          this.leaveOverlay()
        }
      }
      .width('100%')
      .height('100%')
    }
    .title(this.makeWidget ? (this.widgetFresh ? 'New widget \u00B7 ' : 'Widget \u00B7 ') + this.widgetTitle : this.baseVersionId.length > 0 ? 'Refine · Version ' + this.baseVersionNumber.toString() :
      (this.projectId.length === 0 ? 'New app' : 'New version'))
    .hideTitleBar((this.fullscreen && this.hasResult()) || this.naming || this.leaving)
    .backgroundColor(app.background)
    .menus(this.barMenus())
    .onBackPressed((): boolean => this.handleBack())
    .onShown(() => { this.destinationShown() })
    .onHidden(() => { this.destinationHidden = true })
  }
}

/** One of the composer's left-out notes as a person reads it: 'value "Pace": ...' is '"Pace": ...'. */
function leftOutLine(line: string): string {
  return line.replace(/^(value|input|field|figure) (?=")/, '')
}
