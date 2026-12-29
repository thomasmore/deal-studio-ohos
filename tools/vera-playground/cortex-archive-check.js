'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const cutoff = 'DevAgent reply exceeded the completion token limit'
const unavailable = 'DevAgent HTTP 503'
const sectionError = 'DevAgent HTTP 502'
const titles = ['Tip Total', 'Tip Split', 'Tip Summary']
const changes = titles.map(title => 'Rename the screen to ' + title)
const thirdPrompt = 'Third tip calculator, with a separate tap counter.'
const blockedChange = 'Rename the screen to Tip Archive'

const read = file => fs.readFileSync(file, 'utf8')
const readJson = file => JSON.parse(read(file))
const parseEvents = text => text.split('\n').filter(Boolean).map(line => JSON.parse(line))
const readEvents = file => parseEvents(read(file))
const verdicts = events => events.filter(event => event.selector === 'cortex')
  .map(event => [event.error, event.response?.answers['does.0'].choice])
const replayVerdicts = [[unavailable, undefined], ['', 'yes']]
const journal = (dir, at) => path.join(dir, 'refine', at, 'asks.jsonl')
const outcomes = dir => path.join(dir, 'refine', 'outcomes.json')
const selectorLog = dir => path.join(dir, 'selector-events.jsonl')

function write(file, text) {
  fs.mkdirSync(path.dirname(file), {recursive: true})
  fs.writeFileSync(file, text)
}

const replyError = status => new Response('private response body', {status})
const hasTitle = (source, title) => source.split('\n').some(line => line.includes('ui.Header(') && line.includes(JSON.stringify(title)))
function titleEdit(source, at) {
  const header = source.split('\n').find(line => line.includes('ui.Header(') && line.includes('"Tip Calculator"'))
  assert.ok(header, 'Independent changes start from the original screen')
  return [header, header.replace('"Tip Calculator"', JSON.stringify(titles[at]))]
}

function supplementsReplies(complete, interrupt, interruptSlot = 0) {
  const output = path.join(process.env.VERA_CORTEX_SUPPLEMENTS_OUTPUT, 'third')
  const expectPublished = slots => {
    assert.deepEqual(readJson(outcomes(output)).filter(row => row.stage !== 'pending').map(({at}) => at), slots)
  }
  if (interrupt) {
    const target = journal(output, String(interruptSlot))
    const rename = fs.renameSync
    // Stop at the actual journal replacement, without unwinding or waiting on a timer.
    fs.renameSync = (from, to) => {
      if (to === target && interrupt === 'before') process.kill(process.pid, 'SIGKILL')
      rename(from, to)
      if (to === target && interrupt === 'after') process.kill(process.pid, 'SIGKILL')
    }
  }
  return {
    plan(system, user, plan, counterPlan) {
      const first = user.startsWith('The app was made for: First tip calculator.')
      if (system.startsWith('You suggest changes')) {
        if (!user.startsWith('The app was made for: ' + thirdPrompt)) {
          return first ? complete(JSON.stringify({changes: changes.slice(0, 1)}), 'length') : replyError(503)
        }
        if (interrupt) return complete(JSON.stringify({changes: changes.slice(1, 2 + interruptSlot)}))
        if (user.includes('\n\nRefinement:\n' + changes[1])) {
          expectPublished(['0', '1'])
          return replyError(503)
        }
        if (user.includes('\n\nRefinement:\n' + changes[2])) {
          expectPublished(['0', '1', '1.1', '2'])
          return complete('{"changes":[]}')
        }
        return complete(JSON.stringify({changes}))
      }
      if (system.startsWith('You suggest what a person')) {
        return first ? replyError(503) : complete('{"shows":"the total including tip"}', 'length')
      }
      return complete(user === thirdPrompt ? counterPlan : plan)
    },
    judge({state, questions}) {
      const question = questions['does.0']
      if (!question) return
      const at = changes.findIndex(change => question.instructions.includes(change))
      const matches = at >= 0 ? !interrupt && hasTitle(state, titles[at]) :
        question.instructions.includes('a tap counter') && state.includes('function c_bump(')
      return Response.json({answers: {'does.0': {probabilities: {yes: matches ? 1 : 0}}}})
    },
    write(user, section) {
      if (user.includes('The section must do:\n- a tap counter\n')) return complete(section)
      const at = changes.findIndex(change => user.includes('The change asked for now: ' + change + '\n') ||
        user.includes('The section must do:\n- ' + change + '\n'))
      assert.ok(at >= 0, 'Unexpected refinement request')
      if (user.includes('The section as it is now.')) {
        return at === 0 || interrupt ? replyError(502) : complete('<cannot>This section does not control the screen title.</cannot>')
      }
      const [header, renamed] = titleEdit(user, at)
      if (user.includes('Edits of this program could not make the change.')) {
        const source = user.slice('The program:\n'.length, user.indexOf('\n\nIt was made for: '))
        return complete(source.replace(header, renamed))
      }
      assert.ok(user.includes('Answer with edits, not the whole program.'))
      if (at === 0) return replyError(503)
      if (interrupt) expectPublished(at === 1 ? [] : ['0'])
      else expectPublished(at === 1 ? ['0'] : ['0', '1', '1.1'])
      return complete(['<<<<<<< SEARCH', header, '=======', renamed, '>>>>>>> REPLACE'].join('\n'))
    },
  }
}

function archiveReplies(fixture, complete) {
  if (fixture === 'supplements') return supplementsReplies(complete)
  if (fixture === 'interrupt-before') return supplementsReplies(complete, 'before')
  if (fixture === 'interrupt-after') return supplementsReplies(complete, 'after')
  if (fixture === 'interrupt-before-second') return supplementsReplies(complete, 'before', 1)
  if (fixture !== 'replay') return
  const judge = (state, {instructions}) => {
    const at = changes.findIndex(change => instructions.includes(change))
    assert.ok(at >= 0 && hasTitle(state, titles[at]))
    return at === 0 ? replyError(503) : null
  }
  return {
    verify(state, questions) {
      assert.deepEqual(questions.map(q => q.id), ['does.0'])
      return judge(state, questions[0]) ?? complete('{"answers":["yes"]}')
    },
    judge({state, questions}) {
      return judge(state, questions['does.0']) ?? Response.json({answers: {'does.0': {probabilities: {yes: 1}}}})
    },
    rewrite(user, reply = complete, fail = replyError) {
      if (user.includes('Repair the failed source against these diagnostics.')) {
        const source = user.slice('The program:\n'.length, user.indexOf('\n\nRequest: '))
        assert.ok(source.includes('ui.RewriteFixtureMissingHeader('))
        return reply(source.replace('ui.RewriteFixtureMissingHeader(', 'ui.Header('))
      }
      if (user.includes('The change asked for now: ' + blockedChange + '\n')) return fail(503)
      const at = changes.findIndex(change => user.includes('The change asked for now: ' + change + '\n'))
      assert.ok(at >= 0 && user.startsWith('The program:\n'), 'Unexpected replay request')
      const source = user.slice('The program:\n'.length, user.indexOf('\n\nIt was made for: '))
      const [header, renamed] = titleEdit(source, at)
      return reply(source.replace(header, at === 0 ? renamed.replace('ui.Header(', 'ui.RewriteFixtureMissingHeader(') : renamed))
    },
  }
}

function checkSupplements({dir, runCli}, base) {
  const batch = path.join(dir, 'supplements.tsv')
  const output = path.join(dir, 'cli-supplements')
  const third = path.join(output, 'third')
  write(outcomes(third), '[]')
  const firstApp = path.join(output, 'first')
  const firstSlot = journal(firstApp, '0')
  const oldEdit = {kind: 'edit', route: 'program', ok: false, change: changes[0], prompt: thirdPrompt, base}
  const oldJournal = JSON.stringify(oldEdit) + '\n'
  write(firstSlot, oldJournal)
  const savedIndex = path.join(dir, 'saved-outcomes.json')
  const oldIndex = JSON.stringify([{change: oldEdit.change}])
  fs.writeFileSync(savedIndex, oldIndex, {mode: 0o600})
  fs.linkSync(savedIndex, outcomes(firstApp))
  write(batch, 'first\tFirst tip calculator.\nsecond\tSecond tip calculator.\nthird\t' + thirdPrompt + '\n')
  const fixture = {VERA_CORTEX_FIXTURE: 'supplements', VERA_CORTEX_SUPPLEMENTS_OUTPUT: output}
  runCli(fixture, '-j', '1', '-p', batch, '-o', output, '--refine', '3', '--chain', '1', '--home-widget')
  for (const [label, refineError, widgetError] of [['first', cutoff, unavailable], ['second', unavailable, cutoff]]) {
    const app = path.join(output, label)
    assert.equal(readJson(path.join(app, 'result.json')).served, true, label)
    assert.deepEqual(readJson(path.join(app, 'refine', 'changes.json')), [], label)
    assert.deepEqual(readJson(outcomes(app)), [{at: null, depth: 0, stage: 'proposal', error: refineError}], label)
    const card = readEvents(path.join(app, 'widget', 'asks.jsonl')).at(-1)
    assert.deepEqual([card.kind, card.ok, card.attempts, card.shows, card.failed], ['widget', false, 0, '', widgetError], label)
  }
  assert.equal(read(firstSlot), oldJournal)
  assert.equal(read(savedIndex), oldIndex)
  assert.equal(fs.statSync(outcomes(firstApp)).mode & 0o777, 0o600)
  const proposalReplay = path.join(dir, 'proposal-replay')
  const idleSelector = selectorLog(path.join(proposalReplay, 'first'))
  fs.mkdirSync(path.dirname(idleSelector), {recursive: true})
  fs.linkSync(firstSlot, idleSelector)
  runCli({VERA_CORTEX_FIXTURE: 'no-requests'}, '-s', 'cortex', '-p', batch, '-o', proposalReplay, '--rewrites-for', output, 'first')
  assert.equal(fs.existsSync(journal(path.join(proposalReplay, 'first'), '0')), false)
  assert.equal(read(idleSelector), oldJournal)

  const rows = readJson(outcomes(third))
  assert.deepEqual(rows.map(({at}) => at), ['0', '1', '1.1', '2'])
  const [first, second, chain, last] = rows
  assert.deepEqual([first.change, second.change, last.change], changes)
  assert.deepEqual(chain, {at: '1.1', depth: 1, stage: 'proposal', error: unavailable})
  assert.deepEqual(first.program, {error: unavailable})
  assert.deepEqual(first.section, {error: sectionError})
  assert.deepEqual(first.rewrite, {ok: true, does: true, attempts: 1, rounds: 0, failed: ''})
  const firstEvents = readEvents(journal(third, '0'))
  assert.deepEqual(firstEvents.filter(entry => entry.kind === 'ask').map(({task, error, finish}) => [task, error, finish]), [
    ['program-edit', unavailable, undefined], ['section-edit', sectionError, undefined], ['program-rewrite', undefined, 'stop'],
  ])
  assert.ok(hasTitle(firstEvents.find(entry => entry.kind === 'rewrite').source, titles[0]))
  assert.deepEqual(readEvents(journal(third, '1')).filter(entry => entry.kind === 'ask')
    .map(({task, provider, finish}) => [task, provider, finish]), [['program-edit', 'DevAgent', 'stop'], ['section-edit', 'DevAgent', 'stop']])
  assert.ok(second.program.ok && second.program.does)
  assert.equal(second.section.cannot, 'This section does not control the screen title.')
  assert.equal(second.rewrite, undefined)
  assert.ok(last.program.does, 'a failed follow-up proposal must not stop later changes')
}

function checkInterrupted({dir, spawnCli, runCli}, base) {
  const batch = path.join(dir, 'interrupted-refine.tsv')
  write(batch, 'third\t' + thirdPrompt + '\n')
  const staleChange = {kind: 'edit', route: 'program', ok: false, change: changes[2], prompt: thirdPrompt, base}
  const stale = JSON.stringify(staleChange) + '\n'
  for (const [when, pending, previous] of [['before', '0', stale], ['after', '0', stale], ['before-second', '1', '{"kind":']]) {
    const source = path.join(dir, 'refine-interrupted-' + when)
    const app = path.join(source, 'third')
    write(outcomes(app), JSON.stringify([{at: '3', change: staleChange.change}]))
    write(journal(app, pending), previous)
    write(journal(app, '3'), stale)
    const interrupted = spawnCli({VERA_CORTEX_FIXTURE: 'interrupt-' + when, VERA_CORTEX_SUPPLEMENTS_OUTPUT: source},
      '-p', batch, '-o', source, '--refine', String(Number(pending) + 1))
    assert.equal(interrupted.signal, 'SIGKILL', interrupted.stderr)
    const rows = readJson(outcomes(app))
    assert.deepEqual(rows.map(({at, stage}) => [at, stage]), pending === '0' ? [['0', 'pending']] : [['0', undefined], ['1', 'pending']])
    if (when !== 'after') assert.equal(read(journal(app, pending)), previous)
    assert.equal(read(journal(app, '3')), stale)

    const output = path.join(dir, 'interrupted-replay-' + when)
    const replay = path.join(output, 'third')
    const fixture = when === 'before' ? 'no-requests' : 'replay'
    runCli({VERA_CORTEX_FIXTURE: fixture}, '-s', 'cortex', '-p', batch, '-o', output, '--rewrites-for', source)
    if (when === 'before') {
      assert.equal(fs.existsSync(path.join(replay, 'refine')), false, 'a pending slot must not replay its old journal')
    } else {
      const edit = readEvents(journal(app, '0')).find(event => event.kind === 'edit' && event.route === 'program')
      assert.ok(edit, 'expected a completed program edit')
      assert.deepEqual([edit.change, edit.ok, edit.does], [changes[1], true, false])
      assert.ok(hasTitle(edit.source, titles[1]))
      assert.deepEqual(fs.readdirSync(path.join(replay, 'refine')), ['0'], 'only the current batch is eligible')
      const result = readEvents(journal(replay, '0')).at(-1)
      assert.deepEqual([result.kind, result.base, result.change, result.does], ['rewrite', edit.base, edit.change, true])
      assert.ok(hasTitle(result.source, titles[1]))
    }
  }
}

function createReplaySource(dir, base) {
  const source = path.join(dir, 'agent-run')
  const batch = path.join(dir, 'archives.tsv')
  const indexed = path.join(source, 'indexed')
  const legacy = path.join(source, 'legacy')
  const detached = path.join(dir, 'detached-legacy-slot')
  const language = path.join(dir, 'archived-language.txt')
  const archivedLanguage = 'Archived language from an older run\n'
  const invalidIndices = [['broken-index', '[{"at":"0"},'], ['duplicate-index', '[{"change":"An old edit"},{"at":"0"}]']]
  const skipped = [...invalidIndices.map(([label]) => label), 'broken-journal', 'unreadable-journal']
  const failedEdit = {kind: 'edit', route: 'program', ok: false, prompt: 'Tip calculator.'}
  const legacyEdit = JSON.stringify({...failedEdit, change: changes[0]}) + '\n'
  const edit = (change, details) => JSON.stringify({...failedEdit, base, change, ...details}) + '\n'
  const files = new Map([
    [language, archivedLanguage],
    [path.join(indexed, 'program.vera'), base],
    [outcomes(indexed), JSON.stringify([{at: '9', stage: 'proposal'}, {change: changes[0]}, {at: 3}, {at: '4'}, {at: '5'}])],
    [path.join(indexed, 'refine', 'changes.json'), 'not needed to replay the outcomes'],
    [journal(indexed, '0'), legacyEdit], // A positional row must not shift when the proposal row is skipped.
    [journal(indexed, '1'), legacyEdit],
    [journal(indexed, '3'), edit(changes[1])],
    [journal(indexed, '4'), edit(changes[2], {ok: true, does: true})],
    [journal(indexed, '5'), edit(changes[2], {cannot: 'This change cannot be made.'})],
    [journal(indexed, '9'), edit(changes[2])],
    [journal(legacy, '0'), edit(blockedChange)],
    [path.join(detached, 'asks.jsonl'), edit(changes[2], {depth: 1})],
    [journal(legacy, '1.1'), legacyEdit], // An old top-level journal can omit base, a chained one cannot.
    [journal(legacy, 'notes'), edit(changes[1])],
    [path.join(legacy, 'program.vera'), base],
    [path.join(legacy, 'refine', 'changes.json'), 'not needed to replay the journals'],
    ...invalidIndices.flatMap(([label, index]) => {
      const app = path.join(source, label)
      return [[outcomes(app), index], [journal(app, '0'), legacyEdit], [path.join(app, 'program.vera'), base]]
    }),
    [journal(path.join(source, 'broken-journal'), '0'), edit(changes[0])],
    [journal(path.join(source, 'broken-journal'), '1'), '{"kind":'],
    [journal(path.join(source, 'unreadable-journal'), '0'), edit(changes[0])],
  ])
  for (const [file, text] of files) write(file, text)
  const sourceLanguage = path.join(source, 'language.txt')
  fs.symlinkSync(language, sourceLanguage)
  fs.symlinkSync(detached, path.dirname(journal(legacy, '0.1')), 'dir')
  fs.mkdirSync(path.dirname(journal(legacy, '2')), {recursive: true}) // No saved journal in this slot.
  fs.mkdirSync(journal(path.join(source, 'unreadable-journal'), '1'), {recursive: true})
  // Read only the later snapshot; these are the exact bytes installed above.
  const assertSourceUnchanged = () => {
    for (const [file, text] of files) assert.equal(read(file), text, file)
    assert.equal(fs.readlinkSync(sourceLanguage), language)
  }
  write(batch, [...skipped, 'indexed', 'legacy'].map(label => label + '\tTip calculator.\n').join(''))
  return {source, batch, indexed, detached, base, language, archivedLanguage, skipped, legacyEdit, assertSourceUnchanged}
}

function checkReplay({dir, spawnCli}, archive) {
  const {source, batch, skipped, assertSourceUnchanged} = archive
  const output = path.join(dir, 'replayed-archives')
  const fixture = {VERA_CORTEX_FIXTURE: 'replay'}
  const args = ['-j', '1', '-p', batch, '--rewrites-for', source]
  const reply = spawnCli(fixture, '-s', 'cortex', ...args, '-o', output)
  assert.equal(reply.status, 0, reply.stderr)
  for (const label of skipped) {
    assert.ok(reply.stderr.includes(label + ': rewrite skipped'), reply.stderr)
    assert.equal(fs.existsSync(path.join(output, label)), false, label)
  }
  const indexed = path.join(output, 'indexed')
  assert.deepEqual(fs.readdirSync(path.join(indexed, 'refine')).sort(), ['1', '3'])
  const unverified = readEvents(journal(indexed, '1')).at(-1)
  assert.deepEqual([unverified.kind, unverified.base, unverified.change], ['rewrite', archive.base, changes[0]])
  assert.deepEqual([unverified.ok, unverified.does, unverified.error, unverified.failed], [true, false, unavailable, ''])
  assert.ok(hasTitle(unverified.source, titles[0]), 'keep the repaired program even when verification fails')
  assert.ok(unverified.written.includes('ui.RewriteFixtureMissingHeader('))
  const verified = readEvents(journal(indexed, '3')).at(-1)
  assert.deepEqual([verified.kind, verified.change, verified.ok, verified.does], ['rewrite', changes[1], true, true])
  assert.ok(hasTitle(verified.source, titles[1]))
  assert.deepEqual(verdicts(readEvents(selectorLog(indexed))), replayVerdicts)

  function checkLegacyRun(output, error) {
    const legacy = path.join(output, 'legacy')
    assert.deepEqual(fs.readdirSync(path.join(legacy, 'refine')).sort(), ['0', '0.1'])
    const failed = readEvents(journal(legacy, '0'))
    assert.equal(failed.find(event => event.kind === 'ask').error, error)
    const result = failed.at(-1)
    assert.deepEqual([result.kind, result.change, result.ok, result.failed], ['rewrite', blockedChange, false, error])
    const chain = readEvents(journal(legacy, '0.1')).at(-1)
    assert.deepEqual([chain.kind, chain.change, chain.depth, chain.does], ['rewrite', changes[2], 1, true])
    assert.ok(hasTitle(chain.source, titles[2]))
    assertSourceUnchanged()
  }
  checkLegacyRun(output, unavailable)
  for (const [mode, overrides, writerArgs, error] of [
    ['coder', {}, ['-s', 'cortex', '--coder', 'local', '--coder-base', 'http://127.0.0.1:1234/v1', '--coder-model', 'local-test'], 'Local writer HTTP 503'],
    ['llama', {}, ['-s', 'cortex', '--local', 'http://llama.example', '--local-requests', 'v1'], 'llama-server HTTP 503'],
    ['deepseek', {VERA_WRITER: 'deepseek', ARKESTR_API_KEY: 'fixture-deepseek'}, [], 'DeepSeek HTTP 503 {"error":"unavailable"}'],
  ]) {
    const replay = path.join(dir, 'replay-' + mode)
    const run = spawnCli({...fixture, ...overrides}, ...args, ...writerArgs, '-o', replay, 'legacy')
    assert.equal(run.status, 0, run.stderr)
    checkLegacyRun(replay, error)
  }
}

function checkOverwrite({dir, runCli, spawnCli}, archive) {
  const {source, batch, indexed, legacyEdit, language, archivedLanguage, assertSourceUnchanged} = archive
  const fixture = {VERA_CORTEX_FIXTURE: 'replay'}
  const args = ['-s', 'cortex', '-p', batch, '--rewrites-for', source, 'indexed']
  const output = path.join(dir, 'overwrite-replay')
  const label = path.join(output, 'indexed')
  const sharedJournal = journal(indexed, '1')
  const replaced = journal(label, '1')
  const selector = selectorLog(label)
  fs.mkdirSync(path.dirname(replaced), {recursive: true})
  fs.chmodSync(sharedJournal, 0o640)
  fs.linkSync(sharedJournal, replaced)
  fs.linkSync(sharedJournal, selector)
  fs.linkSync(language, path.join(output, 'language.txt'))
  // Replacing a journal must not follow its final symlink into the source archive.
  const linkedJournal = journal(label, '3')
  const privateSource = journal(indexed, '3')
  fs.mkdirSync(path.dirname(linkedJournal), {recursive: true})
  fs.chmodSync(privateSource, 0o600)
  fs.symlinkSync(privateSource, linkedJournal)
  runCli(fixture, ...args, '-o', output)
  assertSourceUnchanged()
  assert.equal(fs.statSync(replaced).mode & 0o777, 0o640)
  assert.equal(fs.statSync(selector).mode & 0o777, 0o640)
  assert.equal(fs.lstatSync(linkedJournal).mode & 0o777, 0o600)
  assert.equal(fs.statSync(privateSource).mode & 0o777, 0o600)
  assert.equal(readEvents(replaced).at(-1).change, changes[0])
  assert.equal(readEvents(linkedJournal).at(-1).change, changes[1])
  assert.notEqual(read(path.join(output, 'language.txt')), archivedLanguage)
  const originalEvents = read(selector)
  assert.ok(originalEvents.startsWith(legacyEdit), 'append to, rather than replace, the existing selector history')
  assert.deepEqual(verdicts(parseEvents(originalEvents)), replayVerdicts)

  const standaloneSelector = path.join(dir, 'saved-selector-events.jsonl')
  fs.renameSync(selector, standaloneSelector)
  fs.symlinkSync(standaloneSelector, selector)
  fs.appendFileSync(replaced, legacyEdit)
  runCli(fixture, ...args, '-o', output)
  assertSourceUnchanged()
  assert.equal(fs.lstatSync(selector).isSymbolicLink(), true)
  const appended = read(standaloneSelector)
  assert.ok(appended.startsWith(originalEvents))
  assert.deepEqual(verdicts(parseEvents(appended.slice(originalEvents.length))), replayVerdicts)
  const results = readEvents(replaced).filter(event => event.kind === 'edit' || event.kind === 'rewrite')
  assert.deepEqual(results.map(({kind, change, ok}) => [kind, change, ok]),
    [['rewrite', changes[0], true]], 'rerunning replaces the slot journal')

  const denied = path.join(dir, 'write-denied')
  fs.mkdirSync(selectorLog(path.join(denied, 'indexed')), {recursive: true})
  const deniedReplay = spawnCli(fixture, ...args, '-o', denied)
  assert.equal(deniedReplay.status, 1, deniedReplay.stderr)
  assert.match(deniedReplay.stderr, /EISDIR: .*selector-events\.jsonl/)
  assertSourceUnchanged()
}

function checkCollisions({dir, spawnCli}, archive) {
  const {source, batch, indexed, detached, language, assertSourceUnchanged} = archive
  const fixture = {VERA_CORTEX_FIXTURE: 'no-requests', TMPDIR: dir}
  const alias = path.join(dir, 'archive-link')
  const childAlias = path.join(dir, 'archive-child-link')
  fs.symlinkSync(source, alias, 'dir')
  fs.symlinkSync(indexed, childAlias, 'dir')
  for (const [input, ...outputArgs] of [[source, '-o', source], [source, '-o', alias], [source, '-o', childAlias + '/..'], [alias]]) {
    const collision = spawnCli(fixture, '-p', batch, '--rewrites-for', input, ...outputArgs, 'indexed')
    assert.equal(collision.status, 1, collision.stderr)
    assert.match(collision.stderr, /--rewrites-for and -o must be different directories/)
    assert.doesNotMatch(collision.stderr, /Unexpected provider request/)
  }

  for (const [name, relative, target, reason = /Rewrite output would overwrite the source archive/] of [
    ['nested'],
    ['label', 'indexed', indexed],
    ['refine', 'indexed/refine', path.join(indexed, 'refine')],
    ['slot', 'indexed/refine/1', detached],
    ['late-collision', 'legacy/refine/0.1', detached],
    ['selector', 'indexed/selector-events.jsonl', journal(indexed, '1')],
    ['language', 'language.txt', language],
    ['dangling-selector', 'indexed/selector-events.jsonl', path.join(indexed, 'missing.jsonl'), /Cannot resolve rewrite output symlink/],
  ]) {
    const output = name === 'nested' ? path.join(source, name) : path.join(dir, 'collision-' + name)
    if (relative) {
      const link = path.join(output, relative)
      fs.mkdirSync(path.dirname(link), {recursive: true})
      fs.symlinkSync(target, link)
    }
    const collision = spawnCli(fixture, '-s', 'cortex', '-p', batch, '-o', output, '--rewrites-for', source, 'indexed', 'legacy')
    assert.equal(collision.status, 1, collision.stderr)
    assert.match(collision.stderr, reason)
    assert.doesNotMatch(collision.stderr, /Unexpected provider request/)
    const unaffected = name === 'late-collision' ? 'indexed' : 'legacy'
    assert.equal(fs.existsSync(path.join(output, unaffected)), false, name)
    if (name !== 'language') assert.equal(fs.existsSync(path.join(output, 'language.txt')), false, name)
    if (name === 'nested') assert.equal(fs.existsSync(output), false, name)
  }
  assert.equal(fs.existsSync(path.join(indexed, 'missing.jsonl')), false)
  assertSourceUnchanged()
}

function checkArchives(cli, base) {
  checkSupplements(cli, base)
  checkInterrupted(cli, base)
  const archive = createReplaySource(cli.dir, base)
  checkReplay(cli, archive)
  checkCollisions(cli, archive)
  checkOverwrite(cli, archive)
}

module.exports = {archiveReplies, checkArchives}
