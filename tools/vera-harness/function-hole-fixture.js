'use strict'
// Historical two-string text fixtures only; production contracts contain no fixture adapters.
const {loadVera} = require('./source-loader')
const {FakeInferenceServer: HttpInferenceServer} = require('./source-loader')
const {createCodeRequestHandler} = loadVera('codewriter/CodeRequestHandlers')
function functionHoleFixtureWriter(ask) {
  return createCodeRequestHandler(new HttpInferenceServer(async (prefix, options) => {
    if (prefix.messages.length !== 2 || options.tools.length > 0) throw Error('Expected system/user function-hole fixture')
    return {text: await ask(prefix.messages[0].content, prefix.messages[1].content), finishReason: ''}
  }))
}
module.exports = {functionHoleFixtureWriter}
