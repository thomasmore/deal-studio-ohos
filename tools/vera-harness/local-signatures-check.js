// The signatures the on-device model is shown for a request (LocalSignatures.ets): what a block holds, where it goes, what it
// leaves out, and that the compiler accepts the shown lines. No device.
//
//   node tools/vera-harness/local-signatures-check.js
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {loadVera} = require('./source-loader')
const S = loadVera('codewriter/local/LocalSignatures')
const P = loadVera('codewriter/local/LocalPrompt')
const {CATALOG} = loadVera('VeraUiCatalog')
const {compileVeraSource} = loadVera('VeraCompiler')
let checks = 0
const check = (what, body) => { body(); checks++ }

const BLOCK_HEAD = 'Constructors and functions for this (arguments in order; those in [] may be left off at the end):'
const REPAIR_HEAD = 'Signatures of what the failure names:'
const indexJson = (names, requests) => JSON.stringify({version: 'v', names, requests})
function apply(index, system, user) {
  S.localSignatures.setRequestIndexText(index)
  const messages = [{role: 'system', content: system}, {role: 'user', content: user}]
  const out = S.localSignatures.withSignatures(messages)
  return out === messages ? user : out[1].content
}
function blockLines(content, head = BLOCK_HEAD) {
  const at = content.indexOf(head)
  if (at < 0) return []
  const rest = content.substring(at + head.length)
  const end = rest.indexOf('\n\n')
  const block = end >= 0 ? rest.substring(0, end) : rest
  return block.split('\n').map(line => line.trim()).filter(line => line.length > 0)
}
function shownNames(content) {
  return blockLines(content).map(line => {
    const m = line.match(/^((?:ui|math|strings|time)\.[A-Za-z0-9]+)\(/)
    return m ? m[1] : ''
  }).filter(name => name.length > 0)
}

check('every component has a line', () => {
  const names = CATALOG.map(c => 'ui.' + c.name)
  for (let i = 0; i < names.length; i += 20) {
    const batch = names.slice(i, i + 20)
    const content = apply(indexJson(batch, [['needle', batch.map((_, n) => n)]]), P.EDIT_SYSTEM,
      'The program:\nx\n\nThe change asked for now: needle')
    const lines = blockLines(content)
    for (const name of batch) assert.ok(lines.some(line => line.startsWith(name + '(')), name)
  }
})

check('a std function\'s arguments are named and compile as shown', () => {
  const content = apply(indexJson(['math.randomBelow'], [['needle', [0]]]), P.EDIT_SYSTEM,
    'The program:\nx\n\nThe change asked for now: needle')
  assert.ok(blockLines(content).some(line => line === 'math.randomBelow(seed: number, n: number): number'))
  const program = args => '@jsonable\nclass AppState { n: number; }\nfunction init(): AppState { return {n: 0}; }\n' +
    'function view(state: AppState): ui.View {\n  math.randomBelow' + args + ';\n  return ui.AppTheme("clean", "", [ui.Text("body", "x")]);\n}\n'
  compileVeraSource(program('(1, 2)'))
  assert.throws(() => compileVeraSource(program('(1)')), undefined, 'math.randomBelow')
})

const index = indexJson(['ui.Button', 'ui.TextField', 'math.floor', 'ui.Text', 'ui.Nothing'], [
  ['let me edit an entry', [1, 0], 'a'], ['show the total', [3, 2], 'b'],
  ['add a button to edit entries', [0], 'a'], ['show totals per day', [3], 'c']])
const edit = 'The program:\nimport * as ui from "std/ui"\nfunction view(state: AppState): ui.View { return ui.Text("body", "x"); }\n\nIt was made for: a log\n\n' +
  'The change asked for now: Let me edit an entry\n\nMake the change asked for, and nothing else'

check('the block comes before the change, with the names the request most resembles', () => {
  const content = apply(index, P.EDIT_SYSTEM, edit)
  assert.ok(content.indexOf(BLOCK_HEAD) > content.indexOf('function view'))
  assert.ok(content.indexOf(BLOCK_HEAD) < content.indexOf('The change asked for now'))
  assert.equal(content.split(BLOCK_HEAD).length, 2)
  assert.deepEqual(shownNames(content).sort(), ['ui.Button', 'ui.TextField'])
})

check('names the program already shows are left out', () => {
  const user = 'The program:\nui.Button("x")\n\nThe change asked for now: let me edit an entry'
  const content = apply(index, P.EDIT_SYSTEM, user)
  assert.deepEqual(shownNames(content), ['ui.TextField'])
})

check('no word in common leaves the request as it was', () => {
  const user = 'The program:\nx\n\nThe change asked for now: zzz'
  assert.equal(apply(index, P.EDIT_SYSTEM, user), user)
})

const section = 'Request: a log\n\nThe section must do:\n- let me edit an entry\n\nThe program so far, which the section joins (do not repeat it):\nfunction x(): void {}'
const sectionIndex = indexJson(['ui.Button', 'ui.TextField', 'ui.Divider'], [['let me edit an entry', [1, 0]]])
check('a section gets the block before the program, and a repair keeps it and adds the failure\'s name after it', () => {
  const system = 'Now you do not write a whole program. You add ONE section to a VERA-L program'
  const first = apply(sectionIndex, system, section)
  const again = apply(sectionIndex, system, section + '\n\nYour section:\n<view>\nui.Button(1)\n</view>\n\nIt failed:\n1:1 E2036 expected 5 arguments\n    line 1: ui.Divider(1)\n\nMend your section by edits')
  assert.ok(first.indexOf(BLOCK_HEAD) >= 0 && first.indexOf(BLOCK_HEAD) < first.indexOf('The program so far'))
  const head = first.slice(0, first.indexOf('The program so far'))
  assert.ok(again.startsWith(head))
  const repaired = blockLines(again, REPAIR_HEAD)
  assert.ok(repaired.some(line => line.startsWith('ui.Divider(')))
  assert.ok(!repaired.some(line => line.startsWith('ui.Button(')))
  assert.ok(again.endsWith(repaired[repaired.length - 1]))
})

check('a program repair shows the failure\'s name even when the program itself calls it', () => {
  const user = 'The program:\nui.Text(1)\n\nRequest: a log\n\nThe change: edit an entry\n\nThe program above is your previous attempt and it failed validation:\n' +
    '1:1 E2036 expected 2 arguments, found 1\n    1 | ui.Text(1)\n          ^\n\nRepair the failed source'
  const content = apply(indexJson(['ui.Button', 'ui.TextField', 'ui.Text'], [['edit an entry', [1, 0]]]), P.EDIT_SYSTEM, user)
  assert.ok(content.indexOf(BLOCK_HEAD) < content.indexOf('\n\nRequest: a log'))
  const repaired = blockLines(content, REPAIR_HEAD)
  assert.deepEqual(repaired.map(line => line.split('(')[0]), ['ui.Text'])
})

check('a chat, widget or plan request carries no index block', () => {
  for (const system of ['You are the assistant in a phone chat.', 'UI constructors (all return ui.View):', 'You turn a request for a small phone app into a JSON plan']) {
    const user = 'The change asked for now: let me edit an entry'
    assert.equal(apply(index, system, user), user)
  }
})

check('withSignatures leaves what it is given alone without an index', () => {
  S.localSignatures.setRequestIndexText('')
  const messages = [{role: 'system', content: P.EDIT_SYSTEM}, {role: 'user', content: edit}]
  assert.equal(S.localSignatures.withSignatures(messages), messages)
  S.localSignatures.setRequestIndexText(index)
  assert.notEqual(S.localSignatures.withSignatures(messages)[1].content, edit)
  assert.equal(messages[1].content, edit)
})

check('the phone\'s index: the shipped rows are valid and a lookup works', () => {
  const file = path.join(__dirname, '../../entry/src/main/resources/rawfile/local-requests.json')
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.ok(raw.requests.every(r => r.length === 2))
  const query = raw.requests[0][0]
  const user = 'The program:\nx\n\nThe change asked for now: ' + query
  const started = Date.now()
  let content = ''
  for (let i = 0; i < 20; i++) content = apply(fs.readFileSync(file, 'utf8'), P.EDIT_SYSTEM, user)
  assert.ok(content.includes(BLOCK_HEAD))
  console.log('   one lookup ' + ((Date.now() - started) / 20).toFixed(1) + ' ms, ' + raw.requests.length + ' requests')
})

check('a broken index leaves requests as they were', () => {
  const messages = [{role: 'system', content: P.EDIT_SYSTEM}, {role: 'user', content: edit}]
  S.localSignatures.setRequestIndexText('{"version":"v","names":["ui.Button"],"requests":[["let me edit an entry",[0]]]}')
  assert.ok(S.localSignatures.withSignatures(messages)[1].content.includes('ui.Button('))
  const warn = console.warn
  console.warn = () => {}
  S.localSignatures.setRequestIndexText('not json')
  assert.equal(S.localSignatures.withSignatures(messages), messages)
  console.warn = warn
})
console.log('local-signatures-check: ' + checks + ' ok')
