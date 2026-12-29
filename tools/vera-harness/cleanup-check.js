// Checks the shared temp/artifact ownership contract in temp.js: ephemeral
// directories are removed on success, throw, and rejection; retained
// directories require an explicit flag.
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {withTempDir, reportPath, writeReport, removeDir} = require('./temp')

async function main() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vera-cleanup-check-'))
  const previousReport = process.env.VERA_REPORT_DIR
  delete process.env.VERA_REPORT_DIR
  try {
    let dir
    assert.equal(withTempDir('vera-cleanup-ok-', d => { dir = d; assert.ok(fs.existsSync(d)); return 7 }, {base}), 7)
    assert.equal(fs.existsSync(dir), false, 'withTempDir removes a directory after success')

    try {
      withTempDir('vera-cleanup-throw-', d => { dir = d; throw Error('fixture') }, {base})
      assert.fail('withTempDir must rethrow')
    } catch (error) { assert.equal(error.message, 'fixture') }
    assert.equal(fs.existsSync(dir), false, 'withTempDir removes a directory after a throw')

    await assert.rejects(() => withTempDir('vera-cleanup-reject-', async d => {
      dir = d
      throw Error('async fixture')
    }, {base}), /async fixture/)
    assert.equal(fs.existsSync(dir), false, 'withTempDir removes a directory after a rejection')

    withTempDir('vera-cleanup-keep-', d => { dir = d }, {base, keep: true})
    assert.ok(fs.existsSync(dir), 'withTempDir keeps a directory only when asked')
    removeDir(dir)

    assert.equal(reportPath('report.json'), null)
    process.env.VERA_REPORT_DIR = base
    assert.equal(reportPath('report.json'), path.join(base, 'report.json'))
    assert.equal(reportPath('report.json', path.join(base, 'explicit.json')), path.join(base, 'explicit.json'))
    const report = path.join(base, 'logs', 'report.json')
    writeReport(report, '{}\n')
    assert.ok(fs.existsSync(report), 'writeReport creates parent directories')
  } finally {
    if (previousReport === undefined) delete process.env.VERA_REPORT_DIR
    else process.env.VERA_REPORT_DIR = previousReport
    removeDir(base)
  }
  console.log('cleanup-check ok: temp ownership, explicit retention, report paths')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
