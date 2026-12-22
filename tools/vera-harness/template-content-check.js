// List parameters: expandListRows on good, partial and hostile answers, then fillSectionsContent with a
// canned model reply all the way through composeProgram and compileVeraSource. No network.
'use strict'
const assert = require('node:assert/strict')
const {loadVera} = require('./source-loader')
const {fragments} = loadVera('VeraTemplates')
const {blockDefaults, expandListRows, fillSectionsContent} = loadVera('VeraTemplateContent')
const {composeProgram} = loadVera('VeraSectionCompose')
const {compileVeraSource} = loadVera('VeraCompiler')
const {ModelGateway, ModelSettings} = loadVera('harness/model/ModelGateway')
const {SettingsStore} = loadVera('SettingsStore')
function fakeGateway(reply) {
  globalThis.__veraHttp = () => {
    const client = {data: null, on(event, callback) { if (event === 'dataReceive') client.data = callback }, off() {}, destroy() {}}
    client.requestInStream = async (_url, options) => {
      const body = JSON.parse(options.extraData)
      const text = await reply(body.messages, {maxOutputTokens: body.max_tokens, thinking: body.thinking !== undefined})
      if (text === null) return 500
      const payload = 'data: ' + JSON.stringify({choices: [{delta: {content: text}, finish_reason: 'stop'}], usage: {prompt_tokens: 4, completion_tokens: 2}}) +
        '\n\ndata: [DONE]\n\n'
      const bytes = Buffer.from(payload)
      client.data(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))
      return 200
    }
    return client
  }
  const store = new SettingsStore()
  store.setBaseUrl('https://fixture.invalid')
  store.setApiKey('k')
  store.setModel('m')
  return new ModelGateway(new ModelSettings(store))
}
const withDefaults = (kinds, instanceValues) => kinds.map((kind, i) => new Map([...blockDefaults(kind), ...instanceValues[i]]))
const list = (kind, key) => fragments().find(f => f.kind === kind).listFields.find(l => l.key === key)

// --- expandListRows
const items = list('checklist', 'items')
let r = expandListRows([['Milk', '2 L'], ['Eggs', '12'], ['Bread']], items)
assert.equal(r.rows, 3); assert.equal(r.note, 'items=3')
assert.match(r.text, /label: "Milk", detail: "2 L", done: false/); assert.match(r.text, /label: "Bread", detail: "", done: false/)
r = expandListRows(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], items)
assert.equal(r.rows, 8, 'cut to maxRows')
r = expandListRows([['x', 'y'], [], 5, null, ['  ', 'z']], items)
assert.equal(r.rows, 1); assert.match(r.note, /short/)
r = expandListRows('not a list', items); assert.match(r.note, /default\(bad shape\)/); assert.equal(r.rows, 3)
r = expandListRows(undefined, items); assert.match(r.note, /default\(missing\)/)
r = expandListRows([['He said "hi" \\ {1} __TOKEN__', '{0}']], items)
assert.doesNotMatch(r.text, /\{[01]\}/, 'braces cannot look like a placeholder'); assert.doesNotMatch(r.text, /__TOKEN__/)
assert.match(r.text, /\\"hi\\"/); assert.match(r.text, /\\\\/)
r = expandListRows([['a'.repeat(100), 'b'.repeat(100)]], items)
assert.ok(r.text.includes('"' + 'a'.repeat(28) + '"') && r.text.includes('"' + 'b'.repeat(20) + '"'), 'column caps')
const table = list('data_table', 'rows')
r = expandListRows([['W', 4, 2.5], ['G', '85', '$4']], table)
assert.equal(r.rows, 2); assert.match(r.text, /ui\.TableRow\("default", \["W", "4", "2\.5"\]\)/)

// --- through the model call, compose and compile
const reply = JSON.stringify({
  title: 'Trip day', section1_tl_title: 'Day plan',
  section1_steps: [['Breakfast', '08:00'], ['Museum', '10:00'], ['Lunch', '13:00'], ['Train', '16:30'], ['Dinner', '19:00']],
  section2_items: [['Passport', ''], ['Charger', 'USB-C'], ['Tickets', '2']],
})
;(async () => {
  const kinds = ['timeline', 'checklist']
  const filled = await fillSectionsContent(kinds, 'trip day', '', null, undefined, fakeGateway(async (messages, options) => {
    const [system, prompt] = messages.map(m => m.content)
    assert.match(system, /section1_steps/); assert.match(system, /section2_items/)
    assert.equal(prompt, 'trip day'); assert.equal(options.maxOutputTokens, 540)
    return reply
  }))
  assert.match(filled.note, /s1_steps=5/); assert.match(filled.note, /s2_items=3/)
  const globals = new Map([['__THEME__', 'clean'], ['__HEADER_STYLE__', 'default'], ['__BANNER_SECTION__', 'hide'], ...filled.globalValues])
  const source = composeProgram(kinds, globals, withDefaults(kinds, filled.instanceValues))
  assert.match(source, /Trip day/)
  assert.match(source, /"Museum", "", "10:00"/); assert.match(source, /label: "Charger", detail: "USB-C"/)
  compileVeraSource(source)
  // a model that answers nothing still yields a program that compiles
  const defaults = ['search_list', 'data_table', 'timeline', 'checklist']
  const empty = await fillSectionsContent(defaults, 'x', '', null, undefined, fakeGateway(async () => null))
  assert.match(empty.note, /no response/)
  compileVeraSource(composeProgram(defaults, empty.globalValues, withDefaults(defaults, empty.instanceValues)))

  // Numeric fields accept both JSON numbers and text; invalid input keeps the adapter's default.
  const interval = await fillSectionsContent(['interval_timer'], 'short intervals', '', null, undefined, fakeGateway(async () =>
    JSON.stringify({section1_work_seconds: 90, section1_rest_seconds: '30', section1_rounds: 'not a number'})))
  const values = withDefaults(['interval_timer'], interval.instanceValues)[0]
  assert.equal(values.get('__WORK_SECONDS_IDX__'), '90')
  assert.equal(values.get('__REST_SECONDS_IDX__'), '30')
  assert.equal(values.get('__ROUNDS_IDX__'), blockDefaults('interval_timer').get('__ROUNDS_IDX__'))
  compileVeraSource(composeProgram(['interval_timer'], interval.globalValues, [values]))
  console.log('template-content-check: ok')
})().catch(e => { console.error(e.diagnostics ? e.diagnostics.map(d => d.message).join('\n') : e); process.exit(1) })
