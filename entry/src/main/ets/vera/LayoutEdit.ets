/** Re-render only the composer's own fragments. Never infer ownership from saved Vera source. */
import { Composition, composeFrom, compositionFromJson, compositionToJson, EditResult, rebuilds } from './VeraComposition'
import { Composition as Resolved, compositionParts } from './VeraCompose'
import { loadLayoutRecipe, saveLayoutRecipe } from './LayoutRecipe'
import { layoutEditRequest, readLayoutChange } from './LayoutEditChoices'
import { migrateLayoutState } from './LayoutState'
import { compileVeraSource } from './VeraCompiler'
import { smokeRun } from './VeraSmoke'
import { Stage, WHO_PHONE } from './RunStages'
import { OperationCancellation, throwIfCancelled } from './OperationCancellation'

// The screen view combines all parts. Handlers may also construct the entire State. Regenerate
// these dependencies together, but retain custom code, filled sections and their original positions.
function renderParts(record: Composition, comp: Resolved): Composition | null {
  let next = record.copy()
  for (let spec of compositionParts(comp)) {
    let index = -1
    for (let i = 0; i < next.blocks.length; i++) {
      if (next.blocks[i].kind !== spec.kind) { continue }
      if (index >= 0) { return null }
      index = i
    }
    if (index < 0) { return null }
    let block = next.blocks[index]
    if (block.literal === null) { return null }
    spec.indexed = false
    spec.criteria = block.literal!.criteria
    block.literal = spec
  }
  return next
}

function matches(record: Composition, comp: Resolved): boolean {
  let generated = renderParts(record, comp)
  return generated !== null && compositionToJson(generated) === compositionToJson(record)
}

export type LayoutSelector = (body: string) => Promise<string>

/** No match or stale metadata goes to normal source editing. A failed data migration must not. */
export async function editLayout(ask: string, record: Composition, source: string, snapshot: string,
    select: LayoutSelector, cancellation?: OperationCancellation, stages?: Stage[]): Promise<EditResult> {
  let out = new EditResult()
  out.note = 'The saved layout no longer matches the program.'
  throwIfCancelled(cancellation)
  try {
    let before = loadLayoutRecipe(record.layoutRecipe)
    if (before === null || !rebuilds(record, source) || !matches(record, before)) { return out }
    out.note = 'No compatible layout changes were available.'
    let request = layoutEditRequest(ask, before)
    if (request.length === 0) { return out }
    out.note = 'The selector could not confirm one change for the entire request.'
    let reply = await select(request)
    throwIfCancelled(cancellation)
    let after = loadLayoutRecipe(record.layoutRecipe)
    if (after === null || !readLayoutChange(ask, after, reply)) { return out }
    out.note = 'The proposed layout could not be rebuilt safely.'
    let started = Date.now()
    let next = renderParts(record, after)
    if (next === null) { return out }
    next.layoutRecipe = saveLayoutRecipe(after)
    let saved = compositionFromJson(compositionToJson(next))
    let checked = loadLayoutRecipe(next.layoutRecipe)
    if (saved === null || checked === null || !matches(saved, checked)) { return out }
    let candidate = composeFrom(next)
    if (candidate === source || !rebuilds(saved, candidate)) { return out }
    stages?.push(new Stage('Rebuild layout', WHO_PHONE, Date.now() - started))
    started = Date.now()
    out.note = 'The proposed program did not pass validation.'
    let compiled = compileVeraSource(candidate)
    if (smokeRun(compiled).length > 0) { return out }
    stages?.push(new Stage('Compile and validate', WHO_PHONE, Date.now() - started))
    started = Date.now()
    out.unsafe = true
    out.note = 'Could not preserve your data for this change. The original app is unchanged.'
    let carried = migrateLayoutState(before, checked, compiled.vbc2, snapshot)
    stages?.push(new Stage('Check and migrate state', WHO_PHONE, Date.now() - started))
    throwIfCancelled(cancellation)
    if (carried === null || (snapshot.length > 0 && carried.length === 0)) { return out }
    out.migratedState = carried
    out.composition = saved
    out.source = candidate
    out.vbc2 = compiled.vbc2
    out.note = 'updated the record layout'
    out.unsafe = false
    out.applied = true
    return out
  } catch (e) {
    throwIfCancelled(cancellation)
    if ((e as Error).name === 'OperationCancelledError') { throw (e as Error) }
    return out
  }
}
