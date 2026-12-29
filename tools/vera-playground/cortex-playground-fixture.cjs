'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

// Layer the Playground checks over the offline provider preload in cortex-check.js.
if (process.argv[1] === path.resolve(__dirname, '../vera-harness/agent-run.js')) {
  const args = process.argv.slice(2)
  const output = args[args.indexOf('-o') + 1]
  const log = step => fs.appendFileSync(path.join(output, 'playground-child.log'), step + '\n')
  log('started')
  assert.equal(process.env.TYPESAFE_API_KEY, '')
  assert.equal(process.env.VERA_SELECTOR, 'cortex')

  const mockFetch = global.fetch
  global.fetch = async (url, options) => {
    assert.equal(url, 'https://devagent.example/v1/chat/completions', 'Playground may only call DevAgent')
    const system = JSON.parse(options.body).messages[0].content
    if (system.includes('decision backend')) {
      log('selector')
      if (process.env.VERA_PLAYGROUND_CRASH === '1') process.exit(1)
      return mockFetch(url, options)
    }
    const reply = await mockFetch(url, options)
    if (system.endsWith('Return only a JSON object.') && reply.ok) log('plan')
    return reply
  }
}
