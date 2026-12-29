// The line find_intent_function gives a model to copy (VeraIntentIndex.ets's intentCallHint): a celia or registry intent's
// required parameters written in as "name", "<kind>" pairs, never an empty list for an intent that needs one. No device.
//
//   node tools/vera-harness/intent-call-hint-check.js
//   VERA_PHONE_FILES=DIR node tools/vera-harness/intent-call-hint-check.js   # also every intent of a real phone: DIR holds
//                                                                            # intent-registry.json (host-lookup.js)
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const phoneFiles = process.env.VERA_PHONE_FILES || ''
if (phoneFiles.length > 0) {
  // Stand-ins registered before the first loadVera: the rawfiles, and the phone's own registry answer.
  const registry = JSON.parse(fs.readFileSync(path.join(phoneFiles, 'intent-registry.json'), 'utf8'))
  const rawfile = path.join(__dirname, '../../entry/src/main/resources/rawfile')
  globalThis.__veraModules = Object.assign(globalThis.__veraModules || {}, {
    '@kit.LocalizationKit': {resourceManager: {}},
    '@kit.AbilityKit': {insightIntentDriver: {GetInsightIntentFlag: {GET_FULL_INSIGHT_INTENT: 1, GET_SUMMARY_INSIGHT_INTENT: 2},
      getAllInsightIntentInfo: async () => registry}},
  })
  globalThis.__intentCallHintRawfile = rawfile
}

const {loadVera} = require('./source-loader')
const reg = loadVera('VeraIntentRegistry')
const index = loadVera('VeraIntentIndex')
const celia = loadVera('VeraCeliaIntentIndex')

let checks = 0
const check = (name, fn) => { fn(); checks++ }
const param = (name, kind) => Object.assign(new reg.CallParam(), {name, kind})

check('nothing required: an empty list', () =>
  assert.equal(index.intentCallHint('a/b/C/D', [], 'background'), 'sdk.call("a/b/C/D", [], "yourHandlerName", "background")'))
check('one required', () =>
  assert.equal(index.intentCallHint('a/b/C/D', [param('appBundleName', 'string')], 'foreground'),
    'sdk.call("a/b/C/D", ["appBundleName", "<string>"], "yourHandlerName", "foreground")'))
check('two required, in order', () =>
  assert.equal(index.intentCallHint('a/b/C/D', [param('contactId', 'string'), param('count', 'number')], 'foreground'),
    'sdk.call("a/b/C/D", ["contactId", "<string>", "count", "<number>"], "yourHandlerName", "foreground")'))

// A registry entry and a celia entry, as allEntries builds them.
function registryEntry(bundle, intentName, modes, required) {
  return Object.assign(new reg.RegistryEntry(), {target: bundle + '/entry/EntryAbility/' + intentName, bundle, intentName,
    modes, domain: 'system', params: required.map(p => p.name).concat(['note']), paramHints: [], required, words: ''})
}
const contacts = registryEntry('com.example.contacts', 'SendMessage', 'foreground', [param('contactId', 'string')])
const settings = registryEntry('com.example.settings', 'EnterAppPage', 'background foreground', [])
const plain = registryEntry('com.example.torch', 'OpenTorch', 'background', [])
if (phoneFiles.length === 0) { reg.registryEntries = () => [contacts, settings, plain] }
const celiaRow = celia.parseCeliaIntentIndex(JSON.stringify({
  'com.example.settings/EnterAppPage': {
    tool: 'enterAppPage', summary: 'Opens the settings page of a chosen app.', params: [
      {name: 'app', platformName: 'appBundleName', kind: 'string', values: [], required: true, description: 'the app'},
      {name: 'tab', platformName: 'tab', kind: '', values: [], required: true, description: ''},
      {name: 'hint', platformName: 'hint', kind: 'string', values: [], required: false, description: ''}]}}))[0]

if (phoneFiles.length === 0) {
  celia.celiaIntentIndexEntries = () => [celiaRow]
  const entries = index.allEntries()
  const byLabel = new Map(entries.map(e => [e.label, e]))
  check('a registry intent writes its required parameter in', () => assert.equal(byLabel.get('SendMessage').callHint,
    'sdk.call("com.example.contacts/entry/EntryAbility/SendMessage", ["contactId", "<string>"], "yourHandlerName", "foreground")'))
  check('a registry intent without one keeps an empty list', () => assert.equal(byLabel.get('OpenTorch').callHint,
    'sdk.call("com.example.torch/entry/EntryAbility/OpenTorch", [], "yourHandlerName", "background")'))
  check('a celia intent: its platform names, its kinds ("any" when none), not the optional one', () =>
    assert.equal(byLabel.get('enterAppPage').callHint, 'sdk.call("com.example.settings/entry/EntryAbility/EnterAppPage", ' +
      '["appBundleName", "<string>", "tab", "<any>"], "yourHandlerName", "background")'))
  check('the celia intent replaces the registry one', () => assert.equal(byLabel.has('EnterAppPage'), false))
}

;(async () => {
  if (phoneFiles.length > 0) {
    // The indexes as the phone reads them, the rawfiles from the repo.
    const rawfile = globalThis.__intentCallHintRawfile
    const mgr = {async getRawFileContent(name) { return new Uint8Array(fs.readFileSync(path.join(rawfile, name))) }}
    await loadVera('VeraDiscovery').loadDiscovery('/files', mgr)
    const entries = index.allEntries().filter(e => e.kind === 'celia' || e.kind === 'raw')
    let filled = 0
    let schemaRequired = 0
    for (const e of entries) {
      // What the description says is required: "parameters -- name: kind ... (required); name: ...".
      const at = e.description.indexOf('parameters -- ')
      const said = at < 0 ? [] : e.description.substring(at + 'parameters -- '.length).split(/; (?=[A-Za-z_][A-Za-z0-9_.]*: )/)
        .filter(s => s.includes('(required)')).map(s => s.substring(0, s.indexOf(':')))
      const m = /^sdk\.call\("([^"]+)", \[(.*)\], "yourHandlerName", "(background|foreground)"\)$/.exec(e.callHint)
      assert.ok(m, e.label + ': a call line of the expected shape: ' + e.callHint)
      const written = m[2].length === 0 ? [] : [...m[2].matchAll(/"([^"]+)", "<[^"]*>"/g)].map(x => x[1])
      assert.equal(m[1], e.name, e.label + ': the call names the intent\'s own target')
      assert.deepEqual(written, said, e.label + ': the call writes in exactly what the description marks required')
      if (written.length > 0) filled++
      schemaRequired += said.length
    }
    console.log('intent-call-hint-check: ' + entries.length + ' celia and registry intents of the phone, ' + filled +
      ' with required parameters written in (' + schemaRequired + ' parameters)')
    checks++
  }
  console.log('intent-call-hint-check: ' + checks + ' ok')
})().catch(e => { console.error(e); process.exit(1) })
