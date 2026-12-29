/**
 * The vectors find_intent_function ranks VeraIntentIndex's pool with, and the search itself.
 *
 * Three sources, all of them always there:
 *  - celia's entries: VeraCeliaIntentEmbeddingCache.ets, its whole static corpus, bundled.
 *  - the registry's intents: the bundled intent-embeddings.json (tools/build-intent-embeddings.py), made from
 *    intent-summaries.json, the intents of the phone the summaries were taken from.
 *  - what neither has: the 7 catalogue rows, and the intents of apps that phone did not have (the registry is this
 *    phone's). They are embedded here, on the phone, the first time they are seen (~145 ms each), and kept in
 *    {filesDir}/vera/intent-embeddings.json, so installing one more app embeds only its own intents.
 *
 * Keyed by identity and text (entryKey), not by position: a description that changes is a new key and is embedded again.
 */

import { fileIo as fs } from '@kit.CoreFileKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { IntentEntry, allEntries, celiaEntryIfInstalled } from './VeraIntentIndex'
import { embedBatch, embedOne, MODEL_FILE } from './VeraEmbeddings'
import { loadRawfileText } from './RawfileText'
import { scoreCeliaCorpus } from './VeraCeliaIntentEmbeddingCache'
import { resourceManager } from '@kit.LocalizationKit'

const DOMAIN = 0x0000
/** Texts per native call: ~145 ms each, so a chunk is about a second of the embedding thread. */
const CHUNK_SIZE = 8
const BUNDLED_RAWFILE = 'intent-embeddings.json'

/** FNV-1a over the embedded text, so a description that changes is a different key and gets embedded again. */
function textHash(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h = (h ^ s.charCodeAt(i)) >>> 0
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16)
}

/** The intent's own name, then what it is for -- the summary alone, as the SDK
 * does (tools/build-intent-embeddings.py builds this exact text; keep them in
 * step). Not the address, and not the appended parameter list: the bundle path
 * only adds noise to the vector and the summary already says which app. An
 * entry with no summary falls back to its description. */
function entryEmbeddingText(e: IntentEntry): string {
  return e.label + ' ' + (e.summary.length > 0 ? e.summary : e.description)
}

/** raw:bundle/IntentName#hash for a registry intent, so the host can compute the
 * same key without knowing its module or ability; catalog rows keep their name. */
function entryKey(e: IntentEntry): string {
  let id = e.summaryKey.length > 0 ? e.summaryKey : e.name
  return e.kind + ':' + id + '#' + textHash(entryEmbeddingText(e))
}

/** FNV-1a over VeraEmbeddings.MODEL_FILE, the same number the SDK cache header
 * carries; tools/build-intent-embeddings.py computes it identically. */
function modelHash(): number {
  let h = 0x811c9dc5
  for (let i = 0; i < MODEL_FILE.length; i++) {
    h = (h ^ MODEL_FILE.charCodeAt(i)) >>> 0
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

/** key -> L2-normalized vector, bundled and embedded here together. */
let vectors: Map<string, number[]> = new Map<string, number[]>()
let dimension = 0

function phoneFilePath(filesDir: string): string { return filesDir + '/vera/intent-embeddings.json' }

/** {dimension, vectors: {key: vector}}, as both files hold them. */
function readVectors(obj: Record<string, Object>): Map<string, number[]> {
  let dim = obj['dimension'] as number
  let rows = obj['vectors'] as Record<string, Object>
  let out = new Map<string, number[]>()
  for (let key of Object.keys(rows)) {
    let v = rows[key] as number[]
    if (v.length === dim) { out.set(key, v) }
  }
  return out
}

/** What this phone embedded itself before, and the texts it could not embed; nothing on its first start. */
class PhoneVectors {
  vectors: Map<string, number[]> = new Map<string, number[]>()
  failed: Set<string> = new Set<string>()
}

function readPhoneVectors(filesDir: string): PhoneVectors {
  let out = new PhoneVectors()
  try {
    let obj = JSON.parse(fs.readTextSync(phoneFilePath(filesDir))) as Record<string, Object>
    out.vectors = readVectors(obj)
    let failed = obj['failed'] as Object[]
    if (Array.isArray(failed)) {
      for (let key of failed) {
        if (typeof key === 'string') { out.failed.add(key as string) }
      }
    }
  } catch (_e) {}  // no file yet
  return out
}

/**
 * `failed`: the keys of texts the model gave no vector for. Keyed by text (entryKey), so one that changes is tried again; one
 * that does not is not embedded, nor the file rewritten, on every start.
 */
function writePhoneVectors(filesDir: string, own: Map<string, number[]>, failed: Set<string>): void {
  let rows: Record<string, Object> = {}
  own.forEach((v: number[], key: string) => { rows[key] = v })
  let obj: Record<string, Object> = {}
  obj['dimension'] = dimension
  obj['vectors'] = rows
  let failedKeys: string[] = []
  failed.forEach((key: string) => { failedKeys.push(key) })
  obj['failed'] = failedKeys
  let file: fs.File | null = null
  let writeFailed = false
  try {
    file = fs.openSync(phoneFilePath(filesDir), fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC)
    fs.writeSync(file.fd, JSON.stringify(obj))
  } catch (e) {
    writeFailed = true
    throw e as Error
  } finally {
    if (file !== null) {
      try {
        fs.closeSync(file)
      } catch (e) {
        if (!writeFailed) { throw e as Error }
        hilog.warn(DOMAIN, 'VERA', 'VERA-INTENT-EMBED the phone\'s own vectors file could not be closed: ' + (e as Error).message)
      }
    }
  }
}

/**
 * The bundled vectors, then the phone's own, then whatever the pool still has no vector for, embedded now; `onStatus`
 * hears how far that has got. Run once the registry, the summaries and celia's index are read.
 */
export async function loadIntentEmbeddings(filesDir: string, mgr: resourceManager.ResourceManager,
    onStatus: (status: string) => void): Promise<void> {
  let bundled = JSON.parse(await loadRawfileText(mgr, BUNDLED_RAWFILE)) as Record<string, Object>
  if ((bundled['modelHash'] as number) !== modelHash()) {
    throw new Error(BUNDLED_RAWFILE + ' was built with another embedding model: rebuild it with tools/build-intent-embeddings.py')
  }
  dimension = bundled['dimension'] as number
  vectors = readVectors(bundled)
  let entries = allEntries()
  let live: Set<string> = new Set<string>()
  for (let e of entries) { live.add(entryKey(e)) }
  // The phone's own vectors of texts that no longer exist are dropped, so the file does not grow by a copy each time the
  // descriptions are rewritten.
  let own: Map<string, number[]> = new Map<string, number[]>()
  let failed: Set<string> = new Set<string>()
  let stale = 0
  let saved = readPhoneVectors(filesDir)
  saved.vectors.forEach((v: number[], key: string) => {
    if (live.has(key) && !vectors.has(key) && v.length === dimension) { own.set(key, v); vectors.set(key, v) } else { stale++ }
  })
  saved.failed.forEach((key: string) => {
    if (live.has(key) && !vectors.has(key)) { failed.add(key) } else { stale++ }
  })
  // celia's entries are scored from their own corpus (VeraCeliaIntentEmbeddingCache.ets), never embedded here.
  let missing = entries.filter((e: IntentEntry): boolean =>
    e.kind !== 'celia' && !vectors.has(entryKey(e)) && !failed.has(entryKey(e)))
  let startedAt = Date.now()
  let added = 0
  let refused = 0
  try {
    for (let start = 0; start < missing.length; start += CHUNK_SIZE) {
      onStatus('Preparing the phone\'s actions for search: ' + start.toString() + ' of ' + missing.length.toString())
      let chunk = missing.slice(start, Math.min(start + CHUNK_SIZE, missing.length))
      let vecs = await embedBatch(chunk.map((e: IntentEntry): string => entryEmbeddingText(e)))
      if (vecs === null) { throw new Error('the search model stopped embedding') }
      for (let i = 0; i < chunk.length; i++) {
        // A text the model gives no vector for (an empty one) stays without one, is not found, and is not tried again.
        if (vecs[i].length !== dimension) { failed.add(entryKey(chunk[i])); refused++; continue }
        own.set(entryKey(chunk[i]), vecs[i])
        vectors.set(entryKey(chunk[i]), vecs[i])
        added++
      }
    }
  } finally {
    // Kept even when a chunk failed, so the next try embeds only what is still missing. The vectors are in memory already: a
    // file that cannot be written (a full disk) costs only the next start's embedding, not the search.
    if (added > 0 || refused > 0 || stale > 0) {
      try {
        writePhoneVectors(filesDir, own, failed)
      } catch (e) {
        hilog.warn(DOMAIN, 'VERA', 'VERA-INTENT-EMBED the phone\'s own vectors were not saved: ' + (e as Error).message)
      }
    }
  }
  hilog.info(DOMAIN, 'VERA', 'VERA-INTENT-EMBED ' + vectors.size.toString() + ' vectors, ' + own.size.toString() +
    ' of them the phone\'s own; embedded ' + added.toString() + (refused > 0 ? ', ' + refused.toString() + ' without a vector' : '') +
    ' in ' + (Date.now() - startedAt).toString() + 'ms')
}

/** An intent and its cosine similarity to the query. */
export class ScoredIntent {
  entry: IntentEntry
  score: number

  constructor(entry: IntentEntry, score: number) {
    this.entry = entry
    this.score = score
  }
}

/**
 * Every intent candidate for `need` with its cosine similarity, best first: the catalogue and the registry by the
 * vectors above, celia's entries this device has by their own corpus (the same model, so the same scale). Called once
 * the search is ready (VeraCapabilities.searchReady).
 */
export async function scoreIntents(need: string): Promise<ScoredIntent[]> {
  let queryStartedAt = Date.now()
  let q = await embedOne(need)
  if (q === null) { throw new Error('the search model could not embed the query') }
  let queryEmbedMs = Date.now() - queryStartedAt

  let scanStartedAt = Date.now()
  let scored: ScoredIntent[] = []
  for (let e of allEntries()) {
    let v = vectors.get(entryKey(e))
    if (v === undefined) { continue }
    let dot = 0
    for (let d = 0; d < dimension; d++) { dot = dot + q[d] * v[d] }
    scored.push(new ScoredIntent(e, dot))
  }
  for (let cs of scoreCeliaCorpus(q)) {
    let e = celiaEntryIfInstalled(cs.entry)
    if (e === null) { continue }
    scored.push(new ScoredIntent(e, cs.score))
  }
  scored.sort((a: ScoredIntent, b: ScoredIntent) => b.score - a.score)
  hilog.info(DOMAIN, 'VERA', 'VERA-INTENT-EMBED-TIMING queryEmbedMs=' + queryEmbedMs.toString() +
    ' scanMs=' + (Date.now() - scanStartedAt).toString())
  return scored
}

/**
 * The top `limit` intent candidates for `need` whose similarity is at least `minScore`, best first: none when nothing
 * the phone can do is near the need.
 */
export async function findIntentFunctionByEmbedding(need: string, limit: number,
    minScore: number = Number.NEGATIVE_INFINITY): Promise<IntentEntry[]> {
  return nearestIntents(await scoreIntents(need), limit, minScore)
}

/** Of `scored`, best first, the first `limit` whose similarity is at least `minScore`. Pure. */
export function nearestIntents(scored: ScoredIntent[], limit: number, minScore: number): IntentEntry[] {
  let out: IntentEntry[] = []
  for (let s of scored) {
    if (out.length >= limit || s.score < minScore) { break }
    out.push(s.entry)
  }
  return out
}
