/** Verify which needs the assembled screen already serves; hand unverified claims back to the writer. */
import { OperationCancellation, throwIfCancelled } from '../OperationCancellation'
import { CustomRequest, DOES_ABOVE, verifyRequest } from './AgentCustom'
import { ScreenPlan } from '../ScreenPlan'
import { Composition } from '../VeraCompose'

/** Puts the needs back in the plan as slots to write; the section hole that follows writes them, or reports them. */
export function putBack(plan: ScreenPlan, needs: string[], comp: Composition): void {
  for (let i = 0; i < needs.length; i++) {
    const need = needs[i]
    const effect = comp.claimedPhoneEffects.get(need)
    if (effect !== undefined) {
      if (comp.phoneNeeds.indexOf(need) < 0) { comp.phoneNeeds.push(need) }
      if (effect.length > 0) { comp.customEffects.set(need, effect) }
    }
    plan.addToWrite('claimed.' + i.toString(), need, effect !== undefined)
  }
}

/**
 * Of the needs, those the program, as assembled, is read as doing; [] when Jev did not answer or did not answer for a need, so
 * nothing is taken for done that was not said to be. A need the sections chosen for the screen already do in their own way (how
 * entries are labelled, what a chart is drawn from) is then not written again.
 */
export async function claimsDone(needs: string[], prompt: string, source: string,
    askJev: (body: string) => Promise<string>, cancellation?: OperationCancellation): Promise<string[]> {
  throwIfCancelled(cancellation)
  if (needs.length === 0) { return [] }
  let request = new CustomRequest()
  request.needs = needs
  request.prompt = prompt
  let answers: Record<string, Object> = {}
  try {
    let reply = await askJev(verifyRequest(request, source))
    throwIfCancelled(cancellation)
    if (reply.length === 0) { return [] }
    answers = (JSON.parse(reply) as Record<string, Object>)['answers'] as Record<string, Object>
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) { return [] }
  } catch (_e) {
    throwIfCancelled(cancellation)
    if ((_e as Error).name === 'OperationCancelledError') { throw (_e as Error) }
    return []
  }
  let out: string[] = []
  for (let i = 0; i < needs.length; i++) {
    let a = answers['does.' + i.toString()] as Record<string, Object>
    let p = a !== undefined && a !== null ? (a['probabilities'] as Record<string, Object>) : null
    if (p !== null && p !== undefined && typeof p['yes'] === 'number' && (p['yes'] as number) >= DOES_ABOVE &&
      (p['yes'] as number) <= 1 && (a['choice'] === undefined || a['choice'] === 'yes')) { out.push(needs[i]) }
  }
  return out
}

/** Normalize button labels for duplicate matching. */
function wordsOf(text: string): string {
  return ' ' + text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' '
}

/** A label of two words or more: "Add" or "Save" is in too many needs, and too many forms, to mean one button. */
function isTwoWords(label: string): boolean {
  return label.trim().split(' ').length >= 2
}

/** The index just past the call that opens at `open` (the index of its "("), strings skipped; -1 when it does not close. */
function closeOf(text: string, open: number): number {
  let depth = 0
  let i = open
  while (i < text.length) {
    let ch = text.charAt(i)
    if (ch === '"') {
      i++
      while (i < text.length && text.charAt(i) !== '"') { if (text.charAt(i) === '\\') { i++ } i++ }
    } else if (ch === '(' || ch === '[') { depth++ }
    else if (ch === ')' || ch === ']') { depth--; if (depth === 0) { return i + 1 } }
    i++
  }
  return -1
}

/** The labels of the buttons a program draws, as wordsOf has them. */
function buttonLabels(source: string): string[] {
  let out: string[] = []
  let pattern = /ui\.Button\(\s*"[a-z]+"\s*,\s*"([^"]+)"/g
  let m = pattern.exec(source)
  while (m !== null) {
    let w = wordsOf(m[1])
    if (out.indexOf(w) < 0) { out.push(w) }
    m = pattern.exec(source)
  }
  return out
}

/**
 * Whether the section's handler `name` is its own action: it sets a field of the section's own (c_), as a game's "Start over" resets
 * its score. A second "Start over" that only clears the record log's entries is the log's button again, as is one whose handler is not
 * the section's (the log's own clearAll).
 */
function ownAction(functions: string, name: string): boolean {
  if (name.length === 0) { return false }
  let at = functions.search(new RegExp('function\\s+' + name + '\\s*\\('))
  if (at < 0) { return false }
  let open = functions.indexOf('{', at)
  if (open < 0) { return false }
  let depth = 0
  let i = open
  while (i < functions.length) {
    let ch = functions.charAt(i)
    if (ch === '{') { depth++ } else if (ch === '}') { depth--; if (depth === 0) { break } }
    i++
  }
  return /\bc_\w+\s*:/.test(functions.substring(open, i))
}

/**
 * A written section's view without the buttons the rest of the screen already draws under the same label: a second "Remove last" and
 * "Start over" under the record log's (Shared costs), which the writer put in whatever it was told. A button inside ui.When goes with
 * its When; the comma that separated it goes too. Labels of one word ("Add") are left: they belong to the section's own form. So is a
 * button whose handler sets the section's own state (ownAction): a quiz's "Start over" restarts the quiz, not the log.
 */
export function withoutRepeatedButtons(view: string, rest: string, functions: string = ''): string {
  let taken = buttonLabels(rest).filter(isTwoWords)
  if (taken.length === 0) { return view }
  let out = view
  let from = 0
  while (true) {
    let at = out.indexOf('ui.Button(', from)
    if (at < 0) { break }
    let end = closeOf(out, at + 'ui.Button'.length)
    if (end < 0) { break }
    let label = /^ui\.Button\(\s*"[a-z]+"\s*,\s*"([^"]+)"(?:\s*,\s*"(\w+)")?/.exec(out.substring(at, end))
    if (label === null || taken.indexOf(wordsOf(label[1])) < 0 || ownAction(functions, label[2] ?? '')) { from = end; continue }
    let start = at
    // ui.When(cond, ui.Button(...)): the When goes with it.
    let before = out.substring(0, at)
    let when = before.lastIndexOf('ui.When(')
    if (when >= 0) {
      let whenEnd = closeOf(out, when + 'ui.When'.length)
      if (whenEnd === end + 1 || (whenEnd > end && out.substring(end, whenEnd).trim() === ')')) { start = when; end = whenEnd }
    }
    let after = out.substring(end)
    let lead = out.substring(0, start)
    // Only an element of a list can go: anywhere else (an argument, a let) the code left would not compile.
    if (!/[\[,]\s*$/.test(lead) || !/^\s*[,\]]/.test(after)) { from = end; continue }
    if (/^\s*,/.test(after)) { after = after.replace(/^\s*,\s*/, '') }
    else if (/,\s*$/.test(lead)) { lead = lead.replace(/,\s*$/, '') }
    out = lead + after
    from = lead.length
  }
  return out
}
