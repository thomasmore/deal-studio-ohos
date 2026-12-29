'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const modeNames = ['VERA_WRITER', 'VERA_SELECTOR', 'VERA_DEVAGENT_MODEL']
const cortexNames = ['DEVAGENT_BASE_URL', 'DEVAGENT_API_KEY']
const deepSeekNames = ['ARKESTR_API_KEY', 'DEEPSEEK_API_KEY']
const fileNames = new Set([...modeNames, ...cortexNames, ...deepSeekNames, 'TYPESAFE_API_KEY'])
// Playground children receive the resolved settings, including intentionally empty values.
const resolvedHostEnv = 'VERA_HOST_ENV_RESOLVED'

function readHostEnv(names, fromFile = true) {
  const env = Object.fromEntries(names.map(name => [name, process.env[name] || '']))
  if (!fromFile) return env
  const needed = new Set(names.filter(name => fileNames.has(name) && !env[name]))
  if (!needed.size) return env
  let data
  try { data = fs.readFileSync(path.join(os.homedir(), '.env'), 'utf8') }
  catch (error) {
    if (error.code === 'ENOENT') return env
    throw Object.assign(Error('Cannot read service credentials'), {code: 'VERA_HOST_ENV_READ'})
  }
  // Parse only allowlisted assignments, with no expansion or shell evaluation.
  // Preserve whitespace after '=' to distinguish a comment from a literal leading '#'.
  for (const line of data.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z_]+)\s*=(.*?)\s*$/)
    if (!match || !needed.has(match[1])) continue
    const [, name, rawValue] = match
    let value = rawValue.trimStart()
    if (value.startsWith('"') || value.startsWith("'")) {
      const quote = value[0], end = value.indexOf(quote, 1)
      if (end < 0 || !/^\s*(?:#.*)?$/.test(value.slice(end + 1))) {
        // Let the role's validator reject a malformed setting without carrying its text.
        if (modeNames.includes(name)) env[name] = '<invalid quoting>'
        continue
      }
      value = value.slice(1, end)
    } else value = rawValue.replace(/\s+#.*$/, '').trim()
    if (value) env[name] = value
  }
  return env
}

const isSelectorMode = mode => mode === 'cloud' || mode === 'local' || mode === 'cortex'
const isCoderProvider = provider => provider === 'cloud' || provider === 'local'
const isProductionCoderMode = mode => !mode || mode === 'production'
const hasLocalWriterModel = model => typeof model === 'string' && Boolean(model.trim())

function parseLocalWriterBase(base) {
  const url = new URL(base)
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash) return null
  return url
}

module.exports = {readHostEnv, modeNames, cortexNames, deepSeekNames, resolvedHostEnv,
  isSelectorMode, isCoderProvider, isProductionCoderMode, hasLocalWriterModel, parseLocalWriterBase}
