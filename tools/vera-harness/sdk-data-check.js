'use strict'
// Checks the static search corpora and their bundled vector caches agree with
// each other. The SDK and Celia indexes live in git as generated files and the
// intent index is source-shaped (with audit fields); this catches a half-updated
// pair before the phone rejects the cache at runtime.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '../..')
const rawfile = name => path.join(root, 'entry/src/main/resources/rawfile', name)
// Keep the model filename and vector width in sync with VeraEmbeddings.ets.
const MODEL_FILE = 'embeddinggemma-300m-q4_k_m.gguf'
const EMBED_MODEL_DIMENSION = 768
const HEADER_BYTES = 24

function fnv1a(text, seed) {
  let h = seed
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0
  return h >>> 0
}

function normalizedEmbeddingText(parts) {
  const text = parts.filter(part => typeof part === 'string' && part.length > 0).join(' ')
  return text.replace(/\n/g, ' ').replace(/\r/g, ' ')
}

function sdkEmbeddingText(e) {
  return normalizedEmbeddingText([e.kit, e.module, e.name, e.summary.length > 0 ? e.summary : (e.description || '')])
}

function celiaEmbeddingText(key, row) {
  const slash = key.indexOf('/')
  const bundle = slash >= 0 ? key.slice(0, slash) : key
  const intentName = slash >= 0 ? key.slice(slash + 1) : ''
  return normalizedEmbeddingText([bundle, intentName, row.tool || '', row.summary || ''])
}

function header(file) {
  const data = fs.readFileSync(file)
  assert.ok(data.length >= HEADER_BYTES, file + ': header missing')
  const count = data.readUInt32LE(8)
  assert.equal(data.readUInt32LE(12), EMBED_MODEL_DIMENSION, file + ': unexpected vector dimension')
  assert.equal(data.length, HEADER_BYTES + count * EMBED_MODEL_DIMENSION * 4, file + ': unexpected file length')
  return {
    magic: data.readUInt32LE(0), version: data.readUInt32LE(4), count,
    sourceHash: data.readUInt32LE(16), modelHash: data.readUInt32LE(20),
  }
}

function checkSdk() {
  const entries = JSON.parse(fs.readFileSync(rawfile('sdk-index.json'), 'utf8'))
  assert.ok(Array.isArray(entries) && entries.length > 0)
  let h = 0x811c9dc5
  for (const e of entries) {
    assert.equal(typeof e.summary, 'string')
    assert.ok(e.summary.length > 0, 'SDK entry has no summary: ' + e.kit + '.' + e.module + '.' + e.name)
    h = fnv1a(sdkEmbeddingText(e), h)
    h = fnv1a('\0', h)
  }
  const bin = header(rawfile('sdk-embeddings.bin'))
  assert.equal(bin.magic, 0x56534431)
  assert.equal(bin.version, 5)
  assert.equal(bin.count, entries.length)
  assert.equal(bin.sourceHash, h, 'sdk-embeddings.bin does not match sdk-index.json')
  assert.equal(bin.modelHash, fnv1a(MODEL_FILE, 0x811c9dc5))
  return entries.length
}

function checkCelia() {
  const rows = JSON.parse(fs.readFileSync(rawfile('celia-intent-index.json'), 'utf8'))
  const keys = Object.keys(rows)
  assert.ok(keys.length > 0)
  const sorted = [...keys].sort()
  let h = 0x811c9dc5
  for (const key of sorted) {
    const row = rows[key]
    assert.equal(typeof row.summary, 'string')
    assert.ok(row.summary.length > 0, key + ': summary missing')
    assert.ok(Array.isArray(row.params), key + ': params missing')
    assert.equal(typeof row.tool, 'string')
    h = fnv1a(celiaEmbeddingText(key, row), h)
    h = fnv1a('\0', h)
  }
  const bin = header(rawfile('celia-intent-embeddings.bin'))
  assert.equal(bin.magic, 0x56434931)
  assert.equal(bin.version, 2)
  assert.equal(bin.count, keys.length)
  assert.equal(bin.sourceHash, h, 'celia-intent-embeddings.bin does not match celia-intent-index.json')
  assert.equal(bin.modelHash, fnv1a(MODEL_FILE, 0x811c9dc5))
  return keys.length
}

function intentTextHash(text) {
  const normalized = text.replace(/\r/g, ' ').replace(/\n/g, ' ')
  let h = 0x811c9dc5
  for (let i = 0; i < normalized.length; i++) h = Math.imul(h ^ normalized.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(16)
}

function checkIntent() {
  const rows = JSON.parse(fs.readFileSync(rawfile('intent-summaries.json'), 'utf8'))
  const keys = Object.keys(rows)
  assert.ok(keys.length > 0)
  for (const key of keys) {
    const value = rows[key]
    const summary = typeof value === 'string' ? value : value && value.summary
    assert.equal(typeof summary, 'string', key + ': summary missing')
    assert.ok(summary.length > 0, key + ': empty summary')
  }
  const bundled = JSON.parse(fs.readFileSync(rawfile('intent-embeddings.json'), 'utf8'))
  assert.equal(bundled.modelHash, fnv1a(MODEL_FILE, 0x811c9dc5))
  assert.ok(Number.isInteger(bundled.dimension) && bundled.dimension > 0)
  const vectors = bundled.vectors
  for (const key of keys) {
    const value = rows[key]
    const summary = typeof value === 'string' ? value : value.summary
    const intentName = key.slice(key.indexOf('/') + 1)
    const vectorKey = 'raw:' + key + '#' + intentTextHash(intentName + ' ' + summary)
    assert.ok(Array.isArray(vectors[vectorKey]), 'intent embeddings missing ' + vectorKey)
    assert.equal(vectors[vectorKey].length, bundled.dimension)
  }
  return keys.length
}

const sdk = checkSdk()
const celia = checkCelia()
const intents = checkIntent()
console.log(`sdk-data-check: ${sdk} SDK entries, ${celia} Celia intents and ${intents} intent summaries match their bundled caches`)
