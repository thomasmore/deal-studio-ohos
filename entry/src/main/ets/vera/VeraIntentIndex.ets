/**
 * The pool find_intent_function searches (by embeddings, VeraIntentEmbeddingCache.ets): the catalogue of intents
 * checked by hand on a phone (VeraIntentCatalog), celia's entries this device has (VeraCeliaIntentIndex) and the rest of
 * the device registry (VeraIntentRegistry), all ranked by similarity alone. Searched only when the model calls the tool,
 * the same way find_sdk_function is, so neither has a head start in the prompt. celia's or the registry's copy of an
 * intent is left out only when a catalogue row is the same call, narrowing nothing, at the same live address
 * (catalogCovers).
 *
 * Every candidate is offered as sdk.call: std/intent is not a module a new program can import
 * (VeraCompiler.collectImports). A catalogue row's real address, mode, fixed parameters and probed platform values
 * (including any valueMap translation, e.g. "work" -> the platform's own literal) are written into the suggested call,
 * and 'launch' rows (nothing to tell the target, e.g. opening the calendar app) come back as a three-part target -- see
 * runRawIntent in VeraIntents.ets for how the two target shapes are told apart and run.
 */

import { INTENT_CATALOG, IntentSpec, IntentParam, unreachableTarget, ignoredIntent } from './VeraIntentCatalog'
import { registryEntries, RegistryEntry, CallParam } from './VeraIntentRegistry'
import { CeliaIntentEntry, celiaIntentIndexEntries } from './VeraCeliaIntentIndex'
import { loadRawfileText } from './RawfileText'
import { resourceManager } from '@kit.LocalizationKit'
import { hilog } from '@kit.PerformanceAnalysisKit'

const DOMAIN = 0x0000

/** One candidate find_intent_function can return. */
export class IntentEntry {
  /** 'catalog' (probed, so its address and values are trustworthy), 'celia'
   * (celia's own tool catalogue named a real parameter schema, and the
   * connected device actually has it -- celiaEntryIfInstalled below), or
   * 'raw' (the device registry, no description beyond what the registry
   * itself gives). All three come back as an sdk.call. */
  kind: string = ''
  /** An internal identifier only -- never shown to the model. */
  name: string = ''
  description: string = ''
  /** A ready-to-copy sdk.call, so the model copies a working shape -- with
   * real platform values already substituted in -- rather than reconstructing
   * one from a param list. */
  callHint: string = ''
  /** What the embedding is computed from, ahead of the description: the
   * intent's own name, not its address. */
  label: string = ''
  /** What the intent is for, in plain words, without the appended parameter
   * list or keywords -- the embedded text, like the SDK's. Empty when no
   * summary exists, and then the embedding falls back to the description. */
  summary: string = ''
  /** bundle/IntentName, the key of intent-summaries.json and of the bundled
   * intent-embeddings.json; empty for a catalog row. */
  summaryKey: string = ''
}

/**
 * One or two plain sentences per intent, keyed bundle/IntentName, written by
 * tools/build-intent-summaries.py from the phone's intent list and the
 * assistant's own tool catalogue, and bundled as intent-summaries.json. The
 * registry says an intent exists; this says what it is for, which the registry
 * almost never does (displayName and keywords are empty on this phone).
 */
let summaries: Map<string, string> = new Map<string, string>()
let loading: Promise<number> | null = null

export function loadIntentSummaries(mgr: resourceManager.ResourceManager): Promise<number> {
  if (loading === null) {
    // A read that failed is not kept: the next search reads again.
    let attempt = loadIntentSummariesRead(mgr)
    loading = attempt
    attempt.catch((_e: Error): void => { if (loading === attempt) { loading = null } })
  }
  return loading!
}

async function loadIntentSummariesRead(mgr: resourceManager.ResourceManager): Promise<number> {
  let obj = JSON.parse(await loadRawfileText(mgr, 'intent-summaries.json')) as Record<string, Object>
  summaries.clear()
  for (let key of Object.keys(obj)) {
    let value = obj[key]
    if (typeof value === 'string') {
      summaries.set(key, value as string)
    } else if (value !== null && typeof value === 'object') {
      let summary = (value as Record<string, Object>)['summary']
      if (typeof summary === 'string') { summaries.set(key, summary as string) }
    }
  }
  hilog.info(DOMAIN, 'VERA', 'VERA-INTENT-SUMMARIES loaded ' + summaries.size.toString())
  return summaries.size
}

/**
 * The one value a closed-set param would send for a given program-level
 * value, translating through the row's own valueMap when it has one (e.g.
 * startNavigate's "work" -> "公司") and passing it through unchanged
 * otherwise. Every closed-set value the row accepts is shown this way in the
 * description, not just the first, so the model can write whichever one the
 * request actually needs instead of only ever copying the example.
 */
function platformValue(p: IntentParam, programValue: string): string {
  let mapped = p.valueMap.get(programValue)
  return mapped !== undefined ? mapped as string : programValue
}

/**
 * `text` as a Vera string literal, quotes included. A row from the phone's own file (VeraCatalogFile) may hold any text,
 * and the model copies the call line as it is: an unescaped quote would be a line that does not compile.
 */
export function veraString(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    let ch = text.charAt(i)
    if (ch === '\\') { out += '\\\\' }
    else if (ch === '"') { out += '\\"' }
    else if (ch === '\n') { out += '\\n' }
    else if (ch === '\t') { out += '\\t' }
    else { out += ch }
  }
  return '"' + out + '"'
}

function catalogEntry(spec: IntentSpec): IntentEntry {
  let e = new IntentEntry()
  e.kind = 'catalog'
  e.name = spec.name
  e.label = spec.name
  e.summary = spec.summary
  let fields: string[] = []
  let pairs: string[] = []
  // What the row always sends (itemName "bluetooth" on SetSettingSwitch) goes into the call as written: without it the
  // target does not know what it is asked about and answers 10010003. Named in the description too, so a key the model
  // sees in the call is not one it has no reason for and drops.
  let fixedShown: string[] = []
  spec.fixed.forEach((value: string, key: string) => {
    pairs.push(veraString(key) + ', ' + veraString(value))
    fixedShown.push(key + '=' + value)
  })
  for (let p of spec.params) {
    // A key the row fixes is sent once, with the fixed value: a second pair would override it.
    if (spec.fixed.has(p.platformName)) { continue }
    // The default is a program-level word like any other value, so it goes out through the valueMap too ("home" -> 家).
    let platformDefault = p.defaultValue.length > 0 ? platformValue(p, p.defaultValue) : ''
    let suffix = platformDefault.length > 0 ? ', default ' + platformDefault : ''
    if (p.values.length > 0) {
      let shown: string[] = []
      for (let v of p.values) { shown.push(v + '=' + platformValue(p, v)) }
      fields.push(p.platformName + ' (one of: ' + shown.join(' ') + suffix + ')')
    } else {
      fields.push(p.platformName + ' (' + p.kind + suffix + ')')
    }
    // The default is what the target needs when the program has nothing else, so it is the example; else the first value.
    let example = platformDefault.length > 0 ? platformDefault : (p.values.length > 0 ? platformValue(p, p.values[0]) : '')
    if (example.length > 0) { pairs.push(veraString(p.platformName) + ', ' + veraString(example)) }
  }
  e.description = spec.summary + (fields.length > 0 ? '. Platform fields: ' + fields.join(', ') : '') +
    (fixedShown.length > 0 ? '. Always sent: ' + fixedShown.join(', ') : '')
  // 'launch' has no intent name and nothing to tell the target, so the target
  // is just bundle/module/ability -- three parts, not four. runRawIntent
  // (VeraIntents.ets) tells the two shapes apart the same way.
  let target = spec.via === 'launch'
    ? spec.bundle + '/' + spec.moduleName + '/' + spec.ability
    : spec.bundle + '/' + spec.moduleName + '/' + spec.ability + '/' + spec.intentName
  // The target comes from the phone's file as much as the pairs do, so it is escaped the same way.
  let modeArg = spec.via === 'launch' ? '' : ', ' + veraString(spec.mode)
  e.callHint = 'sdk.call(' + veraString(target) + ', [' + pairs.join(', ') + '], "yourHandlerName"' + modeArg + ')'
  return e
}

/**
 * The line a model copies for a celia or registry intent: its required parameters written in as `"name", "<kind>"`
 * pairs, the shape find_sdk_function's lines have (SdkCallShape.sdkCallExample), so a call that needs one never starts
 * from an empty list; `[]` when none is required.
 */
export function intentCallHint(target: string, required: CallParam[], mode: string): string {
  let pairs: string[] = []
  for (let p of required) { pairs.push(veraString(p.name) + ', ' + veraString('<' + p.kind + '>')) }
  return 'sdk.call(' + veraString(target) + ', [' + pairs.join(', ') + '], "yourHandlerName", ' + veraString(mode) + ')'
}

function rawEntry(entry: RegistryEntry): IntentEntry {
  let e = new IntentEntry()
  e.kind = 'raw'
  e.name = entry.target
  let summary = summaries.get(entry.bundle + '/' + entry.intentName)
  e.summary = summary !== undefined ? summary as string : ''
  e.summaryKey = entry.bundle + '/' + entry.intentName
  // With a summary the description is what the intent is for; without one it
  // is all the registry gave us -- the name and the app it lives in.
  let bits: string[] = [summary !== undefined ? summary as string : entry.intentName + ' (' + entry.bundle + ')']
  // paramHints carries type, allowed values and required-ness when the app
  // declared a real schema (VeraIntentRegistry.describeSchemaProperty) --
  // the same quality of hint a catalogue row gives, from real platform data.
  // Falls back to bare names for the common case of a declared name with no
  // further shape, and to nothing at all when the app declared no schema.
  if (entry.paramHints.length > 0) { bits.push('parameters -- ' + entry.paramHints.join('; ')) }
  else if (entry.params.length > 0) { bits.push('parameters: ' + entry.params.join(' ')) }
  if (entry.words.length > 0) { bits.push(entry.words) }
  e.description = bits.join(', ')
  e.label = entry.intentName
  let mode = entry.modes.indexOf('background') >= 0 ? 'background' : 'foreground'
  // sdk.call, not intent.call: the two raw escape hatches are unified (see
  // buildStdSdkModule in VeraCompiler.ets). Argument order is (target,
  // params, handler, mode) -- mode trails because it is the optional one,
  // unlike intent.call's own (target, params, mode, handler).
  e.callHint = intentCallHint(entry.target, entry.required, mode)
  return e
}

/** registryEntries() indexed by bundle/intentName, built once (the registry is read once a process), so a celia
 * candidate's device-presence check is a map lookup, not a scan. */
let registryByKey: Map<string, RegistryEntry> | null = null

function registryIndex(): Map<string, RegistryEntry> {
  if (registryByKey === null) {
    let byKey = new Map<string, RegistryEntry>()
    for (let r of registryEntries()) { byKey.set(r.bundle + '/' + r.intentName, r) }
    registryByKey = byKey
  }
  return registryByKey!
}

/**
 * A celia-sourced candidate, once the connected device is confirmed to
 * actually have it -- null otherwise, which drops it rather than ever
 * inventing a target. Celia only ever names a bundle and an intent; the
 * module, the ability and the real declared modes come from the live
 * registry entry, exactly the way a raw registry hit's own target already
 * does, never guessed from celia's data.
 *
 * Exported for VeraIntentEmbeddingCache.ets, so the embedding search path's
 * celia tier is filtered by the identical rule the token path uses here --
 * one filter, not two copies that could drift.
 */
export function celiaEntryIfInstalled(c: CeliaIntentEntry): IntentEntry | null {
  let reg = registryIndex().get(c.bundle + '/' + c.intentName)
  if (reg === undefined || unreachableTarget(c.bundle) || ignoredIntent(c.bundle, c.intentName) ||
      catalogCovers(reg)) { return null }
  let e = new IntentEntry()
  e.kind = 'celia'
  e.name = reg.target
  e.summary = c.description
  let bits: string[] = [c.description]
  if (c.paramHints.length > 0) { bits.push('parameters -- ' + c.paramHints.join('; ')) }
  e.description = bits.join(', ')
  e.label = c.name
  let mode = reg.modes.indexOf('background') >= 0 ? 'background' : 'foreground'
  let required: CallParam[] = []
  for (let p of c.params) {
    if (!p.required) { continue }
    let param = new CallParam()
    param.name = p.platformName  // the name the description shows (describeParamHint) and the key the target reads
    param.kind = p.kind.length > 0 ? p.kind : 'any'
    required.push(param)
  }
  e.callHint = intentCallHint(reg.target, required, mode)
  return e
}

/** A catalogue row that may stand in for a live intent: its mode and the top-level keys it sends. */
class CoveringRow {
  mode: string = ''
  keys: Set<string> = new Set<string>()
}

/** The four-part target of every catalogue row that may stand in for a live intent, and how many rows they were built
 * from. */
let coveringRows: Map<string, CoveringRow[]> = new Map<string, CoveringRow[]>()
let coveredFrom = -1

/**
 * True when a hand-checked catalogue row (VeraIntentCatalog, file rows included) is the same call as this live intent,
 * so celia's copy and the registry's are left out: next to the row they are that call without its probed keys and
 * values. Only then:
 *
 *  - the row narrows nothing. A row with fixed keys is one case of the intent (SetSettingSwitch with itemName
 *    "bluetooth"), and so is a row whose field has a default (GetSettingSeekBar's itemName "media_volume", summed up as
 *    "reads the media volume"): the general entry is still the only way to the other cases (battery saving, the ring
 *    volume) and the values they take, so both are offered and the similarity ranks the row first for what it is about;
 *  - the row names every key the live entry declares (a dotted key by its first part, the one the target reads). A
 *    key it leaves out is one the model would learn of only from the live entry;
 *  - the row's bundle/module/ability/IntentName is the live entry's target, and the live entry declares the row's
 *    mode. A row is checked on one firmware: when an update moves the intent to another ability, or drops the mode,
 *    the live address is offered beside the row rather than hidden behind a stale one.
 *
 * 'launch' rows cover nothing -- they start the app and tell it nothing. Rebuilt when the catalogue grows (a file read
 * after the first search).
 */
function catalogCovers(reg: RegistryEntry): boolean {
  if (coveredFrom !== INTENT_CATALOG.length) {
    let rows: Map<string, CoveringRow[]> = new Map<string, CoveringRow[]>()
    for (let spec of INTENT_CATALOG) {
      if (spec.via === 'launch' || spec.fixed.size > 0 || unreachableTarget(spec.bundle) ||
          ignoredIntent(spec.bundle, spec.intentName)) { continue }
      let row = new CoveringRow()
      row.mode = spec.mode
      let defaulted = false
      for (let p of spec.params) {
        if (p.defaultValue.length > 0) { defaulted = true }
        let dot = p.platformName.indexOf('.')
        row.keys.add(dot >= 0 ? p.platformName.substring(0, dot) : p.platformName)
      }
      if (defaulted) { continue }
      let target = spec.bundle + '/' + spec.moduleName + '/' + spec.ability + '/' + spec.intentName
      let list = rows.get(target)
      if (list === undefined) { list = []; rows.set(target, list) }
      list!.push(row)
    }
    coveringRows = rows
    coveredFrom = INTENT_CATALOG.length
  }
  let list = coveringRows.get(reg.target)
  if (list === undefined) { return false }
  let declared = reg.modes.split(' ')
  for (let row of list!) {
    if (declared.indexOf(row.mode) < 0) { continue }
    let named = true
    for (let key of reg.params) {
      if (!row.keys.has(key)) { named = false; break }
    }
    if (named) { return true }
  }
  return false
}

/** The pool, built the first time it is asked for: after the registry, the summaries and celia's index are read. */
let cachedEntries: IntentEntry[] | null = null

/**
 * The pool find_intent_function searches (VeraIntentEmbeddingCache.ets).
 *
 * Three tiers, in trust order, ranked together by similarity: the 7 hand-probed catalog rows (and any from the phone's
 * file); every celia
 * entry the connected device actually has (real summary, real structured
 * parameters, from tools/build-celia-intent-index.py's ~680-entry static
 * corpus -- searched whole, filtered to this device only here, never
 * before); and the rest of the registry, whatever's installed that celia's
 * snapshot never named (about half of the intents on the phone it was
 * measured on). A bundle/intentName celia does cover never falls through to
 * the raw tier, and one a catalogue row is the same call as comes from neither (catalogCovers).
 */
export function allEntries(): IntentEntry[] {
  if (cachedEntries !== null) { return cachedEntries! }
  let entries: IntentEntry[] = []
  for (let spec of INTENT_CATALOG) {
    if (!unreachableTarget(spec.bundle) && !ignoredIntent(spec.bundle, spec.intentName)) { entries.push(catalogEntry(spec)) }
  }
  let celiaMatched: Set<string> = new Set<string>()
  for (let c of celiaIntentIndexEntries()) {
    let e = celiaEntryIfInstalled(c)
    if (e !== null) {
      entries.push(e)
      celiaMatched.add(c.bundle + '/' + c.intentName)
    }
  }
  for (let reg of registryEntries()) {
    if (!celiaMatched.has(reg.bundle + '/' + reg.intentName) && !unreachableTarget(reg.bundle) &&
        !ignoredIntent(reg.bundle, reg.intentName) && !catalogCovers(reg)) { entries.push(rawEntry(reg)) }
  }
  cachedEntries = entries
  return entries
}

/**
 * The targets a call on this phone can still reach, or null while the pool is not built: asking allEntries() for it before
 * the registry, the summaries and celia's index are read would build it without them, for good.
 *
 * Being in the pool is not itself evidence. The celia and raw tiers are built from the registry, so every target of theirs
 * is one the phone has; the catalogue's rows are hand-probed constants and stay in the pool whether this phone has the app
 * or not. One of those whose intent the registry does not name is left out here, so an edit elsewhere in a program cannot
 * keep a call to an app that has since been removed (Huawei Music's ViewSearchPageLocal). Only when the registry was read
 * at all: with none of it (a build that is not system-signed), nothing can be told and every target is kept, as before.
 * A `launch` row names no intent and so has nothing in the registry to find: it is kept too.
 */
export function poolTargetsIfBuilt(): Set<string> | null {
  if (cachedEntries === null) { return null }
  let call = new RegExp('sdk\\.call\\(\\s*"([^"]+)"')
  let targetOf = (hint: string): string => {
    let m = call.exec(hint)
    return m !== null ? m[1] : ''
  }
  let gone: Set<string> = new Set<string>()
  if (registryEntries().length > 0) {
    for (let spec of INTENT_CATALOG) {
      if (spec.via === 'launch' || registryIndex().has(spec.bundle + '/' + spec.intentName)) { continue }
      let target = targetOf(catalogEntry(spec).callHint)
      if (target.length > 0) { gone.add(target) }
    }
  }
  let out: Set<string> = new Set<string>()
  for (let e of cachedEntries!) {
    let target = targetOf(e.callHint)
    if (target.length > 0 && !gone.has(target)) { out.add(target) }
  }
  return out
}
