/**
 * A flat, searchable index of the OpenHarmony system API surface, built
 * offline by tools/build-sdk-index.py from interface_sdk-js and read here as
 * one bundled JSON array (16,511 entries across 47 kits, on the checkout this
 * was built from).
 *
 * This is not VeraIntentCatalog and not VeraIntentRegistry. The catalogue's
 * rows are probed on a phone and typed; the registry's addresses are read
 * live from a device the app is running on. Neither fits here: interface_sdk-
 * js is a static, offline artifact, too large to curate one function at a
 * time. So a program never gets a typed sdk.* function the way it gets
 * intent.playMusicList: it gets an address found by search -- by embeddings,
 * VeraSdkEmbeddingCache.ets -- the same way intent.call's raw escape hatch
 * works.
 */

import { resourceManager } from '@kit.LocalizationKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { loadRawfileText } from './RawfileText'

const DOMAIN = 0x0000

/** One candidate the search step can return -- no contract, no probe. */
export class SdkEntry {
  kit: string = ''
  module: string = ''
  name: string = ''
  params: string = ''
  returnType: string = ''
  description: string = ''
  /** One or two plain sentences on what it does and what it is for, from
   * tools/build-sdk-summaries.py; '' when there is none. */
  summary: string = ''
  since: string = ''
  deprecated: boolean = false
  systemapi: boolean = false
  permission: string = ''
  file: string = ''
}

/** JSON produced by tools/build-sdk-index.py -> typed entries. */
export function parseSdkIndex(json: string): SdkEntry[] {
  let raw = JSON.parse(json) as Record<string, Object>[]
  let entries: SdkEntry[] = []
  for (let obj of raw) {
    let e = new SdkEntry()
    e.kit = obj['kit'] as string
    e.module = obj['module'] as string
    e.name = obj['name'] as string
    e.params = obj['params'] as string
    e.returnType = obj['returnType'] as string
    e.description = obj['description'] as string
    e.summary = (obj['summary'] as string | undefined) ?? ''
    e.since = obj['since'] as string
    e.deprecated = obj['deprecated'] as boolean
    e.systemapi = obj['systemapi'] as boolean
    e.permission = obj['permission'] as string
    e.file = obj['file'] as string
    entries.push(e)
  }
  return entries
}

/** Keeps a candidate ("Kit.Module.name") in the results; null keeps every one. */
export type SdkTargetFilter = (target: string) => boolean

let cache: SdkEntry[] = []
let targets: Map<string, boolean> = new Map<string, boolean>()
let loading: Promise<number> | null = null

/**
 * Whether `target` ("Kit.Module.name") is one of the entries this index
 * knows -- the check `intent.call` cannot make, because the intent registry
 * is read from the device at runtime and this index is a static artifact
 * built ahead of time. Fails open (true) while the index has not loaded: a
 * selector that cannot answer must not block a generation.
 */
export function isValidSdkTarget(target: string): boolean {
  if (cache.length === 0) { return true }
  return targets.has(target)
}

/**
 * Reads the bundled index once and remembers it -- once, because it only
 * changes when the SDK version this was built from changes, and parsing
 * 16,511 entries is worth doing before, not during, a generation.
 */
export function loadSdkIndex(mgr: resourceManager.ResourceManager): Promise<number> {
  if (loading === null) {
    // A read that failed is not kept: the next search reads again.
    let attempt = loadSdkIndexRead(mgr)
    loading = attempt
    attempt.catch((_e: Error): void => { if (loading === attempt) { loading = null } })
  }
  return loading!
}

async function loadSdkIndexRead(mgr: resourceManager.ResourceManager): Promise<number> {
  cache = parseSdkIndex(await loadRawfileText(mgr, 'sdk-index.json'))
  for (let e of cache) { targets.set(e.kit + '.' + e.module + '.' + e.name, true) }
  hilog.info(DOMAIN, 'VERA', 'VERA-SDK loaded ' + cache.length.toString() + ' sdk candidates')
  return cache.length
}

export function sdkIndexSize(): number { return cache.length }

/** The loaded index itself, in load order -- VeraSdkEmbeddingCache.ets keys
 * its cache file to this order and needs the real entries to embed. */
export function sdkIndexEntries(): SdkEntry[] { return cache }
