'use strict'
// One ownership rule for host temp directories and retained artifacts.
//
// - Ephemeral scratch lives under os.tmpdir() and is removed by withTempDir()
//   or by the parent run-all.js process.
// - Retained temp directories require withTempDir(..., {keep: true}) (for example run-all --keep or a playground check --keep).
// - The transpile cache is separate: run-all.js creates a run-scoped
//   `.transpile-cache` directory and passes it to its children.
//
// SIGKILL cannot run JavaScript cleanup; run-all.js removes each child's whole
// temp directory after the child exits, including when the child was killed.
// A directory whose run-all itself was killed is left in place: matching a
// name prefix in a shared temp directory is not proof of ownership.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
const active = new Map() // directory -> {keep, onSignal}
let handlersInstalled = false
let handlingSignal = false

function tempRoot() {
  return os.tmpdir()
}

function removeDir(dir) {
  try { fs.rmSync(dir, {recursive: true, force: true}) } catch (_) {}
}

function cleanupActive() {
  for (const [dir, {keep}] of active) {
    if (!keep) removeDir(dir)
  }
  active.clear()
}

function installHandlers() {
  if (handlersInstalled) return
  handlersInstalled = true
  process.on('exit', cleanupActive)
  for (const signal of SIGNALS) {
    const handler = () => {
      if (handlingSignal) return
      handlingSignal = true
      const finish = () => {
        cleanupActive()
        process.removeListener(signal, handler)
        try { process.kill(process.pid, signal) } catch (_) {}
      }
      const shutdowns = [...active.values()]
        .filter(scope => scope.onSignal)
        .map(scope => Promise.resolve().then(scope.onSignal))
      if (shutdowns.length) Promise.allSettled(shutdowns).then(finish)
      else finish()
    }
    process.on(signal, handler)
  }
}

/**
 * Create a temp directory and remove it after fn finishes. If fn returns a
 * promise, cleanup runs when that promise settles. With {keep: true} the
 * directory is left in place (callers print its path only in that case).
 * An optional onSignal callback can stop and await resources that still need
 * the directory. Use the same teardown in fn's finally for normal completion.
 */
function withTempDir(prefix, fn, options = {}) {
  const base = path.resolve(options.base || tempRoot())
  fs.mkdirSync(base, {recursive: true, mode: 0o700})
  const dir = fs.mkdtempSync(path.join(base, prefix))
  const keep = Boolean(options.keep)
  active.set(dir, {keep, onSignal: options.onSignal})
  installHandlers()
  let settled = false
  const finish = () => {
    if (settled) return
    settled = true
    active.delete(dir)
    if (!keep) removeDir(dir)
  }
  let result
  try {
    result = fn(dir)
  } catch (error) {
    finish()
    throw error
  }
  if (result && typeof result.then === 'function') return Promise.resolve(result).finally(finish)
  finish()
  return result
}

/**
 * Choose a verification report path. An explicit argument wins; under run-all
 * VERA_REPORT_DIR points at the per-check temp directory. Standalone runs with
 * neither print the report to stdout and write no file.
 */
function reportPath(defaultName, explicit) {
  if (explicit) return path.resolve(explicit)
  const directory = process.env.VERA_REPORT_DIR
  if (directory) return path.join(path.resolve(directory), defaultName)
  return null
}

function writeReport(file, text) {
  if (!file) return null
  fs.mkdirSync(path.dirname(file), {recursive: true})
  fs.writeFileSync(file, text)
  return file
}

module.exports = {
  tempRoot,
  removeDir,
  withTempDir,
  reportPath,
  writeReport,
}
