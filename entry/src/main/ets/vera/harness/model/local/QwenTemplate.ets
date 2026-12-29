/**
 * The chat templates of the on-device models (the `tokenizer.chat_template` each GGUF carries), written out by hand so a
 * chat-completions request becomes the very text the model was trained on: vera-tuning's train/prepare.py renders every
 * example with transformers' apply_chat_template over the base model's template, and a prompt that differs from it by a
 * space is a prompt the model has never seen. Pure, no imports: tools/vera-harness/qwen-template-check.js renders the
 * training data both ways and requires the same bytes.
 *
 *   - Qwen2.5 (renderQwenPrompt, parseQwenReply): tool calls come as `<tool_call>{"name": ..., "arguments": {...}}
 *     </tool_call>` blocks inside the text;
 *   - Qwen3.5 (renderQwen35Prompt, parseQwen35Reply): message text trimmed, no default system prompt, the answer opened
 *     with an empty `<think>` block (trained with thinking off, the template's default), and tool calls written as
 *     `<tool_call><function=NAME><parameter=KEY>value</parameter></function></tool_call>`, a value as Python prints it.
 * Either way the calls are handed on in the chat-completions shape (arguments as a JSON string).
 */

const IM_START: string = '<|im_start|>'
const IM_END: string = '<|im_end|>'
const DEFAULT_SYSTEM: string = 'You are Qwen, created by Alibaba Cloud. You are a helpful assistant.'
const TOOLS_HEAD: string = '\n\n# Tools\n\nYou may call one or more functions to assist with the user query.\n\n' +
  'You are provided with function signatures within <tools></tools> XML tags:\n<tools>'
const TOOLS_TAIL: string = '\n</tools>\n\nFor each function call, return a json object with function name and arguments ' +
  'within <tool_call></tool_call> XML tags:\n<tool_call>\n{"name": <function-name>, "arguments": <args-json-object>}\n' +
  '</tool_call>' + IM_END + '\n'
const CALL_OPEN: string = '<tool_call>'
const CALL_CLOSE: string = '</tool_call>'

/**
 * JSON as Python's json.dumps writes it with ensure_ascii off, which is jinja's `tojson` in transformers: ', ' between
 * items and ': ' after a key, keys in the order they were set, strings escaped as JSON.stringify escapes them.
 */
function pyJson(value: Object | null | undefined): string {
  if (value === null || value === undefined) { return 'null' }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    let items = value as Object[]
    let parts: string[] = []
    for (let item of items) { parts.push(pyJson(item)) }
    return '[' + parts.join(', ') + ']'
  }
  let record = value as Record<string, Object>
  let parts: string[] = []
  for (let key of Object.keys(record)) {
    parts.push(JSON.stringify(key) + ': ' + pyJson(record[key]))
  }
  return '{' + parts.join(', ') + '}'
}

function text(message: Record<string, Object>, key: string): string {
  let v = message[key]
  return typeof v === 'string' ? v as string : ''
}

function role(message: Record<string, Object>): string { return text(message, 'role') }

function toolCallsOf(message: Record<string, Object>): Object[] {
  let calls = message['tool_calls']
  return Array.isArray(calls) ? calls as Object[] : []
}

/** A call's arguments as an object: the chat-completions shape carries them as a JSON string, the template as JSON. */
function argumentsOf(fn: Record<string, Object>): Object | null {
  let args = fn['arguments']
  if (typeof args === 'string') {
    try { return JSON.parse(args as string) as Object } catch (_e) { return args }
  }
  return args === undefined ? null : args
}

/**
 * The prompt for `messages` (and `tools`, when the request offers any), ending with the assistant's opening, so the
 * model's next tokens are its answer. A `reasoning_content` on an earlier turn is not part of this template and is left out.
 */
export function renderQwenPrompt(messages: Record<string, Object>[], tools: Object[] | null): string {
  let out: string[] = []
  let first = messages.length > 0 ? messages[0] : null
  let firstIsSystem = first !== null && role(first) === 'system'
  if (tools !== null && tools.length > 0) {
    out.push(IM_START + 'system\n')
    out.push(firstIsSystem ? text(first!, 'content') : DEFAULT_SYSTEM)
    out.push(TOOLS_HEAD)
    for (let tool of tools) { out.push('\n' + pyJson(tool)) }
    out.push(TOOLS_TAIL)
  } else if (firstIsSystem) {
    out.push(IM_START + 'system\n' + text(first!, 'content') + IM_END + '\n')
  } else {
    out.push(IM_START + 'system\n' + DEFAULT_SYSTEM + IM_END + '\n')
  }
  for (let i = 0; i < messages.length; i++) {
    let m = messages[i]
    let r = role(m)
    let calls = toolCallsOf(m)
    if (r === 'user' || (r === 'system' && i > 0) || (r === 'assistant' && calls.length === 0)) {
      out.push(IM_START + r + '\n' + text(m, 'content') + IM_END + '\n')
    } else if (r === 'assistant') {
      out.push(IM_START + r)
      let content = text(m, 'content')
      if (content.length > 0) { out.push('\n' + content) }
      for (let raw of calls) {
        let call = raw as Record<string, Object>
        let fn = call['function'] !== undefined ? call['function'] as Record<string, Object> : call
        out.push('\n' + CALL_OPEN + '\n{"name": "' + text(fn, 'name') + '", "arguments": ' + pyJson(argumentsOf(fn)) +
          '}\n' + CALL_CLOSE)
      }
      out.push(IM_END + '\n')
    } else if (r === 'tool') {
      if (i === 0 || role(messages[i - 1]) !== 'tool') { out.push(IM_START + 'user') }
      out.push('\n<tool_response>\n' + text(m, 'content') + '\n</tool_response>')
      if (i === messages.length - 1 || role(messages[i + 1]) !== 'tool') { out.push(IM_END + '\n') }
    }
  }
  out.push(IM_START + 'assistant\n')
  return out.join('')
}

export class QwenToolCall {
  name: string = ''
  /** A JSON string, as chat-completions carries it. */
  arguments: string = '{}'
}

export class QwenReply {
  content: string = ''
  toolCalls: QwenToolCall[] = []
}

/** The reply split into its text and its tool calls; a block that does not parse stays in the text. */
export function parseQwenReply(reply: string): QwenReply {
  let out = new QwenReply()
  let rest: string[] = []
  let at = 0
  while (at < reply.length) {
    let open = reply.indexOf(CALL_OPEN, at)
    if (open < 0) { rest.push(reply.substring(at)); break }
    let close = reply.indexOf(CALL_CLOSE, open + CALL_OPEN.length)
    let end = close < 0 ? reply.length : close + CALL_CLOSE.length
    let body = reply.substring(open + CALL_OPEN.length, close < 0 ? reply.length : close).trim()
    let call = readCall(body)
    rest.push(reply.substring(at, open))
    if (call !== null) { out.toolCalls.push(call) } else { rest.push(reply.substring(open, end)) }
    at = end
  }
  out.content = out.toolCalls.length > 0 ? rest.join('').trim() : rest.join('')
  return out
}

function readCall(body: string): QwenToolCall | null {
  try {
    let obj = JSON.parse(body) as Record<string, Object>
    let name = obj['name']
    if (typeof name !== 'string' || (name as string).length === 0) { return null }
    let call = new QwenToolCall()
    call.name = name as string
    let args = obj['arguments']
    call.arguments = typeof args === 'string' ? args as string : (args === undefined ? '{}' : JSON.stringify(args))
    return call
  } catch (_e) {
    return null
  }
}

/**
 * How much of a reply still being written can be shown as text: everything before a tool call, less a tail that may be
 * the start of one. A call is never shown, even for the tokens before it is recognisably one.
 */
export function shownSoFar(reply: string): number {
  let open = reply.indexOf(CALL_OPEN)
  if (open >= 0) { return open }
  for (let keep = Math.min(CALL_OPEN.length - 1, reply.length); keep > 0; keep--) {
    if (CALL_OPEN.startsWith(reply.substring(reply.length - keep))) { return reply.length - keep }
  }
  return reply.length
}

// ---- Qwen3.5 ----

const TOOLS35_HEAD: string = '# Tools\n\nYou have access to the following functions:\n\n<tools>'
const TOOLS35_TAIL: string = '\n</tools>\n\nIf you choose to call a function ONLY reply in the following format with NO ' +
  'suffix:\n\n<tool_call>\n<function=example_function_name>\n<parameter=example_parameter_1>\nvalue_1\n</parameter>\n' +
  '<parameter=example_parameter_2>\nThis is the value for the second parameter\nthat can span\nmultiple lines\n' +
  '</parameter>\n</function>\n</tool_call>\n\n<IMPORTANT>\nReminder:\n- Function calls MUST follow the specified format: ' +
  'an inner <function=...></function> block must be nested within <tool_call></tool_call> XML tags\n- Required ' +
  'parameters MUST be specified\n- You may provide optional reasoning for your function call in natural language ' +
  'BEFORE the function call, but NOT after\n- If there is no function call available, answer the question like normal ' +
  'with your current knowledge and do not tell the user about function calls\n</IMPORTANT>'
const THINK_OPEN: string = '<think>'
const THINK_CLOSE: string = '</think>'

/** Python's str.strip(): the whitespace jinja's `trim` takes off both ends. */
function pyStrip(s: string): string {
  return s.replace(/^[\s\x1c-\x1f\x85]+/, '').replace(/[\s\x1c-\x1f\x85]+$/, '')
}

/** A parameter's value as the template writes it: JSON for an object or a list, else Python's str(). */
function pyValue(value: Object | null | undefined): string {
  if (value === null || value === undefined) { return 'None' }
  if (typeof value === 'string') { return value as string }
  if (typeof value === 'boolean') { return (value as boolean) ? 'True' : 'False' }
  if (typeof value === 'number') { return String(value) }
  return pyJson(value)
}

/** The index of the last user message that is a request rather than tool results handed back; -1 when there is none. */
function lastQuery(messages: Record<string, Object>[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (role(messages[i]) !== 'user') { continue }
    let c = pyStrip(text(messages[i], 'content'))
    if (!(c.startsWith('<tool_response>') && c.endsWith('</tool_response>'))) { return i }
  }
  return -1
}

/** Qwen3.5's prompt for `messages` and `tools`, ending with the answer's opening (thinking off). */
export function renderQwen35Prompt(messages: Record<string, Object>[], tools: Object[] | null): string {
  let out: string[] = []
  let firstIsSystem = messages.length > 0 && role(messages[0]) === 'system'
  if (tools !== null && tools.length > 0) {
    out.push(IM_START + 'system\n' + TOOLS35_HEAD)
    for (let tool of tools) { out.push('\n' + pyJson(tool)) }
    out.push(TOOLS35_TAIL)
    if (firstIsSystem) {
      let system = pyStrip(text(messages[0], 'content'))
      if (system.length > 0) { out.push('\n\n' + system) }
    }
    out.push(IM_END + '\n')
  } else if (firstIsSystem) {
    out.push(IM_START + 'system\n' + pyStrip(text(messages[0], 'content')) + IM_END + '\n')
  }
  let query = lastQuery(messages)
  for (let i = 0; i < messages.length; i++) {
    let m = messages[i]
    let r = role(m)
    let content = pyStrip(text(m, 'content'))
    if (r === 'system') {
      if (i > 0) { out.push(IM_START + 'system\n' + text(m, 'content') + IM_END + '\n') }
    } else if (r === 'user') {
      out.push(IM_START + 'user\n' + content + IM_END + '\n')
    } else if (r === 'assistant') {
      let reasoning = ''
      if (typeof m['reasoning_content'] === 'string') {
        reasoning = m['reasoning_content'] as string
      } else if (content.indexOf(THINK_CLOSE) >= 0) {
        let before = content.split(THINK_CLOSE)[0].replace(/\n+$/, '')
        let parts = before.split(THINK_OPEN)
        reasoning = parts[parts.length - 1].replace(/^\n+/, '')
        let after = content.split(THINK_CLOSE)
        content = after[after.length - 1].replace(/^\n+/, '')
      }
      reasoning = pyStrip(reasoning)
      if (i > query) {
        out.push(IM_START + 'assistant\n' + THINK_OPEN + '\n' + reasoning + '\n' + THINK_CLOSE + '\n\n' + content)
      } else {
        out.push(IM_START + 'assistant\n' + content)
      }
      let calls = toolCallsOf(m)
      for (let c = 0; c < calls.length; c++) {
        let call = calls[c] as Record<string, Object>
        let fn = call['function'] !== undefined ? call['function'] as Record<string, Object> : call
        let lead = c > 0 ? '\n' : (pyStrip(content).length > 0 ? '\n\n' : '')
        out.push(lead + CALL_OPEN + '\n<function=' + text(fn, 'name') + '>\n')
        let args = argumentsOf(fn)
        if (args !== null && typeof args === 'object' && !Array.isArray(args)) {
          let record = args as Record<string, Object>
          for (let key of Object.keys(record)) {
            out.push('<parameter=' + key + '>\n' + pyValue(record[key]) + '\n</parameter>\n')
          }
        }
        out.push('</function>\n' + CALL_CLOSE)
      }
      out.push(IM_END + '\n')
    } else if (r === 'tool') {
      if (i > 0 && role(messages[i - 1]) !== 'tool') { out.push(IM_START + 'user') }
      out.push('\n<tool_response>\n' + content + '\n</tool_response>')
      if (i === messages.length - 1 || role(messages[i + 1]) !== 'tool') { out.push(IM_END + '\n') }
    }
  }
  out.push(IM_START + 'assistant\n' + THINK_OPEN + '\n\n' + THINK_CLOSE + '\n\n')
  return out.join('')
}

/** The JSON-schema type a tool declares for one of its parameters, '' when it says none. */
function paramType(tools: Object[] | null, fnName: string, key: string): string {
  if (tools === null) { return '' }
  for (let raw of tools) {
    let tool = raw as Record<string, Object>
    let fn = (tool['function'] !== undefined ? tool['function'] : tool) as Record<string, Object>
    if (fn['name'] !== fnName) { continue }
    let params = fn['parameters'] as Record<string, Object> | undefined
    let props = params !== undefined ? params['properties'] as Record<string, Object> | undefined : undefined
    let prop = props !== undefined ? props[key] as Record<string, Object> | undefined : undefined
    let t = prop !== undefined ? prop['type'] : undefined
    return typeof t === 'string' ? t as string : ''
  }
  return ''
}

/** A parameter's written value back as JSON: a string stays one when the tool says so, else it is read as JSON or Python. */
function readValue(raw: string, type: string): Object | null {
  if (type === 'string') { return raw }
  if (raw === 'True' || raw === 'False') { return raw === 'True' }
  if (raw === 'None') { return null }
  try { return JSON.parse(raw) as Object } catch (_e) { return raw }
}

const FUNCTION_CLOSE: string = '</function>'
const PARAMETER_OPEN: string = '<parameter='

/**
 * A call, or null when it is not one: a function the model did not finish writing -- no </function>, or a parameter
 * left open, as when the token limit ends the reply inside it -- is not made with the arguments it got so far. Only the
 * outer </tool_call> may be missing.
 */
function readCall35(body: string, tools: Object[] | null): QwenToolCall | null {
  let head = /^<function=([^>\n]+)>/.exec(body)
  if (head === null) { return null }
  let end = body.indexOf(FUNCTION_CLOSE)
  if (end < 0) { return null }
  let inner = body.substring(0, end)
  let call = new QwenToolCall()
  call.name = head[1].trim()
  let args: Record<string, Object | null> = {}
  let param = /<parameter=([^>\n]+)>\n?([\s\S]*?)\n?<\/parameter>/g
  let read = 0
  let found = param.exec(inner)
  while (found !== null) {
    let key = found[1].trim()
    args[key] = readValue(found[2], paramType(tools, call.name, key))
    read++
    found = param.exec(inner)
  }
  if (inner.split(PARAMETER_OPEN).length - 1 !== read) { return null }
  call.arguments = JSON.stringify(args)
  return call
}

/** A Qwen3.5 reply split into its text and its tool calls (typed by `tools`); a block that does not read stays text. */
/**
 * Where the answer starts in a reply still being written: past a leading <think>...</think> block and the newlines after it,
 * as parseQwen35Reply reads it. -1 while the reply may still be such a block, or is one not closed yet.
 */
export function answerStart(reply: string): number {
  let i = 0
  while (i < reply.length && (reply.charAt(i) === ' ' || reply.charAt(i) === '\n' || reply.charAt(i) === '\r' || reply.charAt(i) === '\t')) { i++ }
  let lead = reply.substring(i)
  if (lead.length === 0) { return -1 }
  if (!lead.startsWith(THINK_OPEN)) { return THINK_OPEN.startsWith(lead) ? -1 : 0 }
  let close = reply.indexOf(THINK_CLOSE, i)
  if (close < 0) { return -1 }
  let at = close + THINK_CLOSE.length
  while (at < reply.length && reply.charAt(at) === '\n') { at++ }
  return at < reply.length ? at : -1
}

/** A Qwen3.5 reply past a leading <think>...</think> block: thinking is off, but an empty block written anyway is not part of the answer. */
export function qwen35Answer(reply: string): string {
  let lead = reply.replace(/^\s+/, '')
  if (lead.startsWith(THINK_OPEN) && lead.indexOf(THINK_CLOSE) >= 0) {
    return lead.substring(lead.indexOf(THINK_CLOSE) + THINK_CLOSE.length).replace(/^\n+/, '')
  }
  return reply
}

export function parseQwen35Reply(reply: string, tools: Object[] | null): QwenReply {
  let written = qwen35Answer(reply)
  let out = new QwenReply()
  let rest: string[] = []
  let at = 0
  while (at < written.length) {
    let open = written.indexOf(CALL_OPEN, at)
    if (open < 0) { rest.push(written.substring(at)); break }
    let close = written.indexOf(CALL_CLOSE, open + CALL_OPEN.length)
    let end = close < 0 ? written.length : close + CALL_CLOSE.length
    let body = written.substring(open + CALL_OPEN.length, close < 0 ? written.length : close).trim()
    let call = readCall35(body, tools)
    rest.push(written.substring(at, open))
    if (call !== null) { out.toolCalls.push(call) } else { rest.push(written.substring(open, end)) }
    at = end
  }
  out.content = out.toolCalls.length > 0 ? rest.join('').trim() : rest.join('')
  return out
}
