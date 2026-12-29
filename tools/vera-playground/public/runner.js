import { decodeGfxOps, gfxFit, gfxToSurface, paintGfx } from '/api/player/GfxPaint.js';
import { iconPath } from '/api/player/VeraIcons.js';
import { motionDuration, motionPose, pivotPercent, TRANSFORM_DISTANCE } from '/api/player/VeraMotion.js';
import { pathFill } from '/api/player/VeraTheme.js';
import { BUILD, GROUPS, STACKS, TAGS, attribute, clamp, clockText, element, finite, optional, paintTimer, part, sameArray, supportsKind, svgElement, text } from './renderer.mjs';

export { supportsKind };

const byId = id => document.getElementById(id);
const program = byId('program');
const notifications = byId('notifications');
const viewport = byId('viewport');
const placeholder = byId('placeholder');
const statusLine = byId('status');
const notice = byId('notice');
const back = byId('back');
const reset = byId('reset');
const stop = byId('stop');
const filePicker = byId('file');
const FRAME_MS = 1000 / 30;
const MIN_PULSE_MS = 16;
const KEEPALIVE_MS = 60_000;
const REQUEST_MS = 10_000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
const DAY_MS = 86400000;
const SLIDER = Symbol('slider');
const RANGE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
const root = [null];
const liveRoots = [];
const editors = new WeakMap();
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let active = null;
let lastLaunch = null;
let revision = 0;
let loading = false;
let painting = false;
let nextId = 0;
let lifecycle = Promise.resolve();
const POINTER_PRESSES = new Map();

function say(message, error = false) {
  text(statusLine, message);
  statusLine.classList.toggle('error', error);
}

async function json(url, options) {
  const response = await fetch(url, { mode: 'same-origin', redirect: 'error', cache: 'no-store', ...options });
  if (response.status === 204) return null;
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    const error = new Error(result?.error || `Player request failed (HTTP ${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function post(route, body, sessionToken, keepalive = false) {
  return json(`/api/player/${route}`, {
    method: 'POST', keepalive,
    signal: keepalive || route === 'start' ? undefined : AbortSignal.timeout(REQUEST_MS),
    headers: { 'Content-Type': 'application/json', 'X-Playground-Token': sessionToken },
    body: JSON.stringify(body),
  });
}

function playbackControls() {
  stop.disabled = !active && !loading;
  reset.disabled = loading || !lastLaunch;
}

function retire() {
  const previous = active;
  active = null;
  patternQueue.clear();
  stopPatternWorker();
  POINTER_PRESSES.clear();
  if (previous) {
    clearTimeout(previous.wake);
    clearInterval(previous.clock);
    clearInterval(previous.heartbeat);
    previous.queue.length = previous.deferred.length = 0;
  }
  for (const record of liveRoots) dispose(record);
  liveRoots.length = 0;
  root[0] = null;
  program.replaceChildren();
  program.inert = notifications.inert = false;
  viewport.scrollTop = 0;
  viewport.removeAttribute('style');
  back.hidden = true;
  back.disabled = false;
  optional(notice, '');
  placeholder.hidden = false;
  text(placeholder, 'Choose an example or a .vera file to start.');
  return previous;
}

function endSession(context, error) {
  if (context !== active || (error.status !== 403 && error.status !== 410)) return false;
  retire();
  playbackControls();
  const reason = error.status === 403 ? 'Program session ended.' : error.message;
  say(`${reason} Select Reset to start again.`, true);
  return true;
}

function heartbeat(context) {
  const now = performance.now();
  if (context !== active || context.inFlight || context.recovery || now - context.lastRequest < KEEPALIVE_MS) return;
  context.lastRequest = now;
  post('keepalive', { session: context.id }, context.token).then(() => {
    if (context === active && !context.recovery && statusLine.textContent === context.heartbeatError) {
      say(`Running: ${context.name}`);
    }
    context.heartbeatError = null;
  }, error => {
    if (context === active && !endSession(context, error) && !context.inFlight && !context.recovery) {
      say(context.heartbeatError = error.message, true);
    }
  });
}

// Serialize replacements: even a start that finishes after Stop must close its new session.
function changeProgram(load, name) {
  function close({ id, token }) {
    return post('close', { session: id }, token, true).catch(error => {
      // A changed server token or an ended session leaves nothing to close.
      if (error.status !== 403 && error.status !== 410) throw error;
    });
  }
  const turn = ++revision;
  const previous = retire();
  // The server can close a session while input is pending. Send before pagehide can intervene.
  const closing = previous ? close(previous) : null;
  if (closing) void closing.catch(() => {}); // The serialized turn handles the rejection below.
  loading = Boolean(load);
  playbackControls();
  say(load ? `Starting ${name}…` : 'Stopping…');
  if (load) text(placeholder, 'Starting program…');
  lifecycle = lifecycle.then(async pendingClose => {
    let closingSession = previous ?? pendingClose;
    try {
      if (closingSession) {
        await (closing ?? close(closingSession));
        closingSession = null;
      }
      if (turn !== revision) return;
      if (!load) { say('Stopped'); return; }
      const request = await load();
      if (turn !== revision) return;
      lastLaunch = { request, name };
      const { token } = await json('/api/player');
      if (turn !== revision) return;
      const result = await post('start', request, token);
      if (turn !== revision) {
        closingSession = { id: result.session, token };
        await close(closingSession);
        return;
      }
      const context = {
        id: result.session, token, name, queue: [], timers: [], gestures: new Set(),
        edits: new Set(), deferred: [], contacts: new Map(), screenChanges: 0, inputGeneration: 0, unscopedFailure: 0,
        wake: 0, clock: 0, inFlight: null, turn: 0, recovery: null, lastPulse: performance.now(), nextStream: 0,
      };
      active = context;
      // An open editor is not idle just because its program has no frame loop.
      context.lastRequest = performance.now();
      context.heartbeat = setInterval(() => heartbeat(context), KEEPALIVE_MS);
      applyFrame(context, result);
      say(`Running: ${name}`);
      pump(context);
    } catch (error) {
      if (turn === revision) {
        say(error.message, true);
        if (load && !active) text(placeholder, 'The program did not start.');
      }
      // A later turn must finish this close before it can start a replacement.
      return closingSession;
    } finally {
      if (turn === revision) {
        loading = false;
        playbackControls();
      }
    }
  });
}

function handler(node) {
  return node.kind === 'surface' ? node.value : node.action;
}

function actionable(record) {
  return record.live && record.context === active && record.node.enabled !== false &&
    Boolean(record.node.webKey && handler(record.node));
}

function captureInput(record, value) {
  const input = { record, key: record.node.webKey, action: handler(record.node), value };
  if (record.node.kind === 'backhandler') input.screen = record.context.screen;
  return input;
}

function currentBinding({ record, key, action, screen }) {
  return actionable(record) && record.node.webKey === key && handler(record.node) === action &&
    (record.node.kind !== 'backhandler' || (record.context.back === record && record.context.screen === screen));
}

function finishInput(input) {
  const pending = input?.pending;
  if (!pending || pending.stale) return;
  const { previous, next } = pending;
  if (next) next.previous = previous;
  else if (input.record.pending === pending) input.record.pending = previous;
  if (previous) previous.next = next;
  pending.previous = pending.next = null;
}

function invalidateInput(input) {
  finishInput(input);
  if (input?.pending) input.pending.stale = true;
}

function clearPending(record) {
  // A new binding invalidates unsettled edits, not edits already accepted.
  while (record.pending) {
    const pending = record.pending;
    record.pending = pending.previous;
    pending.stale = true;
    pending.previous = pending.next = null;
  }
  if (record.draft) record.draft.generation++;
}

function queueInput(queue, input, stream, optimistic = false) {
  const last = queue.length - 1;
  let index = last;
  // Only surface moves share a run. Discrete inputs (including gesture ends)
  // and slider samples still separate runs; sliders only coalesce at the tail.
  if (input.value?.phase === 'move') {
    while (queue[index]?.value?.phase === 'move' &&
        (queue[index].record !== input.record || queue[index].stream !== stream)) index--;
  }
  const sample = queue[index];
  const coalesce = stream !== undefined && sample?.record === input.record && sample.stream === stream;
  if (optimistic) {
    const previous = input.record.pending;
    const pending = coalesce && previous && sample.pending === previous ? previous : { previous, next: null };
    if (pending !== previous) {
      if (previous) previous.next = pending;
      input.record.pending = pending;
    }
    pending.value = input.value;
    pending.revision = input.draftRevision;
    input.pending = pending;
    // Keep the latest absolute edit visible to a held form action after settlement.
    if (!input.record.draft) input.record.latestAbsoluteEdit = pending;
  }
  input.stream = stream;
  if (coalesce) {
    if (sample.pending !== input.pending) {
      finishInput(sample);
      // A sample moved from the IME queue may already have its own dependency token.
      if (sample.pending && !sample.pending.stale) sample.pending.supersededBy = input.pending;
    }
    // Keep latest-sample arrival order without losing a contact's wait for a send slot.
    if (sample.moveWaitTurn !== undefined) input.moveWaitTurn = sample.moveWaitTurn;
    if (index !== last) queue.copyWithin(index, index + 1);
    queue[last] = input;
  } else queue.push(input);
}

function hasComposition(context) {
  for (const draft of context.edits) if (draft.composing) return true;
  return false;
}

function interact(record, value, stream, optimistic, draftRevision, dependencies) {
  if (!actionable(record)) return;
  const input = captureInput(record, value);
  input.draftRevision = draftRevision;
  input.dependencies = dependencies;
  submitInput(input, stream, optimistic);
}

function submitInput(input, stream, optimistic) {
  const context = input.record.context;
  if (hasComposition(context)) {
    // Keep the captured action behind the text commit, even if blur has already ended IME in the DOM.
    touchFormOf(input, false);
    queueInput(context.deferred, input, stream, optimistic);
    return;
  }
  // Blur/change usually commits first. This also covers controls activated without moving focus.
  editors.get(document.activeElement)?.commit();
  if (touchFormOf(input)) queueInput(context.queue, input, stream, optimistic);
  pump(context);
}

function pulseDeadline(context, deferTickers) {
  if (!context.animated || document.hidden) return Infinity;
  const nextFrame = context.hasSurfaceFrame ? context.lastPulse + FRAME_MS : Infinity;
  // Bound retries even when the worker reports an overdue timer.
  const earliest = context.lastPulse + MIN_PULSE_MS;
  const nextTicker = deferTickers ? context.slowTickerAt : context.tickerAt;
  return Math.min(Math.max(earliest, nextTicker), nextFrame);
}

function boundInput(input, activating = false) {
  if (input.pending?.stale || !currentBinding(input)) return false;
  if (input.dependencies) for (const [field, dependency] of input.dependencies) {
    const { revision } = dependency;
    // A replacement may already be settled. Do not fall back past a dropped edit.
    let pending = activating && !field.draft ? field.latestAbsoluteEdit : dependency.pending;
    while (pending?.supersededBy) pending = pending.supersededBy;
    if (pending?.stale || (revision?.fallback ?? revision)?.failed) return false;
    if (dependency.record && (dependency.generation !== dependency.record.draft.generation ||
        !currentBinding(dependency))) return false;
  }
  return true;
}

function dropInput(input) {
  invalidateInput(input);
  if (input.record.live) input.record.syncControl?.();
}

function validInput(context, input) {
  if (!boundInput(input)) return false;
  const phase = input.value?.phase;
  return !phase || phase === 'down' || input.cleanup || context.contacts.get(input.record)?.has(input.value.id);
}

function takeMove(context, queue) {
  const turn = context.turn + 1;
  let index = 0;
  let oldest = queue[0].moveWaitTurn ?? turn;
  for (let i = 1; i < queue.length; i++) {
    const sample = queue[i];
    // A closed run drains in latest-sample order, before its boundary.
    if (sample.value?.phase !== 'move') return queue.shift();
    const waiting = sample.moveWaitTurn ??= turn;
    if (waiting < oldest && validInput(context, sample)) {
      oldest = waiting;
      index = i;
    }
  }
  if (!index) return queue.shift();
  // In an open run, prefer a contact passed over at an earlier send slot.
  queue[0].moveWaitTurn ??= turn;
  const sample = queue[index];
  queue.copyWithin(index, index + 1);
  queue.pop();
  return sample;
}

function pump(context) {
  if (context !== active || painting || context.replaying) return;
  if (context.recovery) {
    if (!context.inFlight) {
      clearTimeout(context.wake);
      const delay = context.recovery.retryAt - performance.now();
      if (delay > 0) context.wake = setTimeout(() => pump(context), delay);
      else recoverFrame(context);
    }
    return;
  }
  const queue = context.queue;
  const composing = hasComposition(context);
  if (!composing && context.deferred.length) {
    context.replaying = true;
    try {
      let committed = false;
      for (const input of context.deferred) {
        if (!boundInput(input)) {
          dropInput(input);
          continue;
        }
        // Put the completed edit before dependent actions, even during an in-flight turn.
        if (!committed) for (const draft of context.edits) draft.commit();
        committed = true;
        if (input.activate) input.activate(input.record, input.value);
        else if (touchFormOf(input, true, false)) queueInput(queue, input, input.stream);
        else dropInput(input);
      }
    } finally {
      context.deferred.length = 0;
      context.replaying = false;
    }
  }
  if (context.inFlight) return;
  clearTimeout(context.wake);
  for (;;) {
    while (queue.length && !validInput(context, queue[0])) dropInput(queue.shift());
    const candidate = queue[0];
    if (composing && !candidate?.cleanup) return;
    const now = performance.now();
    const stream = candidate?.stream !== undefined;
    const inputAt = candidate ? (stream ? context.nextStream : now) : Infinity;
    let deferTickers = false;
    if (!composing && Number.isFinite(context.tickerAt)) {
      for (const draft of context.edits) {
        if (!draft.debounced) continue;
        deferTickers = true;
        break;
      }
    }
    const pulseAt = composing ? Infinity : pulseDeadline(context, deferTickers);
    const discrete = candidate && (!stream || queue.some(item => item.stream === undefined));
    // An animated surface still gets frames during a continuous drag, without delaying a click or release.
    if (pulseAt <= now && !discrete && (inputAt > now || context.lastWasStream)) {
      if (deferTickers && context.slowTickerAt <= now) {
        for (const draft of context.edits) if (draft.debounced) draft.commit();
        continue;
      }
      context.lastPulse = now;
      context.lastWasStream = false;
      // A frame request can reach the VM after a ticker's deadline. Skip ticks
      // until the debounce ends, or commit the edit first for a slow ticker.
      sendInput(context, null, deferTickers);
    } else if (inputAt <= now) {
      context.lastWasStream = stream;
      if (stream) context.nextStream = now + FRAME_MS;
      sendInput(context, !discrete && candidate.value?.phase === 'move' ? takeMove(context, queue) : queue.shift());
    } else {
      const next = Math.min(inputAt, discrete ? Infinity : pulseAt);
      // A long wait can take several wakes; pump still checks the original deadline.
      if (Number.isFinite(next)) context.wake = setTimeout(() => pump(context), clamp(next - now, 1, MAX_TIMEOUT_MS));
    }
    return;
  }
}

function confirmGesture(context, input) {
  const phase = input?.value?.phase;
  if (!phase || input.cleanup) return;
  const { record, value: { id } } = input;
  let contacts = context.contacts.get(record);
  if (phase === 'down' && !contacts) context.contacts.set(record, contacts = new Map());
  if (phase === 'down' || phase === 'move') contacts?.set(id, input);
  else if (contacts?.delete(id) && !contacts.size) context.contacts.delete(record);
}

function survivesFailure(input) {
  const { generation, scoped, record: { context, draft } } = input;
  // Sliders, switches and selections already carry absolute values. A rejected
  // editor must not drop those changes while keeping the button that uses them.
  if (input.pending && !draft) return context.unscopedFailure < context.inputGeneration;
  return generation === context.inputGeneration || (scoped && generation >= context.unscopedFailure);
}

function discardInputs(context, rejected, message) {
  const generation = ++context.inputGeneration;
  const rejectedRevision = rejected?.draftRevision;
  if (rejectedRevision && boundInput(rejected)) {
    rejectedRevision.failed = true;
    rejected.record.draft.retain(rejectedRevision, rejected.value, message);
  } else context.unscopedFailure = generation;
  if (rejected?.pending) rejected.pending.stale = true;
  const lists = [context.queue, context.deferred];
  function filterInputs(keep) {
    for (const inputs of lists) {
      let size = 0;
      for (const input of inputs) {
        if (keep(input)) inputs[size++] = input;
        else dropInput(input);
      }
      inputs.length = size;
    }
  }
  let gestures, unfinished;
  filterInputs(input => {
    // Keep newer edits and independent actions in either queue.
    const newerEdit = input.draftRevision && input.draftRevision !== rejectedRevision;
    const keep = (input.cleanup || newerEdit || survivesFailure(input)) && boundInput(input);
    const phase = input.value?.phase;
    if (!phase || input.cleanup) return keep;

    // We are about to release every capture. An unacknowledged down may
    // survive only with its terminal, which can be in the deferred queue.
    const { record, value: { id } } = input;
    let pointers = gestures?.get(record);
    if (phase === 'down') {
      if (keep) {
        if (!pointers) (gestures ??= new Map()).set(record, pointers = new Map());
        pointers.set(id, [input]);
        (unfinished ??= new Set()).add(input);
      } else pointers?.delete(id);
    } else {
      const gesture = pointers?.get(id);
      if (!gesture) return false;
      if (phase === 'move') {
        if (keep) {
          gesture.push(input);
          unfinished.add(input);
        }
      } else {
        pointers.delete(id);
        if (keep) for (const sample of gesture) unfinished.delete(sample);
      }
    }
    return keep;
  });
  if (unfinished?.size) filterInputs(input => !unfinished.has(input));

  rejected?.record.syncControl?.();
  for (const cancel of context.gestures) cancel();
  // Capturing in the DOM is not an ACK. Only contacts already accepted by the
  // VM need a terminal, including those whose physical up was waiting in line.
  let cleanups;
  for (const contacts of context.contacts.values()) {
    for (const input of contacts.values()) {
      (cleanups ??= []).push({ ...input, value: { ...input.value, phase: 'cancel' }, dependencies: undefined,
        stream: undefined, cleanup: true });
    }
  }
  context.contacts.clear();
  if (cleanups) context.queue.unshift(...cleanups);
}

document.addEventListener('pointerdown', event => POINTER_PRESSES.delete(event.pointerId), true);
document.addEventListener('pointercancel', event => POINTER_PRESSES.delete(event.pointerId), true);
document.addEventListener('pointerup', event => {
  const id = event.pointerId;
  const press = POINTER_PRESSES.get(id);
  if (press) {
    press.released = true;
    setTimeout(() => { if (POINTER_PRESSES.get(id) === press) POINTER_PRESSES.delete(id); }, 0);
  }
}, true);

// A blur can submit a draft and finish its failed turn before the press is released.
function capturePress(control, record, value) {
  const press = captureInput(record, value);
  press.control = control;
  press.generation = record.context.inputGeneration;
  touchFormOf(press, false);
  const { kind } = record.node;
  // Absolute controls need only their own binding and the composition they confirmed.
  if (kind === 'checkbox' || kind === 'toggle' || kind === 'slider' || kind === 'select') press.scoped = true;
  return press;
}

function currentPress(press, activating = false) {
  return press && !press.record.context.recovery && survivesFailure(press) && boundInput(press, activating);
}

function bindPress(control, current, payload, activate, target = control) {
  let enterPress, spacePress, keyClick, labelClick;
  const svg = control instanceof SVGElement;
  function capture() {
    const record = current();
    return record && actionable(record) ? capturePress(control, record, payload?.(record)) : null;
  }
  function complete(press, forwardLabel = false) {
    const record = current();
    if (!record || !actionable(record)) return false;
    const value = payload?.(record);
    if (press !== undefined &&
        (!currentPress(press, true) || press.control !== control || press.record !== record || press.value !== value)) return false;
    if (forwardLabel) {
      // The label's native default action forwards a second click, not necessarily with the same pointer ID.
      const forwarded = labelClick = press ?? capturePress(control, record, value);
      setTimeout(() => { if (labelClick === forwarded) labelClick = undefined; }, 0);
    } else activate?.(record, value, press);
    return true;
  }
  function expectKeyClick(press) {
    keyClick = press;
    setTimeout(() => { if (keyClick === press) keyClick = undefined; }, 0);
  }
  target.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    labelClick = undefined;
    const press = capture();
    if (press) POINTER_PRESSES.set(event.pointerId, press);
  });
  control.addEventListener('keydown', event => {
    keyClick = labelClick = undefined;
    if (event.key === ' ') {
      if (!event.repeat) spacePress = capture();
      if (svg) event.preventDefault();
    } else if (event.key === 'Enter') {
      if (!event.repeat) enterPress = capture();
      else {
        const record = current();
        if (!currentPress(enterPress, true) || enterPress.record !== record || enterPress.value !== payload?.(record)) {
          enterPress = null;
          event.preventDefault();
          return;
        }
      }
      if (svg) {
        event.preventDefault();
        complete(enterPress);
      } else expectKeyClick(enterPress);
    }
  });
  control.addEventListener('keyup', event => {
    if (event.key === 'Enter') enterPress = undefined;
    if (event.key !== ' ') return;
    const press = spacePress;
    spacePress = undefined;
    if (press === undefined) return;
    if (svg) complete(press);
    else expectKeyClick(press);
  });
  control.addEventListener('blur', () => {
    enterPress = undefined;
    if (spacePress !== undefined) spacePress = null;
  });
  target.addEventListener('click', event => {
    const forwardLabel = target !== control && event.target !== control;
    let press;
    if (target !== control && event.target === control && labelClick) {
      press = labelClick;
      labelClick = undefined;
    } else if (event.pointerType || (event.detail && event.pointerId !== -1)) {
      // Older browsers dispatch MouseEvent for click, without a pointer ID.
      let id = event.pointerId;
      if (id === undefined) {
        for (const [pointerId, captured] of POINTER_PRESSES) {
          if (captured.control === control && captured.released) { id = pointerId; break; }
        }
      }
      press = POINTER_PRESSES.get(id) ?? null;
      POINTER_PRESSES.delete(id);
    } else if (!forwardLabel) {
      // Assistive-technology clicks need not have a prior key press.
      press = keyClick;
      keyClick = undefined;
    }
    if (!complete(press, forwardLabel)) event.preventDefault();
  });
}

function bindButton(button, current, payload, activate = interact) {
  bindPress(button, current, payload, (record, value, press) => {
    const context = record.context;
    if (activate === interact && isFormAction(record)) {
      const input = captureInput(record, value);
      input.dependencies = press?.dependencies;
      submitInput(input);
    } else if (hasComposition(context)) {
      const input = press ?? captureInput(record, value);
      input.activate = activate;
      context.deferred.push(input);
    } else activate(record, value);
  });
}

function sendInput(context, input, frameOnly) {
  const turn = ++context.turn;
  const body = { session: context.id, turn };
  if (input) Object.assign(body, { key: input.key, value: input.value });
  else if (frameOnly) body.frameOnly = true;
  playerRequest(context, 'input', body, result => {
    finishInput(input);
    if (!input?.cleanup) {
      if (result.rolledBack) discardInputs(context, input, result.notice);
      else confirmGesture(context, input);
    }
    applyFrame(context, result, input);
    if (input && !input.cleanup && !result.rolledBack) say(`Running: ${context.name}`);
  }, error => {
    finishInput(input);
    if (endSession(context, error)) return;
    if (error.status === 400 || error.status === 409 || error.status === 413 || error.status === 415) {
      if (!input?.cleanup) {
        discardInputs(context, input, error.message);
        say(error.message, true);
      }
      return;
    }
    // A transport failure does not tell us whether the VM ran this turn.
    context.recovery = { input, turn, retryAt: 0, delay: 250 };
    program.inert = notifications.inert = back.disabled = true;
    // Fence every held press, even if recovery finds a scoped rejection. Keep
    // pointer snapshots until release so a native range drag cannot resume unbound.
    context.unscopedFailure = ++context.inputGeneration;
    for (const cancel of context.gestures) cancel();
    say('Connection to the program was interrupted. Reconnecting…', true);
  });
}

function playerRequest(context, route, body, accept, fail) {
  context.lastRequest = performance.now();
  context.inFlight = post(route, body, context.token).then(result => {
    if (context === active) accept(result);
  }, error => {
    if (context === active) fail(error);
  }).finally(() => {
    context.inFlight = null;
    pump(context);
  });
}

function recoverFrame(context) {
  const recovery = context.recovery;
  const { input, turn } = recovery;
  playerRequest(context, 'frame', { session: context.id, turn }, result => {
    const receipt = result.receipt?.turn === turn ? result.receipt : null;
    const ack = receipt && !receipt.rolledBack ? input : null;
    const lostEdit = !receipt && Boolean(input?.draftRevision);
    const rejected = receipt ? receipt.rolledBack && !input?.cleanup : lostEdit;
    const editMessage = 'The edit was not confirmed. Change it or press Escape to restore the accepted value.';
    const correctionMessage = 'The correction was not confirmed. Change it or press Escape to restore the accepted value.';
    let heldDrafts;
    function holdDraft(draft) {
      const correction = receipt && input?.draftRevision && input.record.draft === draft;
      const finish = draft.holdUnconfirmed(ack, correction ? correctionMessage : editMessage);
      if (finish) (heldDrafts ??= []).push(finish);
    }
    // Quarantine debounced edits and queued drafts before removing optimistic values.
    // Preserve pending pointer cancellations, but never replay the edits or actions.
    for (const draft of context.edits) holdDraft(draft);
    let cleanups;
    for (const queued of context.queue) {
      if (queued.cleanup) (cleanups ??= []).push(queued);
      else {
        if (queued.draftRevision) holdDraft(queued.record.draft);
        invalidateInput(queued);
      }
    }
    context.queue.length = 0;
    for (const queued of context.deferred) invalidateInput(queued);
    context.deferred.length = 0;
    let unconfirmed = lostEdit;
    let message = lostEdit ? editMessage : receipt?.notice;
    if (receipt) {
      result.rolledBack = receipt.rolledBack;
      result.notice = receipt.notice;
      if (!receipt.rolledBack) confirmGesture(context, input);
    }
    if (rejected) discardInputs(context, input, message);
    else if (!ack) invalidateInput(input);
    applyFrame(context, result, receipt ? input : null);
    if (heldDrafts) for (const finish of heldDrafts) {
      const draftMessage = finish();
      if (!draftMessage) continue;
      if (!unconfirmed || draftMessage === correctionMessage) message = draftMessage;
      unconfirmed = true;
    }
    // Keep an unrelated rollback notice; the draft has its own inline issue.
    if (unconfirmed && (!receipt?.rolledBack || message === correctionMessage || !receipt.notice)) {
      optional(notice, message);
    }
    // Retire confirmed contacts instead of replaying the interrupted gesture.
    if (!rejected) discardInputs(context, null);
    // The frame fenced off the old turn. Only an unacknowledged cleanup can
    // be sent as a fresh turn, and only if its binding survived the redraw.
    if (!receipt && input?.cleanup && boundInput(input)) context.queue.push(input);
    if (cleanups) for (const cleanup of cleanups) context.queue.push(cleanup);
    context.recovery = null;
    program.inert = notifications.inert = back.disabled = false;
    say(unconfirmed ? message : `Running: ${context.name}`, unconfirmed);
  }, error => {
    if (endSession(context, error)) return;
    recovery.retryAt = performance.now() + recovery.delay;
    recovery.delay = Math.min(REQUEST_MS, recovery.delay * 2);
  });
}

// The worker resolves the same light VeraTheme used by the lab's SVG renderer.
const colors = Object.entries({
  '--app-background': 'background', '--paper': 'surface', '--raised': 'surfaceRaised',
  '--v-surface-disabled': 'surfaceDisabled',
  '--ink': 'ink', '--ink-soft': 'inkSoft', '--muted': 'inkMuted', '--line': 'line',
  '--v-accent': 'primary', '--v-on-accent': 'onPrimary', '--v-accent-ink': 'primaryInk', '--v-accent-fill': 'primaryFill',
  '--v-secondary': 'secondaryFill', '--v-on-secondary': 'secondaryInk',
  '--v-field': 'fieldFill', '--v-field-line': 'fieldLine',
  '--v-success-ink': 'successInk', '--v-success-fill': 'successFill',
  '--v-warning-ink': 'warningInk', '--v-warning-fill': 'warningFill',
  '--danger': 'danger', '--v-danger-ink': 'dangerInk', '--v-danger-fill': 'dangerFill',
  '--v-path': 'pathDefault', '--v-path-muted': 'pathMuted',
});
const lengths = Object.entries({
  '--v-gap': 'gapBase', '--v-pad': 'padCard', '--v-inset': 'padBase', '--v-radius': 'radiusCard',
  '--v-control-radius': 'radiusControl', '--v-control-height': 'controlHeight',
  '--v-display': 'sizeDisplay', '--v-title': 'sizeTitle', '--v-heading': 'sizeHeading',
  '--v-body': 'sizeBody', '--v-caption': 'sizeCaption', '--v-metric': 'sizeMetric', '--v-eyebrow': 'sizeEyebrow',
});

function applyTheme(context, theme) {
  const previous = context.theme;
  for (const [css, field] of colors) {
    if (previous?.[field] !== theme[field]) viewport.style.setProperty(css, theme[field]);
  }
  for (const [css, field] of lengths) {
    if (previous?.[field] !== theme[field]) viewport.style.setProperty(css, `${theme[field]}px`);
  }
  if (previous?.headingFontFamily !== theme.headingFontFamily) {
    viewport.style.setProperty('--v-heading-font', theme.headingFontFamily ? 'Noto Serif, serif' : 'inherit');
  }
  if (previous?.metricFontFamily !== theme.metricFontFamily) {
    viewport.style.setProperty('--v-metric-font', theme.metricFontFamily === 'Noto Serif' ? 'Noto Serif, serif' :
      theme.metricFontFamily || 'inherit');
  }
  context.theme = theme;
}

function uncoverProgramFocus() {
  const focused = document.activeElement;
  if (!notifications.firstElementChild || !program.contains(focused)) return;
  const stack = notifications.getBoundingClientRect();
  const bounds = focused.getBoundingClientRect();
  const overlap = bounds.bottom + 6 - stack.top; // Include the focus outline.
  if (bounds.top < stack.bottom && overlap > 0) viewport.scrollTop += overlap;
}

new ResizeObserver(([entry]) => {
  viewport.style.setProperty('--notification-inset', `${entry.borderBoxSize[0].blockSize}px`);
  uncoverProgramFocus();
}).observe(notifications, { box: 'border-box' });
program.addEventListener('focusin', uncoverProgramFocus);

function applyFrame(context, { tree, theme, animated, hasSurfaceFrame, notice: message, tickerInMs, slowTickerInMs, rolledBack }, input) {
  const receivedAt = performance.now();
  applyTheme(context, theme);
  const previousScreen = context.screen;
  context.back = null;
  context.screen = null;
  context.timers.length = 0;
  context.acceptedInput = rolledBack ? null : input;
  root[0] = tree;
  painting = true;
  try {
    if (!rolledBack) clearFormRejections(input);
    patchChildren(program, liveRoots, root, context);
    if (context.snackbars?.length) {
      // Paint visits the current tree in order. After disposal, insert new callouts
      // where they belong without moving the surviving ones.
      let next = notifications.firstElementChild;
      for (const host of context.snackbars) {
        if (host === next) next = next.nextElementSibling;
        else notifications.insertBefore(host, next);
      }
    }
  } finally {
    if (context.snackbars) context.snackbars.length = 0;
    painting = false;
    context.acceptedInput = null;
  }
  if (context.screen !== previousScreen) viewport.scrollTop = 0;
  back.hidden = !context.back;
  placeholder.hidden = true;
  if (!input?.cleanup && (message || input)) optional(notice, message || '');
  context.animated = animated;
  context.hasSurfaceFrame = hasSurfaceFrame;
  context.tickerAt = tickerInMs === null ? Infinity : receivedAt + tickerInMs;
  context.slowTickerAt = slowTickerInMs === null ? Infinity : receivedAt + slowTickerInMs;
  if (context.timers.length && !context.clock) {
    context.clock = setInterval(() => {
      const now = Date.now();
      for (const record of context.timers) paintTimer(record, now);
    }, 250);
  } else if (!context.timers.length && context.clock) {
    clearInterval(context.clock);
    context.clock = 0;
  }
}

// Keep controls in their slots across redraws, except for Screens matched by the worker.
function identity(node, index) {
  if (node.kind === 'screen') return `screen:${node.screenKey}`;
  const type = node.kind === 'field' && node.style === 'multiline' ? 'textarea' : node.kind;
  if (node.kind === 'field' || node.kind === 'numberfield' || node.kind === 'timefield' || node.kind === 'datefield') {
    // The worker key identifies the editor binding, independently of its displayed label.
    return `${type}:${index}:${node.webKey}`;
  }
  return `${type}:${index}`;
}

function patchChildren(host, records, nodes, context, parent = null, from = 0, to = nodes.length) {
  let slot = 0, remaining, reorderFrom, preceding;
  for (let i = from; i < to; i++) {
    const node = nodes[i];
    if (!node) continue; // The server can leave null placeholders for inactive tab panes.
    const key = identity(node, i);
    let record = records[slot];
    if (!remaining && record && record.key !== key && (node.kind === 'screen' || record.node.kind === 'screen')) {
      remaining = new Map();
      reorderFrom = slot;
      preceding = record.el.previousElementSibling;
      for (let j = slot; j < records.length; j++) remaining.set(records[j].key, records[j]);
    }
    if (remaining) {
      record = remaining.get(key);
      remaining.delete(key);
    }
    if (record?.key === key) {
      paint(record, node, context);
    } else {
      const replacement = createRecord(node, key, context, parent);
      paint(replacement, node, context);
      if (!remaining) {
        if (record) {
          dispose(record);
          record.el.replaceWith(replacement.el);
        } else host.append(replacement.el);
      }
      record = replacement;
    }
    records[slot++] = record;
  }
  if (remaining) {
    for (const record of remaining.values()) {
      dispose(record);
      record.el.remove();
    }
    // Remove obsolete siblings before ordering what remains, so inserting or
    // removing a sibling does not detach a focused Screen.
    let next = preceding ? preceding.nextElementSibling : host.firstElementChild;
    for (let i = reorderFrom; i < slot; i++) {
      const { el } = records[i];
      if (el === next) next = next.nextElementSibling;
      else host.insertBefore(el, next);
    }
  } else {
    for (let i = slot; i < records.length; i++) {
      dispose(records[i]);
      records[i].el.remove();
    }
  }
  records.length = slot;
}

function dispose(record) {
  record.live = false;
  clearPending(record);
  if (record.node.kind === 'screen') record.context.screenChanges++;
  record.context.contacts.delete(record);
  record.release?.();
  if (record.children) for (const child of record.children) dispose(child);
}

function blurRetargetedButton(record, before, node) {
  const button = document.activeElement;
  if (!(button instanceof HTMLButtonElement) || (button !== record.el &&
      (button.parentElement !== (record.snackbarHost ?? record.el) ||
       !button.matches('.vera-callout-action, .vera-row-action')))) return;
  // A wire key can change even when the displayed action still serves the same target.
  if (node.webTargetChanged || !node.webKey || before.action !== node.action ||
      !Object.is(before.eventValue, node.eventValue) || before.text !== node.text ||
      before.label !== node.label || before.value !== node.value) button.blur();
}

function paint(record, node, context) {
  const previous = record.node;
  record.node = node;
  if (previous && (previous.webKey !== node.webKey || handler(previous) !== handler(node) ||
      (previous.enabled !== false && node.enabled === false))) {
    if (previous.webKey !== node.webKey) blurRetargetedButton(record, previous, node);
    clearPending(record);
    context.contacts.delete(record);
  }
  record.draft?.reconcile(context.acceptedInput);
  if (!previous || previous.style !== node.style) record.el.dataset.style = node.style;
  record.update?.(node, previous);
  if (record.snackbarHost) (context.snackbars ??= []).push(record.snackbarHost);
  if (node.kind === 'screen') {
    if (!previous) context.screenChanges++;
    context.screen = record;
  }
  if (node.kind === 'backhandler' && actionable(record)) context.back = record;
  if (node.kind === 'timer') {
    context.timers.push(record);
    paintTimer(record, Date.now());
  }
  if (record.host) {
    const screenChanges = context.screenChanges;
    if (node.kind === 'tabs') {
      const index = tabIndex(node);
      const paneChanged = previous?.paneKey !== node.paneKey;
      if (paneChanged && record.children.length) patchChildren(record.host, record.children, [], context, record);
      patchChildren(record.host, record.children, node.children, context, record, index, Math.min(index + 1, node.children.length));
      if (paneChanged || context.screenChanges !== screenChanges) record.host.scrollTop = 0;
    } else {
      patchChildren(record.host, record.children, node.children, context, record);
      if (node.kind === 'scroll' && context.screenChanges !== screenChanges) record.host.scrollTop = 0;
    }
  }
}

function valueOf(record, value) {
  return record.pending ? record.pending.value : value;
}

const FORM_BOUNDS = new Set(['section', 'card']);
const INDEPENDENT_FORM = 1, SHARED_FORM = 2;

function isFormAction({ node: { kind } }) {
  return kind === 'button' || kind === 'cell' || kind === 'iconbutton';
}

function collectFields(record, fields, command, draftsOnly) {
  const count = fields.length;
  const { node } = record;
  let ownership = 0;
  if (command && isFormAction(record) && node.action && !node.formMode) {
    ownership = node.action === command.action && node.eventValue === command.eventValue ? SHARED_FORM : INDEPENDENT_FORM;
  }
  if (record.syncControl && (!draftsOnly || record.draft)) fields.push(record);
  if (record.children) for (const child of record.children) {
    ownership = Math.max(ownership, collectFields(child, fields, command, draftsOnly));
  }
  // Another copy of this command shares the form; a different command owns its branch.
  if (ownership === INDEPENDENT_FORM) fields.length = count;
  return ownership;
}

function formFieldsOf(control, command = control.node) {
  const fields = [];
  const surface = control.node.kind === 'surface';
  for (let child = control, parent = child.parent; parent; child = parent, parent = parent.parent) {
    for (const sibling of parent.children) {
      if (sibling !== child) collectFields(sibling, fields, command, surface);
    }
    // A pointer handler uses the closest group with an editor, not every nearby form.
    if (FORM_BOUNDS.has(parent.node.kind) || (surface && fields.length)) break;
  }
  return fields;
}

function captureDraft(field) {
  const { draft } = field;
  const dependency = captureInput(field);
  // A redraw can clear the edit while Chromium still displays its composition.
  dependency.generation = draft.composing ? draft.compositionGeneration : draft.generation;
  return dependency;
}

function captureCompositionOf(input) {
  const { record } = input;
  const { kind } = record.node;
  if (kind === 'numberfield') {
    // A step can correct a rejected number, but not step from a replaced draft.
    input.scoped = true;
    input.dependencies ??= new Map([[record, captureDraft(record)]]);
    return;
  }
  if (kind !== 'checkbox' && kind !== 'toggle' && kind !== 'slider') return;
  if (!hasComposition(record.context)) return;
  // An absolute control can confirm a neighbor's composition even when another branch owns its Save.
  const previous = input.dependencies;
  for (const field of formFieldsOf(record, null)) {
    const draft = field.draft;
    if (!draft?.composing || previous?.has(field)) continue;
    const dependency = captureDraft(field);
    dependency.revision = draft.dependencyRevision;
    if (input.dependencies === previous) input.dependencies = new Map(previous);
    input.dependencies.set(field, dependency);
  }
}

function clearFormRejections(input) {
  if (input?.record.node.formMode !== 'reset') return;
  // The rejected value never reached the VM; even an unchanged model can be a reset.
  for (const field of formFieldsOf(input.record)) field.draft?.resetRejection();
}

function touchFormOf(input, touch = true, captureAbsolute = true) {
  const { record, value } = input;
  const surface = record.node.kind === 'surface';
  if (!surface && !isFormAction(record)) {
    if (!touch) captureCompositionOf(input);
    return true;
  }
  input.generation ??= record.context.inputGeneration;
  if ((surface && value !== undefined && value.phase !== 'down') || record.node.formMode) {
    // A surviving down still needs its terminal; reset and independent commands need no draft.
    input.scoped = true;
    return true;
  }
  // A surface's pointer handler can confirm a nearby draft through a different command.
  const fields = formFieldsOf(record, surface ? null : record.node);
  input.scoped = surface || fields.length > 0;
  const previous = input.dependencies;
  let ready = true;
  for (const field of fields) {
    const { draft } = field;
    const captured = previous?.get(field);
    const pending = !draft && captured ? field.latestAbsoluteEdit : field.pending;
    if (touch) {
      // Local validation is advisory and only applies to form commands, not gestures.
      if (!surface) field.touch?.();
      if (draft?.rejection) ready = false;
    }
    const revision = draft?.dependencyRevision;
    const changed = draft
      ? (pending || revision || draft.composing) && (!captured || (revision && revision !== captured.revision))
      : captureAbsolute && pending && pending !== captured?.pending;
    if (!changed) continue;
    // Absolute edits can rebind their own control on ACK. Freeze the newest
    // edit at activation, not while replaying a composition.
    const dependency = draft ? captureDraft(field) : { pending };
    if (draft) {
      dependency.revision = revision;
      if (pending && pending.revision === revision) dependency.pending = pending;
    }
    // An activation can update dependencies without changing the held key's snapshot.
    if (input.dependencies === previous) input.dependencies = new Map(previous);
    input.dependencies.set(field, dependency);
  }
  return ready;
}

function setInput(input, value) {
  const str = String(value);
  if (input.value !== str) input.value = str;
}

function labelFor(parent, input, fallback) {
  const label = part(parent, 'label', 'vera-field-label vera-optional');
  input.id = `vera-control-${++nextId}`;
  label.htmlFor = input.id;
  return str => {
    optional(label, str);
    attribute(input, 'aria-label', str ? null : fallback);
  };
}

function draftEditor(record, input, read, model, debounced = false) {
  const context = record.context;
  const issue = part(record.el, 'p', 'vera-draft-issue');
  issue.id = `${input.id}-issue`;
  issue.hidden = true;
  const shortcuts = input.getAttribute('aria-keyshortcuts');
  let timer, compositionEnd, base, rejection, editRevision;
  let validationIssue = '';
  let dirty = false, staleComposition = false, commitAfterComposition = false;
  function syncIssue() {
    const message = rejection?.message ?? validationIssue;
    optional(issue, message);
    attribute(input, 'aria-invalid', message ? 'true' : null);
    attribute(input, 'aria-describedby', message ? issue.id : null);
  }
  function setRejection(next) {
    rejection = next;
    syncIssue();
    attribute(input, 'aria-keyshortcuts', next ? (shortcuts ? `${shortcuts} Escape` : 'Escape') : shortcuts);
    attribute(input, 'title', next ? 'Press Escape to restore the accepted value.' : null);
  }
  function resetDraft() {
    clearTimeout(timer);
    editRevision = undefined;
    dirty = commitAfterComposition = false;
    if (rejection) setRejection(undefined);
    staleComposition = draft.composing;
    if (!draft.composing) context.edits.delete(draft);
  }
  const draft = {
    debounced,
    composing: false,
    generation: 0,
    get rejection() { return rejection; },
    get keepValue() { return dirty || !!rejection || draft.composing; },
    get dependencyRevision() {
      return dirty && actionable(record) ? editRevision : record.pending?.revision ?? rejection?.revision;
    },
    resetRejection() {
      if (!rejection) return;
      clearPending(record);
      resetDraft();
      record.resetValidation?.();
    },
    setValidationIssue(message) {
      validationIssue = message;
      syncIssue();
    },
    commit() {
      if (painting || !dirty || !record.live) return;
      if (draft.composing) { commitAfterComposition = true; return; }
      clearTimeout(timer);
      dirty = false;
      context.edits.delete(draft);
      const value = read(input, record.node);
      if (value !== undefined && value !== valueOf(record, base) && actionable(record)) {
        const edit = captureInput(record, value);
        edit.draftRevision = editRevision;
        queueInput(context.queue, edit, undefined, true);
      } else {
        // A press captured before blur may still depend on the pending value.
        editRevision.fallback = record.pending?.revision;
        editRevision = editRevision.fallback;
      }
      record.syncControl();
    },
    step(value) {
      if (rejection) setRejection(undefined);
      editRevision = {};
      interact(record, value, undefined, true, editRevision);
    },
    retain(revision, value, message) {
      // Leave this revision visible without retrying it or cancelling a later edit.
      if (revision !== editRevision) return;
      clearTimeout(timer);
      dirty = commitAfterComposition = false;
      setRejection({ message, value, revision });
      if (!draft.composing) context.edits.delete(draft);
    },
    holdUnconfirmed(ack, message) {
      const revision = editRevision;
      if (!revision || revision === ack?.draftRevision || revision === rejection?.revision || !actionable(record) ||
          (!dirty && record.pending?.revision !== revision)) return;
      // The DOM draft belongs to this binding and its accepted value (or the
      // echo of its own ACK), not to a programmatic replacement in the snapshot.
      const binding = captureInput(record);
      const generation = draft.generation;
      const accepted = ack?.record === record ? ack.value : base;
      revision.failed = true;
      draft.retain(revision, read(input, record.node), message);
      return () => {
        // Replacing a Screen disposes its own subtree, not editors in the surrounding shell.
        if (!record.live || rejection?.revision !== revision) return;
        if (currentBinding(binding) && draft.generation === generation &&
            base === accepted && (draft.composing || rejection.value !== base)) return message;
        resetDraft();
        record.syncControl();
      };
    },
    reconcile(ack) {
      const value = model(record.node);
      const ownEdit = ack?.record === record && value === ack.value;
      if (base !== undefined && value !== base && !ownEdit) {
        // A programmatic replacement invalidates debounced and already queued edits alike.
        clearPending(record);
        resetDraft();
        if (value === '') record.resetValidation?.();
      }
      base = value;
    },
  };
  editors.set(input, draft);
  record.draft = draft;
  record.release = () => {
    clearTimeout(timer);
    clearTimeout(compositionEnd);
    context.edits.delete(draft);
  };
  function flush() {
    draft.commit();
    pump(context);
  }
  function changed(event) {
    if (!record.live) return;
    if (staleComposition && (draft.composing || event.isComposing || event.inputType === 'insertCompositionText' ||
        event.inputType === 'insertFromComposition')) {
      if (!draft.composing) record.syncControl();
      return;
    }
    staleComposition = false;
    if (draft.composing && rejection && rejection.revision === editRevision) return;
    clearTimeout(timer);
    const correcting = rejection && !draft.composing && !event.isComposing;
    if (correcting) {
      const value = read(input, record.node);
      if (value === undefined || value === rejection.value) {
        dirty = commitAfterComposition = false;
        context.edits.delete(draft);
        record.syncControl();
        pump(context);
        return;
      }
      setRejection(undefined);
    }
    if (!dirty) editRevision = {};
    dirty = true;
    context.edits.add(draft);
    if (correcting) record.syncControl();
    if (!draft.composing && !event.isComposing) {
      record.validate?.(input.value);
      // Match VeraPreview.changeField. A number stepper or picker still commits on change.
      if (commitAfterComposition) {
        commitAfterComposition = false;
        draft.commit();
      } else if (debounced) timer = setTimeout(flush, 400);
    }
    pump(context);
  }
  input.addEventListener('compositionstart', () => {
    clearTimeout(timer);
    clearTimeout(compositionEnd);
    staleComposition = false;
    if (!dirty) editRevision = {};
    // The IME may keep displaying this draft until compositionend even after the model changes.
    draft.compositionGeneration = draft.generation;
    draft.composing = dirty = true;
    context.edits.add(draft);
    pump(context);
  });
  input.addEventListener('compositionend', event => {
    // Let the browser's final input event settle before a deferred gesture can commit this draft.
    compositionEnd = setTimeout(() => {
      if (!record.live) return;
      draft.composing = false;
      if (staleComposition) {
        context.edits.delete(draft);
        record.syncControl();
        pump(context);
      } else if (rejection && rejection.revision === editRevision) {
        // Finishing an interrupted composition updates the visible draft, not the queue.
        rejection.value = read(input, record.node);
        if (rejection.value === base) setRejection(undefined);
        context.edits.delete(draft);
        record.syncControl();
        pump(context);
      } else changed(event);
    }, 0);
  });
  input.addEventListener('input', changed);
  input.addEventListener('change', flush);
  input.addEventListener('blur', () => {
    if (painting || !record.live) return;
    flush();
    if (!draft.composing) record.validate?.(input.value);
  });
  input.addEventListener('keydown', event => {
    if (event.isComposing || draft.composing) return;
    if (event.key === 'Escape' && rejection) {
      event.preventDefault();
      setRejection(undefined);
      record.syncControl();
    } else if (event.key === 'Enter' && (input.tagName !== 'TEXTAREA' || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      flush();
      record.validate?.(input.value);
    }
  });
  return draft;
}

const PATTERN_TIMEOUT_MS = 250;
const patternQueue = new Set();
let patternWorker, patternJob, patternTimer;

function stopPatternWorker() {
  clearTimeout(patternTimer);
  patternWorker?.terminate();
  patternWorker = patternJob = undefined;
}

function finishPatternCheck(result, failed = false) {
  const job = patternJob;
  if (failed) stopPatternWorker();
  else {
    clearTimeout(patternTimer);
    patternJob = undefined;
  }
  job?.show?.(result);
  runPatternCheck();
}

function runPatternCheck() {
  if (patternJob || !patternQueue.size) return;
  patternJob = patternQueue.values().next().value;
  patternQueue.delete(patternJob);
  if (!patternWorker) {
    patternWorker = new Worker('/pattern-worker.js');
    patternWorker.onmessage = ({ currentTarget, data }) => {
      if (currentTarget === patternWorker) finishPatternCheck(data);
    };
    patternWorker.onerror = event => {
      event.preventDefault();
      if (event.currentTarget === patternWorker) finishPatternCheck('Could not check validation pattern', true);
    };
  }
  patternTimer = setTimeout(finishPatternCheck, PATTERN_TIMEOUT_MS, 'Pattern check timed out', true);
  patternWorker.postMessage(patternJob.input);
}

function checkPattern(pattern, value, show) {
  const job = { input: [pattern, value], show };
  patternQueue.add(job);
  runPatternCheck();
  return () => {
    // Drop queued work, but let an in-flight check use its remaining budget.
    // Replacing a worker on every keystroke would defeat reuse.
    patternQueue.delete(job);
    job.show = null;
  };
}

function validEmail(value) {
  // Find an interior domain dot separately so two domain runs don't backtrack over it.
  const dot = value.indexOf('.', value.indexOf('@') + 2);
  return dot >= 0 && dot < value.length - 1 && /^[^\s@]+@[^\s@]+$/.test(value);
}

function textField(record, initial) {
  const inline = initial.style !== 'multiline';
  const input = element(inline ? 'input' : 'textarea');
  if (inline) input.type = 'text';
  else {
    input.rows = 3;
    input.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter');
  }
  const label = labelFor(record.el, input, 'Text');
  record.el.append(input);
  record.el.classList.add('vera-control');
  const draft = draftEditor(record, input, el => el.value, node => node.value, true);
  let touched = false;
  let validatedValue, cancelCheck;
  function invalidateCheck() {
    cancelCheck?.();
    cancelCheck = validatedValue = undefined;
  }
  function showIssue(value) {
    if (value === validatedValue) return;
    invalidateCheck();
    validatedValue = value;
    const node = record.node;
    const message = !value ? (node.required ? node.requiredMessage || 'Required' : '')
      : value.length < node.minLength ? node.minLengthMessage || `Enter at least ${node.minLength} characters`
      : node.maxLength >= 0 && value.length > node.maxLength ? node.maxLengthMessage || `Enter at most ${node.maxLength} characters`
      : node.email && !validEmail(value) ? node.emailMessage || 'Enter a valid email address' : '';
    draft.setValidationIssue(message);
    if (!message && value && node.pattern) {
      cancelCheck = checkPattern(node.pattern, value, result => {
        cancelCheck = undefined;
        if (input.value !== value) {
          validatedValue = undefined;
          return;
        }
        draft.setValidationIssue(result === false ? node.patternMessage || 'Invalid format' : result === true ? '' : result);
      });
    }
  }
  record.validate = value => { touched = true; showIssue(value); };
  record.touch = () => record.validate(input.value);
  record.resetValidation = () => {
    touched = false;
    invalidateCheck();
    draft.setValidationIssue('');
  };
  const release = record.release;
  record.release = () => {
    invalidateCheck();
    release();
  };
  record.syncControl = () => {
    if (!draft.keepValue) setInput(input, valueOf(record, record.node.value));
    if (touched && !draft.composing) showIssue(input.value);
  };
  return (node, previous) => {
    label(node.label);
    const mode = node.keyboardType === 'number' ? 'decimal' : node.keyboardType === 'phone' ? 'tel' : node.keyboardType;
    attribute(input, 'inputmode', mode || null);
    attribute(input, 'aria-required', node.required ? 'true' : null);
    input.disabled = !actionable(record);
    if (previous && (
      previous.required !== node.required || previous.requiredMessage !== node.requiredMessage ||
      previous.minLength !== node.minLength || previous.minLengthMessage !== node.minLengthMessage ||
      previous.maxLength !== node.maxLength || previous.maxLengthMessage !== node.maxLengthMessage ||
      previous.email !== node.email || previous.emailMessage !== node.emailMessage ||
      previous.pattern !== node.pattern || previous.patternMessage !== node.patternMessage
    )) {
      invalidateCheck();
      draft.setValidationIssue('');
    }
    record.syncControl();
  };
}

function numberField(record) {
  const input = element('input');
  input.type = 'text';
  input.inputMode = 'numeric';
  const label = labelFor(record.el, input, 'Number');
  const row = part(record.el, 'div', 'vera-stepper');
  const minus = part(row, 'button');
  text(minus, '−');
  row.append(input);
  const plus = part(row, 'button');
  text(plus, '+');
  record.el.classList.add('vera-control');
  const readNumber = (el, node) => {
    const typed = Number.parseFloat(el.value);
    return Number.isFinite(typed) ? clamp(Math.round(typed), node.minimum, node.maximum) : undefined;
  };
  const draft = draftEditor(record, input, readNumber, node => node.numberValue);
  const current = () => draft.rejection ? readNumber(input, record.node) ?? draft.rejection.value
    : valueOf(record, record.node.numberValue);
  function step(record, direction) {
    draft.commit();
    const { step, minimum, maximum } = record.node;
    const before = current();
    const value = clamp(before + direction * Math.max(1, Math.round(step)), minimum, maximum);
    if (value !== before) draft.step(value);
    else pump(record.context);
    record.syncControl();
  }
  function bindStep(button, direction) {
    bindPress(button, () => record, () => direction, (_, value, press) => {
      const { context } = record;
      if (hasComposition(context)) {
        const input = press ?? capturePress(button, record, value);
        input.activate = step;
        context.deferred.push(input);
      } else step(record, value);
    });
  }
  bindStep(minus, -1);
  bindStep(plus, 1);
  record.syncControl = () => {
    const value = current();
    if (!draft.keepValue) setInput(input, value);
    minus.disabled = input.disabled || value <= record.node.minimum;
    plus.disabled = input.disabled || value >= record.node.maximum;
  };
  return node => {
    label(node.label);
    attribute(minus, 'aria-label', node.label ? `Decrease ${node.label}` : 'Decrease');
    attribute(plus, 'aria-label', node.label ? `Increase ${node.label}` : 'Increase');
    input.disabled = !actionable(record);
    record.syncControl();
  };
}

function dateInputValue(day) {
  const date = new Date(Math.floor(day) * DAY_MS);
  return date.getUTCFullYear() > 0 ? date.toISOString().split('T', 1)[0].replace(/^\+0*/, '') : '';
}

function timeOrDateField(record, initial) {
  const date = initial.kind === 'datefield';
  const input = element('input');
  input.type = date ? 'date' : 'time';
  const label = labelFor(record.el, input, date ? 'Date' : 'Time');
  record.el.append(input);
  record.el.classList.add('vera-control');
  const draft = draftEditor(record, input, el => {
    const n = el.valueAsNumber;
    return Number.isFinite(n) ? n / (date ? DAY_MS : 60000) : undefined;
  }, node => node.numberValue);
  record.syncControl = () => {
    if (!draft.keepValue) {
      const value = valueOf(record, record.node.numberValue);
      setInput(input, date ? dateInputValue(value) : clockText(value));
    }
  };
  return node => { label(node.label); input.disabled = !actionable(record); record.syncControl(); };
}

function checkField(record, initial) {
  const label = part(record.el, 'label', 'vera-check');
  const title = part(label, 'span', 'vera-optional');
  const input = part(label, 'input');
  input.type = 'checkbox';
  if (initial.kind === 'toggle') input.setAttribute('role', 'switch');
  record.el.classList.add('vera-control');
  let dependencies;
  // Blur may finish composition before the native click commits the change.
  bindPress(input, () => record, undefined, (_, value, press) => { dependencies = press?.dependencies; }, label);
  input.addEventListener('change', () => {
    const captured = dependencies;
    dependencies = undefined;
    interact(record, input.checked, undefined, true, undefined, captured);
  });
  record.syncControl = () => { input.checked = valueOf(record, record.node.checked); };
  return node => {
    optional(title, node.label);
    attribute(input, 'aria-label', node.label ? null : (initial.kind === 'toggle' ? 'Switch' : 'Checkbox'));
    input.disabled = !actionable(record);
    record.syncControl();
  };
}

function sliderField(record) {
  const row = part(record.el, 'div', 'vera-slider-label');
  const input = element('input');
  input.type = 'range';
  const label = labelFor(row, input, 'Slider');
  const output = part(row, 'output');
  output.htmlFor.add(input.id);
  record.el.append(input);
  record.el.classList.add('vera-control');
  let drag, dragId, lastKey;
  const keys = new Map();
  input.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || !actionable(record)) return;
    dragId = event.pointerId;
    drag = capturePress(input, record);
    POINTER_PRESSES.set(dragId, drag);
  });
  input.addEventListener('keydown', event => {
    const key = event.key;
    if (!RANGE_KEYS.has(key)) return;
    lastKey = key;
    if (drag?.released) drag = undefined;
    if (!event.repeat) keys.set(key, actionable(record) ? capturePress(input, record) : null);
    if (!currentPress(keys.get(key))) event.preventDefault();
  });
  input.addEventListener('keyup', event => keys.delete(event.key));
  input.addEventListener('blur', () => keys.clear());
  function showValue(value) {
    const display = String(value);
    text(output, display);
    attribute(input, 'aria-valuetext', display);
  }
  input.addEventListener('input', () => {
    // Native range inputs emit more samples while the original pointer is held.
    const activeDrag = drag && POINTER_PRESSES.get(dragId) === drag ? drag : undefined;
    if (record.context.recovery || (activeDrag && !currentPress(activeDrag))) {
      record.syncControl();
      return;
    }
    const value = input.valueAsNumber;
    showValue(value);
    const press = activeDrag ?? keys.get(lastKey);
    interact(record, value, SLIDER, true, undefined, press?.dependencies);
  });
  record.syncControl = () => {
    const value = valueOf(record, record.node.eventValue);
    // The native range snaps its thumb to the step; the caption still describes the model.
    setInput(input, value);
    showValue(value);
  };
  return node => {
    label(node.label);
    attribute(input, 'min', node.minimum);
    attribute(input, 'max', node.maximum);
    input.disabled = !actionable(record);
    record.syncControl();
  };
}

function selectField(record) {
  // Native select does not report activation of an already selected option.
  record.el.classList.add('vera-control');
  const label = part(record.el, 'label', 'vera-field-label vera-optional');
  const trigger = part(record.el, 'button', 'vera-select-trigger');
  const value = part(trigger, 'span');
  const list = part(record.el, 'div', 'vera-select-options');
  const id = `vera-control-${++nextId}`;
  trigger.id = label.htmlFor = id;
  label.id = `${id}-label`;
  value.id = `${id}-value`;
  list.id = `${id}-options`;
  list.hidden = true;
  list.setAttribute('role', 'listbox');
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-controls', list.id);
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-describedby', value.id);

  const selected = () => valueOf(record, Math.floor(record.node.eventValue));
  const close = (restoreFocus = false) => {
    if (list.hidden) return;
    list.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus();
  };
  const open = (fallback = 0) => {
    if (trigger.disabled) return;
    list.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    (list.children[selected()] || list.children[fallback]).focus();
  };
  bindPress(trigger, () => record, undefined, () => { if (list.hidden) open(); else close(true); });
  // Keep the popup open until click even where a button press blurs without moving focus.
  record.el.addEventListener('mousedown', event => {
    if (!list.hidden && event.button === 0 && (trigger.contains(event.target) || event.target.parentElement === list)) {
      event.preventDefault();
    }
  });
  record.el.addEventListener('focusout', event => {
    if (!record.el.contains(event.relatedTarget)) close();
  });
  record.el.addEventListener('keydown', event => {
    const { key } = event;
    if (event.repeat && (key === 'Enter' || key === ' ')) {
      event.preventDefault();
    } else if (key === 'Escape' && !list.hidden) {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.target === trigger && (key === 'ArrowDown' || key === 'ArrowUp')) {
      event.preventDefault();
      open(key === 'ArrowUp' ? list.children.length - 1 : 0);
    } else if (event.target.parentElement === list) {
      if (key === 'Tab') close(true);
      else if (['Home', 'End', 'ArrowUp', 'ArrowDown'].includes(key)) {
        event.preventDefault();
        const next = key === 'Home' ? list.firstElementChild : key === 'End' ? list.lastElementChild :
          key === 'ArrowUp' ? event.target.previousElementSibling : event.target.nextElementSibling;
        next?.focus();
      }
    }
  });
  record.syncControl = () => {
    const index = selected();
    text(value, list.children[index]?.textContent ?? 'Select an option');
    for (let i = 0; i < list.children.length; i++) attribute(list.children[i], 'aria-selected', String(i === index));
  };
  return (node, previous) => {
    optional(label, node.label);
    for (const control of [trigger, list]) {
      attribute(control, 'aria-labelledby', node.label ? label.id : null);
      attribute(control, 'aria-label', node.label ? null : 'Select an option');
    }
    if (!previous || !sameArray(previous.options, node.options)) {
      while (list.children.length > node.options.length) {
        const option = list.lastElementChild;
        if (document.activeElement === option) close(true);
        option.remove();
      }
      node.options.forEach((name, i) => {
        let option = list.children[i];
        if (!option) {
          option = part(list, 'button');
          option.setAttribute('role', 'option');
          option.tabIndex = -1;
          bindButton(option, () => list.hidden ? null : record, () => i, (current, index) => {
            close(true);
            interact(current, index, undefined, true);
            current.syncControl();
          });
        }
        text(option, name);
      });
    }
    trigger.disabled = !actionable(record) || !node.options.length;
    if (trigger.disabled) close();
    record.syncControl();
  };
}

function tabIndex(node) {
  return node.eventValue;
}

function tabs(record) {
  const bar = part(record.el, 'div', 'vera-tabbar');
  bar.setAttribute('role', 'tablist');
  const pane = part(record.el, 'div', 'vera-tabpane');
  pane.setAttribute('role', 'tabpanel');
  const id = `vera-tabs-${++nextId}`;
  pane.id = `${id}-pane`;
  record.host = pane;
  return node => {
    while (bar.children.length > node.options.length) bar.lastElementChild.remove();
    const selected = tabIndex(node);
    for (let i = 0; i < node.options.length; i++) {
      let button = bar.children[i];
      if (!button) {
        button = part(bar, 'button');
        button.id = `${id}-tab-${i}`;
        button.setAttribute('role', 'tab');
        button.setAttribute('aria-controls', pane.id);
        bindButton(button, () => record, () => i);
        button.addEventListener('keydown', event => {
          const count = bar.children.length;
          let index;
          if (event.key === 'ArrowRight') index = (i + 1) % count;
          else if (event.key === 'ArrowLeft') index = (i - 1 + count) % count;
          else if (event.key === 'Home') index = 0;
          else if (event.key === 'End') index = count - 1;
          else return;
          event.preventDefault();
          bar.children[index].focus();
          interact(record, index);
        });
      }
      text(button, node.options[i]);
      attribute(button, 'aria-selected', i === selected ? 'true' : 'false');
      button.tabIndex = i === selected ? 0 : -1;
      button.disabled = !actionable(record);
    }
    attribute(pane, 'aria-labelledby', bar.children[selected]?.id);
  };
}

function surfaceOps(node) {
  const ops = decodeGfxOps(node.drawing);
  if (!node.drawingNonFinite) return ops;
  // Restore exceptional numbers on the same preorder traversal used by drawView.
  const numbers = JSON.parse(node.drawingNonFinite);
  let index = 0, next = 0;
  function restore(list) {
    for (const op of list) {
      while (numbers[next]?.[0] === index) {
        const [, key, value] = numbers[next++];
        if (typeof key === 'number') op.points[key] = Number(value);
        else op[key] = Number(value);
      }
      index++;
      restore(op.children);
    }
  }
  restore(ops);
  return ops;
}

function surface(record) {
  const picture = part(record.el, 'canvas');
  picture.setAttribute('aria-label', 'Drawing surface');
  const ctx = picture.getContext('2d');
  // ArkUI canvas uses vp in font declarations. Browser canvas uses CSS pixels.
  const font = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'font');
  Object.defineProperty(ctx, 'font', { set(value) { font.set.call(this, value.replace('vp ', 'px ')); } });
  // The painter sets effects in CSS pixels, but Canvas does not transform these values with the geometry.
  let bitmapScaleX = 1, bitmapScaleY = 1, bitmapBlurScale = 1;
  for (const [name, toBitmap] of [
    ['shadowOffsetX', value => value * bitmapScaleX],
    ['shadowOffsetY', value => value * bitmapScaleY],
    ['shadowBlur', value => value * bitmapBlurScale],
    ['filter', value => value.replace(/^blur\(([^()]+)px\)$/, (_, radius) => `blur(${Number(radius) * bitmapBlurScale}px)`)],
  ]) {
    const property = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, name);
    if (property) Object.defineProperty(ctx, name, {...property, set(value) { property.set.call(this, toBitmap(value)); }});
  }
  let ops = [], drifting = false, animation = 0;
  let fillsWindow = false, needsLayout = false, width = 0, height = 0;
  const parts = [];
  const poses = [];
  function layoutTop(el) {
    // Layout offsets ignore scrolling and Transform, neither of which changes the allotted height.
    let top = 0;
    for (; el; el = el.offsetParent) top += el.offsetTop + (el.offsetParent?.clientTop ?? 0);
    return top;
  }
  function resize() {
    if (fillsWindow) {
      const top = layoutTop(record.el);
      // Leave room for the rest of the program below the surface, including its bottom inset.
      const below = Math.max(0, layoutTop(program) + program.offsetHeight - top - record.el.offsetHeight);
      const blockSize = `${Math.max(160, layoutTop(viewport) + viewport.clientHeight - top - below)}px`;
      if (picture.style.getPropertyValue('--surface-height') !== blockSize) picture.style.setProperty('--surface-height', blockSize);
    }
    const box = getComputedStyle(picture);
    width = parseFloat(box.width);
    height = parseFloat(box.height);
    if (!(width > 0 && height > 0)) return;
    const density = Math.min(devicePixelRatio, 960 / Math.max(width, height));
    const pixelsWide = Math.max(1, Math.round(width * density));
    const pixelsHigh = Math.max(1, Math.round(height * density));
    if (picture.width !== pixelsWide) picture.width = pixelsWide;
    if (picture.height !== pixelsHigh) picture.height = pixelsHigh;
    bitmapScaleX = pixelsWide / width;
    bitmapScaleY = pixelsHigh / height;
    // Blur takes one radius; rounding the bitmap dimensions can make the two scales slightly different.
    bitmapBlurScale = Math.sqrt(bitmapScaleX * bitmapScaleY);
    ctx.setTransform(bitmapScaleX, 0, 0, bitmapScaleY, 0, 0);
  }
  function repaint(layout = false) {
    needsLayout ||= layout;
    if (!animation) animation = requestAnimationFrame(draw);
  }
  const observer = new ResizeObserver(() => repaint(true));
  observer.observe(picture);
  function motionChanged() {
    if (reducedMotion.matches) for (const part of parts) part.start = -Infinity;
    if (drifting || parts.length) repaint();
  }
  reducedMotion.addEventListener('change', motionChanged);
  function draw(now) {
    animation = 0;
    if (needsLayout) {
      needsLayout = false;
      resize();
    }
    if (!(width > 0 && height > 0)) return;
    const node = record.node;
    const animate = !reducedMotion.matches;
    let playing = drifting && animate;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const progress = animate && part.duration ? (now - part.start) / part.duration : 1;
      if (progress < 1) playing = true;
      poses[i] = motionPose(part.preset, progress);
    }
    // Like VeraPreview, fill and cover stretch the box, not the fitted drawing inside it.
    paintGfx(ctx, ops, record.context.theme, width, height, node.minimum, node.maximum,
      1, node.style === 'clear', false, poses, animate ? now : -1);
    if (playing) repaint();
  }
  const pointers = new Map();
  const release = id => { if (picture.hasPointerCapture(id)) picture.releasePointerCapture(id); };
  function cancelPointers() {
    record.context.gestures.delete(cancelPointers);
    for (const id of pointers.keys()) {
      pointers.delete(id);
      release(id);
    }
  }
  record.release = () => {
    reducedMotion.removeEventListener('change', motionChanged);
    observer.disconnect();
    cancelAnimationFrame(animation);
    cancelPointers();
  };
  function point(event) {
    const box = getComputedStyle(picture);
    const w = parseFloat(box.width), h = parseFloat(box.height);
    if (!(w > 0 && h > 0)) return;
    const { minimum, maximum } = record.node;
    // Capture keeps the canvas as target outside its bounds, with offsets in its local axes.
    const [x, y] = gfxToSurface(gfxFit(w, h, minimum, maximum), event.offsetX, event.offsetY);
    return { x, y };
  }
  function replayMotion(now = performance.now()) {
    if (!parts.length || reducedMotion.matches) return;
    for (const part of parts) part.start = now;
    repaint();
  }
  picture.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    if (!actionable(record)) {
      // A decorative picture has no VM turn to wait for.
      replayMotion();
      return;
    }
    const xy = point(event);
    if (!xy) return;
    const id = event.pointerId;
    picture.setPointerCapture(id);
    pointers.set(id, xy);
    record.context.gestures.add(cancelPointers);
    interact(record, { phase: 'down', id, ...xy });
  });
  picture.addEventListener('pointermove', event => {
    const id = event.pointerId;
    if (!pointers.has(id)) return;
    const xy = point(event);
    if (!xy) return;
    pointers.set(id, xy);
    interact(record, { phase: 'move', id, ...xy }, id);
  });
  function end(event, phase) {
    const id = event.pointerId;
    const last = pointers.get(id);
    if (!last) return;
    pointers.delete(id);
    if (!pointers.size) record.context.gestures.delete(cancelPointers);
    const xy = phase === 'up' ? point(event) || last : last;
    interact(record, { phase, id, ...xy });
    release(id);
  }
  picture.addEventListener('pointerup', event => end(event, 'up'));
  picture.addEventListener('pointercancel', event => end(event, 'cancel'));
  picture.addEventListener('lostpointercapture', event => end(event, 'cancel'));
  function activate(press) {
    if (!actionable(record)) return;
    const { minimum, maximum } = record.node;
    // The fitted drawing is centered. Use an ID outside the DOM pointerId range.
    const center = { id: Number.MAX_SAFE_INTEGER, x: minimum / 2, y: maximum / 2 };
    interact(record, { phase: 'down', ...center }, undefined, false, undefined, press?.dependencies);
    interact(record, { phase: 'up', ...center });
  }
  let spacePress;
  picture.addEventListener('keydown', event => {
    if (!actionable(record) || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    if (event.repeat) return;
    if (event.key === 'Enter') activate();
    else spacePress = capturePress(picture, record);
  });
  picture.addEventListener('keyup', event => {
    if (event.key !== ' ' || !spacePress) return;
    const press = spacePress;
    spacePress = undefined;
    if (currentPress(press, true)) activate(press);
  });
  picture.addEventListener('blur', () => { spacePress = undefined; });
  // Assistive technology can click without a key press; physical clicks already sent a pair.
  picture.addEventListener('click', event => {
    if (!event.pointerType && event.detail === 0) activate();
  });
  return (node, previous) => {
    const rebound = previous && previous.webKey !== node.webKey;
    if (rebound) {
      cancelPointers();
      parts.length = poses.length = 0;
    }
    const resized = !previous || previous.minimum !== node.minimum || previous.maximum !== node.maximum;
    if (resized) picture.style.aspectRatio = `${node.minimum} / ${node.maximum}`;
    const fill = node.style === 'fill' || node.style === 'cover';
    const changedFit = fill !== fillsWindow;
    if (changedFit) {
      fillsWindow = fill;
      if (fill) {
        observer.observe(viewport);
        observer.observe(program);
      } else {
        observer.unobserve(viewport);
        observer.unobserve(program);
        picture.style.removeProperty('--surface-height');
      }
    }
    const accepted = record.context.acceptedInput;
    const touched = accepted?.record === record && accepted.value?.phase === 'down' && currentBinding(accepted);
    const now = performance.now();
    if (!previous || previous.drawing !== node.drawing || previous.drawingNonFinite !== node.drawingNonFinite || rebound) {
      ops = surfaceOps(node);
      drifting = false;
      let i = 0;
      for (const op of ops) {
        if (op.kind === 'drift') drifting = true;
        if (op.kind !== 'moving') continue;
        const part = parts[i++] ??= { preset: op.fx, trigger: op.sweep, duration: motionDuration(op.fx), start: -Infinity };
        const restyled = part.preset !== op.fx;
        // A NaN trigger is stable across redraws; changing only a preset cannot wake a resting part.
        if (!Object.is(part.trigger, op.sweep)) {
          part.trigger = op.sweep;
          if (!touched) part.start = reducedMotion.matches ? -Infinity : now;
        } else if (restyled && now - part.start >= part.duration) part.start = -Infinity;
        if (restyled) {
          part.preset = op.fx;
          part.duration = motionDuration(op.fx);
        }
      }
      parts.length = poses.length = i;
      record.el.toggleAttribute('data-moving', i > 0);
    }
    // Start the accepted drawing once, including parts the down handler just added or retriggered.
    if (touched) replayMotion(now);
    repaint(fill || changedFit || resized);
    const interactive = actionable(record);
    record.el.toggleAttribute('data-interactive', interactive);
    attribute(picture, 'role', interactive ? 'button' : 'img');
    if (!interactive && document.activeElement === picture) picture.blur();
    attribute(picture, 'tabindex', interactive ? 0 : null);
  };
}

function vectorPath(record) {
  const image = svgElement('svg', { viewBox: '0 0 100 100', class: 'vera-vector' });
  const path = svgElement('path');
  image.append(path);
  record.el.append(image);
  bindButton(path, () => record, current => current.node.eventValue);
  return node => {
    attribute(path, 'd', node.commands);
    const fill = pathFill(record.context.theme, node.style);
    // ArkUI writes alpha first; SVG uses CSS hex order.
    attribute(path, 'fill', fill.length === 9 ? `#${fill.slice(3)}${fill.slice(1, 3)}` : fill);
    const enabled = actionable(record);
    attribute(path, 'role', enabled ? 'button' : null);
    attribute(path, 'aria-label', enabled ? 'Drawing action' : null);
    attribute(path, 'tabindex', enabled ? '0' : null);
    image.toggleAttribute('data-spins', node.spinPeriodMs > 0);
    if (node.spinPeriodMs > 0) image.style.setProperty('--spin-time', `${node.spinPeriodMs}ms`);
  };
}

function transform(record) {
  return (node, previous) => {
    if (!previous || previous.numberValue !== node.numberValue) record.el.style.transitionDuration = `${Math.max(0, node.numberValue)}ms`;
    if (!previous || !sameArray(node.series, previous.series)) {
      const { series: p } = node;
      record.el.style.transform = `perspective(${TRANSFORM_DISTANCE}px) translate3d(${finite(p[3])}px, ${finite(p[4])}px, ${finite(p[5])}px) rotateZ(${finite(p[2])}deg) rotateY(${finite(p[1])}deg) rotateX(${finite(p[0])}deg) scale(${finite(p[6], 1)})`;
      record.el.style.opacity = String(clamp(finite(p[7], 1), 0, 1));
    }
    if (!previous || previous.minimum !== node.minimum) {
      record.el.style.inlineSize = node.minimum > 0 ? `${node.minimum}px` : '';
      record.el.style.aspectRatio = node.minimum > 0 ? '1' : '';
    }
  };
}

function motion(record) {
  const { style } = record.el;
  let frame = null;
  let preset, start, duration;

  function rest() {
    frame = null;
    style.transform = style.transformOrigin = style.opacity = '';
  }
  function draw(now) {
    const progress = (now - start) / duration;
    if (reducedMotion.matches || progress >= 1) {
      rest();
      return;
    }
    const p = motionPose(preset, progress);
    const perspective = p.axisX || p.axisY ? 'perspective(2400px) ' : '';
    style.transformOrigin = `50% ${pivotPercent(p.pivotY)}`;
    style.transform = `translate(${p.dx}px, ${p.dy}px) ${perspective}rotate3d(${p.axisX}, ${p.axisY}, ${p.axisZ}, ${p.angle}deg) scale(${p.scale * p.scaleX}, ${p.scale * p.scaleY})`;
    style.opacity = String(p.opacity);
    frame = requestAnimationFrame(draw);
  }
  function cancel() {
    if (frame === null) return;
    cancelAnimationFrame(frame);
    rest();
  }
  record.release = cancel;

  // A redraw or preset change alone does not replay the entrance.
  return (node, previous) => {
    if (!previous || Object.is(previous.numberValue, node.numberValue)) return;
    const length = reducedMotion.matches ? 0 : motionDuration(node.style);
    if (!length) {
      cancel();
      return;
    }
    preset = node.style;
    start = performance.now();
    duration = length;
    if (frame === null) frame = requestAnimationFrame(draw);
  };
}

const rendererHooks = {
  actionable, bindButton, iconPath,
  textField, numberField, timeOrDateField, checkField, sliderField, selectField, tabs,
  surface, vectorPath, transform, motion,
};

function createRecord(node, key, context, parent) {
  const kind = node.kind;
  const supported = supportsKind(kind);
  const el = element(Object.hasOwn(TAGS, kind) ? TAGS[kind] : 'div', `vera-node vera-${supported ? kind : 'unsupported'}`);
  const record = { key, el, context, parent, live: true, node: null, pending: null };
  if (STACKS.has(kind)) el.classList.add('vera-stack');
  if (GROUPS.has(kind)) record.host = el;
  if (kind === 'ticker' || kind === 'backhandler') el.hidden = true;
  if (!supported) {
    const component = kind === 'camera' ? 'Camera' : kind === 'world' ? 'World (3D)' : `Component ${kind}`;
    text(el, `${component} is not supported in the browser player.`);
  }
  if (Object.hasOwn(BUILD, kind)) {
    const builder = BUILD[kind];
    const build = typeof builder === 'string' ? rendererHooks[builder] : builder;
    record.update = build(record, node, rendererHooks);
  }
  if (record.host) record.children = [];
  return record;
}

byId('examples').addEventListener('click', event => {
  const button = event.target.closest('button[data-example]');
  if (button) changeProgram(() => ({ example: button.dataset.example }), button.textContent);
});
filePicker.addEventListener('change', () => {
  const file = filePicker.files[0];
  filePicker.value = '';
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.vera')) { say('Choose a .vera file.', true); return; }
  if (file.size > 256 * 1024) { say('Program source exceeds 256 KiB', true); return; }
  changeProgram(async () => ({ source: await file.text() }), file.name);
});
reset.addEventListener('click', () => {
  if (!lastLaunch) return;
  const { request, name } = lastLaunch;
  changeProgram(() => request, name);
});
stop.addEventListener('click', () => changeProgram(null));
bindButton(back, () => active?.back, () => 0);
document.addEventListener('visibilitychange', () => { if (active) pump(active); });
window.addEventListener('online', () => {
  if (!active?.recovery) return;
  active.recovery.retryAt = 0;
  pump(active);
});
window.addEventListener('pagehide', () => {
  const wasLoading = loading;
  revision++;
  loading = false;
  const previous = retire();
  if (previous) void post('close', { session: previous.id }, previous.token, true).catch(() => {});
  if (previous || wasLoading) say('Stopped');
  playbackControls();
});

const query = new URLSearchParams(location.search);
const returnRun = query.get('returnRun');
if (returnRun) document.querySelector('.runner-back-link').href = '/?' + new URLSearchParams({ run: returnRun });
if (query.has('run') || query.has('path')) {
  const run = query.get('run');
  const path = query.get('path');
  if (run && (path === 'cloud' || path === 'local')) {
    document.querySelector('.runner-back-link').href = '/?' + new URLSearchParams({ run });
    changeProgram(() => ({ run, path }), `${path === 'cloud' ? 'Cloud' : 'Local'} result`);
  } else say('A saved program needs a run ID and a cloud or local path.', true);
}
