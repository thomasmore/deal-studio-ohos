// Export the widget graphics examples as host-rendered SVGs.
'use strict'
const fs = require('node:fs')
const path = require('node:path')

const [outputDir, ...extra] = process.argv.slice(2)
if (!outputDir || outputDir.startsWith('-') || extra.length) {
  console.error('usage: node tools/vera-harness/gfx-proofs.js OUTPUT_DIR')
  process.exit(2)
}

const {renderRichWidget, renderBubbleWidget} = require('./gfx-widget-proof')
const proofs = [
  ['widget-rich.svg', renderRichWidget(300).svg],
  ['widget-bubbles.svg', renderBubbleWidget().svg],
]
const dest = path.resolve(outputDir)
fs.mkdirSync(dest, {recursive: true})
for (const [file, svg] of proofs) {
  const output = path.join(dest, file)
  fs.writeFileSync(output, svg)
  console.log(output)
}
