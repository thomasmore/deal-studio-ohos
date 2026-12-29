'use strict'
const $ = id => document.getElementById(id)
let state, lastRender = '', posting = false, clientError = '', historySignature = ''
// An empty selection follows new runs. Links from the player pin the run they were opened from.
let selected = new URLSearchParams(location.search).get('run') || ''
let selectionVersion = 0, awaitingSelection = true, refreshId = 0, appliedRefresh = 0
let promptRun = '', restorePrompt = Boolean(selected), promptEdited = false, autoRunId = ''
let draft = null, loadInitialDraft = !selected, requestedDraft = null, supersededDraftId, startingHeartbeat = false
const streamedLabels = {'mmbert-shared-state-q8-experimental': 'mmBERT shared-state Q8', 'mmbert-q4': 'mmBERT-small Q4'}
const historicalLabels = {e5: 'E5 · safe / uncalibrated', 'laya-safe': 'Laya · safe / uncertain', 'laya-diagnostic': 'Laya · diagnostic / uncalibrated'}
const duration = ms => Number.isFinite(ms) ? ms < 1000 ? `${ms.toFixed(0)} ms` : `${(ms / 1000).toFixed(2)} s` : '—'
function sizePrompt() { $('prompt').style.height = 'auto'; $('prompt').style.height = Math.min(180, $('prompt').scrollHeight) + 'px' }
function text(tag, value, className) { const node = document.createElement(tag); node.textContent = value; if (className) node.className = className; return node }
function metricHint(id, hint) {
  const label = $(id)
  const icon = label.querySelector('[title]'), accessible = label.querySelector('.sr-only')
  if (icon.title !== hint) { icon.title = hint; accessible.textContent = hint }
}
function emptyScreen(container, heading, description, running = false) {
  const box = text('div', '', 'empty-screen' + (running ? ' running' : ''))
  box.append(text('span', '◇', 'empty-mark'), text('h3', heading), text('p', description))
  container.replaceChildren(box)
}
function renderMatched(match, id, errors) {
  const results = $('matched-results')
  $('matched').hidden = !match
  if (!match) { results.replaceChildren(); return }
  if (!match.requests) {
    results.replaceChildren(text('p', match.error || (match.status === 'running' ? 'Comparing both selectors on identical requests…' : 'No matched request data.')))
    return
  }
  const {choice, noul, timing} = match
  const metrics = document.createElement('dl')
  for (const [label, value] of [
    ['Paired replies', `${match.paired} of ${match.requests} requests`],
    ['Choice agreement', choice.compared ? `${choice.agreed} of ${choice.compared} agree · ${choice.compared} of ${choice.eligible} covered` : `0 of ${choice.eligible} covered`],
    ['Mean absolute noul difference', noul.compared ? `${noul.meanAbsoluteDelta.toFixed(3)} · ${noul.compared} of ${noul.eligible} covered` : `0 of ${noul.eligible} covered`],
    ['Matched warm round trips', timing ? `Cloud ${duration(timing.cloudMs)} · Local ${duration(timing.localMs)}` : 'No timed pairs']
  ]) {
    const metric = document.createElement('div')
    metric.append(text('dt', label), text('dd', value))
    metrics.append(metric)
  }
  const link = text('a', 'Matched requests, replies, and replay log ↗')
  link.href = `/artifacts/${id}/shared/selector-comparison.json`
  link.target = '_blank'
  link.rel = 'noopener'
  results.replaceChildren(metrics, text('p', `Replays outside build totals · Cloud ${match.replays.cloud} · Local ${match.replays.local}.`))
  if (timing) results.append(text('p', `${timing.paired} timed pairs · Rust inference ${duration(timing.localInferenceMs)} · Rust process round trips ${duration(timing.localWorkerRoundtripMs)}.`))
  results.append(text('p', 'Timing uses warm requests with complete, valid answers from both selectors.'))
  if (match.error) errors.push(text('p', match.error))
  if (match.errors.cloud || match.errors.local) errors.push(text('p', `Matched request errors · Cloud ${match.errors.cloud} · Local ${match.errors.local}. See the replay log.`))
  results.append(link)
}
function setSelection(id) {
  selected = id
  const url = new URL(location.href)
  if (id) url.searchParams.set('run', id)
  else url.searchParams.delete('run')
  history.replaceState(null, '', url)
}
function clearResults(heading, message, status, notes = message) {
  for (const kind of ['cloud', 'local']) {
    for (const suffix of ['-source', '-runner']) {
      const link = $(kind + suffix)
      link.hidden = true
      link.removeAttribute('href')
    }
    $(kind + '-selector').textContent = $(kind + '-total').textContent = '—'
    $(kind + '-status').textContent = status
    emptyScreen($(kind + '-screen'), heading, message)
  }
  renderMatched(null)
  for (const id of ['decisions', 'errors', 'notes']) {
    $(id).classList.toggle('muted', id !== 'notes')
    $(id).textContent = id === 'notes' ? notes : message
  }
}
function selectRun(id, {keepPrompt = false, startedAutoRunId = ''} = {}) {
  setSelection(id)
  selectionVersion++
  $('result-panels').setAttribute('aria-busy', 'true')
  awaitingSelection = true
  restorePrompt = !keepPrompt
  autoRunId = startedAutoRunId
  if (!autoRunId) {
    promptEdited = false
    draft = null
  }
  // A poll may have followed another tab's run before this POST was acknowledged.
  promptRun = ''
  lastRender = ''
  requestedDraft = null
  loadInitialDraft = false
  if (!keepPrompt) { $('prompt').value = ''; sizePrompt() }
  const message = 'Loading run details…'
  $('status').textContent = message
  $('experiment-note').hidden = true
  clearResults('Loading results', message, 'Loading')
  renderControls()
}
function promptIsGenerating(generation) {
  return ['generating', 'verifying', 'retrying'].includes(generation?.status)
}
function draftProvenance(generation) {
  const link = text('a', 'Draft request and novelty provenance ↗')
  link.href = `/prompts/${generation.id}.json`
  link.target = '_blank'
  link.rel = 'noopener'
  return link
}
function renderControls() {
  const returnRun = selected || state?.history[0]?.id
  $('player').href = returnRun ? '/runner?' + new URLSearchParams({returnRun}) : '/runner'
  const keepLabOpen = promptEdited || draft || !state || startingHeartbeat || state.auto || promptIsGenerating(state.promptGeneration)
  for (const id of ['player', 'cloud-runner', 'local-runner']) {
    if (keepLabOpen) $(id).target = '_blank'
    else $(id).removeAttribute('target')
  }
  for (const id of ['run', 'auto', 'random', 'prompt']) $(id).disabled = awaitingSelection || posting || state.busy || state.auto
  $('stop').disabled = posting || !state?.canStop
}
function render() {
  const writer = !state.writer ? 'Current writer: unavailable' : state.codeWriter
    ? `Current plan and content writer: ${state.writer.provider} · ${state.writer.model} | Current code writer: Local · ${state.codeWriter.model}`
    : `Current writer: ${state.writer.provider} · ${state.writer.model}`
  if ($('writer').textContent !== writer) $('writer').textContent = writer
  const runLabel = state.cortexOnly ? 'Generate program' : 'Run comparison'
  $('run-label').textContent = runLabel
  $('mode').textContent = state.cortexOnly ? 'Generate a VERA program using the Cortex selector.' : 'Compare the same request through Cloud Jev and Local Rust.'
  const generation = state.promptGeneration
  const unusedDraft = generation?.mode === 'manual' && generation.status === 'complete' && !generation.usedBy
  const latest = state.history[0]
  // A Random failure belongs to the current operation only until another run starts.
  const currentFailure = generation?.status === 'failed' && generation.afterRunId === (latest?.id ?? null)
  const manualGeneration = generation?.mode === 'manual' && (promptIsGenerating(generation) || unusedDraft || currentFailure) ? generation : null
  // An older unused draft stays in Notes, but no longer represents the current operation.
  const currentDraft = unusedDraft && generation.id !== supersededDraftId && (!latest || generation.createdAt >= latest.startedAt)
  const pinned = selected && state.history.find(row => row.id === selected)
  if (selected && !pinned) setSelection('')
  const row = pinned || latest
  // On /, recover only a current draft. An explicit Random owns its generation even if a newer run appears first.
  if (loadInitialDraft && (currentDraft || promptIsGenerating(manualGeneration))) requestedDraft = {id: manualGeneration.id, explicit: false}
  loadInitialDraft = false
  if (requestedDraft?.id) {
    const {id, explicit} = requestedDraft
    if (generation?.id !== id || generation.mode !== 'manual') requestedDraft = null
    else if (!promptIsGenerating(generation)) {
      requestedDraft = null
      if (unusedDraft && (explicit || currentDraft)) {
        draft = {id, prompt: generation.prompt}
        restorePrompt = false
        promptEdited = false
        $('prompt').value = draft.prompt
        sizePrompt()
      }
    }
  }
  let promptRow, historyPrompt = row
  if (autoRunId && !posting) {
    // Look past any newer promptless runs, but do not recover requests that predate this Auto.
    let started, newerPrompt
    for (const candidate of state.history) {
      if (candidate.id === autoRunId) { started = candidate; break }
      if (!newerPrompt && candidate.prompt?.trim()) newerPrompt = candidate
    }
    if (started?.prompt?.trim()) {
      promptRow = started
      promptEdited = false
      draft = null
      autoRunId = ''
    } else if (started?.finishedAt || (!state.auto && !state.busy)) {
      promptRun = autoRunId
      autoRunId = ''
    }
    if (autoRunId === '' && started && newerPrompt) historyPrompt = newerPrompt
  }
  if (autoRunId === '' && !requestedDraft?.explicit && historyPrompt?.prompt?.trim() && historyPrompt.id !== promptRun &&
      (restorePrompt || (!promptEdited && !draft && !$('prompt').matches(':focus')))) promptRow = historyPrompt
  if (promptRow) {
    $('prompt').value = promptRow.prompt
    sizePrompt()
    promptRun = promptRow.id
    restorePrompt = false
  }
  const readyDraft = unusedDraft && draft?.id === generation.id && draft.prompt === $('prompt').value
  const readyDraftHint = state.cortexOnly ? `The draft is ready. Select ${runLabel} to generate its program.` : 'The draft is ready. Select Run comparison to generate its previews.'
  const notice = clientError || (!state.busy && !state.auto && currentDraft && !readyDraft ? `An unused generated request is saved. ${runLabel} uses the current editor text.` : state.notice)
  if ($('status').textContent !== notice) $('status').textContent = notice
  $('auto-status').textContent = state.auto ? 'Auto mode on' : 'Auto mode off'
  renderControls()
  const options = state.history.map(row => ({id: row.id, label: `${new Date(row.startedAt).toLocaleTimeString()} · ${(row.prompt||row.promptGeneration?.prompt||('Request '+(row.promptGeneration?.status||'pending'))).slice(0, 65)}`}))
  const optionSignature = options.map(option => option.id).join(',')
  if (optionSignature !== historySignature) {
    $('history').replaceChildren(...(options.length ? options.map(option => { const node = text('option', option.label); node.value = option.id; return node }) : [text('option', 'No saved runs')]))
    historySignature = optionSignature
  } else options.forEach((option,index)=>{if($('history').options[index]?.textContent!==option.label)$('history').options[index].textContent=option.label})
  const cortexRun = row ? row.selector === 'cortex' : state.cortexOnly
  const local = row?.paths.local
  // Older cancelled Cortex rows may say "interrupted" for a local path that never ran.
  const showLocal = !cortexRun && (!row || Boolean(local && local.status !== 'skipped'))
  $('history-label').textContent = state.cortexOnly || cortexRun ? 'Run' : 'Comparison'
  $('result-panels').removeAttribute('aria-busy')
  $('result-panels').classList.toggle('single-result', !showLocal)
  $('cloud-title').textContent = cortexRun ? 'Cortex selector' : 'Cloud Jev'
  $('cloud-subtitle').textContent = row?.codeWriter && row.writer
    ? `Run plan and content writer: ${row.writer.provider} · ${row.writer.model} | Run code writer: Local · ${row.codeWriter.model}`
    : cortexRun ? 'Generated with the Cortex selector' : 'Generated with our cloud model'
  metricHint('cloud-selector-label', cortexRun ? 'Sum of all Cortex selector calls, measured on this host.' : 'Sum of all selector calls in this path, measured on this host.')
  metricHint('cloud-total-label', cortexRun ? 'Host time includes startup, generation, and preview checks.' : 'Per-path host time includes startup, generation, and preview checks. Shared planning time is separate.')
  $('local-screen').closest('.path').hidden = !showLocal
  $('experiment-note').hidden = !showLocal
  if (!row) {
    $('local-title').textContent = state.localSelector?.label || 'mmBERT shared-state Q8'
    $('local-subtitle').textContent = state.localSelector?.available === false ? 'Local model unavailable' : 'Local Rust · uncalibrated'
    const signature = JSON.stringify({runLabel, generation, readyDraft})
    if (signature === lastRender) return
    lastRender = signature
    promptRun = ''
    clearResults('No generated screen', `No results yet. Select ${runLabel} to see results.`, 'Ready',
      'Host previews use the real compiler and VM with approximate SVG layout. They do not measure phone rendering or speed.')
    if(generation) {
      const hint = unusedDraft && !readyDraft ? ' An unused generated request is saved.' : cortexRun && readyDraft ? ' ' + readyDraftHint : ''
      $('notes').replaceChildren(text('p',`Request generation: ${generation.status} · ${generation.attemptCount} attempt(s). ${generation.nextRetryAt?'Next retry: '+new Date(generation.nextRetryAt).toLocaleTimeString()+'. ':''}Requests and semantic checks are saved. Novelty is heuristic.${hint}`))
      if (manualGeneration) $('notes').append(draftProvenance(manualGeneration))
      $('errors').replaceChildren(text('p',generation.error||'No prompt-provider errors reported.'))
    }
    return
  }
  $('history').value = row.id
  const signature = JSON.stringify({row,manualGeneration,readyDraft,runLabel})
  if (signature === lastRender) return
  lastRender = signature
  const decisions = [], errors = []
  const streamed = Object.hasOwn(streamedLabels, row.localModel)
  const runError = error => cortexRun && error === 'Prompt generation stopped. No new comparison will start.' ? 'Prompt generation stopped. No new program run will start.' : error
  const promptError = runError(row.promptGeneration?.error)
  const promptRejected = promptError && row.promptGeneration.mode === 'auto' && !row.prompt?.trim()
  for (const kind of ['cloud', 'local']) {
    const value = kind === 'cloud' ? row.paths.cloud : showLocal ? local : null
    const base = `/artifacts/${row.id}/${kind}/`
    const source = $(kind + '-source'), runner = $(kind + '-runner')
    source.hidden = runner.hidden = !value?.served
    if (value?.served) {
      source.href = base + 'program.vera'
      runner.href = '/runner?' + new URLSearchParams({run: row.id, path: kind})
    } else {
      source.removeAttribute('href')
      runner.removeAttribute('href')
    }

    if (kind === 'local' && !showLocal) continue
    const error = runError(value.error || (cortexRun && value.status === 'not-built' ? value.note : ''))
    const name = kind === 'cloud' ? (cortexRun ? 'Cortex selector' : 'Cloud Jev') : value.selectorSource?.label || row.localLabel || streamedLabels[row.localModel] || historicalLabels[row.localModel] || 'Local E5'
    if (kind === 'local') {
      $('local-title').textContent = name
      $('local-subtitle').textContent = streamed ? 'Local Rust · uncalibrated' : 'Generated with local Rust model'
    }
    $(kind + '-selector').textContent = duration(value.selectorMs)
    $(kind + '-total').textContent = duration(value.totalMs)
    const pending = cortexRun ? 'Waiting to generate the program' : 'Waiting for this path'
    $(kind + '-status').textContent = (({diagnostic:'Diagnostic · uncalibrated logits',complete: value.preview ? 'Generated · approximate host preview' : 'Generated · preview unavailable', uncertain: 'Uncertain · ' + (value.uncertainty || []).join(', '), running: 'Generation in progress', pending, failed: cortexRun ? 'Program generation failed' : 'Path failed', 'not-built': cortexRun ? 'No program built' : 'No screen built', interrupted: 'Interrupted'})[value.status] || value.status) + (value.selectorCalls === 0 ? ' · No selector call' : '')
    const screen = $(kind + '-screen')
    if (value.preview) {
      const img = document.createElement('img'); img.src = base + 'preview.svg'; img.alt = `${name} approximate host preview from the generated program`
      img.addEventListener('error', () => {
        if (img.parentNode === screen) emptyScreen(screen, 'Preview unavailable', 'The saved host preview could not load.')
      })
      screen.replaceChildren(img)
    } else if (value.status === 'running' || value.status === 'pending') {
      emptyScreen(screen, value.status === 'running' ? (cortexRun ? 'Generating the program' : 'Generating the screen') : pending,
        cortexRun ? 'The host runs the app pipeline. A preview appears if the program passes the host preview check.' : 'The real app pipeline runs on the host. Results appear after this path completes.', true)
    } else emptyScreen(screen, value.status === 'uncertain' ? 'The selector is uncertain' : 'No generated screen', error || value.note || (cortexRun ? 'This run did not produce a usable host preview.' : 'This path did not produce a usable host preview.'))
    const group = text('div', '')
    group.append(text('strong', name), text('p', value.note || (value.status === 'pending' || value.status === 'running' ? 'Decisions are pending.' : 'No decision note returned.')))
    if (value.uncertainty?.length) group.append(text('p', 'Local status: ' + value.uncertainty.join(', ') + '. Empty answers are not decisions.'))
    if (value.decisions?.length) {
      const details = document.createElement('details'); details.append(text('summary', `${value.selectorCalls} selector call(s) · actual replies`), text('pre', JSON.stringify(value.decisions, null, 2)))
      group.append(details)
    }
    if (value.selectorCalls) { const link = text('a', 'Selector request and reply log ↗'); link.href = base + 'selector-events.jsonl'; link.target = '_blank'; link.rel = 'noopener'; group.append(link) }
    decisions.push(group)
    if (error && !(promptRejected && value.status === 'interrupted' && error === promptError)) errors.push(text('p', `${name}: ${error}`))
  }
  $('decisions').classList.remove('muted'); $('decisions').replaceChildren(...decisions)
  renderMatched(cortexRun ? null : row.selectorComparison, row.id, errors)
  const planNote = cortexRun ? 'Cortex returns discrete choices; they are not calibrated Jev probabilities.' : row.plan?.sha256 ? `Shared ${row.plan.provider || 'DeepSeek'} plan${row.plan.model ? ` (${row.plan.model})` : ''} · ${duration(row.plan.ms)} · ${row.plan.planningCalls} planning call. SHA-256: ${row.plan.sha256}.` : row.plan ? (row.plan.error || 'One shared plan is created before both paths.') : 'Legacy comparison: independent plans. This run predates the shared-plan contract.'
  const notes = [text('p', planNote)]
  if (cortexRun && row.writer?.provider && row.writer.model) notes.unshift(text('p', `Run writer: ${row.writer.provider} · ${row.writer.model}`))
  if(row.promptGeneration) {
    const generated=row.promptGeneration
    const waiting = cortexRun ? 'Program generation starts only after a fresh request is accepted.' : 'No shared planning call starts until a fresh request is accepted.'
    notes.unshift(text('p',generated.status==='complete'?`Request generated by ${generated.provider || 'DeepSeek'} · ${duration(generated.ms)} · ${generated.attemptCount} attempt(s). Semantic novelty compared ${generated.novelty?.comparedRequests??0} prior requests. This is a heuristic, not a guarantee.`:`Request generation: ${generated.status} · ${generated.attemptCount} attempt(s). ${generated.nextRetryAt?'Next retry: '+new Date(generated.nextRetryAt).toLocaleTimeString()+'. ':''}Novelty checks are heuristic. ${waiting}`))
    const link=text('a','Generated request and novelty provenance ↗');link.href=generated.status==='complete'?`/artifacts/${row.id}/shared/prompt-generation.json`:`/prompts/${generated.id}.json`;link.target='_blank';link.rel='noopener';notes.splice(1,0,link)
    if (promptError) errors.push(text('p', 'Prompt generation: ' + promptError))
  }
  if (!cortexRun && row.plan?.sha256) {
    const link = text('a', 'Shared plan and provenance ↗'); link.href = `/artifacts/${row.id}/shared/shared-plan.json`; link.target = '_blank'; link.rel = 'noopener'; notes.push(link)
    if (row.paths.cloud.planSha256 && local?.planSha256) notes.push(text('p', row.paths.cloud.planSha256 === local.planSha256 ? 'Both paths consumed the same plan hash.' : 'Plan hash mismatch. Do not interpret this comparison.'))
  }
  if (showLocal && streamed) {
    const workers = new Map((local.decisions || []).filter(event => event.timings).map(event => [event.timings.pid, event.timings]))
    for (const worker of workers.values()) notes.push(text('p', `Rust process ${worker.pid} · model startup ${duration(worker.modelStartupMs)} · host startup ${duration(worker.coldStartMs)}.`))
    const inputNote = row.localModel === 'mmbert-shared-state-q8-experimental' ? ' The Q8 tokenizer keeps up to the first 48 tokens of each text.' : ''
    notes.unshift(text('p', 'The selector uses temperature 1 to convert logits to probabilities. The probabilities have no human calibration.' + inputNote))
  } else if (showLocal && row.localModel === 'laya-diagnostic') notes.unshift(text('p','Laya diagnostic mode uses real raw logits at temperature 1. These probabilities are uncalibrated. Official Laya token caps apply and every truncation appears in the selector log. This mode is playground-only and cannot enable app production answers.'))
  if(showLocal && local.selectorSource)notes.push(text('pre',JSON.stringify(local.selectorSource,null,2)))
  if(row.paths.cloud.selectorSource)notes.push(text('p',`${cortexRun ? 'Cortex' : 'Cloud'} selector source: `+JSON.stringify(row.paths.cloud.selectorSource)))
  if (!cortexRun && row.plan?.error && !(promptRejected && row.plan.status === 'not-started')) errors.push(text('p', 'Shared plan: ' + row.plan.error))
  if(manualGeneration) {
    const hint = promptIsGenerating(manualGeneration) ? ' Select Stop to cancel.' : unusedDraft
      ? ' ' + (readyDraft ? readyDraftHint : 'An unused generated request is saved. Its provenance is available below.') : ''
    notes.unshift(text('p',`Request generation: ${manualGeneration.status} · ${manualGeneration.attemptCount} attempt(s). ${manualGeneration.nextRetryAt?'Next retry: '+new Date(manualGeneration.nextRetryAt).toLocaleTimeString()+'. ':''}Novelty checks are heuristic.${hint}`))
    notes.splice(1, 0, draftProvenance(manualGeneration))
    if(manualGeneration.error)errors.unshift(text('p','Prompt generation: '+manualGeneration.error))
  }
  $('errors').classList.toggle('muted', !errors.length); $('errors').replaceChildren(...(errors.length ? errors : [text('p', row.finishedAt ? (cortexRun ? 'No errors reported for this run.' : 'No errors reported for this comparison.') : 'Results are pending.')]))
  notes.push(text('p', 'Host previews use the real compiler and VM with approximate SVG layout. They do not measure phone rendering or speed.'),
    text('p', cortexRun ? 'Build selector time sums all Cortex decision calls.' : streamed ? 'Build selector time includes all calls from that build. The server starts Rust separately and reuses it across runs.' : 'Build selector time sums the selector calls. This comparison uses an earlier local runtime.'),
    text('p', showLocal ? `Saved comparison: ${row.id}. Both paths consume one shared plan. Content and code generation can still vary. A request for replanning stops that path explicitly.` : `Saved program run: ${row.id}.`))
  $('notes').replaceChildren(...notes)
}
async function refresh() {
  const requested = selected, version = selectionVersion, id = ++refreshId
  try {
    const res = await fetch('/api/state' + (requested ? '?selected=' + encodeURIComponent(requested) : ''))
    if (!res.ok) throw Error()
    const next = await res.json()
    if (version !== selectionVersion || id <= appliedRefresh) return
    appliedRefresh = id
    awaitingSelection = false
    if (!posting) startingHeartbeat = false
    state = next
    render()
  } catch (_) {
    if (version !== selectionVersion || id < appliedRefresh) return
    appliedRefresh = id
    $('status').textContent = state?.cortexOnly ? 'The local host is unavailable. Auto mode stops before another program run after the browser lease expires.' : 'The local host is unavailable. Auto mode stops before another pair after the browser lease expires.'
    for (const id of ['run', 'auto', 'random', 'stop']) $(id).disabled = true
  }
}
async function post(endpoint, body) {
  if (!state || posting || (awaitingSelection && endpoint !== '/api/stop')) return
  const version = selectionVersion, previousId = state.promptGeneration?.id
  clientError = ''
  posting = true
  // Hold the editor while polls can arrive before the POST identifies our operation.
  const random = endpoint === '/api/random'
  if (random) requestedDraft = {explicit: true}
  if (body.auto === true) autoRunId = null
  startingHeartbeat = random || body.auto === true
  renderControls()
  try {
    const res = await fetch(endpoint, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Playground-Token': state.token}, body: JSON.stringify(body)})
    const result = await res.json()
    if (!res.ok) throw Error(result.error || 'The request failed.')
    if (endpoint === '/api/run') supersededDraftId = previousId
    if (version === selectionVersion) {
      if (endpoint === '/api/run') selectRun('', {keepPrompt: true, startedAutoRunId: result.autoRunId})
      if (random) requestedDraft = {id: result.promptGenerationId, explicit: true}
    }
  } catch (error) {
    if (random && version === selectionVersion) requestedDraft = null
    if (body.auto === true) autoRunId = ''
    clientError = error.message
  }
  finally {
    // Any poll already in flight could describe the state before this mutation.
    appliedRefresh = refreshId
    posting = false
    await refresh()
  }
}
$('request-form').addEventListener('submit', event => { event.preventDefault(); post('/api/run', {prompt: $('prompt').value,...(draft&&draft.prompt===$('prompt').value?{promptGenerationId:draft.id}:{})}) })
$('auto').addEventListener('click', () => post('/api/run', {auto: true}))
$('stop').addEventListener('click', () => post('/api/stop', {}))
$('random').addEventListener('click', () => post('/api/random', {}))
$('prompt').addEventListener('input', () => {
  promptEdited = true
  restorePrompt = false
  requestedDraft = null
  loadInitialDraft = false
  if (draft && draft.prompt !== $('prompt').value) draft = null
  sizePrompt()
  if (state && !awaitingSelection) render()
})
$('history').addEventListener('change', () => {
  const id = $('history').value
  clientError = ''
  selectRun(id === state.history[0]?.id ? '' : id)
  refresh()
})
if (selected) { $('prompt').value = ''; sizePrompt() }
refresh()
setInterval(refresh, 1000)
