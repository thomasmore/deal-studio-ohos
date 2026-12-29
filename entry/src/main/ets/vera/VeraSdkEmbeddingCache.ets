/**
 * The vectors of VeraSdkIndex's corpus, for find_sdk_function's embedding search. EmbeddingGemma runs only through the
 * native llama.cpp binding, so they are computed host-side by tools/build-sdk-embeddings.py, against the same
 * sdk-index.json and the same GGUF, and bundled as the rawfile sdk-embeddings.bin. The corpus is static, so the bundled
 * file is the only source: one that does not match the index or the model is a build error, reported, never patched over.
 *
 * The header carries sourceHash over the normalized embedding text of every entry (kit, module, name and summary or
 * description) and modelHash over VeraEmbeddings.MODEL_FILE (the embedding model changed), so changing the text,
 * rebuilding sdk-index.json or changing the model all reject a stale cache.
 */

import { hilog } from '@kit.PerformanceAnalysisKit'
import { resourceManager } from '@kit.LocalizationKit'
import { SdkEntry, sdkIndexEntries, SdkTargetFilter } from './VeraSdkIndex'
import { embedOne } from './VeraEmbeddings'
import { nativeScanCorpus } from './LlamaEngine'
import { hashEmbeddingText, loadEmbeddingCache } from './VeraEmbeddingCache'

const DOMAIN = 0x0000
/** 'VSD1' as an int32 -- just a tag to reject a file that isn't this cache. */
const MAGIC = 0x56534431
const FORMAT_VERSION = 5
const BUNDLED_RAWFILE = 'sdk-embeddings.bin'

function sdkKey(e: SdkEntry): string { return e.kit + '.' + e.module + '.' + e.name }

/** Over the normalized embedding text, as tools/build-sdk-embeddings.py computes it. */
function sourceHash(entries: SdkEntry[]): number {
  let h = 0x811c9dc5
  for (let e of entries) {
    h = hashEmbeddingText(h, [e.kit, e.module, e.name, e.summary.length > 0 ? e.summary : e.description])
  }
  return h >>> 0
}

/** One L2-normalized vector per entry, in sdkIndexEntries() order, flattened. */
let vectors: Float32Array | null = null
let dimension = 0

/** Reads the bundled vectors once the index is loaded. */
export async function loadSdkEmbeddings(mgr: resourceManager.ResourceManager): Promise<void> {
  let entries = sdkIndexEntries()
  let loaded = await loadEmbeddingCache(mgr, BUNDLED_RAWFILE, MAGIC, FORMAT_VERSION, entries.length,
    sourceHash(entries), 'sdk-index.json', 'tools/build-sdk-embeddings.py')
  vectors = loaded.vectors
  dimension = loaded.dimension
  hilog.info(DOMAIN, 'VERA', 'VERA-SDK-EMBED ' + entries.length.toString() +
    ' vectors, dim=' + loaded.dimension.toString())
}

/** An SDK function and its cosine similarity to the query. */
export class ScoredSdk {
  entry: SdkEntry
  score: number

  constructor(entry: SdkEntry, score: number) {
    this.entry = entry
    this.score = score
  }
}

/**
 * Every sdk candidate for `need` that `only` accepts, with its cosine similarity, over the whole corpus, best first.
 * Called once the search is ready (VeraCapabilities.searchReady).
 */
export async function scoreSdk(need: string, only: SdkTargetFilter | null = null): Promise<ScoredSdk[]> {
  let queryStartedAt = Date.now()
  let q = await embedOne(need)
  if (q === null) { throw new Error('the search model could not embed the query') }
  let queryEmbedMs = Date.now() - queryStartedAt

  let scanStartedAt = Date.now()
  let entries = sdkIndexEntries()
  // One native pass of dot products over every cached vector (napi_llama.cpp's LlamaScanCorpus).
  let scores: Float32Array = nativeScanCorpus(q, vectors!, dimension, entries.length)
  let out: ScoredSdk[] = []
  for (let i = 0; i < entries.length; i++) {
    let e = entries[i]
    if (only === null || only!(sdkKey(e))) { out.push(new ScoredSdk(e, scores[i])) }
  }
  out.sort((a: ScoredSdk, b: ScoredSdk) => b.score - a.score)
  hilog.info(DOMAIN, 'VERA', 'VERA-SDK-EMBED-TIMING queryEmbedMs=' + queryEmbedMs.toString() +
    ' scanMs=' + (Date.now() - scanStartedAt).toString())
  return out
}

/**
 * The top `limit` sdk candidates for `need` that `only` accepts and whose similarity is at least `minScore`, best
 * first: none when no function is near the need.
 */
export async function findSdkFunctionByEmbedding(need: string, limit: number,
    only: SdkTargetFilter | null = null, minScore: number = Number.NEGATIVE_INFINITY): Promise<SdkEntry[]> {
  return nearestSdk(await scoreSdk(need, only), limit, minScore)
}

/** Of `scored`, best first, the first `limit` whose similarity is at least `minScore`. Pure. */
export function nearestSdk(scored: ScoredSdk[], limit: number, minScore: number): SdkEntry[] {
  let out: SdkEntry[] = []
  for (let s of scored) {
    if (out.length >= limit || s.score < minScore) { break }
    out.push(s.entry)
  }
  return out
}
