/**
 * A flat, searchable index of every intent celia's own tool catalogue names
 * a concrete bundle for (tools/build-celia-intent-index.py, ~680 entries on
 * the celia snapshot this was built from) -- the intent-side counterpart to
 * VeraSdkIndex.ets's static SDK surface, built the same way for the same
 * reason: 844 celia tools is too many to hand-curate one at a time the way
 * the 7-row VeraIntentCatalog is, and unlike VeraIntentRegistry's live
 * device read, there is no device to probe celia's own declarations
 * against -- it's a static, offline artifact.
 *
 * This is NOT a source of truth for what a device can actually call: a
 * celia entry names a bundle and an intent, never a module or an ability,
 * because celia doesn't declare those -- only VeraIntentRegistry's live
 * registry does. VeraIntentEmbeddingCache.ets scores this file's whole corpus
 * (VeraCeliaIntentEmbeddingCache.ets) and only afterward drops whatever the
 * connected device doesn't have (VeraIntentIndex.celiaEntryIfInstalled),
 * splicing in the real target/modes for what survives. Nothing here is ever
 * handed to the model directly.
 */

import { resourceManager } from '@kit.LocalizationKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { loadRawfileText } from './RawfileText'
import { describeParamHint } from './VeraIntentRegistry'

const DOMAIN = 0x0000

/** One parameter celia's own tool schema declares, with its real platform
 * wire key already resolved (tools/intent_import.resolve_template_params) --
 * never celia's internal field name used as if it were the wire key. */
export class CeliaParam {
  name: string = ''
  platformName: string = ''
  kind: string = ''
  values: string[] = []
  required: boolean = false
  description: string = ''
}

/** One candidate the celia-driven search step can return -- no device
 * presence check yet, no target: VeraIntentIndex.ets adds both. */
export class CeliaIntentEntry {
  bundle: string = ''
  intentName: string = ''
  /** celia's own tool name -- a label only, never shown to the model. */
  name: string = ''
  /** One or two plain sentences, written by tools/build-celia-intent-index.py. */
  description: string = ''
  params: CeliaParam[] = []
  /** One line per param, via describeParamHint -- built once at load, so a
   * celia-sourced hint and a live-registry-sourced one (VeraIntentRegistry's
   * own describeSchemaProperty) read identically. */
  paramHints: string[] = []
}

/** JSON produced by tools/build-celia-intent-index.py (object keyed bundle/IntentName) -> typed entries, hinted once. */
export function parseCeliaIntentIndex(json: string): CeliaIntentEntry[] {
  let raw = JSON.parse(json) as Record<string, Object>
  let entries: CeliaIntentEntry[] = []
  let keys = Object.keys(raw)
  keys.sort()
  for (let key of keys) {
    let slash = key.indexOf('/')
    let obj = raw[key] as Record<string, Object>
    let e = new CeliaIntentEntry()
    e.bundle = slash >= 0 ? key.substring(0, slash) : key
    e.intentName = slash >= 0 ? key.substring(slash + 1) : ''
    e.name = (obj['tool'] as string | undefined) ?? ''
    e.description = (obj['summary'] as string | undefined) ?? ''
    let rawParams = obj['params'] as Record<string, Object>[]
    for (let p of rawParams) {
      let param = new CeliaParam()
      param.name = p['name'] as string
      param.platformName = p['platformName'] as string
      param.kind = p['kind'] as string
      let values = p['values'] as Object[]
      for (let v of values) { param.values.push(v.toString()) }
      param.required = p['required'] as boolean
      param.description = p['description'] as string
      e.params.push(param)
      e.paramHints.push(describeParamHint(param.platformName, param.kind, param.values,
        param.description, param.required))
    }
    entries.push(e)
  }
  return entries
}

let cache: CeliaIntentEntry[] = []
let loading: Promise<number> | null = null

/** Reads the bundled index once and remembers it -- parsing ~680 entries is
 * worth doing before, not during, a generation. */
export function loadCeliaIntentIndex(mgr: resourceManager.ResourceManager): Promise<number> {
  if (loading === null) {
    // A read that failed is not kept: the next search reads again.
    let attempt = loadCeliaIntentIndexRead(mgr)
    loading = attempt
    attempt.catch((_e: Error): void => { if (loading === attempt) { loading = null } })
  }
  return loading!
}

async function loadCeliaIntentIndexRead(mgr: resourceManager.ResourceManager): Promise<number> {
  cache = parseCeliaIntentIndex(await loadRawfileText(mgr, 'celia-intent-index.json'))
  hilog.info(DOMAIN, 'VERA', 'VERA-CELIA loaded ' + cache.length.toString() + ' celia intent candidates')
  return cache.length
}


/** The loaded index itself, in load order -- the order of VeraCeliaIntentEmbeddingCache.ets's vectors. */
export function celiaIntentIndexEntries(): CeliaIntentEntry[] { return cache }
