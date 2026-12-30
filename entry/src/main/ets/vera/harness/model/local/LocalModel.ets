/**
 * The on-device model in place of the cloud: a model vera-tuning fine-tuned on the app's own requests
 * (github.com/egavrin/vera-tuning), run by llama.cpp on the phone's CPU. Which one, where its files are and what it was
 * trained in is rawfile/local-model.json's to say (LocalModelConfig.ets, localModelConfig.release), not this file's.
 *
 * They answer the chat-completions requests the app makes: LocalInferenceServer builds the messages/tools and calls
 * this transport. Messages and tools are rendered in the model's own chat template (QwenTemplate.ets, checked against
 * the training renderer), the reply is written by llamaChatRun (napi_llama.cpp, llama_chat.h) and streamed to the
 * observer as it arrives. Tool calls are read out of the reply's <tool_call> blocks.
 *
 * One model, one context: requests queue and run one at a time, and a request that begins like the one before (the
 * same system prompt, the same program) decodes only what follows the shared part (for Qwen3.5, whose layers are mostly
 * recurrent, up to the last checkpoint inside it: llama_chat.h). Cancelling the request being
 * written stops it between tokens; a cancelled request still waiting never starts.
 *
 * The model file is not in the HAP, nor are its adapters. download fetches them once from where
 * local-model.json says into {filesDir}/models and checks the size and SHA-256 it gives for each before any is used.
 */

import { common } from '@kit.AbilityKit'
import { request } from '@kit.BasicServicesKit'
import { cryptoFramework } from '@kit.CryptoArchitectureKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { nativeChatFree, nativeChatInit, nativeChatRun, nativeChatStop, NativeChatReply } from '../../../LlamaEngine'
import { renderQwenPrompt, parseQwenReply, renderQwen35Prompt, parseQwen35Reply, qwen35Answer, answerStart, shownSoFar, QwenReply } from './QwenTemplate'
import { localModelConfig, LocalModelAdapter } from './LocalModelConfig'
import { OperationCancellation, isCancelled, cancellationError, throwIfCancelled } from '../../../OperationCancellation'
import { InferenceSuffix, InferenceToolCall } from '../Inference'

/** Six of the phone's fourteen cores: as many as there are fast ones, leaving the slow four and the UI alone. */
const N_THREADS: number = 6
const DEFAULT_MAX_TOKENS: number = 4096
/** A download that brings nothing for this long is given up, so it can be asked for again. */
const DOWNLOAD_STALL_MS: number = 60000

function renderPrompt(messages: Record<string, Object>[], tools: Object[] | null): string {
  return localModelConfig.release.template === 'qwen3.5' ? renderQwen35Prompt(messages, tools) : renderQwenPrompt(messages, tools)
}

function parseReply(text: string, tools: Object[] | null): QwenReply {
  return localModelConfig.release.template === 'qwen3.5' ? parseQwen35Reply(text, tools) : parseQwenReply(text)
}

function numberOr(payload: Record<string, Object>, key: string, fallback: number): number {
  let v = payload[key]
  return typeof v === 'number' ? v as number : fallback
}

/** The on-device model's one runtime: files, native queue, loading and download state. One instance is owned by composition. */
export class LocalModelRuntime {
  private filesDirectory: string = ''
  private loading: Promise<boolean> | null = null
  private queueTail: Promise<void> = Promise.resolve()
  private runningId: number = 0
  private nextId: number = 0
  private lastStatus: string = ''
  private downloading: Promise<boolean> | null = null

  /** Called once from EntryAbility, before any request. */
  init(filesDir: string): void { this.filesDirectory = filesDir }

  /** The model's download size in MB, the base and its adapters together, from the sizes local-model.json gives. */
  size(): string {
    let bytes = localModelConfig.release.bytes
    for (let a of localModelConfig.release.adapters) { bytes += a.bytes }
    return Math.round(bytes / 1e6).toString() + ' MB'
  }

  private modelPath(): string { return this.filesDirectory + '/models/' + localModelConfig.release.file }

  private adapterPath(a: LocalModelAdapter): string { return this.filesDirectory + '/models/' + a.file }

  private wholeFile(path: string, bytes: number): boolean {
    try { return fs.statSync(path).size === bytes } catch (_e) { return false }
  }

  /** The files are there and whole (download checked their hashes before they were given these names). */
  present(): boolean {
    if (localModelConfig.release.name.length === 0 || this.filesDirectory.length === 0 || !this.wholeFile(this.modelPath(), localModelConfig.release.bytes)) { return false }
    for (let a of localModelConfig.release.adapters) {
      if (!this.wholeFile(this.adapterPath(a), a.bytes)) { return false }
    }
    return true
  }

  /** A line for the status bar: what the on-device model is doing, '' before it was asked for anything. */
  status(): string { return this.lastStatus }

  private ensureLoaded(): Promise<boolean> {
    if (this.loading !== null) { return this.loading }
    if (localModelConfig.release.name.length === 0) { return Promise.reject(new Error('No on-device model: ' + localModelConfig.error())) }
    if (!this.present()) {
      return Promise.reject(new Error('The on-device model is not on this phone yet (' + localModelConfig.release.file +
        '); it downloads on the first start with --ps localModel 1'))
    }
    let config: Record<string, Object> = {}
    config['model_path'] = this.modelPath()
    config['n_ctx'] = localModelConfig.release.nCtx
    config['n_threads'] = N_THREADS
    for (let a of localModelConfig.release.adapters) { config[a.name + '_path'] = this.adapterPath(a) }
    this.lastStatus = 'Loading the on-device model'
    let started = Date.now()
    let p = nativeChatInit(JSON.stringify(config)).then((ok: boolean): boolean => {
      this.lastStatus = ok ? 'On-device model loaded in ' + (Date.now() - started).toString() + ' ms' : 'The on-device model did not load'
      console.info('VERA-LOCAL ' + this.lastStatus)
      if (!ok) { this.loading = null }
      return ok
    })
    this.loading = p
    return p
  }

  /** Runs `job` after every request queued before it; the queue goes on whether it succeeds or not. */
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    let result = this.queueTail.then(job)
    this.queueTail = result.then((): void => {}, (): void => {})
    return result
  }

  /**
   * One chat-completions request, answered on the phone. `onShown` gets the reply's text as it is written, never a tool
   * call; the result holds all of it. Throws when the model is missing or fails, and cancellationError() when cancelled.
   */
  chat(payload: Record<string, Object>, onShown: (piece: string) => void,
      cancellation?: OperationCancellation, onDispatch: (() => void) | null = null): Promise<InferenceSuffix> {
    let id = ++this.nextId
    return this.enqueue<InferenceSuffix>(async (): Promise<InferenceSuffix> => {
      throwIfCancelled(cancellation)
      let ok = await this.ensureLoaded()
      if (!ok) { throw new Error('The on-device model did not load') }
      throwIfCancelled(cancellation)
      let inputMessages = payload['messages'] as Record<string, Object>[]
      let tools = Array.isArray(payload['tools']) ? payload['tools'] as Object[] : null
      let toolsCallable = tools !== null && payload['tool_choice'] !== 'none'
      let params: Record<string, Object> = {}
      params['prompt'] = renderPrompt(inputMessages, tools)
      params['adapter'] = typeof payload['adapter'] === 'string' ? payload['adapter'] as string : ''
      params['max_tokens'] = Math.max(1, Math.round(numberOr(payload, 'max_tokens', DEFAULT_MAX_TOKENS)))
      params['temperature'] = numberOr(payload, 'temperature', 0.2)
      params['top_p'] = numberOr(payload, 'top_p', 0.95)
      // A new seed each request: a caller that asks again (a second attempt) expects another answer, as the cloud gives.
      params['seed'] = typeof payload['seed'] === 'number' ? payload['seed'] as number : Math.floor(Math.random() * 2147483647)
      let written = ''
      let start = -1  // where the answer begins in `written`: past a leading <think> block
      let shown = 0
      let settled = false
      let unregister = cancellation !== undefined
        ? cancellation.onCancel((): void => { if (this.runningId === id) { nativeChatStop() } }) : (): void => {}
      this.runningId = id
      this.lastStatus = 'On-device model writing'
      let native: NativeChatReply
      try {
        // Waiting in the queue or loading a model does not count as a model call.
        if (onDispatch !== null) { onDispatch() }
        native = await nativeChatRun(JSON.stringify(params), (piece: string): void => {
          if (settled) { return }
          written += piece
          if (start < 0) {
            start = localModelConfig.release.template === 'qwen3.5' ? answerStart(written) : 0
            if (start < 0) { return }
            shown = start
          }
          let upTo = shownSoFar(written)
          if (upTo > shown) {
            onShown(written.substring(shown, upTo))
            shown = upTo
          }
        })
      } finally {
        settled = true
        this.runningId = 0
        unregister()
      }
      if (native.finish === 'cancelled' || isCancelled(cancellation)) { throw cancellationError() }
      if (native.finish === 'error') {
        this.lastStatus = 'On-device model: ' + native.error
        throw new Error('On-device model: ' + native.error)
      }
      let reply = parseReply(native.text, tools)
      let content = reply.content
      if (!toolsCallable && reply.toolCalls.length > 0) {
        // Tools were shown but not offered this round: a call the model wrote anyway is not made, and its text stays the answer.
        reply.toolCalls = []
        content = localModelConfig.release.template === 'qwen3.5' ? qwen35Answer(native.text) : native.text
        reply.content = content
      }
      // The text not yet shown: the tail, or nothing when what was shown is not how the text begins.
      let before = start < 0 ? '' : written.substring(start, shown)
      if (content.length > before.length && content.startsWith(before)) { onShown(content.substring(before.length)) }
      let out = new InferenceSuffix()
      out.text = content
      out.finishReason = reply.toolCalls.length > 0 ? 'tool_calls' : (native.finish === 'length' ? 'length' : 'stop')
      out.invocation.location = 'local'
      out.invocation.outcome = 'ok'
      out.invocation.usage.inputTokens = native.inputTokens
      out.invocation.usage.cachedTokens = native.cachedTokens
      out.invocation.usage.outputTokens = native.outputTokens
      let timings = out.invocation.timings
      timings.sentAt = Date.now() - Math.max(1, native.prefillMs + native.decodeMs)
      timings.firstByteAt = timings.sentAt + Math.max(0, native.prefillMs)
      timings.firstContentAt = timings.firstByteAt
      timings.endAt = Date.now()
      for (let i = 0; i < reply.toolCalls.length; i++) {
        let call = new InferenceToolCall()
        call.id = 'call_local_' + i.toString()
        call.name = reply.toolCalls[i].name
        call.arguments = reply.toolCalls[i].arguments
        out.toolCalls.push(call)
      }
      this.lastStatus = 'On-device model: ' + native.inputTokens.toString() + ' tokens in (' + native.cachedTokens.toString() +
        ' kept), ' + native.outputTokens.toString() + ' out, ' + Math.round(native.prefillMs + native.decodeMs).toString() + ' ms'
      let adapter = params['adapter'] as string
      console.info('VERA-LOCAL ' + this.lastStatus + ' adapter=' + (adapter.length > 0 ? adapter : 'none') + ' finish=' + out.finishReason)
      return out
    })
  }

  /**
   * Lets go of the model's memory (the mapping, the context, the checkpoints) once it is switched off: after the requests
   * already queued, and not at all when `isLocalEnabled()` is true again by then. The next request loads it anew.
   */
  release(isLocalEnabled: () => boolean): Promise<void> {
    return this.enqueue<void>(async (): Promise<void> => {
      if (isLocalEnabled() || this.loading === null) { return }
      try { await this.loading } catch (_e) {}
      if (isLocalEnabled()) { return }
      nativeChatFree()
      this.loading = null
      this.lastStatus = ''
    })
  }

  private async sha256Of(path: string): Promise<string> {
    try {
      let md = cryptoFramework.createMd('SHA256')
      let file = fs.openSync(path, fs.OpenMode.READ_ONLY)
      let failed = false
      try {
        let buffer = new ArrayBuffer(4 * 1024 * 1024)
        let offset = 0
        while (true) {
          let n = fs.readSync(file.fd, buffer, { offset: offset })
          if (n <= 0) { break }
          await md.update({ data: new Uint8Array(buffer.slice(0, n)) })
          offset += n
        }
      } catch (e) {
        failed = true
        throw e as Error
      } finally {
        try { fs.closeSync(file) } catch (e) {
          if (!failed) { throw e as Error }
        }
      }
      let digest = await md.digest()
      let hex: string[] = []
      for (let i = 0; i < digest.data.length; i++) {
        let b = digest.data[i]
        hex.push((b < 16 ? '0' : '') + b.toString(16))
      }
      return hex.join('')
    } catch (e) {
      throw new Error('SHA-256 validation failed: ' + (e as Error).message)
    }
  }

  /**
   * Fetches the model file and its adapters once, checks them and puts them in place; true when they are there afterwards. A second call while
   * one is running waits for it. `onStatus` hears the progress.
   */
  download(context: common.Context, onStatus: (status: string) => void): Promise<boolean> {
    if (this.present()) { return Promise.resolve(true) }
    if (this.downloading !== null) { return this.downloading }
    let say = (s: string): void => { this.lastStatus = s; onStatus(s); console.info('VERA-LOCAL ' + s) }
    if (localModelConfig.release.name.length === 0) {
      say('No on-device model: ' + localModelConfig.error())
      return Promise.resolve(false)
    }
    let fetchFile = async (url: string, path: string, bytes: number, sha256: string): Promise<void> => {
      let part = path + '.part'
      try { fs.unlinkSync(part) } catch (_e) {}
      try {
        // Half a gigabyte is not taken over a metered network without being asked: there it waits and is given up as stalled.
        let task = await request.downloadFile(context, { url: url, filePath: part, enableMetered: false })
        let timer = -1
        try {
          await new Promise<void>((resolve, reject) => {
            let paused = false
            let watch = (): void => {
              clearTimeout(timer)
              timer = setTimeout((): void => {
                reject(new Error((paused ? 'the download is paused' : 'nothing came') + ' for ' + Math.round(DOWNLOAD_STALL_MS / 1000).toString() +
                  ' s; it needs a network that is not metered (Wi-Fi). Switch the model off and on to try again'))
              }, DOWNLOAD_STALL_MS)
            }
            let last = -1
            task.on('progress', (received: number, total: number): void => {
              if (received !== last) { last = received; paused = false; watch() }
              if (total > 0) { this.lastStatus = 'Downloading the on-device model ' + Math.floor(received * 100 / total).toString() + '%' }
            })
            task.on('complete', (): void => { resolve() })
            task.on('fail', (err: number): void => { reject(new Error('download failed, code ' + err.toString())) })
            // The system may go on by itself from a pause; only the time without a byte says it did not.
            task.on('pause', (): void => { paused = true; this.lastStatus = 'The on-device model\'s download is paused' })
            task.on('remove', (): void => { reject(new Error('the download was removed')) })
            watch()
          })
        } catch (e) {
          try { await task.delete() } catch (_e) {}
          throw e as Error
        } finally {
          clearTimeout(timer)
        }
        let size = fs.statSync(part).size
        if (size !== bytes) { throw new Error('the file is ' + size.toString() + ' bytes, not ' + bytes.toString()) }
        say('Checking the on-device model')
        let hash = await this.sha256Of(part)
        if (hash !== sha256) { throw new Error('its SHA-256 is ' + hash + ', not local-model.json\'s') }
        fs.renameSync(part, path)
      } catch (e) {
        try { fs.unlinkSync(part) } catch (_e) {}
        throw e as Error
      }
    }
    let run = async (): Promise<boolean> => {
      let dir = this.filesDirectory + '/models'
      try { fs.mkdirSync(dir, true) } catch (_e) {}
      say('Downloading the on-device model (' + this.size() + ')')
      try {
        if (!this.wholeFile(this.modelPath(), localModelConfig.release.bytes)) {
          await fetchFile(localModelConfig.release.url, this.modelPath(), localModelConfig.release.bytes, localModelConfig.release.sha256)
        }
        for (let a of localModelConfig.release.adapters) {
          if (!this.wholeFile(this.adapterPath(a), a.bytes)) { await fetchFile(a.url, this.adapterPath(a), a.bytes, a.sha256) }
        }
        say('On-device model downloaded')
        return true
      } catch (e) {
        say('The on-device model did not download: ' + (e as Error).message)
        return false
      } finally {
        this.downloading = null
      }
    }
    this.downloading = run()
    return this.downloading
  }
}

/** The app composition's on-device model runtime. */
export const localModelRuntime = new LocalModelRuntime()
