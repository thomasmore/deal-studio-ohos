/**
 * The system prompt the on-device model is trained with and sent, from the one the app sends the cloud. The cloud's
 * writers are told the language (the skill with the UI catalogue, what the agent host is given as `language`) and every
 * rule; the on-device model is told only the form of its answer, and learns the rules from the cloud's answers it is
 * trained on (vera-tuning's tools/render-local.js renders the training data through this same code). Only a release
 * trained so is sent it (LocalModelRelease.formOnly); an earlier one gets cutLanguage's, the rules kept:
 *   - a section, a section's edits and repairs, the whole screen: LOCAL_SECTION_SYSTEM, the section's form;
 *   - the whole app in one contribution: LOCAL_APP_SYSTEM, its form, and the presentation the plan chose;
 *   - a program edit or repair asked with the language alone: EDIT_SYSTEM; the whole program written again: REWRITE_SYSTEM;
 *   - Make widget: LOCAL_WIDGET_SYSTEM, the widget answer's form; the card's constructors go in the request
 *     (LocalSignatures.ets).
 * Another writer that carries the language (a game on a surface, a 3D world) gets what follows the language, as before.
 * Every other request (catalogue holes, chat, Vera.Ask, Vera.Live, the plan) never carried the language and is sent as it
 * is. tools/vera-harness/local-model-check.js holds it to the rules above.
 */

import { SECTION_FORMAT, SECTION_NAMES_RULE, PASSTHROUGH_RULE } from '../../agent/SectionFormat'
import { APP_FORMAT, APP_COMPONENTS, APP_COMPACT, APP_PAGES, APP_TABS, APP_NAMES_RULE, APP_PASSTHROUGH_RULE } from '../../agent/AppFormat'
import { WIDGET_ONLY } from '../../VeraWidgetRefine'

export const EDIT_SYSTEM: string = 'You change a VERA-L program as the person asks.'
export const REWRITE_SYSTEM: string = 'You write a VERA-L program again, changed as the person asks.'

/** VeraAsk.ets's ASK_TARGET, written out here to keep this prompt module self-contained. */
const ASK_TARGET: string = 'Vera.Ask.text'

/** A section: its form, its names, how a handler keeps the rest, how a need is declined, and the one function no lookup shows. */
export const LOCAL_SECTION_SYSTEM: string = SECTION_FORMAT + SECTION_NAMES_RULE + PASSTHROUGH_RULE +
  '- A need that cannot be done is answered, beside the rest, with <cannot need="the need, copied exactly">one short sentence for ' +
  'the person</cannot>.\n' +
  '- sdk.call("' + ASK_TARGET + '", ["prompt", text, "maxWords", "60"], "handlerName") from a button\'s handler has words written ' +
  'while the app runs; the handler is told the answer as a string.\n'

/** The whole app in one contribution: its names and views, how a handler keeps the rest, as the cloud is told them. */
const LOCAL_APP_RULES: string = APP_NAMES_RULE + APP_PASSTHROUGH_RULE

/** Make widget: the form of its answer; which constructors a card may use is in the request. */
export const LOCAL_WIDGET_SYSTEM: string = 'Write a home-screen widget for this existing program.\n' + WIDGET_ONLY.trim()

const WIDGET_START: string = 'UI constructors (all return ui.View):'
const WIDGET_END: string = 'Clock -- time.'
// A rewrite's request says so; its repair reads like any program repair, and was trained as one 170 times to 9 (data v1).
const REWRITE_MARKS: string[] = ['Write the whole program again']

function contentOf(m: Record<string, Object>): string {
  let c = m['content']
  return typeof c === 'string' ? c as string : ''
}

function lastContent(messages: Record<string, Object>[], role: string): string {
  let found = ''
  for (let m of messages) {
    if (m['role'] === role) { found = contentOf(m) }
  }
  return found
}

/** What languageWith (AgentSurface.ets) put where the language's catalogue was, or null when `system` is not built so. */
function catalogueSwap(system: string, language: string): string | null {
  let start = language.indexOf(WIDGET_START)
  let end = language.indexOf(WIDGET_END)
  if (start < 0 || end <= start) { return null }
  let head = language.substring(0, start)
  let tail = language.substring(end)
  if (!system.startsWith(head) || !system.endsWith(tail) || system.length <= head.length + tail.length) { return null }
  return system.substring(head.length, system.length - tail.length).trim()
}

/** The whole app's system prompt for the on-device model: its form, the presentation the plan chose, its components. */
function localAppSystem(rest: string): string {
  let shown = (rest.indexOf(APP_COMPACT) >= 0 ? APP_COMPACT : '') +
    (rest.indexOf(APP_TABS) >= 0 ? APP_TABS : (rest.indexOf(APP_PAGES) >= 0 ? APP_PAGES : ''))
  return APP_FORMAT + LOCAL_APP_RULES + shown + APP_COMPONENTS
}

/**
 * The language cut out of `system`, as vera-tuning's tools/export.js cuts it: what follows the language, the one line of a
 * program edit or rewrite, or what replaced the language's catalogue; `system` itself when it carries no language.
 */
export function cutLanguage(system: string, user: string, known: string[] = []): string {
  for (let language of known) {
    if (system.startsWith(language)) {
      let rest = system.substring(language.length).trimStart()
      if (rest.length > 0) { return rest }
      for (let mark of REWRITE_MARKS) {
        if (user.indexOf(mark) >= 0) { return REWRITE_SYSTEM }
      }
      return EDIT_SYSTEM
    }
    let swapped = catalogueSwap(system, language)
    if (swapped !== null) { return swapped }
  }
  return system
}

/**
 * What the on-device model is told for a system prompt with the language cut out (cutLanguage): the form of its answer
 * for a section, the whole app or Make widget; anything else as it is. vera-tuning's tools/render-local.js gives the
 * training data, cut already, through this.
 */
export function localForm(cut: string): string {
  if (cut.startsWith(SECTION_FORMAT)) { return LOCAL_SECTION_SYSTEM }
  if (cut.startsWith(APP_FORMAT)) { return localAppSystem(cut) }
  if (cut.startsWith(WIDGET_START) && cut.indexOf(WIDGET_ONLY) >= 0) { return LOCAL_WIDGET_SYSTEM }
  return cut
}

/** The system prompt for `system` and the request `user`, as the on-device model is sent it; `system` itself when it carries no language. */
export function localSystem(system: string, user: string, known: string[] = []): string {
  return localForm(cutLanguage(system, user, known))
}

/**
 * `messages` with the system message cut: by localSystem for a release trained on the answer's form alone (formOnly), else by
 * cutLanguage, as data/v2 had it; the same array when nothing changes.
 */
export function localMessages(messages: Record<string, Object>[], known: string[] = [], formOnly: boolean = false): Record<string, Object>[] {
  if (messages.length === 0 || contentOf(messages[0]) === '' || messages[0]['role'] !== 'system') { return messages }
  let user = lastContent(messages, 'user')
  let system = contentOf(messages[0])
  let cut = formOnly ? localSystem(system, user, known) : cutLanguage(system, user, known)
  if (cut === system) { return messages }
  let first: Record<string, Object> = {}
  for (let key of Object.keys(messages[0])) { first[key] = messages[0][key] }
  first['content'] = cut
  let out: Record<string, Object>[] = [first]
  for (let i = 1; i < messages.length; i++) { out.push(messages[i]) }
  return out
}

/** Whether a request starts something, changes it or mends it, and what it quotes as having gone wrong (localAdapterFor). */
export class RequestKind {
  /** 'first', 'refine' (a change asked of what exists) or 'repair' (a failure quoted back) */
  turn: string = 'first'
  /** The failure the request quotes: compiler diagnostics, a check that did not pass; '' when none. */
  problem: string = ''
}

/** [opening, closing] of the failure each writer's repair request quotes; '' closes at the end of the request. */
const PROBLEMS: string[][] = [
  ['\nIt failed:\n', '\n\nMend your section'],
  ['failed validation:\n', '\n\nRepair the failed source'],
  ['\nCompiler errors: ', '\n'],
  ['\nIt does not work: ', '\nWrite the widget again'],
  ['The last answer could not be used: ', ' Answer with the JSON object only'],
]

export function between(text: string, open: string, close: string): string {
  let at = text.indexOf(open)
  if (at < 0) { return '' }
  let start = at + open.length
  let end = close.length > 0 ? text.indexOf(close, start) : -1
  return (end < 0 ? text.substring(start) : text.substring(start, end)).trim()
}

/** What `system` (as cut for the model) and the last user message say the request is. */
export function describeRequest(system: string, user: string): RequestKind {
  let out = new RequestKind()
  for (let p of PROBLEMS) {
    let found = between(user, p[0], p[1])
    if (found.length > 0) { out.problem = found; break }
  }
  if (out.problem.length > 0) {
    out.turn = 'repair'
  } else if (user.indexOf('The change asked for now') >= 0 || user.indexOf('\nThe change: ') >= 0 ||
      user.indexOf('Write the whole program again') >= 0 || user.indexOf('The section as it is now.') >= 0) {
    out.turn = 'refine'
  }
  return out
}

/** The trained adapter a request is answered with, '' when none of the installed names fits. */
export function localAdapterFor(messages: Record<string, Object>[], adapters: string[]): string {
  let system = messages.length > 0 && messages[0]['role'] === 'system' ? contentOf(messages[0]) : ''
  let turn = describeRequest(system, lastContent(messages, 'user')).turn
  for (let name of adapters) {
    if (name === turn) { return name }
  }
  return ''
}
