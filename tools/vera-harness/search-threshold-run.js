// How SEARCH_MIN_SCORE (harness/Discovery.ets) was measured, to measure it again after the embedding model, the catalogue or
// the registry changes: the phone's function search run on the host (host-lookup.js) over needs whose right function is
// known (docs/prompts/intent-coverage.md's prompts, docs/prompts/sdk-gold-50.json, the functions vera-tuning's data/v2
// section answers called) and needs whose answers called none (300 of data/v2's non-phone families), then, for each
// least similarity, how many known functions are still shown and how much is shown for a need that wants none.
//
//   VERA_TUNING_DIR=~/work/vera/vera-tuning node tools/vera-harness/search-threshold-run.js [--phone-files DIR] [-o scores.json]
//
// --phone-files defaults to $VERA_TUNING_DIR/capture/phone-files (models/, vera/, intent-registry.json pulled from a phone).
'use strict'
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib')
const repo = path.join(__dirname, '../..')
const tuning = process.env.VERA_TUNING_DIR
if (!tuning) throw Error('VERA_TUNING_DIR must name a vera-tuning checkout')
const args = process.argv.slice(2)
const option = (flag, fallback) => { const i = args.indexOf(flag); return i < 0 ? fallback : args[i + 1] }
const lookup = require('./host-lookup')
lookup.install({phoneFiles: option('--phone-files', path.join(tuning, 'capture/phone-files'))})
const {loadVera} = require('./source-loader')
const out = option('-o', '')

const addrOf = hint => { const m = /sdk\.call\("([^"]+)"/.exec(hint || ''); return m ? m[1] : '' }
const sdkKey = e => e.kit + '.' + e.module + '.' + e.name

// Intent positives from docs/prompts/intent-coverage.md: the prompt and the intents its table expects.
function coverage() {
  const md = fs.readFileSync(path.join(repo, 'docs/prompts/intent-coverage.md'), 'utf8')
  const rows = []
  for (const sec of md.split(/\n## \d+\. /).slice(1)) {
    const prompt = (/```\n([\s\S]*?)\n```/.exec(sec) || [])[1]
    const want = [...sec.matchAll(/^\| `([^`]+\/[^`]+)` \|/gm)].map(m => m[1])
    if (prompt && want.length) rows.push({source: 'coverage', need: prompt.replace(/\n/g, ' '), intents: want})
  }
  return rows
}

// From data/v2: needs whose teacher answer called a phone function (positives), and needs of non-phone families whose
// answer called none (negatives).
function tuningRows() {
  const rows = zlib.gunzipSync(fs.readFileSync(path.join(tuning, 'data/v2/language/train.jsonl.gz'))).toString().split('\n').filter(Boolean)
    .map(JSON.parse).filter(r => r.metadata.task === 'section')
  const pos = [], neg = [], seen = new Set()
  for (const r of rows) {
    const user = r.messages[1].content, answer = r.messages[2].content
    const targets = [...new Set([...answer.matchAll(/sdk\.call\("([^"]+)"/g)].map(m => m[1]).filter(t => t !== 'Vera.Ask.text'))]
    const blocks = user.split(/\nFor "/).slice(1).map(b => ({need: b.slice(0, b.indexOf('":\n')), text: b}))
    if (targets.length) {
      for (const t of targets) {
        const b = blocks.find(b => b.text.includes('"' + t + '\\"') || b.text.includes(t))
        if (b && !seen.has(b.need + t)) { seen.add(b.need + t); pos.push({source: 'v2-called', need: b.need.slice(0, 300), target: t, family: r.metadata.family}) }
      }
    } else if (!r.metadata.family.startsWith('phone-')) {
      for (const b of blocks) if (!seen.has(b.need)) { seen.add(b.need); neg.push({source: 'v2-none', need: b.need.slice(0, 300), family: r.metadata.family}) }
    }
  }
  // A spread of families, not the first few hundred of one.
  const byFamily = new Map()
  for (const n of neg) { if (!byFamily.has(n.family)) byFamily.set(n.family, []); byFamily.get(n.family).push(n) }
  const negatives = []
  for (let i = 0; negatives.length < 300; i++) {
    let added = false
    for (const list of byFamily.values()) if (list[i] && negatives.length < 300) { negatives.push(list[i]); added = true }
    if (!added) break
  }
  return {pos, neg: negatives}
}

;(async () => {
  await lookup.ready()
  const intents = loadVera('VeraIntentEmbeddingCache')
  const sdk = loadVera('VeraSdkEmbeddingCache')
  const {isSdkTargetImplemented} = loadVera('VeraSdkBackend')
  const sdkGold = require(path.join(repo, 'docs/prompts/sdk-gold-50.json')).map(g => ({source: 'sdk-gold', need: g.need, sdk: Object.keys(g.gold)}))
  const {pos, neg} = tuningRows()
  const all = [...coverage(), ...sdkGold, ...pos, ...neg]
  // Warm the query cache 64 at a time: one llama-embedding run per chunk instead of one per query.
  const llama = globalThis.__veraModules['libllama.so']
  const needs = [...new Set(all.map(r => r.need))]
  for (let i = 0; i < needs.length; i += 64) { await llama.llamaEmbedBatch(needs.slice(i, i + 64)); process.stderr.write('.') }
  process.stderr.write('\n')
  for (const r of all) {
    const si = await intents.scoreIntents(r.need)
    const ss = await sdk.scoreSdk(r.need, isSdkTargetImplemented || null)
    r.intentTop = si.slice(0, 20).map(s => ({score: +s.score.toFixed(4), addr: addrOf(s.entry.callHint), kind: s.entry.kind}))
    r.sdkTop = ss.slice(0, 20).map(s => ({score: +s.score.toFixed(4), key: sdkKey(s.entry)}))
    const rankI = pred => { const i = si.findIndex(s => pred(addrOf(s.entry.callHint))); return i < 0 ? null : {rank: i, score: +si[i].score.toFixed(4)} }
    const rankS = pred => { const i = ss.findIndex(s => pred(sdkKey(s.entry))); return i < 0 ? null : {rank: i, score: +ss[i].score.toFixed(4)} }
    if (r.intents) r.gold = r.intents.map(w => { const [b, n] = w.split('/'); return rankI(a => a.endsWith('/' + n) && a.includes(b)) })
    if (r.sdk) r.gold = r.sdk.map(k => rankS(key => key === k))
    if (r.target) r.gold = [rankI(a => a === r.target) || rankS(k => k === r.target || r.target.endsWith(k))]
  }
  if (out) fs.writeFileSync(out, JSON.stringify(all, null, 1))
  report(all)
})().catch(e => { console.error(e); process.exit(1) })

/** For each least similarity: known functions still shown (at most 16 of each kind), and what a need that wants none gets. */
function report(rows) {
  const pos = rows.filter(r => r.source === 'coverage' || r.source === 'v2-called'), neg = rows.filter(r => r.source === 'v2-none')
  const c = {}; for (const r of rows) c[r.source] = (c[r.source] || 0) + 1
  console.log(c)
  const kept = (r, t) => (r.gold || []).filter(Boolean).some(g => g.score >= t && g.rank < 16)
  const shown = (r, t) => Math.min(16, r.intentTop.filter(x => x.score >= t).length) + Math.min(16, r.sdkTop.filter(x => x.score >= t).length)
  console.log('least similarity | known functions shown | needs wanting none given any | shown per such need')
  for (const t of [-1, 0.6, 0.62, 0.64, 0.66, 0.68, 0.7]) {
    console.log((t < 0 ? 'none' : t.toFixed(2)).padEnd(16), '|', (pos.filter(r => kept(r, t)).length + '/' + pos.length).padEnd(21), '|',
      (neg.filter(r => shown(r, t) > 0).length + '/' + neg.length).padEnd(28), '|', (neg.reduce((s, r) => s + shown(r, t), 0) / neg.length).toFixed(1))
  }
}
