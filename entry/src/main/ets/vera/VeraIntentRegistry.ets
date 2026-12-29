/**
 * Every intent installed on this phone, as the system itself records them.
 *
 * The catalogue in VeraIntentCatalog is what has been checked: contracts read,
 * calls watched working, values translated. This is the other thing -- the
 * phone's own list, all of it, checked by nobody. It exists so a generated
 * program can reach something the catalogue never described, through
 * sdk.call, and the two are kept apart on purpose:
 *
 *   the catalogue says "this works, and here is what to write"
 *   the registry says "this exists here, at this address"
 *
 * Neither the model nor the program can turn the second into the first. What
 * the registry gives a model is an address it would otherwise have to invent,
 * and inventing addresses is how a generated program ends up calling nothing at
 * all: the platform accepts a wrong bundle name with the same silence it gives
 * a right one.
 *
 * Reading it needs ohos.permission.GET_BUNDLE_INFO_PRIVILEGED and a system
 * signature, the same pair execute() needs (see module.json5). Without them the
 * system refuses the read: the list is empty, registryFailure() says why, and
 * find_intent_function reports it instead of searching (an intent could not be
 * called there either); find_sdk_function does not need this list.
 */

import { insightIntentDriver } from '@kit.AbilityKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { trace } from './VeraTiming'

const DOMAIN = 0x0000

/** One installed intent, flattened to what a prompt can use. */
export class RegistryEntry {
  /** bundle/module/ability/IntentName -- exactly what intent.call takes. */
  target: string = ''
  intentName: string = ''
  bundle: string = ''
  /** 'background', 'foreground', or both separated by a space. */
  modes: string = ''
  /** Parameter names the app declares, if it declares any. Most declare none. */
  params: string[] = []
  /**
   * One line per declared parameter -- name, type, allowed values if the
   * schema gives an enum, a short description if it gives one, and whether
   * it is required -- the same quality of hint a catalogue row's own
   * IntentParam carries, built from real platform data instead of a guess.
   * Empty exactly when params is.
   */
  paramHints: string[] = []
  /** The parameters the schema marks required, in `params` order: what the call hint writes in (VeraIntentIndex.ets). */
  required: CallParam[] = []
  /** displayName or keywords, when the app bothered to write them. */
  words: string = ''
}

/** A required parameter as a call hint writes it: `"name", "<kind>"`. */
export class CallParam {
  name: string = ''
  /** The declared type; 'any' when the schema gives none. */
  kind: string = ''
}

/**
 * One declared parameter, rendered the same way regardless of where it was
 * declared -- a live device schema (this file's own flatten(), below) or
 * celia's static tool catalogue (VeraCeliaIntentIndex.ets). Provenance-
 * agnostic on purpose: the model should not be able to tell the two apart
 * from the text alone, and a reader comparing the two tiers' hints
 * shouldn't either.
 */
export function describeParamHint(name: string, kind: string, values: string[],
    description: string, required: boolean): string {
  let desc = kind.length > 0 ? kind : 'any'
  if (values.length > 0) { desc = desc + ', one of: ' + values.join(' ') }
  if (description.length > 0) { desc = desc + ' -- ' + description }
  if (required) { desc = desc + ' (required)' }
  return name + ': ' + desc
}

/**
 * One property of a *live device's own* declared parameter schema, read the
 * same defensive way flatten() reads subIntentInfo: index into the untyped
 * record, narrow with typeof, accept absence silently -- a declared schema
 * is still just app data, not something this file can require a shape from.
 * Pulls out the primitives describeParamHint actually needs and defers to it,
 * so this device-specific parsing is the only thing that isn't shared.
 */
function describeSchemaProperty(name: string, required: boolean, schema: Record<string, Object>): string {
  let typeVal = schema['type']
  let kind = typeof typeVal === 'string' ? typeVal : 'any'
  let values: string[] = []
  let enumVal = schema['enum']
  if (Array.isArray(enumVal) && (enumVal as Object[]).length > 0) {
    for (let v of enumVal as Object[]) { values.push((v as Object).toString()) }
  }
  let descVal = schema['description']
  let description = typeof descVal === 'string' ? descVal : ''
  return describeParamHint(name, kind, values, description, required)
}

let cache: RegistryEntry[] = []
let loading: Promise<number> | null = null
let failure: string = ''

/**
 * Why the registry could not be read, '' when it was. insightIntentDriver is a system API: a build that is not
 * system-signed (build-hap.sh's debug signing) is refused. find_intent_function then says why instead of searching, and
 * find_sdk_function, which needs no registry, is not affected (harness/Discovery.discoveryToolResult).
 */
export function registryFailure(): string { return failure }

/**
 * Reads the registry once and remembers it.
 *
 * Once, because it changes only when apps are installed, and the read is worth
 * hundreds of milliseconds that would otherwise sit in front of every
 * generation. A refused read is kept too (registryFailure), not read as a phone
 * without intents: the intent pool and its vectors are built once, after it,
 * and a build that is refused once is refused every time.
 */
export function loadRegistry(): Promise<number> {
  if (loading === null) { loading = loadRegistryRead() }
  return loading!
}

async function loadRegistryRead(): Promise<number> {
  let infos: insightIntentDriver.InsightIntentInfo[] = []
  try {
    infos = await insightIntentDriver.getAllInsightIntentInfo(
      insightIntentDriver.GetInsightIntentFlag.GET_FULL_INSIGHT_INTENT)
  } catch (e) {
    let code = (e as BusinessError).code
    failure = (code !== undefined ? 'error ' + code.toString() + ': ' : '') + (e as Error).message
    cache = []
    hilog.warn(DOMAIN, 'VERA', 'VERA-REGISTRY the phone\'s intents could not be read: ' + failure)
    return 0
  }
  let entries: RegistryEntry[] = []
  for (let info of infos) {
    let entry = flatten(info)
    if (entry !== null) { entries.push(entry!) }
  }
  cache = entries
  // What the system answered, whole, once a process: the host's lookups (tools/vera-harness/host-lookup.js) read it
  // instead of insightIntentDriver, which only a phone has.
  let dump: Record<string, Object> = {}
  dump['infos'] = infos as Object
  trace('registry', dump)
  hilog.info(DOMAIN, 'VERA', 'VERA-REGISTRY loaded ' + cache.length.toString() +
    ' of ' + infos.length.toString() + ' installed intents')
  return cache.length
}

/**
 * One record, or null when we could not call it anyway.
 *
 * Dropped here rather than filtered later: an intent that runs in a service or
 * UI extension cannot be reached by insightIntentDriver.execute as this app
 * calls it, and an address a program cannot use has no business in a prompt.
 */
function flatten(info: insightIntentDriver.InsightIntentInfo): RegistryEntry | null {
  let entry = new RegistryEntry()
  entry.bundle = info.bundleName
  entry.intentName = info.intentName
  let ability = ''
  let modes: string[] = []
  let configured = info.subIntentInfoForConfiguration
  if (configured !== undefined && configured !== null && configured!.uiAbility !== undefined) {
    let ui = configured!.uiAbility!
    ability = ui.abilityName
    for (let mode of ui.executeMode) { modes.push(modeName(mode as number)) }
  } else {
    // An intent declared with a decorator has no configuration block; its
    // target is in subIntentInfo instead. Only the @InsightIntentEntry kind
    // names an ability and execute modes, which is what execute() needs here;
    // link, page, form and function intents are reached some other way.
    let sub = info.subIntentInfo as Object as Record<string, Object>
    if (sub !== undefined && sub !== null) {
      let name = sub['abilityName']
      let declaredModes = sub['executeMode']
      if (typeof name === 'string' && Array.isArray(declaredModes)) {
        for (let mode of declaredModes as Object[]) {
          let m = mode as number
          // Foreground and background UIAbility only: an extension ability is not reachable this way.
          if (m === 0 || m === 1) { modes.push(modeName(m)) }
        }
        if (modes.length > 0) { ability = name as string }
      }
    }
  }
  if (ability.length === 0) { return null }
  entry.target = info.bundleName + '/' + info.moduleName + '/' + ability + '/' + info.intentName
  entry.modes = modes.join(' ')
  let names: string[] = []
  let hints: string[] = []
  let needed: CallParam[] = []
  let declared = info.parameters
  // Confirmed on device (VERA-PARAM-SHAPE, since removed): parameters is a
  // JSON Schema object -- {type, properties, required, ...} -- not a flat
  // name/value map. Object.keys(declared) used to read the schema's OWN
  // top-level keys ("properties", "required", "type") as if they were
  // parameter names; every intent with a real schema handed the model three
  // words that are not a parameter on any intent. The names, and the typed
  // hint each one deserves, live one level down, in declared.properties.
  if (declared !== undefined && declared !== null) {
    let schema = declared as Object as Record<string, Object>
    let props = schema['properties']
    if (props !== undefined && props !== null && typeof props === 'object' && !Array.isArray(props)) {
      let required: string[] = []
      let req = schema['required']
      if (Array.isArray(req)) {
        for (let r of req as Object[]) { if (typeof r === 'string') { required.push(r as string) } }
      }
      let propsRecord = props as Record<string, Object>
      for (let key of Object.keys(propsRecord)) {
        names.push(key)
        let propSchema = propsRecord[key]
        let kind = 'any'
        if (propSchema !== undefined && propSchema !== null && typeof propSchema === 'object') {
          hints.push(describeSchemaProperty(key, required.indexOf(key) >= 0,
            propSchema as Record<string, Object>))
          let typeVal = (propSchema as Record<string, Object>)['type']
          if (typeof typeVal === 'string') { kind = typeVal as string }
        } else {
          hints.push(key)
        }
        if (required.indexOf(key) >= 0) {
          let param = new CallParam()
          param.name = key
          param.kind = kind
          needed.push(param)
        }
      }
    }
  }
  entry.params = names
  entry.paramHints = hints
  entry.required = needed
  let words: string[] = []
  if (info.displayName.length > 0) { words.push(info.displayName) }
  for (let keyword of info.keywords) { words.push(keyword) }
  entry.words = words.join(' ')
  return entry
}

function modeName(mode: number): string {
  // 0 foreground, 1 background, in the order the platform declares them.
  return mode === 0 ? 'foreground' : mode === 1 ? 'background' : 'other'
}

/** How many intents were found, for the log and the status line. */
export function registrySize(): number { return cache.length }

/** Everything the phone has and we can call: the pool VeraIntentIndex builds. */
export function registryEntries(): RegistryEntry[] { return cache }
