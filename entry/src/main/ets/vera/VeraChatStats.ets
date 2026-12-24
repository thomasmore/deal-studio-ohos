/**
 * The numbers behind a chat turn, shaped like the ones the Generate screen
 * shows for a program: time, estimated cost, model wall time against compile
 * time on the phone, input / cached / fresh / output tokens, and for each build
 * attempt the wait, think, write and compile phases.
 *
 * Kept here, apart from ChatPage, so the store can save them; tariffs come
 * from harness/model/Pricing.ets.
 */

import { TokenUsage } from './harness/model/Inference'
import { deepSeekFlashRates } from './harness/model/Pricing'

/** One attempt at building a widget, from the first request to the compiler's verdict. */
export class AttemptStat {
  attempt: number = 0
  /** Until the model said anything: the prompt being read. */
  ttftMs: number = 0
  thinkMs: number = 0
  genMs: number = 0
  /** From the start of the attempt until its static preview was drawn; 0 when none was. */
  previewMs: number = 0
  compileMs: number = 0
  inputTokens: number = 0
  cachedTokens: number = 0
  outputTokens: number = 0
  success: boolean = false
  /** Why it failed, from the compiler's first diagnostic; empty on success. */
  verdict: string = ''
}

/** The chat reply itself, summed over its requests (a search makes two). */
export class ReplyStats {
  ms: number = 0
  ttftMs: number = 0
  inputTokens: number = 0
  cachedTokens: number = 0
  outputTokens: number = 0
  searches: number = 0
  searchMs: number = 0
}

export function costOf(input: number, cached: number, output: number): number {
  let usage = new TokenUsage()
  usage.inputTokens = Math.max(0, input)
  usage.cachedTokens = Math.max(0, cached)
  usage.outputTokens = Math.max(0, output)
  return deepSeekFlashRates(Date.now()).cost(usage)
}

export function formatUsd(value: number): string {
  if (value <= 0) { return '$0' }
  if (value < 0.01) { return '$' + value.toFixed(4) }
  return '$' + value.toFixed(3)
}

export function formatMs(ms: number): string {
  if (ms < 1000) { return Math.round(ms).toString() + 'ms' }
  return (ms / 1000).toFixed(1) + 's'
}

/** The compiler groups diagnostics by layer: E1 is the parser, E2 names and types. */
export function failureVerdict(errors: string): string {
  let r = errors.match(/R\d{4}/)
  if (r !== null && errors.indexOf('The program compiled, but') >= 0) { return 'runtime ' + r[0] }
  let m = errors.match(/E\d{4}/)
  if (m === null) { return errors.indexOf('The program compiled, but') >= 0 ? 'runtime' : 'compile' }
  let code = m[0]
  let layer = code.substring(1, 2)
  let name = layer === '1' ? 'parser' : (layer === '2' ? 'names & types' : 'layer E' + layer)
  return name + ' ' + code
}

export function speedOf(a: AttemptStat): string {
  let workMs = a.genMs - a.ttftMs
  if (workMs <= 0 || a.outputTokens === 0) { return '—' }
  return Math.round(a.outputTokens * 1000 / workMs).toString() + ' tok/s'
}
