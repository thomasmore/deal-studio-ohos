// The on-device model's chat template (QwenTemplate.ets) against the one it was trained with: the same text for the same
// request, byte for byte, and its replies read back into text and tool calls. No network, no phone.
//
// With VERA_TUNING_DIR (a clone of vera-tuning with its .venv and data/v1), every example of the held-out splits is
// also rendered by transformers over tools/vera-harness/fixtures/qwen2.5-chat-template.jinja and
// qwen3.5-chat-template.jinja (qwen-template-render.py) and must come out the same; QWEN_TEMPLATE_LIMIT caps how many
// of each split.
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const {loadVera} = require('./source-loader')
const q = loadVera('harness/model/local/QwenTemplate')

// Python's json.dumps in rendered prompts: ', ' and ': ', insertion order, non-ASCII kept.
{
  const sample = {b: 1, a: [true, null, 'х"\n']}
  const written = '\n{"b": 1, "a": [true, null, "х\\"\\n"]}\n'
  assert.ok(q.renderQwenPrompt([], [sample]).includes(written), 'Qwen2.5 tools use Python JSON formatting')
  assert.ok(q.renderQwen35Prompt([], [sample]).includes(written), 'Qwen3.5 tools use Python JSON formatting')
}

// No tools: the system turn, the user turn, the assistant's opening.
assert.equal(q.renderQwenPrompt([{role: 'system', content: 'S'}, {role: 'user', content: 'U'}], null),
  '<|im_start|>system\nS<|im_end|>\n<|im_start|>user\nU<|im_end|>\n<|im_start|>assistant\n')
// No system message: Qwen's own.
assert.ok(q.renderQwenPrompt([{role: 'user', content: 'U'}], []).startsWith('<|im_start|>system\nYou are Qwen'))

// A tool round: the call with its arguments as an object, the result as a user turn.
{
  const tools = [{type: 'function', function: {name: 'web_search', parameters: {type: 'object'}}}]
  const p = q.renderQwenPrompt([
    {role: 'system', content: 'S'}, {role: 'user', content: 'U'},
    {role: 'assistant', content: '', reasoning_content: 'R', tool_calls: [{id: 'c1', type: 'function', function: {name: 'web_search', arguments: '{"query": "x"}'}}]},
    {role: 'tool', tool_call_id: 'c1', content: 'T1'}, {role: 'tool', tool_call_id: 'c2', content: 'T2'}], tools)
  assert.ok(p.includes('<tools>\n{"type": "function", "function": {"name": "web_search", "parameters": {"type": "object"}}}\n</tools>'))
  assert.ok(p.includes('<|im_start|>assistant\n<tool_call>\n{"name": "web_search", "arguments": {"query": "x"}}\n</tool_call><|im_end|>\n'))
  assert.ok(p.includes('<|im_start|>user\n<tool_response>\nT1\n</tool_response>\n<tool_response>\nT2\n</tool_response><|im_end|>\n'))
  assert.ok(!p.includes('R'), 'reasoning is not part of the template')
}

// Replies.
{
  const r = q.parseQwenReply('Looking.\n<tool_call>\n{"name": "find_sdk_function", "arguments": {"need": "vibrate"}}\n</tool_call>')
  assert.equal(r.content, 'Looking.')
  assert.equal(r.toolCalls.length, 1)
  assert.equal(r.toolCalls[0].name, 'find_sdk_function')
  assert.deepEqual(JSON.parse(r.toolCalls[0].arguments), {need: 'vibrate'})
  const plain = q.parseQwenReply('  {"holes": {}}\n')
  assert.equal(plain.content, '  {"holes": {}}\n', 'a reply without calls is kept as written')
  assert.equal(plain.toolCalls.length, 0)
  const broken = q.parseQwenReply('a <tool_call>{nope</tool_call> b')
  assert.equal(broken.toolCalls.length, 0)
  assert.equal(broken.content, 'a <tool_call>{nope</tool_call> b', 'a call that does not parse stays text')
  const unclosed = q.parseQwenReply('<tool_call>\n{"name": "web_search", "arguments": {"query": "q"}}')
  assert.equal(unclosed.toolCalls.length, 1, 'a call cut off at its closing tag is still a call')
}
assert.equal(q.shownSoFar('Hello <tool'), 6)
assert.equal(q.shownSoFar('Hello <tool_call>{"name"'), 6)
assert.equal(q.shownSoFar('a < b'), 5)
assert.equal(q.shownSoFar('x <'), 2)

// Qwen3.5: text trimmed, no default system prompt, the answer opened with an empty think block.
assert.equal(q.renderQwen35Prompt([{role: 'system', content: ' S\n'}, {role: 'user', content: 'U '}], null),
  '<|im_start|>system\nS<|im_end|>\n<|im_start|>user\nU<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n')
assert.equal(q.renderQwen35Prompt([{role: 'user', content: 'U'}], []), '<|im_start|>user\nU<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n')
{
  const tools = [{type: 'function', function: {name: 'web_search', parameters: {type: 'object', properties: {query: {type: 'string'}, n: {type: 'integer'}}}}}]
  const p = q.renderQwen35Prompt([
    {role: 'system', content: 'S'}, {role: 'user', content: 'U'},
    {role: 'assistant', content: '', tool_calls: [{id: 'c1', type: 'function', function: {name: 'web_search', arguments: '{"query": "x", "n": 3, "deep": true, "f": {"a": 1}}'}}]},
    {role: 'tool', tool_call_id: 'c1', content: 'T1'}, {role: 'tool', tool_call_id: 'c2', content: 'T2'}], tools)
  assert.ok(p.startsWith('<|im_start|>system\n# Tools\n\nYou have access to the following functions:\n\n<tools>\n{"type": "function"'))
  assert.ok(p.includes('</IMPORTANT>\n\nS<|im_end|>\n<|im_start|>user\nU<|im_end|>\n'))
  assert.ok(p.includes('<|im_start|>assistant\n<think>\n\n</think>\n\n<tool_call>\n<function=web_search>\n<parameter=query>\nx\n</parameter>\n' +
    '<parameter=n>\n3\n</parameter>\n<parameter=deep>\nTrue\n</parameter>\n<parameter=f>\n{"a": 1}\n</parameter>\n</function>\n</tool_call><|im_end|>\n'),
    'a call after the request: its think block, its arguments as Python prints them')
  assert.ok(p.includes('<|im_start|>user\n<tool_response>\nT1\n</tool_response>\n<tool_response>\nT2\n</tool_response><|im_end|>\n'))
  const r = q.parseQwen35Reply('Looking.\n\n<tool_call>\n<function=web_search>\n<parameter=query>\n42\n</parameter>\n<parameter=n>\n3\n</parameter>\n' +
    '<parameter=deep>\nTrue\n</parameter>\n</function>\n</tool_call>', tools)
  assert.equal(r.content, 'Looking.')
  assert.equal(r.toolCalls.length, 1)
  assert.equal(r.toolCalls[0].name, 'web_search')
  assert.deepEqual(JSON.parse(r.toolCalls[0].arguments), {query: '42', n: 3, deep: true}, 'typed by the tool: a string stays one')
  const multi = q.parseQwen35Reply('<tool_call>\n<function=web_search>\n<parameter=query>\na\nb\n</parameter>\n</function>\n</tool_call>\n' +
    '<tool_call>\n<function=web_search>\n<parameter=query>\nc\n</parameter>\n</function>', tools)
  assert.equal(multi.toolCalls.length, 2, 'two calls, the second cut off at its closing tag')
  assert.equal(JSON.parse(multi.toolCalls[0].arguments).query, 'a\nb', 'a value over several lines')
  const plain = q.parseQwen35Reply('<think>\n\n</think>\n\n  {"holes": {}}\n', null)
  assert.equal(plain.content, '  {"holes": {}}\n', 'an empty think block written anyway is dropped, the rest kept as written')
  const broken = q.parseQwen35Reply('a <tool_call>{"name": "x"}</tool_call> b', tools)
  assert.equal(broken.toolCalls.length, 0)
  assert.equal(broken.content, 'a <tool_call>{"name": "x"}</tool_call> b', 'a block that does not read stays text')
  // Cut by the token limit inside the call: never a call with the arguments written so far (PR #70 review).
  for (const cut of ['<tool_call>\n<function=web_search>\n<parameter=query>\nMercedes',
                     '<tool_call>\n<function=web_search>\n<parameter=query>\nMercedes\n</parameter>\n',
                     '<tool_call>\n<function=web_search>\n<parameter=query>\na\n</parameter>\n<parameter=n>\n3',
                     '<tool_call>\n<function=web_search>\n<parameter=query>\nMercedes\n</function>\n</tool_call>']) {
    const r = q.parseQwen35Reply('Looking.\n\n' + cut, tools)
    assert.equal(r.toolCalls.length, 0, 'an unfinished call is not made: ' + JSON.stringify(cut))
    assert.equal(r.content, 'Looking.\n\n' + cut, 'and stays text')
  }
}
console.log('qwen-template: unit cases pass')

const tuning = process.env.VERA_TUNING_DIR
if (tuning) {
  const py = path.join(tuning, '.venv', 'bin', 'python')
  const limit = process.env.QWEN_TEMPLATE_LIMIT || '0'
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qwen-template-'))
  try {
  const formats = [
    ['qwen2.5', q.renderQwenPrompt, (answer, tools) => q.parseQwenReply(answer)],
    ['qwen3.5', q.renderQwen35Prompt, (answer, tools) => q.parseQwen35Reply(answer, tools)],
  ]
  for (const [name, render, parse] of formats) {
    const template = path.join(__dirname, 'fixtures', name + '-chat-template.jinja')
    for (const split of ['validation', 'test']) {
      const src = path.join(tuning, 'data', 'v1', split + '.jsonl')
      const dst = path.join(tmp, name + '-' + split + '.jsonl')
      execFileSync(py, ['-I', path.join(__dirname, 'qwen-template-render.py'), template, src, dst, limit], {stdio: 'inherit'})
      let n = 0, withTools = 0, withCalls = 0, answersWithCalls = 0
      for (const line of fs.readFileSync(dst, 'utf8').split('\n')) {
        if (!line) continue
        const row = JSON.parse(line)
        const mine = render(row.messages, row.tools)
        if (mine !== row.prompt) {
          let i = 0
          while (i < mine.length && mine[i] === row.prompt[i]) i++
          assert.fail(name + ' ' + split + ' example ' + n + ' differs at ' + i + ':\n mine: ' + JSON.stringify(mine.slice(i - 40, i + 60)) +
            '\n hf:   ' + JSON.stringify(row.prompt.slice(i - 40, i + 60)))
        }
        // The answer the model was trained to write reads back as the calls and text it was rendered from.
        assert.equal(typeof row.answer, 'string', name + ' ' + split + ' example ' + n + ': the prompt begins its whole render')
        const want = row.last.tool_calls || []
        const got = parse(row.answer, row.tools)
        assert.equal(got.toolCalls.length, want.length, name + ' ' + split + ' example ' + n + ': calls read back')
        for (let c = 0; c < want.length; c++) {
          const args = typeof want[c].function.arguments === 'string' ? JSON.parse(want[c].function.arguments) : want[c].function.arguments
          assert.equal(got.toolCalls[c].name, want[c].function.name)
          assert.deepEqual(JSON.parse(got.toolCalls[c].arguments), args, name + ' ' + split + ' example ' + n + ' call ' + c)
        }
        if (want.length > 0) answersWithCalls++
        n++
        if (row.tools) withTools++
        if (row.messages.some(m => m.tool_calls)) withCalls++
      }
      console.log('qwen-template: ' + name + ' ' + split + ': ' + n + ' examples the same as transformers renders them (' +
        withTools + ' with tools, ' + withCalls + ' with tool calls in the history, ' + answersWithCalls +
        ' answers with calls read back)')
    }
  }
  } finally {
    try { fs.rmSync(tmp, {recursive: true, force: true}) } catch (_) {}
  }
}
