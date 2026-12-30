/**
 * The saved record of a composed screen. It stores the layout, shared choices, and each block's
 * kind, values and hole bodies beside the program's source (Version.composition).
 * Hole bodies omit their slot-specific //@hole markers; composeFrom puts them back when rebuilding.
 * Parts outside the catalogue, such as a custom section or a notice, are saved as literal fragments.
 * Callers only keep a record if it rebuilds exactly the program they served.
 */

import { fragments, FragmentSpec, StateFieldSpec } from './VeraTemplates'
import { markedHole } from './VeraSectionCompose'
import { ScreenPlan, PlanComponent, FILL_BLOCK, planFromBlocks, assemblePlan } from './ScreenPlan'
import { ModelInvocation } from './harness/model/Inference'

const LAYOUT_STACK: string = 'stack'

export class Block {
  kind: string
  /** Cosmetic and content tokens (containing "IDX") -> value. */
  values: Map<string, string>
  /** Hole key (no slot number) -> body, no markers. */
  holes: Map<string, string>
  /** A block that is not in the catalogue, recorded as it is: a part of the composer, a written section, a notice. */
  literal: FragmentSpec | null = null
  constructor(kind: string, values: Map<string, string>, holes: Map<string, string>) {
    this.kind = kind
    this.values = values
    this.holes = holes
  }
}

export class Composition {
  /** Optional, versioned resolved plan. Never needed to run the saved program. */
  layoutRecipe: string = ''
  layout: string = LAYOUT_STACK
  /** The request the screen was built from. */
  prompt: string = ''
  /** "__THEME__", "__HEADER_STYLE__", "__BANNER_SECTION__", "__TITLE__". */
  globals: Map<string, string> = new Map<string, string>()
  blocks: Block[] = []

  kinds(): string[] {
    let out: string[] = []
    for (let b of this.blocks) { out.push(b.kind) }
    return out
  }

  copy(): Composition {
    let c = new Composition()
    c.layoutRecipe = this.layoutRecipe
    c.layout = this.layout
    c.prompt = this.prompt
    this.globals.forEach((v: string, k: string) => { c.globals.set(k, v) })
    for (let b of this.blocks) {
      let values: Map<string, string> = new Map<string, string>()
      b.values.forEach((v: string, k: string) => { values.set(k, v) })
      let holes: Map<string, string> = new Map<string, string>()
      b.holes.forEach((v: string, k: string) => { holes.set(k, v) })
      let copy = new Block(b.kind, values, holes)
      copy.literal = b.literal
      c.blocks.push(copy)
    }
    return c
  }
}

function findSpec(kind: string): FragmentSpec | null {
  for (let spec of fragments()) { if (spec.kind === kind) { return spec } }
  return null
}

/** The program for a composition, through its plan (ScreenPlan.ets), as the Jev path assembles it. */
export function composeFrom(c: Composition): string {
  let specs: (FragmentSpec | null)[] = []
  let instanceValues: Map<string, string>[] = []
  for (let i = 0; i < c.blocks.length; i++) {
    let merged: Map<string, string> = new Map<string, string>()
    c.blocks[i].values.forEach((v: string, k: string) => { merged.set(k, v) })
    let literal = c.blocks[i].literal
    let spec = literal !== null ? literal : findSpec(c.blocks[i].kind)
    specs.push(spec)
    if (spec !== null) {
      for (let hole of spec.holes) {
        let body = c.blocks[i].holes.get(hole.key)
        if (body !== undefined) { merged.set(hole.token, markedHole(hole.key, (i + 1).toString(), body)) }
      }
    }
    instanceValues.push(merged)
  }
  return assemblePlan(planFromBlocks(c.prompt, c.layout, specs, c.globals, instanceValues))
}

/** A copy of a block's spec for the record, with `criteria` describing what it does. */
function literalOf(spec: FragmentSpec, criteria: string): FragmentSpec {
  let copy = new FragmentSpec(spec.kind, criteria, spec.supportClass, spec.stateFields, spec.initStatements, spec.initEntries,
    spec.functions, spec.viewBlock, [], [], spec.imports)
  copy.indexed = false
  // A widget names its tabs from these (paneLabel): without them a rebuilt widget's tabs rename themselves.
  copy.tab = spec.tab
  copy.owns = spec.owns
  copy.viewFirst = spec.viewFirst
  return copy
}

function criteriaOfLiteral(plan: ScreenPlan, at: number, spec: FragmentSpec): string {
  if (spec.kind === 'notice') { return 'a notice that part of the screen could not be built or is not available on this phone' }
  let needs: string[] = []
  for (let s of plan.slots) { if (s.by === at) { needs.push(s.need) } }
  return 'a part written for this request' + (needs.length > 0 ? ' that does: ' + needs.join('; ') : '')
}

/**
 * The record of a screen made from a plan (ScreenPlan.ets), in the plan's order: the catalogue's blocks with their values and
 * hole bodies (`baseValues` and `holes`, one for each, in order, as they were before the holes were written) and every
 * other component as it is. The caller checks that it rebuilds the served program (rebuilds).
 */
export function compositionFromPlan(plan: ScreenPlan, prompt: string, baseValues: Map<string, string>[],
    holes: Map<string, string>[]): Composition {
  let c = new Composition()
  c.layout = plan.layout.length > 0 ? plan.layout : LAYOUT_STACK
  c.prompt = prompt
  plan.globals.forEach((v: string, k: string) => { c.globals.set(k, v) })
  let at = 0
  for (let i = 0; i < plan.components.length; i++) {
    let component: PlanComponent = plan.components[i]
    let spec = component.spec
    if (spec === null) { continue }
    if (component.fill === FILL_BLOCK) {
      c.blocks.push(new Block(spec.kind, at < baseValues.length ? baseValues[at] : new Map<string, string>(),
        at < holes.length ? holes[at] : new Map<string, string>()))
      at++
    } else {
      let block = new Block(spec.kind, new Map<string, string>(), new Map<string, string>())
      block.literal = literalOf(spec, criteriaOfLiteral(plan, i, spec))
      c.blocks.push(block)
    }
  }
  return c
}

/** Whether the record rebuilds exactly this program: a record that does not is no record of it. */
export function rebuilds(c: Composition, source: string): boolean {
  try {
    return composeFrom(c) === source
  } catch (_e) {
    return false
  }
}

function mapToObject(m: Map<string, string>): Record<string, Object> {
  let o: Record<string, Object> = {}
  m.forEach((v: string, k: string) => { o[k] = v })
  return o
}

function objectToMap(o: Object | undefined): Map<string, string> {
  let m: Map<string, string> = new Map<string, string>()
  if (o === undefined || o === null || typeof o !== 'object') { return m }
  let rec = o as Record<string, Object>
  let keys = Object.keys(rec)
  for (let k of keys) { if (typeof rec[k] === 'string') { m.set(k, rec[k] as string) } }
  return m
}

function literalToObject(spec: FragmentSpec): Record<string, Object> {
  let fields: Object[] = []
  for (let f of spec.stateFields) {
    let o: Record<string, Object> = {}
    o['name'] = f.name
    o['type'] = f.type
    fields.push(o)
  }
  let out: Record<string, Object> = {}
  out['criteria'] = spec.criteria
  out['supportClass'] = spec.supportClass
  out['stateFields'] = fields
  out['initStatements'] = spec.initStatements
  out['initEntries'] = spec.initEntries
  out['functions'] = spec.functions
  out['viewBlock'] = spec.viewBlock
  out['imports'] = spec.imports
  // Only when set, so a record without them reads as it always did.
  if (spec.tab.length > 0) { out['tab'] = spec.tab }
  if (spec.owns.length > 0) { out['owns'] = spec.owns }
  if (spec.viewFirst) { out['viewFirst'] = true }
  return out
}

function stringOf(o: Record<string, Object>, key: string): string {
  let v = o[key]
  return typeof v === 'string' ? v as string : ''
}

function objectToLiteral(kind: string, o: Record<string, Object>): FragmentSpec {
  let fields: StateFieldSpec[] = []
  let rawFields = o['stateFields']
  if (rawFields !== undefined && rawFields !== null) {
    for (let item of rawFields as Object[]) {
      let f = item as Record<string, Object>
      fields.push(new StateFieldSpec(stringOf(f, 'name'), stringOf(f, 'type')))
    }
  }
  let imports: string[] = []
  let rawImports = o['imports']
  if (rawImports !== undefined && rawImports !== null) { for (let imp of rawImports as Object[]) { imports.push(imp as string) } }
  let spec = new FragmentSpec(kind, stringOf(o, 'criteria'), stringOf(o, 'supportClass'), fields, stringOf(o, 'initStatements'),
    stringOf(o, 'initEntries'), stringOf(o, 'functions'), stringOf(o, 'viewBlock'), [], [], imports)
  spec.indexed = false
  spec.tab = stringOf(o, 'tab')
  spec.owns = stringOf(o, 'owns')
  spec.viewFirst = o['viewFirst'] === true
  return spec
}

export function compositionToJson(c: Composition): string {
  let blocks: Object[] = []
  let literals = false
  for (let b of c.blocks) {
    let o: Record<string, Object> = {}
    o['kind'] = b.kind
    o['values'] = mapToObject(b.values)
    o['holes'] = mapToObject(b.holes)
    if (b.literal !== null) {
      o['literal'] = literalToObject(b.literal!)
      literals = true
    }
    blocks.push(o)
  }
  let root: Record<string, Object> = {}
  // Version 2 only when a block is recorded as it is: a record of the catalogue's blocks alone stays what it always was.
  root['v'] = c.layoutRecipe.length > 0 ? 3 : (literals ? 2 : 1)
  if (c.layoutRecipe.length > 0) { root['recipe'] = c.layoutRecipe }
  root['layout'] = c.layout
  root['prompt'] = c.prompt
  root['globals'] = mapToObject(c.globals)
  root['blocks'] = blocks
  return JSON.stringify(root)
}

/** null when the text is not a composition this version can rebuild (empty, damaged, an unknown kind). */
export function compositionFromJson(text: string): Composition | null {
  if (text.length === 0) { return null }
  try {
    let root = JSON.parse(text) as Record<string, Object>
    let version = root['v'] as number
    if (version !== 1 && version !== 2 && version !== 3) { return null }
    let c = new Composition()
    if (version === 3 && typeof root['recipe'] === 'string') { c.layoutRecipe = root['recipe'] as string }
    c.layout = (root['layout'] as string) || LAYOUT_STACK
    c.prompt = (root['prompt'] as string) || ''
    c.globals = objectToMap(root['globals'])
    let raw = root['blocks'] as Object[]
    for (let item of raw) {
      let o = item as Record<string, Object>
      let kind = o['kind'] as string
      let block = new Block(kind, objectToMap(o['values']), objectToMap(o['holes']))
      let literal = o['literal']
      if (literal !== undefined && literal !== null) {
        if (version === 1) { return null }
        block.literal = objectToLiteral(kind, literal as Record<string, Object>)
      } else if (findSpec(kind) === null) {
        return null
      }
      c.blocks.push(block)
    }
    return c.blocks.length > 0 ? c : null
  } catch (_e) {
    return null
  }
}

export class EditResult {
  migratedState: string = ''
  unsafe: boolean = false
  /** True when the screen was rebuilt; false sends the request to the model's refine path. */
  applied: boolean = false
  note: string = ''
  composition: Composition | null = null
  source: string = ''
  vbc2: string = ''
  invocations: ModelInvocation[] = []
}
