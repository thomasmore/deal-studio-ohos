/**
 * What the phone's function search (find_intent_function, find_sdk_function: harness/Discovery.discoveryToolResult) needs,
 * made ready once a process: the indexes (VeraDiscovery.ets), the embedding model -- downloaded on the first start --
 * and the vectors of the SDK, of celia and of this phone's intents. A search waits for what its side needs and hears how
 * far it has got (searchReady), for TOOL_WAIT_MS at most; there is no second way to search. The SDK's vectors and the
 * intents' are ready, or fail, apart: one side that could not be read does not take the other with it.
 */
import { common } from '@kit.AbilityKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { request } from '@kit.BasicServicesKit'
import { loadDiscovery } from './VeraDiscovery'
import {
  loadEmbeddingModel, embedModelExists, embedModelPath, modelSupportNote, fileBytes, EMBED_MODEL_URL, EMBED_MODEL_BYTES
} from './VeraEmbeddings'
import { loadSdkEmbeddings } from './VeraSdkEmbeddingCache'
import { loadIntentEmbeddings } from './VeraIntentEmbeddingCache'
import { loadCeliaIntentEmbeddings } from './VeraCeliaIntentEmbeddingCache'
import { OperationCancellation, cancellationError, throwIfCancelled } from './OperationCancellation'

export type SearchStatusListener = (status: string) => void

/** How long a screen waits for the indexes before it goes on without them; a search then says why it cannot answer. */
const INDEX_WAIT_MS: number = 10000
/**
 * How long a search in a generation waits for the preparation (the first start's download, the model's load) before it
 * answers that it is not ready; the preparation goes on behind it, for the next search.
 */
export const TOOL_WAIT_MS: number = 60000
/** A download that has received nothing for this long is given up, so a stalled one does not hold the search for good. */
const STALL_MS: number = 60000
/** After a preparation that failed, a search in a generation (one with a wait limit) in this time hears its failure instead of
 * starting another. */
const RETRY_MS: number = 60000

/** What a search needs ready beside the model: the SDK's vectors, or the intents' (celia's and this phone's). */
export const SEARCH_SDK: string = 'sdk'
export const SEARCH_INTENTS: string = 'intents'

let started: common.Context | null = null
let search: Promise<void> | null = null
let status: string = ''
let listeners: SearchStatusListener[] = []
let ready: boolean = false
let onReady: (() => void)[] = []
let failure: string = ''
let failedAt: number = 0
let sdkLoaded: boolean = false
let celiaLoaded: boolean = false
let intentsLoaded: boolean = false
let sdkFailure: string = ''
let intentFailure: string = ''

/** What the search is waiting for, for whoever waits on it; '' once it is ready. */
function say(text: string): void {
  if (text === status) { return }
  status = text
  for (let listener of listeners.slice()) {
    try { listener(text) } catch (_e) {}
  }
}

/** The model, fetched into a .part file and renamed only when whole, so a cut download is never taken for the model. */
async function downloadModel(context: common.Context): Promise<void> {
  let path = embedModelPath(context.filesDir)
  let part = path + '.part'
  try { fs.mkdirSync(context.filesDir + '/models', true) } catch (_e) {}  // there already
  try { fs.unlinkSync(part) } catch (_e) {}  // nothing left from an earlier try
  say('Downloading the search model')
  console.info('VERA-CAPABILITIES downloading the search model (one-time, ~236 MB)')
  let task: request.DownloadTask
  try {
    task = await request.downloadFile(context, { url: EMBED_MODEL_URL, filePath: part })
  } catch (e) {
    throw new Error('the search model download could not start: ' + (e as Error).message)
  }
  await new Promise<void>((resolve, reject) => {
    let settled = false
    let lastProgressAt = Date.now()
    let watchdog = -1
    let finish = (error: Error | null): void => {
      if (settled) { return }
      settled = true
      clearInterval(watchdog)
      if (error === null) { resolve() } else { reject(error) }
    }
    watchdog = setInterval((): void => {
      if (Date.now() - lastProgressAt < STALL_MS) { return }
      finish(new Error('the search model download stalled: nothing received for ' + (STALL_MS / 1000).toString() + ' s'))
      task.delete().catch((_e: Error): void => {})
    }, 5000)
    task.on('progress', (received: number, total: number): void => {
      lastProgressAt = Date.now()
      if (total > 0) { say('Downloading the search model ' + Math.floor(received * 100 / total).toString() + '%') }
    })
    task.on('complete', (): void => { finish(null) })
    task.on('fail', (err: number): void => { finish(new Error('the search model did not download, code ' + err.toString())) })
    // A task that ended before the listeners above were attached sends neither event again: its state is asked once.
    task.getTaskInfo().then((info: request.DownloadInfo): void => {
      if (info.status === request.SESSION_SUCCESSFUL) { finish(null) }
      if (info.status === request.SESSION_FAILED) { finish(new Error('the search model did not download')) }
    }, (_e: Error): void => {})
  })
  let bytes = fileBytes(part)
  if (bytes !== EMBED_MODEL_BYTES) {
    try { fs.unlinkSync(part) } catch (_e) {}
    throw new Error('the search model downloaded as ' + bytes.toString() + ' bytes, not ' + EMBED_MODEL_BYTES.toString())
  }
  try {
    fs.renameSync(part, path)  // over a cut-off file an earlier version left there
  } catch (e) {
    throw new Error('the search model download could not be saved: ' + (e as Error).message)
  }
}

/** True when every set of vectors is read. */
function allLoaded(): boolean { return sdkLoaded && celiaLoaded && intentsLoaded }

/**
 * The model, then each set of vectors not read yet. Fails only when the model is not there; a set of vectors that could
 * not be read is said by its side (sdkFailure, intentFailure) and read again by the next preparation, the sets already read
 * kept. Every loader is waited for, so one tried again never runs beside one still writing the same state.
 */
async function prepare(context: common.Context): Promise<void> {
  let startedAt = Date.now()
  await loadDiscovery(context.filesDir, context.resourceManager)
  let unsupported = modelSupportNote()
  if (unsupported.length > 0) { throw new Error(unsupported) }  // a stub build: no download that it could not load
  if (!embedModelExists(context.filesDir)) { await downloadModel(context) }
  say('Loading the search model')
  if (!await loadEmbeddingModel(context.filesDir)) {
    throw new Error('the search model did not load')
  }
  let work: Promise<void>[] = []
  if (!sdkLoaded) {
    work.push(loadSdkEmbeddings(context.resourceManager).then((): void => {
      sdkLoaded = true
      sdkFailure = ''
    }, (e: Error): void => { sdkFailure = e.message }))
  }
  // Celia's corpus and this phone's intents together make the intents' side: a failure of either is its failure.
  let intentErrors: string[] = []
  if (!celiaLoaded) {
    work.push(loadCeliaIntentEmbeddings(context.resourceManager).then((): void => { celiaLoaded = true },
      (e: Error): void => { intentErrors.push(e.message) }))
  }
  if (!intentsLoaded) {
    work.push(loadIntentEmbeddings(context.filesDir, context.resourceManager, say).then((): void => { intentsLoaded = true },
      (e: Error): void => { intentErrors.push(e.message) }))
  }
  await Promise.all(work)
  intentFailure = celiaLoaded && intentsLoaded ? '' : intentErrors.join('; ')
  if (allLoaded()) {
    console.info('VERA-CAPABILITIES search ready in ' + (Date.now() - startedAt).toString() + ' ms')
  } else {
    console.warn('VERA-CAPABILITIES search ready in part: ' + (sdkFailure.length > 0 ? 'SDK: ' + sdkFailure + ' ' : '') +
      (intentFailure.length > 0 ? 'intents: ' + intentFailure : ''))
  }
  say('')
}

/**
 * The preparation, started once; started again by a search after one that failed (a download cut off) or read only part of
 * the vectors. With `pause`, not within RETRY_MS of that: a search in a generation then hears the failure instead, so the
 * model's tool calls do not start the 236 MB download again each time they are made.
 */
function begin(pause: boolean = false): Promise<void> {
  if (search === null) {
    if (pause && failedAt > 0 && Date.now() - failedAt < RETRY_MS) {
      return ready ? Promise.resolve() : Promise.reject(new Error(failure))
    }
    let running = prepare(started!)
    search = running
    running.then((): void => {
      if (!allLoaded()) {
        search = null
        failedAt = Date.now()
      }
      if (!ready) {
        ready = true
        let waiting = onReady
        onReady = []
        for (let resolve of waiting) { resolve() }
      }
    }, (e: Error): void => {
      search = null
      failure = e.message
      failedAt = Date.now()
      say('')
      console.warn('VERA-CAPABILITIES the phone\'s functions cannot be searched: ' + e.message)
    })
  }
  return search!
}

/** Why `need`'s side ('' for both) cannot be searched once the model is ready, '' when it can. */
function sideFailure(need: string): string {
  if (need !== SEARCH_INTENTS && !sdkLoaded) {
    return 'the SDK\'s vectors could not be read: ' + (sdkFailure.length > 0 ? sdkFailure : 'not read yet')
  }
  if (need !== SEARCH_SDK && !(celiaLoaded && intentsLoaded)) {
    return 'the intents\' vectors could not be read: ' + (intentFailure.length > 0 ? intentFailure : 'not read yet')
  }
  return ''
}

/**
 * Starts getting the search ready, in the background; resolves when the indexes are read (the registry, the SDK index,
 * celia's), which generation reads before it starts. Chat and Generate both call it when they open. Never fails and
 * waits at most INDEX_WAIT_MS: a screen goes on without the indexes, and each search then says why it cannot answer
 * (the tool's result, and the Metrics tab: harness/Discovery.discoveryToolResult).
 */
export function ensureCapabilities(context: common.Context): Promise<void> {
  started = context
  begin()
  return new Promise<void>((resolve) => {
    let timer = setTimeout((): void => {
      console.warn('VERA-CAPABILITIES the indexes are not read after ' + INDEX_WAIT_MS.toString() + ' ms; going on without them')
      resolve()
    }, INDEX_WAIT_MS)
    loadDiscovery(context.filesDir, context.resourceManager).then((): void => {
      clearTimeout(timer)
      resolve()
    }, (e: Error): void => {
      clearTimeout(timer)
      console.warn('VERA-CAPABILITIES the indexes could not be read: ' + e.message)
      resolve()
    })
  })
}

/**
 * Resolves when the model is ready and `need`'s vectors are read (SEARCH_SDK, SEARCH_INTENTS; '' for both), after the
 * first start's download too; `onStatus` hears what it is waiting for meanwhile ('' once ready). With `maxWaitMs` it
 * waits that long at most and then throws that the search is not ready yet, the preparation going on for the next search.
 * Throws why it cannot, and cancellationError() when cancelled.
 */
export async function searchReady(onStatus?: SearchStatusListener, cancellation?: OperationCancellation,
    need: string = '', maxWaitMs: number = 0): Promise<void> {
  throwIfCancelled(cancellation)
  if (started === null) { throw new Error('the phone\'s function search was never started (ensureCapabilities)') }
  let preparing = begin(maxWaitMs > 0)
  let listener: SearchStatusListener = onStatus !== undefined ? onStatus : (_status: string): void => {}
  if (status.length > 0) { listener(status) }
  listeners.push(listener)
  let unregister: () => void = (): void => {}
  let timer = -1
  try {
    await new Promise<void>((resolve, reject) => {
      if (cancellation !== undefined) { unregister = cancellation.onCancel((): void => { reject(cancellationError()) }) }
      if (maxWaitMs > 0) {
        timer = setTimeout((): void => {
          reject(new Error('the search is not ready after ' + Math.round(maxWaitMs / 1000).toString() + ' s' +
            (status.length > 0 ? ' (' + status + ')' : '') + '; it goes on getting ready for the next search'))
        }, maxWaitMs)
      }
      preparing.then(resolve, reject)
    })
  } finally {
    if (timer !== -1) { clearTimeout(timer) }
    unregister()
    listeners = listeners.filter((l: SearchStatusListener): boolean => l !== listener)
  }
  let side = sideFailure(need)
  if (side.length > 0) { throw new Error(side) }
}

/**
 * Resolves true once a preparation has loaded the model, however many failed before it, and false when `cancellation` comes
 * first: the wait is then dropped, so a screen that closed is not kept waiting for a success that may never come (a
 * stub build). Never rejects. It starts none itself: a failed one is tried again by the next search.
 */
export function searchSucceeded(cancellation?: OperationCancellation): Promise<boolean> {
  if (ready) { return Promise.resolve(true) }
  if (cancellation !== undefined && cancellation.isCancelled()) { return Promise.resolve(false) }
  return new Promise<boolean>((resolve) => {
    let unregister: () => void = (): void => {}
    let waiter = (): void => {
      unregister()
      resolve(true)
    }
    onReady.push(waiter)
    if (cancellation !== undefined) {
      unregister = cancellation.onCancel((): void => {
        onReady = onReady.filter((w: () => void): boolean => w !== waiter)
        resolve(false)
      })
    }
  })
}
