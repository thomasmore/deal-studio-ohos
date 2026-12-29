'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')

async function unsupportedKinds({kinds, modulePath}) {
  const {supportsKind} = await import(modulePath)
  return kinds.filter(kind => !supportsKind(kind)).sort()
}

async function checkCatalog(page) {
  const kinds = loadVera('VeraUiCatalog').catalogKinds()
  const unsupported = page
    ? await page.evaluate(unsupportedKinds, {kinds, modulePath: '/runner.js'})
    : await unsupportedKinds({kinds, modulePath: '../vera-playground/public/renderer.mjs'})
  assert.deepEqual(unsupported, ['camera', 'world'], 'Browser renderer coverage changed')
}

if (require.main === module) {
  checkCatalog().catch(error => {
    console.error(error)
    process.exitCode = 1
  })
}
module.exports = {checkCatalog}
