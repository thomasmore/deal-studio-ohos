/**
 * Where the time between a prompt and a running program goes, one log line per
 * step, all tagged VERA-T so a single grep gives the whole timeline:
 *
 *   hdc shell "hilog -x | grep VERA-T"
 *
 * A model request is logged as a `turn` with its moments relative to when it
 * was sent -- first byte, reasoning start and end, first program text, first
 * tool call, last byte -- and its token counts. Everything else (tool lookups,
 * UI selection, compiling, the first render) is a `step` with a duration.
 * Nothing reads these back; they are for measuring on a device.
 *
 * Alongside the log lines, `trace()` appends the full story to
 * {filesDir}/vera/trace.jsonl, one JSON object per line: every request's
 * reasoning and reply text, each tool call with its arguments and the result
 * handed back, and each compile with its source and diagnostics. hilog cuts
 * long lines, so anything that must be read whole goes there. The benchmark
 * (tools/vera-bench) clears the file before a run and pulls it after.
 */

import { fileIo as fs } from '@kit.CoreFileKit'
import { InferenceSuffix } from './harness/model/Inference'

let tracePath: string = ''

/** Called once a page knows its filesDir; until then trace() does nothing. */
export function initTrace(filesDir: string): void {
  tracePath = filesDir + '/vera/trace.jsonl'
}

/** Appends one event. Never throws: a trace that cannot be written is simply missing. */
export function trace(event: string, fields: Record<string, Object>): void {
  if (tracePath.length === 0) { return }
  fields['event'] = event
  fields['at'] = Date.now()
  try {
    let file = fs.openSync(tracePath, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | fs.OpenMode.APPEND)
    fs.writeSync(file.fd, JSON.stringify(fields) + '\n')
    fs.closeSync(file)
  } catch (e) {
    console.warn('VERA-T trace write failed: ' + (e as Error).message)
  }
}

/**
 * One answer of the phone's function lookup (find_intent_function / find_sdk_function) as a hole writer is shown it: what
 * the host replays when it writes holes without the phone's index (vera-tuning's lookup cache).
 */
export function traceLookup(tool: string, query: string, text: string): void {
  let fields: Record<string, Object> = {}
  fields['tool'] = tool
  fields['query'] = query
  fields['text'] = text
  trace('lookup', fields)
}

function rel(at: number, from: number): string {
  return at > 0 ? (at - from).toString() : '-'
}

/** One line per model request: `src` says who asked (gen, chat, sketch, template). */
export function logTurn(src: string, suffix: InferenceSuffix): void {
  let t = suffix.invocation.timings
  let usage = suffix.invocation.usage
  console.info('VERA-T turn src=' + src +
    ' firstByte=' + rel(t.firstByteAt, t.sentAt) +
    ' reason=' + rel(t.firstReasoningAt, t.sentAt) + '..' + rel(t.lastReasoningAt, t.sentAt) +
    ' content=' + rel(t.firstContentAt, t.sentAt) + '..' + rel(t.endAt, t.sentAt) +
    ' tool=-' +
    ' end=' + rel(t.endAt, t.sentAt) +
    ' bodyChars=' + t.bodyChars.toString() +
    ' in=' + usage.inputTokens.toString() + ' cached=' + usage.cachedTokens.toString() +
    ' out=' + usage.outputTokens.toString() + ' reasonTok=' + usage.reasoningTokens.toString() +
    ' finish=' + suffix.finishReason + ' calls=' + suffix.toolCalls.length.toString())
}

/** The trace event for one compile: the exact source and, when it failed, the diagnostics. */
export function traceCompile(src: string, attempt: number, source: string, errors: string): void {
  let f: Record<string, Object> = {}
  f['src'] = src
  f['attempt'] = attempt
  f['ok'] = errors.length === 0
  f['errors'] = errors
  f['source'] = source
  trace('compile', f)
}

/** The trace event for one model request: its timing plus what it said. */
export function traceTurn(src: string, suffix: InferenceSuffix, tools: boolean): void {
  let t = suffix.invocation.timings
  let usage = suffix.invocation.usage
  let calls: Object[] = []
  for (let call of suffix.toolCalls) {
    let item: Record<string, Object> = {}
    item['name'] = call.name
    item['arguments'] = call.arguments
    calls.push(item)
  }
  let f: Record<string, Object> = {}
  f['src'] = src
  f['toolsOffered'] = tools
  f['firstByteMs'] = t.firstByteAt > 0 ? t.firstByteAt - t.sentAt : -1
  f['reasonMs'] = t.firstReasoningAt > 0 && t.lastReasoningAt >= t.firstReasoningAt ? t.lastReasoningAt - t.firstReasoningAt : 0
  f['contentMs'] = t.firstContentAt > 0 && t.endAt > t.firstContentAt ? t.endAt - t.firstContentAt : 0
  f['totalMs'] = t.endAt - t.sentAt
  f['bodyChars'] = t.bodyChars
  f['inTok'] = usage.inputTokens
  f['cachedTok'] = usage.cachedTokens
  f['outTok'] = usage.outputTokens
  f['reasonTok'] = usage.reasoningTokens
  f['finish'] = suffix.finishReason
  f['calls'] = calls
  f['reasoning'] = suffix.reasoning
  f['content'] = suffix.text ?? ''
  trace('turn', f)
}

/** One line per non-model step, with how long it took and anything worth knowing about it. */
export function logStep(name: string, startedAt: number, detail: string = ''): void {
  console.info('VERA-T step ' + name + ' ms=' + (Date.now() - startedAt).toString() +
    (detail.length > 0 ? ' ' + detail : ''))
}

/** A moment worth lining the rest up against, such as the tap on Generate or Send. */
export function logMark(name: string, detail: string = ''): void {
  console.info('VERA-T mark ' + name + ' at=' + Date.now().toString() + (detail.length > 0 ? ' ' + detail : ''))
}
