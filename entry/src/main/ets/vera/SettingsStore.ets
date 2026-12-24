/**
 * Device-local settings: the cloud API key, the model to call and where to call it.
 *
 * The key is written by EntryAbility from a launch parameter, so it never has
 * to be typed on the phone:
 *
 *   hdc shell aa start -a EntryAbility -b com.vera.probe.dyn \
 *     --ps deepseekKey sk-...
 *
 * `cloudKey` is a provider-neutral alias for the same stored key, for when the
 * provider is not DeepSeek:
 *
 *   hdc shell aa start -a EntryAbility -b com.vera.probe.dyn \
 *     --ps cloudKey sk-... --ps apiBase https://api.openai.com/v1 --ps apiModel gpt-4o
 *
 * `apiBase` and `apiModel` override the DeepSeek defaults and persist like the
 * key, so a provider switch survives restarts without a rebuild. The engine is
 * OpenAI-compatible chat-completions: it POSTs {apiBase}/chat/completions with a
 * Bearer key, so any endpoint that speaks that shape works. Request fields are
 * chosen by provider dialect (cloudDialect()): DeepSeek gets its `thinking` block
 * and `reasoning_effort`, DashScope/Alibaba/GLM get `enable_thinking`, and plain
 * OpenAI-compatible endpoints get only the standard `reasoning_effort` when
 * thinking is enabled -- never `enable_thinking`.
 *
 * It lives in the app sandbox ({filesDir}/vera/settings.json), not in the HAP
 * and not in this repository. Only maskedKey() is ever shown or logged.
 */

import { fileIo as fs } from '@kit.CoreFileKit'
import type { ThinkingDialect } from './harness/model/cloud/ChatEndpoint'
import { localJev } from './harness/model/decision/LocalJev'
import { localModelConfig } from './harness/model/local/LocalModelConfig'

export const DEFAULT_DEEPSEEK_BASE_URL: string = 'https://api.deepseek.com'
export const DEFAULT_DEEPSEEK_MODEL: string = 'deepseek-flash'
/**
 * reasoning_effort when none is set. On the generation benchmark (5 prompts x 3
 * runs) 'low' cut reasoning from 185k to 124k tokens and total time by a fifth
 * against the API's default, with the same first-attempt compile rate once the
 * compiler's assignment check was fixed.
 */
export const DEFAULT_REASONING_EFFORT: string = 'low'

/**
 * The three models the dashscope OpenAI-compatible endpoint fronts that this
 * app is used with, as model/label pairs across two arrays (ArkTS does not
 * take to object-literal records, and the rest of the file builds Records by
 * assignment for the same reason). glm-5.2 is GLM's own model; the two
 * deepseek-v4 models are DeepSeek models served through dashscope, so
 * isDeepSeek() is true for them and the request carries DeepSeek's native
 * thinking block, while glm-5.2 uses enable_thinking / reasoning_effort. All
 * three share one key and one base URL, so picking among them is setModel alone
 * -- the base URL is already dashscope when the picker is shown, and the stored
 * key is shared, so nothing else has to change with the selection.
 */
const MODEL_CANDIDATE_MODELS: string[] = ['glm-5.2', 'deepseek-v4-flash-0731', 'deepseek-v4.1-flash-1017']
const MODEL_CANDIDATE_LABELS: string[] = ['glm-5.2', 'ds-v4-flash', 'ds-v4.1-flash']

export function readText(path: string): string {
  try {
    let stat = fs.statSync(path)
    if (stat.size === 0) { return '' }
    return fs.readTextSync(path)
  } catch (_e) {
    return ''
  }
}

export function writeText(path: string, content: string): void {
  let file: fs.File | null = null
  let failed = false
  try {
    file = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC)
    fs.writeSync(file.fd, content)
  } catch (e) {
    failed = true
    throw e as Error
  } finally {
    if (file !== null) {
      try {
        fs.closeSync(file)
      } catch (e) {
        if (!failed) { throw e as Error }
      }
    }
  }
}

export const SELECTOR_TYPESAFE: string = 'typesafe'
export const SELECTOR_LLM: string = 'llm'
export const SELECTOR_LOCAL: string = 'local'

export class SettingsStore {
  private root: string = ''
  private apiKey: string = ''
  private model: string = DEFAULT_DEEPSEEK_MODEL
  private baseUrl: string = DEFAULT_DEEPSEEK_BASE_URL
  /**
   * The TypeSafe key, for the step that picks which intents a request needs.
   *
   * Supplied like the others -- `--ps typesafeKey ...` -- and optional in a way
   * the DeepSeek key is not: without it the whole intent catalogue goes into
   * the prompt, which is what happened before there was a selection step.
   */
  private selectorKey: string = ''
  /**
   * The Exa key, for the chat's web search. Supplied like the others,
   * `--ps exaKey ...`; without it the assistant simply has no search tool.
   */
  private exaKey: string = ''
  /**
   * DeepSeek's reasoning_effort for requests with thinking on; '' means
   * DEFAULT_REASONING_EFFORT. Supplied as `--ps reasoningEffort high` (EntryAbility).
   */
  private reasoningEffort: string = ''
  /**
   * Whether the composer's selector calls (askSelector/selectEdit) route through the
   * configured cloud model on-device instead of TypeSafe. There is no default;
   * supplied like the others -- `--ps jevProxy 1` -- and optional in the way the
   * selector key is not: without it the selector calls go straight to
   * api.typesafe.ai as they always did, so the proxy is strictly opt-in and
   * changes nothing about the TypeSafe path. It is a flag, not a URL: the
   * translation runs in-process (JevProxy.ets), so the cloud base/model/key come
   * from the existing apiBase/apiModel/cloudKey settings and there is no endpoint
   * to point at.
   */
  private jevProxy: string = ''
  // Explicit demo choice; legacy jevProxy is retained for launch-parameter compatibility.
  private selectorMode: string = SELECTOR_TYPESAFE
  /**
   * Whether every chat-completions request (Generate with its agent and side calls, Chat, Vera.Ask, Vera.Live) is
   * answered by the fine-tuned model on the phone (LocalModel.ets) instead of the cloud. '1' on, '' off; supplied as
   * `--ps localModel 1` / `--ps localModel 0`, or the switch in Settings. The cloud key is not needed while it is on.
   */
  private localModel: string = ''
  private loaded: boolean = false

  init(filesDir: string): void {
    this.root = filesDir + '/vera'
    try { fs.mkdirSync(this.root, true) } catch (_e) {}
    this.load()
  }

  isReady(): boolean { return this.root.length > 0 }

  /** The app's own folder for what it keeps ({filesDir}/vera); '' before init. */
  dir(): string { return this.root }

  private path(): string { return this.root + '/settings.json' }

  private load(): void {
    let text = readText(this.path())
    if (text.length > 0) {
      try {
        let obj = JSON.parse(text) as Record<string, Object>
        this.apiKey = (obj['apiKey'] as string) || ''
        this.model = (obj['model'] as string) || DEFAULT_DEEPSEEK_MODEL
        this.baseUrl = (obj['baseUrl'] as string) || DEFAULT_DEEPSEEK_BASE_URL
        this.selectorKey = (obj['selectorKey'] as string) || ''
        this.exaKey = (obj['exaKey'] as string) || ''
        this.reasoningEffort = (obj['reasoningEffort'] as string) || ''
        this.jevProxy = (obj['jevProxy'] as string) || ''
        let selector = (obj['selectorMode'] as string) || ''
        this.selectorMode = selector === SELECTOR_LOCAL || selector === SELECTOR_LLM || selector === SELECTOR_TYPESAFE ?
          selector : (this.jevProxy.length > 0 ? SELECTOR_LLM : SELECTOR_TYPESAFE)
        this.localModel = (obj['localModel'] as string) || ''
      } catch (_e) {}
    }
    this.loaded = true
  }

  private save(): void {
    if (this.root.length === 0) { return }
    let obj: Record<string, Object> = {}
    obj['apiKey'] = this.apiKey
    obj['model'] = this.model
    obj['baseUrl'] = this.baseUrl
    obj['selectorKey'] = this.selectorKey
    obj['exaKey'] = this.exaKey
    obj['reasoningEffort'] = this.reasoningEffort
    obj['jevProxy'] = this.jevProxy
    obj['selectorMode'] = this.selectorMode
    obj['localModel'] = this.localModel
    try { writeText(this.path(), JSON.stringify(obj)) } catch (_e) {}
  }

  getApiKey(): string {
    if (!this.loaded) { this.load() }
    return this.apiKey
  }

  /** Whether a model can be asked: the cloud's key, or the model on the phone, which needs none. */
  hasApiKey(): boolean { return this.useLocalModel() || this.hasCloudKey() }

  /** Whether the cloud can be asked: a new screen's plan always is, whatever answers the rest. */
  hasCloudKey(): boolean { return this.getApiKey().length > 0 }

  /** Every model request but a new screen's plan (the cloud-only plan) goes to the model on the phone (LocalModel.ets). */
  useLocalModel(): boolean {
    if (!this.loaded) { this.load() }
    return this.localModel === '1'
  }

  setLocalModel(on: boolean): void {
    if (!this.loaded) { this.load() }
    this.localModel = on ? '1' : ''
    this.save()
  }


  getSelectorKey(): string {
    if (!this.loaded) { this.load() }
    return this.selectorKey
  }

  hasSelectorKey(): boolean { return this.getSelectorKey().length > 0 }

  /** Availability of the explicitly chosen provider, never another provider's key. */
  hasSelector(): boolean {
    if (this.useLocalSelector()) { return localJev.isReady() }
    // The cloud's own key: the model on the phone needs none, but it does not stand in for this selector (JevProxy).
    if (this.useJevProxy()) { return this.getApiKey().length > 0 }
    return this.hasSelectorKey()
  }

  getSelectorMode(): string {
    if (!this.loaded) { this.load() }
    return this.selectorMode
  }

  setSelectorMode(mode: string): void {
    if (!this.loaded) { this.load() }
    if (mode !== SELECTOR_TYPESAFE && mode !== SELECTOR_LLM && mode !== SELECTOR_LOCAL) { return }
    this.selectorMode = mode
    this.jevProxy = mode === SELECTOR_LLM ? '1' : ''
    this.save()
  }

  useLocalSelector(): boolean { return this.getSelectorMode() === SELECTOR_LOCAL }
  setLocalSelector(enabled: boolean): void {
    this.setSelectorMode(enabled ? SELECTOR_LOCAL : (this.getJevProxy().length > 0 ? SELECTOR_LLM : SELECTOR_TYPESAFE))
  }

  getExaKey(): string {
    if (!this.loaded) { this.load() }
    return this.exaKey
  }

  hasExaKey(): boolean { return this.getExaKey().length > 0 }

  getReasoningEffort(): string {
    if (!this.loaded) { this.load() }
    return this.reasoningEffort.length > 0 ? this.reasoningEffort : DEFAULT_REASONING_EFFORT
  }

  setReasoningEffort(effort: string): void {
    if (!this.loaded) { this.load() }
    this.reasoningEffort = effort.trim()
    this.save()
  }

  setExaKey(key: string): void {
    if (!this.loaded) { this.load() }
    this.exaKey = key.trim()
    this.save()
  }

  setSelectorKey(key: string): void {
    if (!this.loaded) { this.load() }
    this.selectorKey = key.trim()
    this.save()
  }

  getJevProxy(): string {
    if (!this.loaded) { this.load() }
    return this.jevProxy
  }

  setJevProxy(url: string): void {
    if (!this.loaded) { this.load() }
    this.jevProxy = url.trim()
    if (!this.useLocalSelector()) {
      this.selectorMode = this.jevProxy.length > 0 ? SELECTOR_LLM : SELECTOR_TYPESAFE
    }
    this.save()
  }

  /** Whether generation/structural selection uses the configured cloud-model approximation. */
  useJevProxy(): boolean { return this.getSelectorMode() === SELECTOR_LLM }

  setApiKey(key: string): void {
    this.apiKey = key.trim()
    this.save()
  }

  getModel(): string {
    if (!this.loaded) { this.load() }
    // The model on the phone (rawfile/local-model.json): its name stands in for the cloud model's wherever one is shown or recorded.
    if (this.localModel === '1') { return localModelConfig.release.name }
    return this.model.length > 0 ? this.model : DEFAULT_DEEPSEEK_MODEL
  }

  /** The cloud model as configured, whether or not the model on the phone stands in for it (JevProxy asks the cloud). */
  getCloudModel(): string {
    if (!this.loaded) { this.load() }
    return this.model.length > 0 ? this.model : DEFAULT_DEEPSEEK_MODEL
  }

  setModel(model: string): void {
    this.model = model.trim()
    this.save()
  }

  getBaseUrl(): string {
    if (!this.loaded) { this.load() }
    return this.baseUrl.length > 0 ? this.baseUrl : DEFAULT_DEEPSEEK_BASE_URL
  }

  setBaseUrl(url: string): void {
    if (!this.loaded) { this.load() }
    this.baseUrl = url.trim()
    this.save()
  }

  /**
   * Whether the configured cloud endpoint is dashscope, where the candidate
   * models live. The picker is shown only when this is true, so the candidates
   * are always offered against the endpoint that actually fronts them. The
   * model on the phone does not change it: the plan is still the cloud's.
   */
  isDashscopeProvider(): boolean {
    return this.getBaseUrl().indexOf('aliyuncs.com') >= 0
  }

  modelCandidateCount(): number { return MODEL_CANDIDATE_MODELS.length }

  modelCandidateModel(index: number): string { return MODEL_CANDIDATE_MODELS[index] }

  modelCandidateLabel(index: number): string { return MODEL_CANDIDATE_LABELS[index] }

  /**
   * Pick a candidate by index. Persisted, so it survives restarts and applies to
   * Chat as well as Generate -- both read getModel() per request. Only the model
   * changes: the base URL is already dashscope (the picker is shown only when
   * isDashscopeProvider() is true) and the key is shared across all three.
   */
  applyModelCandidate(index: number): void {
    if (index < 0 || index >= MODEL_CANDIDATE_MODELS.length) { return }
    this.setModel(MODEL_CANDIDATE_MODELS[index])
  }

  /**
   * Whether the active model speaks DeepSeek's request dialect -- the
   * `thinking` ({type: enabled|disabled}) and `reasoning_effort` fields a plain
   * OpenAI-compatible endpoint does not know. The request builders send those
   * only when this is true.
   *
   * True when the base URL is DeepSeek's own endpoint OR when the model name is
   * a DeepSeek model: dashscope serves deepseek-v4-flash-0731 and
   * deepseek-v4.1-flash-1017 through its OpenAI-compatible endpoint, and those
   * models accept the same DeepSeek fields as api.deepseek.com does -- so the
   * original DeepSeek configuration is reused for them regardless of which
   * endpoint fronts the call. Detected from host + model rather than a separate
   * flag so that pointing `apiBase`/`apiModel` elsewhere switches the dialect by
   * itself, with no extra launch parameter to forget.
   */
  isDeepSeek(): boolean {
    if (this.useLocalModel()) { return false }
    return this.cloudIsDeepSeek()
  }

  /** isDeepSeek() for the configured cloud model, whether or not the model on the phone stands in for it. */
  cloudIsDeepSeek(): boolean {
    if (this.getBaseUrl().indexOf('deepseek.com') >= 0) { return true }
    return this.getCloudModel().toLowerCase().indexOf('deepseek') >= 0
  }

  /**
   * The request dialect for the configured cloud endpoint. DeepSeek (its own
   * endpoint or a DeepSeek model served elsewhere) keeps its native `thinking`
   * block. DashScope, Alibaba and GLM endpoints get their `enable_thinking`
   * switch. Everything else, including plain OpenAI endpoints, uses the standard
   * OpenAI dialect, which never sends `enable_thinking`.
   */
  cloudDialect(): ThinkingDialect {
    if (this.cloudIsDeepSeek()) { return 'deepseek' }
    let url = this.getBaseUrl().toLowerCase()
    if (url.indexOf('dashscope') >= 0) { return 'dashscope' }
    if (url.indexOf('aliyuncs.com') >= 0 || url.indexOf('alibaba') >= 0) { return 'alibaba' }
    if (url.indexOf('bigmodel.cn') >= 0) { return 'glm' }
    return 'openai'
  }

  /**
   * A short, human-friendly name for the provider: "On-device" when `local` is true, otherwise the configured cloud
   * provider derived from the base URL host (e.g. "DashScope", "OpenAI"), or the bare host / "Cloud" fallback.
   */
  providerLabel(local: boolean): string {
    if (local) { return 'On-device' }
    let url = this.getBaseUrl()
    if (url.indexOf('deepseek.com') >= 0) { return 'DeepSeek' }
    if (url.indexOf('dashscope.aliyuncs.com') >= 0 || url.indexOf('aliyuncs.com') >= 0) { return 'DashScope' }
    if (url.indexOf('api.openai.com') >= 0) { return 'OpenAI' }
    if (url.indexOf('bigmodel.cn') >= 0) { return 'GLM' }
    if (url.indexOf('api.anthropic.com') >= 0) { return 'Anthropic' }
    // Bare host, stripped of scheme and path, for anything not recognised above.
    let host = url
    let scheme = host.indexOf('://')
    if (scheme >= 0) { host = host.substring(scheme + 3) }
    let slash = host.indexOf('/')
    if (slash >= 0) { host = host.substring(0, slash) }
    if (host.startsWith('api.')) { host = host.substring(4) }
    if (host.startsWith('www.')) { host = host.substring(4) }
    return host.length > 0 ? host : 'Cloud'
  }

  /** 'sk-...abcd' — enough to tell whether the key arrived, useless if leaked. */
  maskedKey(): string { return maskKey(this.getApiKey()) }

  /** maskedKey() for the TypeSafe key. */
  maskedSelectorKey(): string { return maskKey(this.getSelectorKey()) }

  /** maskedKey() for the Exa key. */
  maskedExaKey(): string { return maskKey(this.getExaKey()) }
}

/** The first three and last four characters of a key: the only form of one ever shown or logged. */
function maskKey(key: string): string {
  if (key.length === 0) { return '(no key)' }
  if (key.length <= 7) { return 'sk-...' }
  return key.substring(0, 3) + '...' + key.substring(key.length - 4)
}

export const settings: SettingsStore = new SettingsStore()
