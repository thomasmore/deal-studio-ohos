// Two things a program can do while it runs that it could not before: ask the model for words written from what the person entered
// (Vera.Ask.text, VeraAsk.ets), and show a notification (VeraNotifySdk.ets). No network: the model is not reached without a key.
'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const ask = loadVera('VeraAsk')
const {compileVeraSource} = loadVera('VeraCompiler')
const {sdkContract} = loadVera('VeraSdkContracts')
const {isSdkTargetImplemented} = loadVera('VeraSdkBackend')

// The compiler lets the app's own function through.
const program = target => `import * as ui from "std/ui"
import * as sdk from "std/sdk"
class AppState { text: string; }
function init(): AppState { return {text: ""}; }
function go(state: AppState, ignored: number): AppState { sdk.call("${target}", ["prompt", "two dinners from spinach and eggs", "maxWords", "60"], "onText"); return state; }
function onText(state: AppState, value: string): AppState { return {text: value}; }
function view(state: AppState): ui.View { return ui.Column("default", [ui.Button("primary", "Ideas", "go", 0, true), ui.Text("body", state.text)]); }
`
compileVeraSource(program(ask.ASK_TARGET))
assert.ok(isSdkTargetImplemented(ask.ASK_TARGET))

// No key, no call; an empty prompt is refused before anything else.
;(async () => {
  ask.resetAsk()
  assert.equal(await ask.askText(new Map([['prompt', '']])), 'error: nothing was asked')
  assert.equal(await ask.askText(new Map([['prompt', 'two dinners']])), 'error: no model key on this phone')

  // Uncached prompts count against the limit; an immediate repeat does not.
  const {settings} = loadVera('SettingsStore')
  settings.hasApiKey = () => true
  settings.getApiKey = () => 'k'
  settings.getBaseUrl = () => 'https://api.openai.com/v1'
  settings.getCloudModel = () => 'gpt-4o'
  let request
  let modelCalls = 0
  globalThis.__veraHttp = () => {
    let receive = () => {}
    return {on(_event, callback) { if (_event === 'dataReceive') receive = callback }, off() {}, destroy() {},
      requestInStream: async (_url, options) => {
        modelCalls++
        request = options
        if ('enable_thinking' in JSON.parse(options.extraData)) return 400
        const data = 'data: ' + JSON.stringify({choices: [{delta: {content: '  Three ideas.  '}, finish_reason: 'stop'}],
          usage: {prompt_tokens: 3, completion_tokens: 2}}) + '\n\ndata: [DONE]\n\n'
        const bytes = Buffer.from(data)
        receive(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))
        return 200
      }}
  }
  const realNow = Date.now
  const start = realNow()
  let now = start
  Date.now = () => now
  try {
    const askFor = i => ask.askText(new Map([['prompt', `Ideas for prompt ${i}`], ['maxWords', '20']]))
    assert.equal(await askFor(0), 'Three ideas.')
    const askBody = JSON.parse(request.extraData)
    assert.deepEqual([request.connectTimeout, request.readTimeout, askBody.stream, askBody.temperature, askBody.max_tokens, askBody.thinking, askBody.enable_thinking],
      [5000, 30000, true, 0.7, 90, undefined, undefined])
    assert.equal(await askFor(0), 'Three ideas.')
    for (let i = 1; i < 6; i++) {
      now++
      assert.equal(await askFor(i), 'Three ideas.')
    }
    now = start + 59999
    assert.equal(await askFor(6), 'error: asked too often, try again in a minute')
    assert.equal(modelCalls, 6, 'neither the cached answer nor the rejected call reached the model')
    now++
    assert.equal(await askFor(6), 'Three ideas.', 'the oldest request leaves the rolling window after one minute')
    assert.equal(modelCalls, 7)
  } finally { Date.now = realNow }

  // The notification functions have contracts find_sdk_function shows, with a complete call to copy.
  for (const target of ['NotificationKit.notificationManager.publish',
    'NotificationKit.notificationManager.requestEnableNotification']) {
    const c = sdkContract(target)
    assert.ok(c !== undefined, target)
    assert.match(c.call, new RegExp('sdk\\.call\\("' + target.replace(/\./g, '\\.') + '"'))
    assert.ok(isSdkTargetImplemented(target), target)
  }
  // A reminder at a later time is not offered: this phone gives the app none (VeraNotifySdk.ets).
  assert.ok(!isSdkTargetImplemented('BackgroundTasksKit.reminderAgentManager.publishReminder'))
  console.log('ask-notify-check: ok')
})().catch(e => { console.error(e); process.exit(1) })
