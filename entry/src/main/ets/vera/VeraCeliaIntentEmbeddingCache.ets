/**
 * The vectors of VeraCeliaIntentIndex's corpus (tools/build-celia-intent-index.py's ~680 entries), for
 * find_intent_function's celia tier. Celia's tool catalogue is the same on every device, so, like the SDK surface
 * (VeraSdkEmbeddingCache.ets; both use VeraEmbeddingCache.ets for the shared header and hash helpers), it is embedded
 * whole and offline by
 * tools/build-celia-intent-embeddings.py and bundled as celia-intent-embeddings.bin, the only source. Which of its
 * entries this device has is decided after scoring (VeraIntentIndex.celiaEntryIfInstalled).
 */

import { hilog } from '@kit.PerformanceAnalysisKit'
import { resourceManager } from '@kit.LocalizationKit'
import { CeliaIntentEntry, celiaIntentIndexEntries } from './VeraCeliaIntentIndex'
import { nativeScanCorpus } from './LlamaEngine'
import { hashEmbeddingText, loadEmbeddingCache } from './VeraEmbeddingCache'

const DOMAIN = 0x0000
/** 'VCI1' as an int32 -- just a tag to reject a file that isn't this cache. */
const MAGIC = 0x56434931
const FORMAT_VERSION = 2
const BUNDLED_RAWFILE = 'celia-intent-embeddings.bin'

/** Over the normalized embedding text, as tools/build-celia-intent-embeddings.py computes it. */
function sourceHash(entries: CeliaIntentEntry[]): number {
  let h = 0x811c9dc5
  for (let e of entries) {
    h = hashEmbeddingText(h, [e.bundle, e.intentName, e.name, e.description])
  }
  return h >>> 0
}

let vectors: Float32Array | null = null
let dimension = 0

/** Reads the bundled vectors once the celia index is loaded. */
export async function loadCeliaIntentEmbeddings(mgr: resourceManager.ResourceManager): Promise<void> {
  let entries = celiaIntentIndexEntries()
  let loaded = await loadEmbeddingCache(mgr, BUNDLED_RAWFILE, MAGIC, FORMAT_VERSION, entries.length,
    sourceHash(entries), 'celia-intent-index.json', 'tools/build-celia-intent-embeddings.py')
  vectors = loaded.vectors
  dimension = loaded.dimension
  hilog.info(DOMAIN, 'VERA', 'VERA-CELIA-EMBED ' + entries.length.toString() +
    ' vectors, dim=' + loaded.dimension.toString())
}

/** One celia entry and its raw cosine score against an already-embedded query. */
export class CeliaScored {
  entry: CeliaIntentEntry = new CeliaIntentEntry()
  score: number = 0
}

/** The whole celia corpus scored against a query vector VeraIntentEmbeddingCache.ets already computed, in corpus order. */
export function scoreCeliaCorpus(q: number[]): CeliaScored[] {
  let entries = celiaIntentIndexEntries()
  let scores: Float32Array = nativeScanCorpus(q, vectors!, dimension, entries.length)
  let out: CeliaScored[] = []
  for (let i = 0; i < entries.length; i++) {
    let s = new CeliaScored()
    s.entry = entries[i]
    s.score = scores[i]
    out.push(s)
  }
  return out
}
