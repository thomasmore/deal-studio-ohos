/**
 * composeFragments assembles the selected renderers and written sections into one Vera program.
 *
 * Why a composer instead of a plain substitute(): a fragment is not a whole program,
 * it is one piece (state fields, an init() contribution, handler function(s), one view() block)
 * that has to be merged with zero or more other fragments' pieces into a single AppState/init/
 * view. Two mechanics make that merge safe:
 *
 * - Every fragment's state field and function names contain the literal substring "IDX",
 *   replaced here with the fragment's 1-based slot number, so two instances of the same kind
 *   (e.g. two `note` sections) never collide.
 * - Vera has no object-spread, so every fragment's update function must return the *entire*
 *   AppState literally. A fragment's `functions` text therefore carries one `__PASSTHROUGH__`
 *   token, filled in here with `, otherField: state.otherField` for every *other* chosen
 *   fragment's state fields -- the only piece of this merge a fragment cannot write for itself,
 *   because only the composer knows the full set of fragments present in a given composition.
 *
 * Everything else a fragment's view() block computes (loop counters, row arrays, local flags)
 * needs no indexing or pass-through at all: each fragment's viewBlock is wrapped in its own bare
 * `{ ... }` statement, and VeraCompiler.ets's checkBlock gives every such block its own child
 * Scope, so sibling blocks' same-named locals never collide -- confirmed by the host compile
 * sweep (tools/..., see conversation history) before this file was written, not assumed.
 */

import { FragmentSpec, fragments, bannerSectionView } from './VeraTemplates'


function findFragment(specs: FragmentSpec[], kind: string): FragmentSpec | null {
  for (let spec of specs) { if (spec.kind === kind) { return spec } }
  return null
}


/**
 * Resolves "IDX" to a slot's instance number, then applies every one of that slot's own
 * slot/content token->value substitutions. Used by composeProgram for every per-instance text
 * piece (initStatements, functions, viewBlock alike) -- a content token like "__ITEM1_IDX__" can
 * live in any of them (checklist's item labels are built in init()'s initStatements, not view()),
 * so substitution cannot be limited to just the view block. Module-level, not nested inside
 * composeProgram -- ArkTS does not support nested functions (arkts-no-nested-funcs).
 */
function resolveInstanceText(text: string, idx: string, values: Map<string, string> | undefined, indexed: boolean = true): string {
  let resolved = indexed ? text.split('IDX').join(idx) : text
  if (values !== undefined) {
    values.forEach((value: string, token: string) => {
      let resolvedToken = indexed ? token.split('IDX').join(idx) : token
      resolved = resolved.split(resolvedToken).join(value)
    })
  }
  return resolved
}

export const PASSTHROUGH: string = '__PASSTHROUGH__'

function isIdentChar(c: string): boolean {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_'
}

/** The keys an object literal sets between its opening brace at `open` and `end`, at its own level only. */
function keysSet(text: string, open: number, end: number): string[] {
  let keys: string[] = []
  let depth = 0
  let expectKey = true
  let i = open + 1
  while (i < end) {
    let c = text.charAt(i)
    if (c === '"') {
      i++
      while (i < end && text.charAt(i) !== '"') { i += text.charAt(i) === '\\' ? 2 : 1 }
      expectKey = false
    } else if (c === '{' || c === '(' || c === '[') {
      depth++
      expectKey = false
    } else if (c === '}' || c === ')' || c === ']') {
      depth--
    } else if (c === ',' && depth === 0) {
      expectKey = true
    } else if (expectKey && depth === 0 && isIdentChar(c)) {
      let start = i
      while (i < end && isIdentChar(text.charAt(i))) { i++ }
      let name = text.substring(start, i)
      while (i < end && text.charAt(i) === ' ') { i++ }
      if (i < end && text.charAt(i) === ':') { keys.push(name) }
      expectKey = false
      continue
    }
    i++
  }
  return keys
}

/**
 * Every __PASSTHROUGH__ in `text` replaced by `, name: state.name` for each AppState field its object literal does not
 * already set. A block names its own fields and passes the rest through; a part that also sets another part's
 * field (an input that restarts the countdown) names that one too, and it is not passed through twice.
 */
export function fillPassthrough(text: string, fields: string[]): string {
  let out = ''
  let opens: number[] = []
  let i = 0
  let copied = 0
  while (i < text.length) {
    let c = text.charAt(i)
    if (c === '"') {
      i++
      while (i < text.length && text.charAt(i) !== '"') { i += text.charAt(i) === '\\' ? 2 : 1 }
    } else if (c === '/' && text.charAt(i + 1) === '/') {
      while (i < text.length && text.charAt(i) !== '\n') { i++ }
      continue
    } else if (c === '{') {
      opens.push(i)
    } else if (c === '}') {
      opens.pop()
    } else if (c === '_' && text.startsWith(PASSTHROUGH, i)) {
      let set = opens.length > 0 ? keysSet(text, opens[opens.length - 1], i) : []
      let rest = ''
      for (let name of fields) { if (set.indexOf(name) < 0) { rest = rest + ', ' + name + ': state.' + name } }
      // A comma already written before the token ({a: 1, __PASSTHROUGH__}) is the one the passthrough brings.
      let upTo = i
      while (upTo > copied && text.charAt(upTo - 1) === ' ') { upTo-- }
      if (upTo > copied && text.charAt(upTo - 1) === ',') { upTo-- } else { upTo = i }
      // A literal that sets nothing ({__PASSTHROUGH__}: the state as it is) takes the fields without a leading comma.
      let before = upTo
      while (before > 0 && text.charAt(before - 1) === ' ') { before-- }
      if (before > 0 && text.charAt(before - 1) === '{' && rest.length > 0) { rest = rest.substring(2) }
      out = out + text.substring(copied, upTo) + rest
      i += PASSTHROUGH.length
      copied = i
      continue
    }
    i++
  }
  return out + text.substring(copied)
}

/**
 * A hole's text as it goes into the program: the body between two //@hole marker lines, so a compile
 * error can be traced back to the hole (VeraHoles.ets reads the markers). `instance` is the slot's
 * 1-based number, the same one "IDX" resolves to.
 */
export function markedHole(key: string, instance: string, body: string): string {
  // A body may name a handler of its own block as "...IDX"; the number is settled here, so a stored body survives the block moving.
  return '//@hole ' + key + instance + ' begin\n' + body.split('IDX').join(instance) + '\n//@hole ' + key + instance + ' end'
}

/** instanceValues for one slot plus the default body of every hole the caller left unfilled. */
function withHoleDefaults(spec: FragmentSpec, idx: string, values: Map<string, string> | undefined): Map<string, string> {
  let merged: Map<string, string> = new Map<string, string>()
  if (values !== undefined) { values.forEach((v: string, k: string) => { merged.set(k, v) }) }
  for (let hole of spec.holes) {
    if (!merged.has(hole.token)) { merged.set(hole.token, markedHole(hole.key, idx, hole.defaultBody)) }
  }
  // What the host has not filled yet (a picture drawn before the live source is found) takes its fallback, which compiles.
  for (let field of spec.hostFields) {
    if (!merged.has(field.token)) { merged.set(field.token, field.fallback) }
  }
  return merged
}

/**
 * Port binding. For every reads port of the fragment in slot i, the publishers are the other chosen
 * slots with a writes port of the same name and type; the port is bound to the first of them (state
 * field of that slot's instance), or to the port's own fallback expression when there is none.
 * Returns, per slot, token -> Vera expression, to be applied to that slot's text. A slot with no
 * reads ports (or 'none') gets an empty map. Exported for the host checks.
 */
export function bindPorts(chosenKinds: string[]): Map<string, string>[] {
  return bindSpecPorts(specsOf(chosenKinds))
}

/** The block of each chosen kind, null for 'none' or a kind there is no block of. */
export function specsOf(chosenKinds: string[]): (FragmentSpec | null)[] {
  let allSpecs = fragments()
  let specAt: (FragmentSpec | null)[] = []
  for (let kind of chosenKinds) { specAt.push(findFragment(allSpecs, kind)) }
  return specAt
}

function bindSpecPorts(specAt: (FragmentSpec | null)[]): Map<string, string>[] {
  let out: Map<string, string>[] = []
  for (let i = 0; i < specAt.length; i++) {
    let bound: Map<string, string> = new Map<string, string>()
    let spec = specAt[i]
    if (spec !== null) {
      for (let port of spec.ports) {
        if (port.dir !== 'reads') { continue }
        let expr = port.fallback
        for (let j = 0; j < specAt.length; j++) {
          if (j === i) { continue }
          let other = specAt[j]
          if (other === null) { continue }
          let found = ''
          for (let candidate of other.ports) {
            if (candidate.dir === 'writes' && candidate.name === port.name && candidate.type === port.type) {
              let resolvedRef = candidate.ref.split('IDX').join((j + 1).toString())
              found = candidate.computed ? resolvedRef : 'state.' + resolvedRef
              break
            }
          }
          if (found.length > 0) { expr = found; break }
        }
        bound.set(port.ref, expr)
      }
    }
    out.push(bound)
  }
  return out
}

function applyPorts(text: string, bound: Map<string, string>): string {
  let resolved = text
  bound.forEach((expr: string, token: string) => { resolved = resolved.split(token).join(expr) })
  return resolved
}

export function composeProgram(chosenKinds: string[], globalValues: Map<string, string>, instanceValues: Map<string, string>[]): string {
  return composeFragments(specsOf(chosenKinds), globalValues, instanceValues)
}

/**
 * The program from the blocks given in screen order -- the catalogue's (fragments()) or ones made for one request
 * (VeraCompose.ets's parts). specAt[i] is null for an empty slot; every other array below is indexed the same way,
 * by original slot position. Globals: __THEME__, __TITLE__, __EYEBROW__, __SUPPORTING__ (text as it goes between
 * quotes), __HEADER_STYLE__ ('none' for no header), __HEADER_ICON__ ('check' when not given), __BANNER_SECTION__.
 */
/** The state field that holds which pane of a widget's tabs is open. */
const TAB_FIELD: string = 'paneTab'

/** The name of a block's tab: the block's own (`tab`), else its kind in words ("key_facts" is "Key facts"), made different from the tabs before it. */
function paneLabel(spec: FragmentSpec, taken: string[]): string {
  let words = spec.tab.length > 0 ? spec.tab : spec.kind.split('_').join(' ')
  let label = words.substring(0, 1).toUpperCase() + words.substring(1)
  if (label.length > 14) { label = label.substring(0, 14) }
  let out = label
  let n = 2
  while (taken.indexOf(out) >= 0) { out = label + ' ' + n.toString(); n++ }
  return out
}

/** Exclude comments and quoted examples. Keep only the styles and handler names used below. */
function controlSource(source: string): string {
  return source.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/g, (s: string): string => {
    if (s.startsWith('//')) { return '' }
    return /^"(primary|hero|c_\w+|onStart|onStop|onReset|onTick)"$/.test(s) ? s : '""'
  })
}

/** Prefer a directly operated view over setup. Leave record consumers and auxiliary actions in place. */
function directControls(spec: FragmentSpec, priority: string): boolean {
  if (spec.kind !== 'custom' || spec.stateFields.length === 0) { return false }
  let view = controlSource(spec.viewBlock)
  if (/\bstate\s*\.\s*entries\b/.test(view)) { return false }
  if (priority === 'duration') {
    // A surface can use the configured duration but drive itself through frame and pointer events.
    // If it uses the built-in clock's state or handlers, keep Start first. Inspect before passthrough.
    if (!/\bui\.Surface\s*\([^;()]*,\s*"c_\w+"\s*,\s*"c_\w+"\s*\)/.test(view)) { return false }
    let code = view + '\n' + controlSource(spec.functions)
    return /\bcountdownSeconds\s*\(/.test(code) && !/\b(onStart|onStop|onReset|onTick)\b/.test(code) &&
      !/\.\s*(running|elapsedMs|finished)\b|[{,]\s*(running|elapsedMs|finished)\s*:(?!\s*(number|boolean)\b)/.test(code)
  }
  if (/\bui\.Surface\s*\([^;()]*,\s*"c_\w+"\s*\)/.test(view)) { return true }
  if (/\bui\.Ticker\s*\(/.test(view) && /\bui\.(Button|IconButton|Cell|ListItem|NumberListItem)\s*\(/.test(view)) { return true }
  if (priority !== 'direct') { return false }
  if (/\bui\.Path\s*\([^;()]*,\s*"c_\w+"\s*,/.test(view)) { return true }
  if (/\bui\.(TextField|NumberField|DateField|TimeField)\s*\(/.test(view) && !/\bui\.Section\s*\(\s*"hero"/.test(view)) { return false }
  return /\bui\.Button\s*\(\s*"primary"/.test(view)
}

export function composeFragments(specAt: (FragmentSpec | null)[], globalValues: Map<string, string>,
    instanceValues: Map<string, string>[]): string {

  let supportClasses: string[] = []
  let extraImports: string[] = []
  for (let spec of specAt) {
    if (spec === null) { continue }
    if (spec.supportClass.length > 0 && supportClasses.indexOf(spec.supportClass) < 0) {
      supportClasses.push(spec.supportClass)
    }
    for (let imp of spec.imports) {
      if (extraImports.indexOf(imp) < 0) { extraImports.push(imp) }
    }
  }

  let allFieldNames: string[][] = []
  let classFieldLines: string[] = []
  for (let i = 0; i < specAt.length; i++) {
    let spec = specAt[i]
    let idx = (i + 1).toString()
    let names: string[] = []
    if (spec !== null) {
      for (let field of spec.stateFields) {
        let name = spec.indexed ? field.name.split('IDX').join(idx) : field.name
        names.push(name)
        classFieldLines.push('  ' + name + ': ' + field.type + ';')
      }
    }
    allFieldNames.push(names)
  }

  // A widget in a chat reply is one window: when more than one block has a view, each is a pane of ui.Tabs, and the screen
  // holds which one is open. Every handler passes that field through like any other.
  let widget = globalValues.get('__WIDGET__') === 'true'
  let paneOf: number[] = []
  if (widget) {
    for (let i = 0; i < specAt.length; i++) {
      let spec = specAt[i]
      if (spec !== null && spec.viewBlock.length > 0) { paneOf.push(i) }
    }
  }
  let tabbed = paneOf.length > 1
  if (tabbed) {
    classFieldLines.push('  ' + TAB_FIELD + ': number;')
    allFieldNames.push([TAB_FIELD])
  }

  let portBindings = bindSpecPorts(specAt)
  let slotValues: Map<string, string>[] = []
  for (let i = 0; i < specAt.length; i++) {
    let spec = specAt[i]
    slotValues.push(spec === null ? new Map<string, string>() : withHoleDefaults(spec, (i + 1).toString(), instanceValues[i]))
  }
  let initStatementLines: string[] = []
  let initEntryParts: string[] = []
  for (let i = 0; i < specAt.length; i++) {
    let spec = specAt[i]
    if (spec === null) { continue }
    let idx = (i + 1).toString()
    if (spec.initStatements.length > 0) { initStatementLines.push(applyPorts(resolveInstanceText(spec.initStatements, idx, slotValues[i], spec.indexed), portBindings[i])) }
    if (spec.initEntries.length > 0) { initEntryParts.push(spec.indexed ? spec.initEntries.split('IDX').join(idx) : spec.initEntries) }
  }

  let everyField: string[] = []
  for (let names of allFieldNames) { for (let name of names) { everyField.push(name) } }
  let functionBlocks: string[] = []
  for (let i = 0; i < specAt.length; i++) {
    let spec = specAt[i]
    if (spec === null) { continue }
    let idx = (i + 1).toString()
    let fn = applyPorts(resolveInstanceText(spec.functions, idx, slotValues[i], spec.indexed), portBindings[i])
    functionBlocks.push(fillPassthrough(fn, everyField))
  }

  if (tabbed) {
    functionBlocks.push(fillPassthrough('function setPaneTab(state: AppState, index: number): AppState {\n  return {' + TAB_FIELD +
      ': index' + PASSTHROUGH + '};\n}', everyField))
  }
  let viewBlocks: string[] = []
  let tabNames: string[] = []
  let tabPanes: string[] = []
  // Blocks drawn first (FragmentSpec.viewFirst) go before the rest, in their own order; their numbers stay those of their places.
  let firstBlocks: string[] = []
  let controls: string[] = []
  let priority = widget ? '' : (globalValues.get('__CONTROLS_FIRST__') ?? '')
  for (let i = 0; i < specAt.length; i++) {
    let spec = specAt[i]
    if (spec === null) { continue }
    let idx = (i + 1).toString()
    let block = applyPorts(resolveInstanceText(spec.viewBlock, idx, slotValues[i], spec.indexed), portBindings[i]).split('__WIDGET__').join(widget ? 'true' : 'false')
    let pane = paneOf.indexOf(i)
    if (tabbed && pane >= 0 && block.length > 0) {
      let name = 'pane' + pane.toString()
      let paneId = 'tabPane' + pane.toString()
      // Legacy fragments are view-local blocks, not planned screen functions. Keep their scope and all sections
      // operations intact; swapping the output array avoids text rewrites and the shared-app nonempty-screen gate.
      block = 'let ' + name + 'Parent: ui.View[] = sections;\nsections = [];\n' + block +
        '\nlet ' + name + ': ui.View = ui.Column("default", []);\nif (state.' + TAB_FIELD + ' === ' + pane.toString() +
        ') { ' + name + ' = ui.Screen("' + paneId + '", sections); }\nsections = ' + name + 'Parent;'
      tabNames.push(paneLabel(spec, tabNames))
      tabPanes.push(name)
    }
    if (spec.viewFirst && pane < 0) { firstBlocks.push(block) }
    else if (priority.length > 0 && directControls(spec, priority)) { controls.push(block) }
    else { viewBlocks.push(block) }
  }
  viewBlocks = firstBlocks.concat(controls).concat(viewBlocks)

  let bannerShow = globalValues.get('__BANNER_SECTION__') === 'show'
  let theme = globalValues.get('__THEME__')
  if (theme === undefined) { theme = 'clean' }
  let headerStyle = globalValues.get('__HEADER_STYLE__')
  if (headerStyle === undefined) { headerStyle = 'default' }
  let title = globalValues.get('__TITLE__')
  if (title === undefined) { title = '' }

  let lines: string[] = []
  lines.push('import * as ui from "std/ui"')
  for (let imp of extraImports) { lines.push(imp) }
  lines.push('')
  for (let sc of supportClasses) { lines.push(sc); lines.push('') }
  lines.push('@jsonable')
  lines.push('class AppState {')
  for (let l of classFieldLines) { lines.push(l) }
  lines.push('}')
  lines.push('')
  lines.push('function init(): AppState {')
  for (let l of initStatementLines) { lines.push(l) }
  if (tabbed) { initEntryParts.push(TAB_FIELD + ': 0') }
  lines.push('  return {' + initEntryParts.join(', ') + '};')
  lines.push('}')
  lines.push('')
  for (let fb of functionBlocks) { lines.push(fb); lines.push('') }
  lines.push('function view(state: AppState): ui.View {')
  lines.push('  let sections: ui.View[] = [];')
  let eyebrow = globalValues.get('__EYEBROW__')
  if (eyebrow === undefined) { eyebrow = '' }
  let supporting = globalValues.get('__SUPPORTING__')
  if (supporting === undefined) { supporting = '' }
  let icon = globalValues.get('__HEADER_ICON__')
  if (icon === undefined) { icon = 'check' }
  if (headerStyle !== 'none') {
    lines.push('  sections.push(ui.Header("' + headerStyle + '", "' + title + '", "' + eyebrow + '", "' + supporting + '", "' + icon + '"));')
  }
  for (let vb of viewBlocks) { if (vb.length > 0) { lines.push('  ' + vb.split('\n').join('\n  ')) } }
  if (tabbed) {
    lines.push('  sections.push(ui.Tabs("default", [' + tabNames.map((n: string): string => '"' + n + '"').join(', ') + '], state.' + TAB_FIELD +
      ', "setPaneTab", [' + tabPanes.join(', ') + ']));')
  }
  if (bannerShow) { lines.push('  sections.push(' + bannerSectionView() + ');') }
  lines.push('  return ui.AppTheme("' + theme + '", "", sections);')
  lines.push('}')
  return lines.join('\n')
}
