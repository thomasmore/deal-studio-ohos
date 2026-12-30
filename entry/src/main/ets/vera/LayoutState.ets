/** Lossless state transfer for structural edits of a composed screen. Never fall back to init on failure. */
import { Composition, ListField, SketchList } from './VeraCompose'
import { RecordLayout } from './RecordLayout'
import { SUMMARY_ROWS } from './RecordSummary'
import { STATE_MAX_BYTES } from './ProjectStore'
import { canonicalPayload, statePayloadBytes, validateEncodedState } from '../runtime/StateFileFormat'
import { carryState } from './VeraStateCarry'
import { decodeVeraUi, UiHostEnvironment } from './VeraUi'
import { RuntimeValue, VeraNumberValue, VirtualMachine, deserializeVbc2, decodeRuntimeValue, encodeRuntimeValue,
  NULL_VALUE } from './VeraInterpreter'

function requireValid(ok: boolean): void {
  if (!ok) { throw new Error('Incompatible layout state') }
}

// Only walk tagged JSON from validateEncodedState or the detached output of encodeRuntimeValue.
// Maps index plain JSON members, preserving their insertion order when written back.
function membersOf(record: Object[]): Map<string, Object> {
  let members = new Map<string, Object>()
  for (let entry of record[2] as Object[]) {
    let pair = entry as Object[]
    members.set(pair[0] as string, pair[1])
  }
  return members
}

function writeMembers(record: Object[], members: Map<string, Object>): void {
  let pairs: Object[] = []
  for (let pair of members) { pairs.push([pair[0], pair[1]] as Object) }
  record[2] = pairs
}

function taggedAt(members: Map<string, Object>, key: string, tag: string): Object[] {
  let value = members.get(key)
  if (!Array.isArray(value) || value[0] !== tag) { throw new Error('Missing or incompatible layout field: ' + key) }
  return value as Object[]
}

function numberAt(row: Map<string, Object>, key: string): number { return taggedAt(row, key, 'n')[1] as number }

function stringAt(row: Map<string, Object>, key: string): string { return taggedAt(row, key, 's')[1] as string }

function rowsAt(state: Map<string, Object>, key: string): Object[] { return taggedAt(state, key, 'a')[1] as Object[] }

function checkField(row: Map<string, Object>, f: ListField, prefix: string, editable: boolean = false): void {
  let key = prefix + f.id
  if (f.kind === 'text' || (f.kind === 'number' && prefix !== '')) { stringAt(row, key); return }
  if (f.kind === 'toggle') { taggedAt(row, key, 'b'); return }
  let n = numberAt(row, key)
  if (f.kind === 'time') { requireValid(Number.isInteger(n) && n >= 0 && n < 1440) }
  else if (f.kind === 'date') { requireValid(Number.isInteger(n) && Math.abs(n) <= 100000000) }
  else { requireValid(f.kind === 'number' && (!editable || Math.abs(n) <= Number.MAX_SAFE_INTEGER)) }
}

// std/strings.toNumber accepts plain decimal text only. Expand the small exponents
// produced by Number.toString rather than rounding them or making them uneditable.
function decimal(n: number): string {
  let parts = Math.abs(n).toString().split('e-')
  if (parts.length === 1) { return n.toString() }
  return (n < 0 ? '-' : '') + '0.' + '0'.repeat(Number(parts[1]) - 1) + parts[0].replace('.', '')
}

// Reuse the host's numeric grammar, including decimal commas and whitespace.
function checkNumericText(typed: Object[], n: number, host: UiHostEnvironment): void {
  let parsed = encodeRuntimeValue(host.invoke('std/strings', 'toNumber',
    [decodeRuntimeValue(typed), new VeraNumberValue(NaN)], false)) as Object[]
  requireValid(parsed[0] === 'n' && parsed[1] === n)
}

function upgradeRow(record: Object[], oldList: SketchList, list: SketchList, wasEditable: boolean,
    fresh: Map<string, Object>, shape: string[], host: UiHostEnvironment): Map<string, Object> {
  requireValid(record[0] === 'o' && record[1] === 'local:LogEntry')
  let row = membersOf(record)
  let minute = numberAt(row, 'minute')
  requireValid(Number.isInteger(minute) && minute >= 0 && minute < 1440)
  // Only an effect-generated status is necessarily a string. A user field named status has its declared kind.
  if (row.has('status') && !oldList.fields.some((f: ListField): boolean => f.id === 'status')) {
    stringAt(row, 'status')
  }
  const editable = fresh.has('editingRow')
  for (let f of list.fields) {
    let added = !oldList.fields.some((old: ListField): boolean => old.id === f.id)
    if (added) {
      requireValid(!row.has(f.id))
      row.set(f.id, f.kind === 'number' ? ['n', 0] as Object : fresh.get('draft_' + f.id)!)
    }
    checkField(row, f, '', editable)
    if (f.kind !== 'number' || !editable) { continue }
    let key = 'typed_' + f.id
    let n = numberAt(row, f.id)
    if (!wasEditable || added) {
      requireValid(!row.has(key))
      row.set(key, ['s', decimal(n)] as Object)
    }
    checkNumericText(taggedAt(row, key, 's'), n, host)
  }
  requireValid(shape.length === row.size && shape.every((name: string): boolean => row.has(name)))
  writeMembers(record, row)
  return row
}

// Match VeraCompose.recordConstraint and rowExpression even for rows outside the visible page and pending undo.
function orderKey(row: Map<string, Object>, list: SketchList, layout: RecordLayout): number {
  if (layout.group) { requireValid(stringAt(row, layout.group).trim().length > 0) }
  if (layout.settle) {
    let n = numberAt(row, layout.amount)
    requireValid(n >= 0 && n <= 100000000 && Math.round(n * 100) / 100 === n)
  }
  let result = layout.operation ? computed(row, list, layout) : 0
  if (layout.order === 'earliest' || layout.order === 'latest') {
    let times = list.fields.filter((f: ListField): boolean => f.kind === 'time' || f.kind === 'date')
    requireValid(times.length === 1)
    return numberAt(row, times[0].id)
  }
  requireValid(layout.order === '' || (layout.operation !== '' && (layout.order === 'high' || layout.order === 'low')))
  return result
}

function computed(row: Map<string, Object>, list: SketchList, layout: RecordLayout): number {
  let numbers = list.fields.filter((f: ListField): boolean => f.kind === 'number')
  requireValid(numbers.length === 2)
  let a = numberAt(row, numbers[layout.reverse ? 1 : 0].id)
  let b = numberAt(row, numbers[layout.reverse ? 0 : 1].id)
  if (layout.operation === 'multiply') { return a * b }
  if (layout.operation === 'add') { return a + b }
  if (layout.operation === 'subtract') { return a - b }
  requireValid(layout.operation === 'divide' && Math.abs(b) >= 1e-12)
  return a / b
}

function migrateRows(before: Composition, after: Composition, old: Map<string, Object>, fresh: Map<string, Object>,
    shapes: Map<string, string[]>, host: UiHostEnvironment): void {
  let previous = before.sketch.list
  let list = after.sketch.list
  if (previous === null) { return }
  let shape = shapes.get('local:LogEntry')
  if (list === null || shape === undefined) { throw new Error('Missing record schema') }
  let layout = after.recordLayout
  let editable = before.recordLayout !== null
  requireValid(old.has('editingRow') === editable && fresh.has('editingRow') === (layout !== null))
  requireValid(!editable || layout !== null)
  for (let f of previous.fields) {
    requireValid(list.fields.some((next: ListField): boolean => next.id === f.id && next.kind === f.kind))
    checkField(old, f, 'draft_')
    if (editable) { checkField(old, f, 'prior_') }
  }
  for (let f of list.fields) {
    checkField(fresh, f, 'draft_')
    if (layout !== null) { checkField(fresh, f, 'prior_') }
    requireValid(shape.indexOf(f.id) >= 0)
    if (layout !== null && f.kind === 'number') { requireValid(shape.indexOf('typed_' + f.id) >= 0) }
  }
  let entries = rowsAt(old, 'entries')
  let removed = rowsAt(old, 'removedEntries')
  let at = numberAt(old, 'removedAt')
  requireValid(removed.length <= 1 && Number.isInteger(at) && at >= (removed.length ? 0 : -1) && at <= entries.length)
  let editing = editable ? numberAt(old, 'editingRow') : -1
  requireValid(Number.isInteger(editing) && editing >= -1 && editing < entries.length)
  let selected = editing >= 0 ? entries[editing] : undefined
  if (editing >= 0) {
    // The edit form uses typed numbers, not the empty Add-form defaults. Keep Cancel's prior drafts untouched.
    for (let f of list.fields) {
      if (f.kind === 'number' && !previous.fields.some((prior: ListField): boolean => prior.id === f.id)) {
        requireValid(!old.has('draft_' + f.id))
        old.set('draft_' + f.id, ['s', '0'] as Object)
      }
    }
  }
  // Reconstruct the full sequence first, so undo restores the right place even within a tie.
  if (removed.length) { entries.splice(at, 0, removed[0]) }
  if (layout !== null && layout.group) { requireValid(entries.length <= SUMMARY_ROWS) }
  let keys = new Map<Object, number>()
  for (let record of entries) {
    if (!Array.isArray(record)) { throw new Error('Invalid record') }
    let row = upgradeRow(record as Object[], previous, list, editable, fresh, shape, host)
    if (layout !== null) { keys.set(record, orderKey(row, list, layout)) }
  }
  if (layout !== null && layout.order) {
    // The view walks backwards. Unordered arrays append; ordered arrays insert new ties BEFORE existing ones.
    if (!before.recordLayout?.order) { entries.reverse() }
    let direction = layout.order === 'earliest' || layout.order === 'low' ? -1 : 1
    entries.sort((a: Object, b: Object): number => direction * (keys.get(a)! - keys.get(b)!))
  }
  if (removed.length) {
    at = entries.indexOf(removed[0])
    entries.splice(at, 1)
    old.set('removedAt', ['n', at] as Object)
  }
  if (selected !== undefined) { old.set('editingRow', ['n', entries.indexOf(selected)] as Object) }
  let prior = before.recordLayout
  if (prior !== null && layout !== null) {
    let transient = ['recordOffset']
    if (prior.details) { transient.push('recOpen') }
    if (prior.group) { transient.push('recPage') }
    for (let key of transient) {
      requireValid(Number.isInteger(numberAt(old, key)))
      old.delete(key)
    }
    if (prior.search.length && !layout.search.length) {
      // Removing search discards only the UI filter, never the filtered-out records.
      stringAt(old, 'recQuery')
      old.delete('recQuery')
    }
    if (prior.adjust && prior.adjust !== layout.adjust) {
      let change = stringAt(old, 'recChange')
      requireValid(editing < 0 || change === '')
      old.delete('recChange')
    }
  }
}

// carryState intentionally tolerates schema loss on ordinary refinements. Structural edits may only add defaults.
// Match object members by name, but keep arrays and everything inside them unchanged.
function checkKept(old: Object[], next: Object[] | undefined): void {
  if (next !== undefined && old[0] === 'o' && next[0] === 'o' && old[1] === next[1]) {
    let members = membersOf(next)
    for (let entry of old[2] as Object[]) {
      let pair = entry as Object[]
      checkKept(pair[1] as Object[], members.get(pair[0] as string) as Object[] | undefined)
    }
    return
  }
  requireValid(next !== undefined && JSON.stringify(old) === JSON.stringify(next))
}

function pure(vm: VirtualMachine, entry: string, args: RuntimeValue[]): RuntimeValue {
  let turn = vm.beginTurn(new Object(), args.length ? args[0] : NULL_VALUE)
  try {
    let result = vm.executePure(entry, args)
    turn.accept()
    return result
  } catch (error) {
    turn.rollback()
    throw error as Error
  }
}

/** A layout with no saved state starts from init. Never use a later preview notification as the baseline. */
export function initialLayoutSnapshot(vbc2: string): string {
  try {
    let host = new UiHostEnvironment()
    let vm = new VirtualMachine(deserializeVbc2(vbc2), host, 5000000,
      { now: (): number => Date.now(), deadlineMs: 1000 }, { journalMode: 'JOURNAL' })
    let payload = canonicalPayload(encodeRuntimeValue(pure(vm, 'init', [])))
    if (statePayloadBytes(payload).byteLength > STATE_MAX_BYTES || host.pendingEffects.length > 0) { return '' }
    validateEncodedState(payload)
    return payload
  } catch (_error) { return '' }
}

export function migrateLayoutState(before: Composition, after: Composition, vbc2: string, snapshot: string): string | null {
  return validatedCarry(vbc2, snapshot, before, after)
}

/** A model-written fallback has no trusted layout recipe. Do not reshape, sort or clear any state. */
export function validateLayoutCarry(vbc2: string, snapshot: string): string | null {
  return validatedCarry(vbc2, snapshot, null, null)
}

function validatedCarry(vbc2: string, snapshot: string, before: Composition | null, after: Composition | null): string | null {
  if (snapshot === '') { return '' }
  try {
    if (statePayloadBytes(snapshot).byteLength > STATE_MAX_BYTES) { return null }
    let old = validateEncodedState(snapshot) as Object[]
    let host = new UiHostEnvironment()
    let vm = new VirtualMachine(deserializeVbc2(vbc2), host, 5000000,
      { now: (): number => Date.now(), deadlineMs: 1000 }, { journalMode: 'JOURNAL' })
    let fresh = pure(vm, 'init', [])
    let defaults = encodeRuntimeValue(fresh) as Object[]
    if (old[0] !== 'o' || defaults[0] !== 'o' || old[1] !== defaults[1]) { return null }
    let shapes = vm.classShapes()
    if (before !== null && after !== null) {
      let members = membersOf(old)
      for (let input of before.inputs) {
        let next = after.inputs.find(candidate => candidate.id === input.id)
        if (next === undefined || next.kind !== input.kind) { return null }
        if (input.kind === 'choice') {
          let index = numberAt(members, input.id + 'Index')
          if (!Number.isInteger(index) || index < 0 || index >= input.options.length || index >= next.options.length ||
              input.options[index].value !== next.options[index].value || input.options[index].label !== next.options[index].label) {
            return null
          }
        }
      }
      migrateRows(before, after, members, membersOf(defaults), shapes, host)
      writeMembers(old, members)
    }
    let candidate = encodeRuntimeValue(carryState(fresh, decodeRuntimeValue(old), shapes)) as Object[]
    checkKept(old, candidate)
    let payload = JSON.stringify(candidate)
    if (statePayloadBytes(payload).byteLength > STATE_MAX_BYTES) { return null }
    // Exercise the same decode and second carry as AppActor's seedState path, not just the in-memory object.
    let loaded = carryState(fresh, decodeRuntimeValue(validateEncodedState(payload)), shapes)
    if (JSON.stringify(encodeRuntimeValue(loaded)) !== payload || decodeVeraUi(pure(vm, 'view', [loaded])).length === 0) {
      return null
    }
    return host.pendingEffects.length === 0 ? payload : null
  } catch (_error) { return null }
}
