// Saved catalogue records rebuild the original program, including layout, values and hole bodies. No network.
'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const C = loadVera('VeraComposition')
const {blockDefaults} = loadVera('VeraTemplateContent')
const {compileVeraSource} = loadVera('VeraCompiler')
const {smokeRun} = loadVera('VeraSmoke')

const finished = 'return pick + 7;'

// The saved v1 shape predates literal fragments. Read it directly, not just through this writer.
const saved = {
  v: 1,
  layout: 'stack',
  prompt: 'tea',
  globals: {__TITLE__: 'Tea'},
  blocks: ['checklist', 'timer'].map(kind => ({
    kind,
    values: Object.fromEntries(blockDefaults(kind)),
    holes: kind === 'timer' ? {whenFinished: finished} : {},
  })),
}
const c = C.compositionFromJson(JSON.stringify(saved))
assert.ok(c)
assert.deepEqual(c.kinds(), ['checklist', 'timer'])
assert.deepEqual(JSON.parse(C.compositionToJson(c)), saved)
const source = C.composeFrom(c)
assert.match(source, /\/\/@hole whenFinished2 begin\s+return pick \+ 7;/)
assert.equal(smokeRun(compileVeraSource(source)), '')
assert.ok(C.rebuilds(c, source))
assert.equal(C.rebuilds(c, source + '\n// changed source'), false)

const copy = c.copy()
assert.equal(C.composeFrom(copy), source)
assert.equal(C.compositionToJson(copy), C.compositionToJson(c))
copy.globals.set('__TITLE__', 'More tea')
const token = Object.keys(saved.blocks[1].values)[0]
assert.ok(token)
copy.blocks[1].values.set(token, 'changed')
copy.blocks[1].holes.set('whenFinished', 'return 0;')
assert.deepEqual(JSON.parse(C.compositionToJson(c)), saved, 'mutating copied maps leaves the saved record alone')
assert.notEqual(C.composeFrom(copy), source)

const stack = C.compositionFromJson(JSON.stringify({v: 1, blocks: [{kind: 'checklist'}]}))
assert.ok(stack)
assert.equal(stack.layout, 'stack')
assert.deepEqual(stack.kinds(), ['checklist'])
assert.equal(C.compositionFromJson('nonsense'), null)
assert.equal(C.compositionFromJson(''), null)
assert.equal(C.compositionFromJson(JSON.stringify({...saved, blocks: []})), null)
assert.equal(C.compositionFromJson(JSON.stringify(saved).replace('timer', 'no_such_kind')), null)
console.log('composition-check ok')
