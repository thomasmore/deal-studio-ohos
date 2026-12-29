'use strict'

const fs = require('node:fs/promises')
const {constants} = require('node:fs')
const path = require('node:path')
const {randomUUID} = require('node:crypto')
const {performance} = require('node:perf_hooks')
const {Worker} = require('node:worker_threads')

const examplesDir = path.resolve(__dirname, '../vera-harness/examples')
const examples = new Map([
  ['counter', 'visual-counter.vera'], ['countdown', 'visual-countdown.vera'],
  ['drawing', 'web-drawing.vera'], ['catch', 'surface-catch.vera'],
])
const sourceLimit = 256 * 1024
const idleMs = 5 * 60_000
const maxSessions = 8

class PlayerError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

async function readSource(file, inside) {
  let handle
  try {
    if (inside) {
      if ((await fs.lstat(file)).isSymbolicLink()) throw new PlayerError(404, 'Program not found')
      file = await fs.realpath(file)
      if (!file.startsWith(inside + path.sep)) throw new PlayerError(404, 'Program not found')
    }
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await handle.stat()
    if (!stat.isFile()) throw new PlayerError(404, 'Program not found')
    if (stat.size > sourceLimit) throw new PlayerError(413, 'Program source exceeds 256 KiB')
    const buffer = Buffer.allocUnsafe(stat.size + 1)
    let used = 0
    while (used < buffer.length) {
      const {bytesRead} = await handle.read(buffer, used, buffer.length - used)
      if (!bytesRead) break
      used += bytesRead
    }
    if (used > stat.size) throw new PlayerError(409, 'Program file changed; reopen it')
    const text = buffer.toString('utf8', 0, used)
    if (!text.trim()) throw new PlayerError(422, 'Program source is empty')
    return text
  } catch (error) {
    if (error instanceof PlayerError) throw error
    throw new PlayerError(404, 'Program not found')
  } finally { await handle?.close() }
}

async function selectSource(output, body) {
  if (Object.hasOwn(body, 'source') && Object.keys(body).length === 1) {
    if (typeof body.source !== 'string' || !body.source.trim()) throw new PlayerError(400, 'Choose a nonempty .vera file')
    if (Buffer.byteLength(body.source) > sourceLimit) throw new PlayerError(413, 'Program source exceeds 256 KiB')
    return body.source
  }
  if (typeof body.example === 'string' && Object.keys(body).length === 1 && examples.has(body.example)) {
    return readSource(path.join(examplesDir, examples.get(body.example)))
  }
  if (Object.keys(body).length === 2 && typeof body.run === 'string' && /^[0-9]{13}-[a-f0-9]{8}$/.test(body.run) &&
      (body.path === 'cloud' || body.path === 'local')) {
    return readSource(path.join(output, body.run, body.path, 'program.vera'), await fs.realpath(output))
  }
  throw new PlayerError(400, 'Choose a .vera file, an example, or a saved Playground program')
}

async function jsonBody(req, maxBytes) {
  let bytes = 0
  let text = ''
  req.setEncoding('utf8')
  for await (const chunk of req.iterator({destroyOnReturn: false})) {
    bytes += Buffer.byteLength(chunk)
    if (bytes > maxBytes) {
      req.resume()
      throw new PlayerError(413, 'Player request is too large')
    }
    text += chunk
  }
  let body
  try { body = JSON.parse(text) } catch (_) { throw new PlayerError(400, 'Invalid JSON request') }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PlayerError(400, 'Invalid player request')
  return body
}

// The allowed renderer modules have no runtime imports. Compile them on demand
// using the harness's TypeScript installation.
const browserModules = new Map()
async function browserModule(name) {
  if (!browserModules.has(name)) {
    const ts = require(process.env.VERA_TYPESCRIPT_PATH || 'typescript')
    const {sourceRoot} = require('../vera-harness/source-loader')
    const source = await fs.readFile(path.join(sourceRoot, 'vera', name + '.ets'), 'utf8')
    const {outputText} = ts.transpileModule(source, {fileName: name + '.ts',
      compilerOptions: {module: ts.ModuleKind.ES2020, target: ts.ScriptTarget.ES2020}})
    browserModules.set(name, outputText)
  }
  return browserModules.get(name)
}

function createPlayer(output) {
  const sessions = new Map()
  let closed = false
  const release = (id, reason) => {
    const session = sessions.get(id)
    if (!session) return
    sessions.delete(id)
    if (session.pending) {
      clearTimeout(session.pending.timeout)
      session.pending.reject(new PlayerError(410, reason))
      session.pending = null
    }
    void session.worker.terminate()
  }
  const expire = setInterval(() => {
    const now = performance.now()
    for (const [id, session] of sessions) {
      if (!session.pending && now - session.lastUsed > idleMs) release(id)
    }
  }, 30_000).unref()

  function request(id, session, data, timeoutMs) {
    session.lastUsed = performance.now()
    return new Promise((resolve, reject) => {
      session.worker.postMessage(data)
      const timeout = setTimeout(() => release(id, 'Program took too long.'), timeoutMs)
      session.pending = {resolve, reject, timeout}
    })
  }

  async function start(req, send, res) {
    let id
    // Request-body EOF is normal. The response owns the session until it finishes.
    res.once('close', () => {
      if (id && !res.writableFinished) release(id, 'Player start disconnected.')
    })
    if (res.destroyed) return
    const body = await jsonBody(req, 6 * sourceLimit + 32)
    if (res.destroyed) return
    const source = await selectSource(output, body)
    if (res.destroyed) return
    if (closed) throw new PlayerError(503, 'Player has stopped')
    if (sessions.size >= maxSessions) throw new PlayerError(429, 'Too many open programs; stop one and retry')
    id = randomUUID()
    const env = {}
    if (process.env.VERA_TYPESCRIPT_PATH) env.VERA_TYPESCRIPT_PATH = process.env.VERA_TYPESCRIPT_PATH
    if (process.env.VERA_SOURCE_ROOT) env.VERA_SOURCE_ROOT = process.env.VERA_SOURCE_ROOT
    const worker = new Worker(path.join(__dirname, 'player-worker.js'), {
      env, execArgv: [], resourceLimits: {maxOldGenerationSizeMb: 128, stackSizeMb: 4},
    })
    const session = {worker, pending: null, turn: 0}
    sessions.set(id, session)
    const stopped = () => release(id, 'Program worker stopped; check Node.js and TypeScript.')
    worker.on('error', stopped)
    worker.on('exit', stopped)
    worker.on('message', reply => {
      if (!session.pending) return
      const {resolve, reject, timeout} = session.pending
      session.pending = null
      clearTimeout(timeout)
      if (reply.error) reject(new PlayerError(reply.status, reply.error))
      else resolve(reply.result)
    })
    try {
      const result = await request(id, session, {source}, 10_000)
      if (!res.destroyed) return send(200, {session: id, ...result})
    } catch (error) { release(id); throw error }
  }

  async function route(req, send, pathname, token, res) {
    if (req.method === 'GET' && pathname === '/api/player') return send(200, {token})
    const module = /^\/api\/player\/(GfxPaint|VeraMotion|VeraIcons|VeraTheme)\.js$/.exec(pathname)
    if (req.method === 'GET' && module) return send(200, await browserModule(module[1]), 'text/javascript')
    if (req.method !== 'POST' || !['/api/player/start', '/api/player/input', '/api/player/frame', '/api/player/keepalive', '/api/player/close'].includes(pathname)) {
      return send(404, {error: 'Player route not found'})
    }
    if (req.headers['x-playground-token'] !== token) return send(403, {error: 'Invalid local session'})
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
      return send(415, {error: 'Use application/json'})
    }
    const starting = pathname.endsWith('/start')
    try {
      if (starting) return await start(req, send, res)
      const body = await jsonBody(req, 48 * 1024)
      if (typeof body.session !== 'string') throw new PlayerError(400, 'Choose a player session')
      if (pathname.endsWith('/close')) {
        release(body.session, 'Program stopped.')
        return send(200, {ok: true})
      }
      const session = sessions.get(body.session)
      if (!session) throw new PlayerError(410, 'Program session ended.')
      if (pathname.endsWith('/keepalive')) {
        session.lastUsed = performance.now()
        return send(200, {ok: true})
      }
      const {turn} = body
      const snapshot = pathname.endsWith('/frame')
      const args = Object.keys(body).length - (turn === undefined ? 1 : 2)
      const frameOnly = args === 1 && body.frameOnly === true
      const control = args === 2 && typeof body.key === 'string' && Object.hasOwn(body, 'value')
      if ((turn !== undefined && (!Number.isSafeInteger(turn) || turn <= 0)) ||
          (args && (snapshot || (!frameOnly && !control)))) {
        throw new PlayerError(400, snapshot ? 'Invalid frame request' : 'Invalid player input')
      }
      if (res.destroyed) return
      if (session.pending) throw new PlayerError(409, 'Wait for the current player request')
      if (!snapshot && turn !== undefined && turn <= session.turn) throw new PlayerError(409, 'This input turn ended')
      // A frame read can settle an abandoned request that has not reached the
      // worker yet. Once the snapshot is taken, that request must not execute.
      if (turn !== undefined) session.turn = Math.max(session.turn, turn)
      const data = snapshot ? {snapshot: true} : {event: control ? {key: body.key, value: body.value} : {frameOnly}, turn}
      return send(200, await request(body.session, session, data, 3000))
    } catch (error) {
      if (res.destroyed) return
      if (error instanceof PlayerError) return send(error.status, {error: error.message})
      return send(500, {error: 'Unable to run the program'})
    }
  }

  function close() {
    closed = true
    clearInterval(expire)
    for (const id of sessions.keys()) release(id, 'Player stopped.')
  }
  return {route, close}
}

module.exports = {createPlayer}
