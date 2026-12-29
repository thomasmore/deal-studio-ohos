/**
 * ArkTS interface to the embedding half of the llama.cpp NAPI module
 * (napi_llama.cpp's llamaEmbedInit/llamaEmbedBatch/llamaEmbedFree) -- a
 * second, independent model+context from LlamaEngine.ets's generation one,
 * loaded once and kept alive for the process lifetime, the same "load once,
 * keep alive" shape VeraIntentRegistry.loadRegistry() and VeraSdkIndex
 * .loadSdkIndex() already use.
 *
 * Model: EmbeddingGemma-300M, Q4_K_M GGUF (~236MB), downloaded once from
 * Hugging Face, at a pinned revision, to {filesDir}/models/ (VeraCapabilities.ets),
 * over the INTERNET permission the app already has.
 *
 * Supersedes an earlier attempt at @ohos.data.intelligence
 * (getTextEmbeddingModel): that API exists on real devices (canIUse is true)
 * but its model asset, arkdata_text_embedding_chs, was not in the test
 * device's ROM (dcas_service's own model manifest lists only
 * msdp_autofill_bert) -- a firmware gap no app code can fix. llama.cpp was
 * already vendored for LlamaEngine.ets, and ggml has native gemma-embedding
 * architecture support, so EmbeddingGemma over that path sidesteps the gap
 * entirely rather than waiting on it.
 *
 * null from embedBatch/embedOne means "not loaded, or the native call
 * failed": the phone's function search (VeraCapabilities.searchReady) loads the
 * model before it asks, so there it is an error; the component index
 * (VeraUiIndex.ets) falls back to the whole catalogue. Vectors that come back are already L2-normalized (the
 * native side does it once, in float, right after pooling), so a cache can
 * score candidates by a plain dot product.
 */

import { fileIo as fs } from '@kit.CoreFileKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { nativeEmbedInit, nativeEmbedBatch, nativeBuildInfo } from './LlamaEngine'

const DOMAIN = 0x0000
/** Exported so VeraEmbeddingCache.ets can bind the bundled vector caches to this
 * exact model, not just the corpus -- one string, not two copies to drift. */
export const MODEL_FILE = 'embeddinggemma-300m-q4_k_m.gguf'
/** Full vector width of this model; keep sdk-data-check.js in sync. */
export const EMBED_MODEL_DIMENSION: number = 768

/** Where VeraCapabilities.ets's downloader fetches the model from. */
export const EMBED_MODEL_URL = 'https://huggingface.co/second-state/embeddinggemma-300m-GGUF/resolve/' +
  'e22086a58b257f2dd537979bc44822d7f97a0fdb/embeddinggemma-300m-Q4_K_M.gguf'

/** The size of the file at EMBED_MODEL_URL's pinned revision: a file of any other size is cut off, not the model. */
export const EMBED_MODEL_BYTES: number = 236337120

export function embedModelPath(filesDir: string): string {
  return filesDir + '/models/' + MODEL_FILE
}

/** The size of the file at `path`, -1 when there is none. */
export function fileBytes(path: string): number {
  try {
    return fs.statSync(path).size
  } catch (_e) {
    return -1
  }
}

/** True when the model is there whole. A download cut off by an earlier version, which wrote straight to this path, is not. */
export function embedModelExists(filesDir: string): boolean {
  return fileBytes(embedModelPath(filesDir)) === EMBED_MODEL_BYTES
}

let loaded = false
let loading: Promise<boolean> | null = null

async function doLoad(filesDir: string): Promise<boolean> {
  if (!embedModelExists(filesDir)) {
    hilog.warn(DOMAIN, 'VERA', 'VERA-EMBED model file missing, not loaded')
    return false
  }
  let config: Record<string, Object> = {}
  config['model_path'] = embedModelPath(filesDir)
  // 512 tokens covers this app's corpora comfortably: SDK descriptions and
  // find_*_function "need" queries are both short. A longer text (a chat
  // message with text pasted in) is embedded from its first 512 tokens
  // (napi_llama.cpp's embed_texts), never dropped.
  config['n_ctx'] = 512
  config['n_threads'] = 4
  let startedAt = Date.now()
  try {
    let ok = await nativeEmbedInit(JSON.stringify(config))
    loaded = ok
    hilog.info(DOMAIN, 'VERA', 'VERA-EMBED native model load ok=' + ok.toString() +
      ' in ' + (Date.now() - startedAt).toString() + 'ms')
    return ok
  } catch (e) {
    hilog.warn(DOMAIN, 'VERA', 'VERA-EMBED native model load threw: ' + (e as Error).message)
    return false
  }
}

/**
 * A line for a screen's status when this build cannot load a model at all,
 * '' otherwise. A build made from a checkout without llama.cpp is a stub: it
 * compiles, runs, and answers every model load with false, so the phone's
 * functions cannot be searched and local generation is unavailable.
 */
export function modelSupportNote(): string {
  if (nativeBuildInfo() !== 'stub') { return '' }
  hilog.warn(DOMAIN, 'VERA', 'VERA-EMBED this build has no llama.cpp: model support is off')
  return 'This build has no llama.cpp: the phone\'s functions cannot be searched (see entry/src/main/cpp/CMakeLists.txt).'
}

/** Starts the native load; safe to call more than once -- later calls reuse a load that worked or is running, and try
 * again after one that did not. */
export function loadEmbeddingModel(filesDir: string): Promise<boolean> {
  if (loading === null) {
    let attempt = doLoad(filesDir)
    loading = attempt
    attempt.then((ok: boolean): void => { if (!ok && loading === attempt) { loading = null } })
  }
  return loading!
}

export function embeddingModelReady(): boolean { return loaded }

/**
 * One L2-normalized vector per input text, in the same order, or null if the
 * model isn't loaded or the native call itself failed outright (as opposed
 * to one text within the batch failing -- that comes back as an empty
 * sub-array, not a null batch; see napi_llama.cpp's LlamaEmbedBatch). The
 * model runs on a worker thread, so the UI thread is free while it works: a
 * corpus build in chunks no longer has to pause between them, and a long live
 * query cannot freeze the app (it once did, THREAD_BLOCK_6S, run on the UI thread).
 */
export async function embedBatch(texts: string[]): Promise<number[][] | null> {
  if (texts.length === 0) { return [] }
  if (!loaded) { return null }
  try {
    let startedAt = Date.now()
    let vecs = await nativeEmbedBatch(texts)
    hilog.info(DOMAIN, 'VERA', 'VERA-EMBED batch(' + texts.length.toString() + ') ' +
      (Date.now() - startedAt).toString() + 'ms')
    return vecs
  } catch (e) {
    hilog.warn(DOMAIN, 'VERA', 'VERA-EMBED batch failed: ' + (e as Error).message)
    return null
  }
}

export async function embedOne(text: string): Promise<number[] | null> {
  let vecs = await embedBatch([text])
  if (vecs === null || vecs.length === 0 || vecs[0].length === 0) { return null }
  return vecs[0]
}
