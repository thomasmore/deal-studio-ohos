/**
 * An on-device Jev proxy: answers the composer's selector questions with the
 * configured cloud chat-completions model instead of TypeSafe System One.
 *
 * The composer's selector call sites (`host.askJev` from AgentAppHost.ets,
 * `selectEdit` in VeraComposition.ets) POST a body of the shape
 *
 *   {"model": "jev-latest", "state": "<context>", "questions": {
 *     "<key>": {"type": "choice", "instructions": "...",
 *               "criteria": {"<optKey>": "<desc>", ...}},
 *     "<key>": {"type": "noul", "instructions": "..."}
 *   }}
 *
 * and read answers shaped like Jev's:
 *
 *   {"answers": {"<key>": {"choice": "<optKey>", "confidence": 0.62},
 *                "<key>": {"noul": 0.71}}}
 *
 * This module produces that same answer shape, but instead of one round trip to
 * api.typesafe.ai it fires one short chat-completions call per question
 * (concurrent), asking the model to reply with a single letter, and reads the
 * model's confidence from the top-token logprobs. It runs in-process -- there is
 * no local HTTP server and no endpoint to configure -- so the only thing that
 * turns it on is `--ps jevProxy 1` (SettingsStore.useJevProxy). The cloud
 * base/model/key come from the existing apiBase/apiModel/cloudKey settings, so
 * the proxy asks the same provider the Generate and Chat screens do.
 *
 * `askJevViaCloud` takes the Jev request body and returns the Jev response body
 * (a string, '' when nothing could be answered), the same contract
 * `DecisionModel.askSelector` already has, so call sites swap to it with no
 * downstream change.
 *
 * Calibration caveat: Jev is a calibrated decision model and the composer's
 * thresholds (PICK_ABOVE 0.25, FORMULA_ABOVE 0.4, ...) were tuned against that.
 * A chat model's letter-logprob is only calibrated-ish -- it tends to be
 * overconfident -- so picks will be sharper than Jev's. Re-walk a few prompts
 * against the thresholds once this proxy is the selector, rather than assuming
 * the same numbers mean the same thing.
 */

import { OperationCancellation, throwIfCancelled } from '../../../OperationCancellation'
import { noteService, SERVICE_JEV } from '../../../ServiceHealth'
import { settings } from '../../../SettingsStore'
import { SelectorCall, selectorUsage } from '../../../SelectorMetrics'
import { InferenceOptions, InferencePrompt, InferenceSuffix, TokenLogprob } from '../Inference'
import { InferenceResult, ModelGateway, ModelSettings } from '../ModelGateway'

const LETTERS: string = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const TOP_LOGPROBS: number = 20
const CONNECT_TIMEOUT: number = 5000
const READ_TIMEOUT: number = 20000
const JEV_CONCURRENCY: number = 4

class QAnswer {
  key: string = ''
  isNoul: boolean = false
  choice: string = ''
  confidence: number = 0
  noul: number = 0
  validNoul: boolean = false
}

function optLetters(count: number): string[] {
  return LETTERS.substring(0, Math.min(count, LETTERS.length)).split('')
}

/** First non-space character of `token`, upper-cased; '' if none. */
function firstLetter(token: string): string {
  let text = token.trimStart()
  return text.length > 0 ? text.charAt(0).toUpperCase() : ''
}

/**
 * Renormalise top-token logprobs into a probability per option letter. Tokens
 * whose first character is one of `letters` contribute; the rest are dropped,
 * and the survivors are renormalised to sum to 1 so they read like a calibrated
 * distribution over the options. Returns a record with one entry per letter when
 * there was anything to sum, or an empty record when there was not (the caller
 * then falls back to argmax with confidence 1.0).
 */
function letterProbs(probs: TokenLogprob[], letters: string[]): Record<string, number> {
  let weights: Record<string, number> = {}
  for (let l of letters) { weights[l] = 0 }
  let seen = false
  for (let p of probs) {
    let letter = firstLetter(p.token)
    if (letters.indexOf(letter) < 0) { continue }
    weights[letter] = weights[letter] + Math.exp(p.logprob)
    seen = true
  }
  if (!seen) { return {} }
  let total = 0
  for (let l of letters) { total += weights[l] }
  if (total <= 0) { return {} }
  for (let l of letters) { weights[l] = weights[l] / total }
  return weights
}

function textField(record: Record<string, Object>, key: string, fallback: string = ''): string {
  let value = record[key]
  return typeof value === 'string' ? value as string : fallback
}

/** Remember successful fallbacks by endpoint and model. */
let logprobsFallbackModels: Set<string> = new Set<string>()

/** Cloud selector calls report through SelectorCall (their tariff is separate); they are deliberately not recorded as writer invocations. */
function noteCloudCall(metrics: SelectorCall | undefined, result: InferenceResult, base: string, model: string): void {
  if (metrics === undefined) { return }
  metrics.requests += Math.max(1, result.attempts)
  if (result.error !== undefined) {
    selectorUsage(metrics, '', result.status, base, model)
    return
  }
  if (result.attempts > 1) { selectorUsage(metrics, '', 429, base, model) }
  let usage: Record<string, Object> = {}
  usage['prompt_tokens'] = result.suffix.invocation.usage.inputTokens
  usage['completion_tokens'] = result.suffix.invocation.usage.outputTokens
  usage['prompt_cache_hit_tokens'] = result.suffix.invocation.usage.cachedTokens
  let body: Record<string, Object> = {}
  body['usage'] = usage
  selectorUsage(metrics, JSON.stringify(body), 200, base, model)
}

/** One short streamed chat-completions call, with Jev's logprobs probe and retry decision. */
async function cloudPick(gateway: ModelGateway, base: string, model: string, state: string, userText: string,
    cancellation?: OperationCancellation, metrics?: SelectorCall): Promise<InferenceSuffix | null> {
  throwIfCancelled(cancellation)
  let system = 'You are a decision selector. Pick exactly one option by its letter. Reply with only the letter.'
  if (state.length > 0) { system = state + '\n\n' + system }
  let prompt = InferencePrompt.withSystemUser(system, userText)
  let probeKey = JSON.stringify([base, model])
  let withLogprobs = !logprobsFallbackModels.has(probeKey)
  let options = new InferenceOptions(5, false)
  options.temperature = 0
  options.connectTimeoutMs = CONNECT_TIMEOUT
  options.readTimeoutMs = READ_TIMEOUT
  options.retryLimit = 3
  options.topLogprobs = withLogprobs ? TOP_LOGPROBS : 0
  let result = await gateway.completeCloud(prompt, options, cancellation)
  throwIfCancelled(cancellation)
  noteCloudCall(metrics, result, base, model)
  if (withLogprobs && result.status === 400) {
    options.topLogprobs = 0
    let fallback = await gateway.completeCloud(prompt, options, cancellation)
    throwIfCancelled(cancellation)
    noteCloudCall(metrics, fallback, base, model)
    // A 400 alone doesn't tell us whether removing logprobs helps.
    if (fallback.error === undefined) {
      logprobsFallbackModels.add(probeKey)
      result = fallback
    }
  }
  let error = result.error
  if (error !== undefined) {
    if (error.length > 0) {
      console.warn('VERA-JEVPROXY cloud ' + result.status.toString() + ' ' + error.substring(0, 300))
    }
    return null
  }
  return result.suffix
}

async function answerQuestion(key: string, q: Record<string, Object>, state: string,
    gateway: ModelGateway, base: string, model: string, cancellation?: OperationCancellation,
    metrics?: SelectorCall): Promise<QAnswer> {
  throwIfCancelled(cancellation)
  let ans = new QAnswer()
  ans.key = key
  let qtype = textField(q, 'type', 'choice')
  let instructions = textField(q, 'instructions')
  ans.isNoul = qtype === 'noul'
  try {
    if (ans.isNoul) {
      // A noul question is a yes/no probability: A = yes, B = no, matching the
      // composer's readNoulProbability (values[1] is the branch taken when the
      // probability clears the threshold).
      let userText = instructions + '\nReply with a single letter: A for yes, B for no. Nothing else.'
      let pick = await cloudPick(gateway, base, model, state, userText, cancellation, metrics)
      if (pick === null) { return ans }
      throwIfCancelled(cancellation)
      let letters: string[] = ['A', 'B']
      let probs = letterProbs(pick.logprobs, letters)
      if (Object.keys(probs).length > 0) {
        ans.noul = probs['A']
        ans.validNoul = true
      } else {
        let letter = firstLetter(pick.text ?? '')
        ans.validNoul = letter === 'A' || letter === 'B'
        ans.noul = letter === 'A' ? 1.0 : 0.0
      }
    } else {
      let critRaw = q['criteria']
      if (critRaw === null || critRaw === undefined) { return ans }
      let criteria = critRaw as Record<string, string>
      let criteriaKeys = Object.keys(criteria)
      if (criteriaKeys.length === 0) { return ans }
      let letters = optLetters(criteriaKeys.length)
      let lines: string[] = []
      lines.push(instructions)
      lines.push('Reply with a single letter and nothing else.')
      for (let i = 0; i < criteriaKeys.length; i++) {
        let desc = criteria[criteriaKeys[i]]
        lines.push(letters[i] + ') ' + criteriaKeys[i] + ' — ' + (desc !== undefined ? desc : ''))
      }
      let pick = await cloudPick(gateway, base, model, state, lines.join('\n'), cancellation, metrics)
      if (pick === null) { return ans }
      throwIfCancelled(cancellation)
      let probs = letterProbs(pick.logprobs, letters)
      if (Object.keys(probs).length > 0) {
        let best = letters[0]
        for (let l of letters) {
          if (probs[l] > probs[best]) { best = l }
        }
        ans.choice = criteriaKeys[letters.indexOf(best)]
        ans.confidence = probs[best]
      } else {
        // No logprobs: trust the text, mark fully confident so the caller's threshold gates it the same way.
        let idx = letters.indexOf(firstLetter(pick.text ?? ''))
        if (idx >= 0) {
          ans.choice = criteriaKeys[idx]
          ans.confidence = 1.0
        }
      }
    }
  } catch (_e) {
    throwIfCancelled(cancellation)
    if ((_e as Error).name === 'OperationCancelledError') { throw (_e as Error) }
    // One bad question must not sink the batch; defaults stand.
  }
  throwIfCancelled(cancellation)
  return ans
}

function answersBody(answers: Record<string, Object>): string {
  let wrapper: Record<string, Object> = {}
  wrapper['answers'] = answers
  return JSON.stringify(wrapper)
}

/**
 * Translate a Jev request body into Jev-shaped answers via the configured cloud
 * model. Returns the response body string ({"answers": {...}}), or '' when no
 * cloud key is set or the body could not be parsed. Never throws; failures are
 * noted through ServiceHealth so the Generate UI's service chip reflects them.
 */
export async function askJevViaCloud(body: string, cancellation?: OperationCancellation,
    metrics?: SelectorCall, gateway?: ModelGateway): Promise<string> {
  throwIfCancelled(cancellation)
  let modelGateway = gateway ?? new ModelGateway(new ModelSettings(settings))
  if (!modelGateway.cloudAvailable()) {
    if (metrics === undefined) { noteService(SERVICE_JEV, false, 'no cloud key for Jev proxy') }
    return ''
  }
  let base = modelGateway.cloudBaseUrl()
  // The selector proxy reads logprobs off the cloud model; the model on the phone does not stand in for it.
  let model = modelGateway.cloudModel()
  let root: Record<string, Object>
  try {
    root = JSON.parse(body) as Record<string, Object>
  } catch (_e) {
    if (metrics === undefined) { noteService(SERVICE_JEV, false, 'bad Jev body') }
    return ''
  }
  let state = textField(root, 'state')
  let questionsRaw = root['questions']
  if (questionsRaw === null || questionsRaw === undefined) { return answersBody({}) }
  let questions = questionsRaw as Record<string, Object>
  let keys = Object.keys(questions)
  if (keys.length === 0) { return answersBody({}) }
  // Bounded concurrency: each question is one short independent call, so a
  // multi-question batch resolves in ~ceil(N/JEV_CONCURRENCY) round-trips instead
  // of N. The bound stays modest (see JEV_CONCURRENCY): dashscope bursts 429 on
  // too many simultaneous requests, and each call still retries 429 with backoff
  // (cloudPick), so a burst is recovered, not lost. Answers are keyed, so order
  // does not affect correctness; temperature=0 keeps each call deterministic.
  let batchStart = Date.now()
  let results: QAnswer[] = new Array<QAnswer>(keys.length)
  let cursor = 0
  let workers: Promise<void>[] = []
  for (let w = 0; w < Math.min(JEV_CONCURRENCY, keys.length); w++) {
    workers.push((async (): Promise<void> => {
      while (true) {
        let i = cursor
        cursor++
        if (i >= keys.length) { return }
        let q = questions[keys[i]] as Record<string, Object>
        results[i] = await answerQuestion(keys[i], q, state, modelGateway, base, model, cancellation, metrics)
        throwIfCancelled(cancellation)
      }
    })())
  }
  await Promise.all(workers)
  throwIfCancelled(cancellation)
  let answers: Record<string, Object> = {}
  let calibrated = 0
  for (let ans of results) {
    let entry: Record<string, Object> = {}
    if (ans.isNoul) {
      if (!ans.validNoul) { continue }
      entry['noul'] = ans.noul
    } else {
      if (ans.choice.length === 0) { continue }
      entry['choice'] = ans.choice
      entry['confidence'] = ans.confidence
      // A confidence other than exactly 1.0 could only come from logprobs (the
      // argmax fallback sets 1.0), so counting these shows whether the provider's
      // logprobs actually flowed this batch -- the diagnostic for the reset/re-probe.
      if (ans.confidence !== 1.0) { calibrated++ }
    }
    answers[ans.key] = entry
  }
  console.info('VERA-JEVPROXY batch model=' + model + ' questions=' + results.length.toString() +
    ' calibrated=' + calibrated.toString() + ' elapsedMs=' + (Date.now() - batchStart).toString())
  if (metrics === undefined) { noteService(SERVICE_JEV, Object.keys(answers).length === keys.length) }
  return answersBody(answers)
}
