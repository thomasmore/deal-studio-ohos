// Render the same widget examples for in-memory checks and optional proof images.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const {loadVera} = require('./source-loader')
const {createRecorder} = require('./gfx-svg')
const {compileVeraSource} = loadVera('VeraCompiler')
const {VirtualMachine, deserializeVbc2} = loadVera('VeraInterpreter')
const {UiHostEnvironment} = loadVera('VeraUi')
const {decodeGfx, paintGfx} = loadVera('VeraGfx')
const {resolveTheme} = loadVera('VeraTheme')

function render(example, entry, size, units) {
  const source = fs.readFileSync(path.join(__dirname, 'examples', example + '.vera'), 'utf8')
  const {vbc2} = compileVeraSource(source)
  const vm = new VirtualMachine(deserializeVbc2(vbc2), new UiHostEnvironment())
  const ops = decodeGfx(vm.execute(entry, [vm.execute('init')]))
  const recorder = createRecorder(size, size)
  paintGfx(recorder.ctx, ops, resolveTheme('clean', '', false), size, size, units, units)
  return {ops, svg: recorder.svg()}
}

const renderRichWidget = (size = 100) => render('widget-rich', 'scene', size, 100)
const renderBubbleWidget = () => render('widget-bubbles', 'sheet', 360, 120)

module.exports = {renderRichWidget, renderBubbleWidget}
