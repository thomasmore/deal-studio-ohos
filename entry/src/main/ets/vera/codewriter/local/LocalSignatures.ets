/**
 * The signatures the on-device model is shown, picked for each request (RAG): the language and the catalogue are cut out of
 * its system prompt (LocalPrompt.ets), so without them it has to know every constructor's arguments by heart.
 *
 * Picked by what was asked: the requests most like this one among those vera-tuning's data was trained on
 * (rawfile/local-requests.json: a request and the names its accepted answer called, never its code) vote for the names they
 * called, BM25 over the words, the nearest NEIGHBOURS of them. Names the prompt already shows a call of are left out, and the
 * first SHOWN of the rest are described from the catalogue and the compiler's own tables, so a signature cannot be stale.
 * A failure quoted back names calls itself: those come first, the ones in the prompt too.
 *
 * Measured on data v2's held-out requests: 88% of the calls an answer makes and the prompt does not show (K = 20); the
 * embedding index over component descriptions (VeraUiIndex.ets) gives 44% of them, and adding embeddings of the requests 1%.
 * So it needs no embedding model, and the phone and the host pick the same names. Only requests answered on the phone carry
 * a block: the cloud's are never touched. Pure, held to the export's own copy by tools/vera-harness/local-signatures-check.js.
 */

import { CATALOG, ComponentSpec, PropSpec, stylesFor } from '../../VeraUiCatalog'
import { stdFunctionLines } from '../../VeraCompiler'
import { EDIT_SYSTEM, REWRITE_SYSTEM, LOCAL_WIDGET_SYSTEM, localMessages, between } from './LocalPrompt'
import { CARD_KINDS } from '../../VeraWidgetRefine'
import type { InferenceOptions, InferencePrompt } from '../../harness/model/Inference'

const SHOWN: number = 20
const NEIGHBOURS: number = 50
const SECTION_SYSTEM: string = 'Now you do not write a whole program. You add ONE section'
const BLOCK_HEAD: string = 'Constructors and functions for this (arguments in order; those in [] may be left off at the end):'
const REPAIR_HEAD: string = 'Signatures of what the failure names:'
const K1: number = 1.2
const B: number = 0.75

/** One past request: how often each of its words occurs, and the names (indexes into `names`) its answer called. */
class PastRequest {
  words: Map<string, number> = new Map<string, number>()
  length: number = 0
  calls: number[] = []
  /** The request's family in the data, '' in the copy the phone carries: what the export leaves out of a family's own examples. */
  family: string = ''
}

class Posting {
  doc: number
  count: number
  constructor(doc: number, count: number) { this.doc = doc; this.count = count }
}

class RequestIndex {
  version: string = ''
  names: string[] = []
  past: PastRequest[] = []
  postings: Map<string, Posting[]> = new Map<string, Posting[]>()
  meanLength: number = 1
}

/** The words a request is matched by. */
function requestWords(text: string): string[] {
  let found = text.toLowerCase().match(new RegExp('[a-z]+', 'g'))
  return found === null ? [] : found.filter((w: string): boolean => w.length > 2)
}

/** The index from its JSON: {version, names: [...], requests: [[text, [name index, ...], family?], ...]}. */
function readRequestIndex(json: string): RequestIndex {
  let obj = JSON.parse(json) as Record<string, Object>
  let out = new RequestIndex()
  out.version = String(obj['version'])
  out.names = obj['names'] as string[]
  let total = 0
  for (let row of obj['requests'] as Object[][]) {
    let p = new PastRequest()
    for (let w of requestWords(String(row[0]))) {
      p.words.set(w, (p.words.get(w) ?? 0) + 1)
      p.length++
    }
    p.calls = row[1] as number[]
    p.family = row.length > 2 ? String(row[2]) : ''
    let doc = out.past.length
    out.past.push(p)
    total += p.length
    p.words.forEach((count: number, w: string) => {
      let list = out.postings.get(w)
      if (list === undefined) { list = []; out.postings.set(w, list) }
      list.push(new Posting(doc, count))
    })
  }
  out.meanLength = out.past.length > 0 && total > 0 ? total / out.past.length : 1
  return out
}

/** The names the past requests most like `query` called, best first; those in `known` and of requests of `notFamily` left out. */
function namesFor(index: RequestIndex, query: string, known: Set<string>, notFamily: string = ''): string[] {
  let scores: number[] = new Array<number>(index.past.length).fill(0)
  let touched: Set<number> = new Set<number>()
  let words: Set<string> = new Set<string>(requestWords(query))
  words.forEach((w: string) => {
    let list = index.postings.get(w)
    if (list === undefined) { return }
    let idf = Math.log(1 + (index.past.length - list.length + 0.5) / (list.length + 0.5))
    for (let p of list) {
      if (notFamily.length > 0 && index.past[p.doc].family === notFamily) { continue }
      let length = index.past[p.doc].length
      scores[p.doc] += idf * p.count * (K1 + 1) / (p.count + K1 * (1 - B + B * length / index.meanLength))
      touched.add(p.doc)
    }
  })
  // Ties in the order of the index, so the host and the phone agree.
  let near: number[] = Array.from(touched).sort((a: number, b: number): number => scores[b] !== scores[a] ? scores[b] - scores[a] : a - b)
  let votes: Map<number, number> = new Map<number, number>()
  for (let doc of near.slice(0, NEIGHBOURS)) {
    for (let name of index.past[doc].calls) { votes.set(name, (votes.get(name) ?? 0) + scores[doc]) }
  }
  let ranked: number[] = Array.from(votes.keys()).sort((a: number, b: number): number =>
    votes.get(b)! !== votes.get(a)! ? votes.get(b)! - votes.get(a)! : a - b)
  let out: string[] = []
  for (let name of ranked) { if (!known.has(index.names[name])) { out.push(index.names[name]) } }
  return out
}

/** Every ui., math., strings. or time. call written in `text`. */
function callsIn(text: string): string[] {
  let found = text.match(new RegExp('\\b(?:ui|math|strings|time)\\.[A-Za-z0-9]+(?=\\s*\\()', 'g'))
  return found === null ? [] : Array.from(new Set<string>(found))
}

/** What the arguments of a function beside the catalogue are: the compiler's tables give their types alone. */
const STD_ARGUMENTS: string[][] = [
  ['ui.When', 'condition', 'view'], ['ui.numberToString', 'value'], ['ui.formatNumber', 'value', 'decimals'],
  ['ui.clockToString', 'minutesSinceMidnight'], ['ui.dateToString', 'day'], ['ui.durationToString', 'seconds'],
  ['ui.booleanToString', 'value'],
  ['math.sqrt', 'x'], ['math.sin', 'x'], ['math.cos', 'x'], ['math.atan2', 'y', 'x'], ['math.pow', 'x', 'y'],
  ['math.floor', 'x'], ['math.round', 'x'], ['math.ceil', 'x'], ['math.abs', 'x'], ['math.min', 'a', 'b'], ['math.max', 'a', 'b'],
  ['math.randomStep', 'seed'], ['math.randomBelow', 'seed', 'n'],
  ['time.atLocalTime', 'day', 'minutes'],
  ['strings.length', 's'], ['strings.substring', 's', 'start', 'end'], ['strings.contains', 's', 'part'],
  ['strings.startsWith', 's', 'part'], ['strings.endsWith', 's', 'part'], ['strings.replace', 's', 'from', 'to'],
  ['strings.split', 's', 'separator'], ['strings.trim', 's'], ['strings.toUpperCase', 's'], ['strings.toLowerCase', 's'],
  ['strings.toNumber', 's', 'fallback'], ['strings.fromNumber', 'value'],
]

function stdArguments(name: string): string[] {
  for (let row of STD_ARGUMENTS) {
    if (row[0] === name) { return row.slice(1) }
  }
  return []
}

/** At most this many trailing optional arguments are spelled out; what a TextField may check is rarely what is asked. */
const OPTIONAL_SHOWN: number = 3

function argument(p: PropSpec, nodeKind: string): string {
  let text = p.name
  if (p.styleSet.length > 0) { text += ': "' + stylesFor(p.styleSet).join('"|"') + '"' }
  else if (p.kind === 'icon') { text += ': icon' }
  else { text += ': ' + (p.kind === 'view' ? 'ui.View' : (p.kind === 'view[]' ? 'ui.View[]' : p.kind)) }
  return p.optional ? '[' + text + ']' : text
}

function componentLine(c: ComponentSpec): string {
  let args: string[] = []
  let optional = 0
  for (let p of c.props) {
    if (p.optional) { optional++ }
    if (optional > OPTIONAL_SHOWN) { args.push('...'); break }
    args.push(argument(p, c.nodeKind))
  }
  let handler = c.payloadKind.length > 0 ? '; handler (state, value: ' + c.payloadKind + ')' : ''
  return 'ui.' + c.name + '(' + args.join(', ') + '): ui.View' + handler
}

let lines: Map<string, string> | null = null

/** Every name the index may hold and its one-line signature. */
function signatureLines(): Map<string, string> {
  if (lines !== null) { return lines }
  let out: Map<string, string> = new Map<string, string>()
  for (let c of CATALOG) { out.set('ui.' + c.name, componentLine(c)) }
  stdFunctionLines(stdArguments).forEach((line: string, name: string) => { if (!out.has(name)) { out.set(name, line) } })
  lines = out
  return out
}

function describe(head: string, names: string[]): string {
  let known = signatureLines()
  let out: string[] = [head]
  for (let n of names) {
    let line = known.get(n)
    if (line !== undefined) { out.push('  ' + line) }
  }
  return out.length > 1 ? out.join('\n') : ''
}

/** Where a kind of request carries its block, what it asks, and what it quotes as having failed. */
class Asked {
  /** The text the block is put before. */
  before: string = ''
  query: string = ''
  failure: string = ''
  /** What of the request says which calls it already shows: all but the failed answer, so a repair keeps the first prompt's block. */
  shown: string = ''
}

function read(system: string, user: string): Asked | null {
  let out = new Asked()
  if (system.startsWith(SECTION_SYSTEM)) {
    out.before = '\n\nThe program so far, which the section joins (do not repeat it):\n'
    out.query = between(user, '\n\nThe section must do:\n', '\n\n')
    let failed = user.lastIndexOf('\n\nYour section:\n')
    if (failed < 0) { failed = user.lastIndexOf('\n\nYour section was:\n') }
    out.shown = failed < 0 ? user : user.substring(0, failed)
    out.failure = between(user, '\n\nIt failed:\n', '\n\nMend your section')
  } else if (system === EDIT_SYSTEM || system === REWRITE_SYSTEM) {
    let repair = user.indexOf('\n\nThe program above is your previous attempt and it failed validation:\n') >= 0
    out.before = repair ? '\n\nRequest: ' : '\n\nThe change asked for now: '
    out.query = repair ? between(user, '\n\nThe change: ', '\n\n') : between(user, '\n\nThe change asked for now: ', '\n\n')
    if (repair && out.query.length === 0) { out.query = between(user, '\n\nRequest: ', '\n\n') }
    out.shown = user
    out.failure = repair ? between(user, 'failed validation:\n', '\n\nRepair the failed source') : ''
  } else {
    return null
  }
  return out.query.length > 0 && user.indexOf(out.before) >= 0 ? out : null
}

/** What the model was shown for one request. */
class Signatures {
  user: string = ''
  /** The names picked from past requests, and those the failure names. */
  shown: string[] = []
  named: string[] = []
}

/** The request with its block of signatures; null when the request carries none (not code, or nothing was asked). */
function signaturesFor(index: RequestIndex, system: string, user: string, notFamily: string = ''): Signatures | null {
  let asked = read(system, user)
  if (asked === null) { return null }
  let known = signatureLines()
  let out = new Signatures()
  let visible: Set<string> = new Set<string>(callsIn(asked.shown))
  for (let n of namesFor(index, asked.query, visible, notFamily)) {
    if (out.shown.length >= SHOWN) { break }
    if (known.has(n)) { out.shown.push(n) }
  }
  for (let n of callsIn(asked.failure)) {
    if (out.named.length < 6 && known.has(n) && out.shown.indexOf(n) < 0) { out.named.push(n) }
  }
  let block = describe(BLOCK_HEAD, out.shown)
  let named = describe(REPAIR_HEAD, out.named)
  let at = user.lastIndexOf(asked.before)
  if (asked.before.startsWith('\n\nThe program so far')) { at = user.indexOf(asked.before) }
  out.user = block.length > 0 ? user.substring(0, at) + '\n\n' + block + user.substring(at) : user
  if (named.length > 0) { out.user = out.user + '\n\n' + named }
  return out
}

/** Where Make widget's request (agent/AgentWidget.ets) goes on from the program to what it was made for. */
const WIDGET_BEFORE: string = '\n\nIt was made for: '

/**
 * Make widget's request with every constructor a card may use (CARD_KINDS) before what the program was made for: the
 * on-device model is told only the answer's form (LocalPrompt.ets's LOCAL_WIDGET_SYSTEM), and a card has few of them, so
 * all are shown rather than picked. The request itself when it is not one, or already carries them.
 */
function widgetSignatures(user: string): string {
  let at = user.indexOf(WIDGET_BEFORE)
  if (at < 0 || !user.startsWith('The program:\n') || user.indexOf(BLOCK_HEAD) >= 0) { return user }
  let block = describe(BLOCK_HEAD, CARD_KINDS.map((k: string): string => 'ui.' + k))
  return block.length > 0 ? user.substring(0, at) + '\n\n' + block + user.substring(at) : user
}

export class LocalSignatures {
  private current: RequestIndex | null = null
  private unread: string = ''

  /** Set the raw request-index JSON; '' clears it. */
  setRequestIndexText(json: string): void {
    this.unread = json
    this.current = null
  }

  private requestIndex(): RequestIndex | null {
    if (this.current === null && this.unread.length > 0) {
      let json = this.unread
      this.unread = ''
      try {
        this.current = readRequestIndex(json)
      } catch (e) {
        console.warn('VERA-LOCAL no request index, the requests carry no signatures: ' + (e as Error).message)
      }
    }
    return this.current
  }

  /** Prepare a prompt and its options for the on-device model, cutting the language and adding signatures as configured. */
  prepare(prompt: InferencePrompt, options: InferenceOptions, language: string = '',
      requestsV2: boolean = false, formOnly: boolean = false): void {
    prompt.messages = localMessages(prompt.messages, language.length > 0 ? [language] : [], formOnly)
    if (requestsV2) { prompt.messages = this.withSignatures(prompt.messages) }
    options.thinking = false
  }

  /** `messages`, as LocalPrompt.ets cut them, with the last request's block; the same array when it carries none. */
  withSignatures(messages: Record<string, Object>[]): Record<string, Object>[] {
    if (messages.length !== 2) { return messages }
    let system = messages[0]['content']
    let user = messages[1]['content']
    if (typeof system !== 'string' || typeof user !== 'string') { return messages }
    let made: Signatures | null = null
    if (system === LOCAL_WIDGET_SYSTEM) {
      made = new Signatures()
      made.user = widgetSignatures(user as string)
    } else {
      let index = this.requestIndex()
      if (index === null) { return messages }
      made = signaturesFor(index!, system as string, user as string)
    }
    if (made === null || made.user === user) { return messages }
    let last: Record<string, Object> = {}
    for (let key of Object.keys(messages[1])) { last[key] = messages[1][key] }
    last['content'] = made.user
    return [messages[0], last]
  }
}

/** The app composition's request-index service; set from the bundled rawfile once. */
export const localSignatures = new LocalSignatures()
