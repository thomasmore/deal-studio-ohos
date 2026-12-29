'use strict'

const {parentPort} = require('node:worker_threads')
const {performance} = require('node:perf_hooks')
const {loadVera} = require('../vera-harness/source-loader')
const {compileVeraSource} = loadVera('VeraCompiler')
const {formActionsOf} = loadVera('VeraFormPragmas')
const {VirtualMachine, deserializeVbc2, NULL_VALUE, VeraNumberValue, VeraStringValue, VeraBooleanValue,
  VeraObjectValue, VeraArrayValue, RuntimeTrap} = loadVera('VeraInterpreter')
const {UiHostEnvironment, decodeVeraUi, formatVeraNumber, formatVeraClock, unitAfter} = loadVera('VeraUi')
const {decodeGfx, encodeGfxOps, pointerValue} = loadVera('VeraGfx')
const {resolveTheme} = loadVera('VeraTheme')

const notificationTaps = new Set(['banner', 'emptystate', 'snackbar'])
const rowKinds = new Set(['listitem', 'numberlistitem', 'timelineitem'])
const groupKinds = new Set(['listgroup', 'timeline'])
const taps = new Set(['button', 'cell', 'iconbutton', ...rowKinds, 'path', ...notificationTaps, 'backhandler'])
const fields = new Set(['field', 'numberfield', 'timefield', 'datefield', 'slider', 'toggle', 'checkbox', 'select', 'tabs'])
const zeroTaps = new Set([...notificationTaps, 'backhandler'])
const phases = new Set(['down', 'move', 'up', 'cancel'])
const numericLabels = new Set(['numbertext', 'numberstat', 'numberlistitem'])
const minimumInterval = 16, slowInterval = 500
const maxFrameBytes = 1_500_000
// A JSON number and its delimiter take at least two bytes.
const maxViewArrayEntries = maxFrameBytes / 2
const viewArrayFields = ['options', 'series', 'series2', 'categories']
const validNumber = value => typeof value === 'number' && Number.isFinite(value)
const say = 'Phone functions are not available in the browser player.'
const phoneCall = error => error.trapCode === 'R0026' && String(error.message).startsWith('sdk.call')

let vm
let state = NULL_VALUE
let formActions
let live = {timers: new Map(), scopedTickerKeys: new Map(), generation: 0}
let lastFrame = null, frame
let framesPaused = false
const retrySources = new Map() // Ticker key → run; null denotes surface frames.

class InputError extends Error {}

function transaction(effect) {
  const turn = vm.beginTurn({}, state)
  try {
    const result = effect()
    turn.accept()
    return result
  } catch (error) {
    turn.rollback()
    throw error
  }
}

const sameArray = (a, b) => a.length === b.length && a.every((value, i) => value === b[i])
const sameTap = (node, before) => node.action === before.action && node.text === before.text &&
  Object.is(node.eventValue, before.eventValue)

// Compare the previous node in the same slot, not a copy of its labels in the wire key.
function sameBinding(node, before, pulse) {
  const {kind} = node
  if (kind === 'surface') return node.value === before.value
  if (taps.has(kind)) {
    if (rowKinds.has(kind)) return sameRow(node, before, pulse)
    return sameTap(node, before) && node.label === before.label &&
      (!notificationTaps.has(kind) || node.value === before.value)
  }
  if (node.action !== before.action) return false
  if (kind === 'field') {
    return (node.style === 'multiline') === (before.style === 'multiline') && node.keyboardType === before.keyboardType &&
      node.required === before.required && Object.is(node.minLength, before.minLength) &&
      Object.is(node.maxLength, before.maxLength) && node.pattern === before.pattern && node.email === before.email
  }
  if (kind === 'slider' || kind === 'numberfield') {
    // Changing the value or caption must not replace the editor.
    return Object.is(node.minimum, before.minimum) && Object.is(node.maximum, before.maximum) &&
      (kind === 'slider' || Object.is(node.step, before.step))
  }
  if (kind === 'toggle' || kind === 'checkbox' || kind === 'timefield' || kind === 'datefield') return true
  return node.label === before.label && sameArray(node.options, before.options)
}

// A row can own actions without having a tap key of its own.
function sameRow(row, before, pulse) {
  if (!row || !before) return row === before
  if (row.kind !== before.kind || !sameTap(row, before) || row.enabled !== before.enabled ||
      row.style !== before.style || row.icon !== before.icon || row.label !== before.label) return false
  if (row.kind !== 'numberlistitem') return row.value === before.value
  // During a pulse only the number being formatted may change without replacing the binding.
  return pulse ? row.prefix === before.prefix && row.suffix === before.suffix &&
    Object.is(row.decimals, before.decimals) && Object.is(row.minimumDigits, before.minimumDigits)
    : row.display === before.display
}

// A live summary can change if the row targets stay put. sameRow checks their content separately.
function compareRows(children, previous) {
  let delta = 0, hasRows = false, sameSlots = true
  for (let i = 0; i < Math.max(children.length, previous.length); i++) {
    const row = children[i], before = previous[i]
    const isRow = rowKinds.has(row?.kind), wasRow = rowKinds.has(before?.kind)
    if (!isRow && !wasRow) continue
    delta += isRow - wasRow
    hasRows = true
    sameSlots &&= row?.kind === before?.kind && sameTap(row, before)
  }
  return {countChanged: delta !== 0, sameSlots: hasRows && sameSlots}
}

function indexSlot(index, key, i) {
  const slots = index.get(key)
  if (!slots) index.set(key, [i])
  else if (slots[slots.length - 1] !== i) slots.push(i)
}

const namedHeadings = new Set(['section', 'sectionheader', 'hero', 'header', ...rowKinds])
const isTextHeading = node => node.kind === 'text' && (node.style === 'title' || node.style === 'heading')
const headingParts = ['title', 'caption']

// Keep heading slots, not live values. Groups expose their own title and direct headers, not their rows.
function branchHeadings(node, cache) {
  if (!node || node.kind === 'tabs' || node.kind === 'screen') return
  const cached = cache.get(node)
  if (cached !== undefined) return cached
  const {kind, text, label, children} = node
  const grouped = groupKinds.has(kind), named = namedHeadings.has(kind)
  const title = text && (grouped || named || isTextHeading(node)) ? kind + ':' + text : undefined
  const caption = named && label ? JSON.stringify([kind, text, label]) : undefined
  let nested
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (grouped && child.kind !== 'sectionheader') continue
    const headings = branchHeadings(child, cache)
    if (headings) (nested ??= [])[i] = headings
  }
  const headings = title || caption || nested ? {kind, title, caption, nested} : null
  if (headings || children.length) cache.set(node, headings)
  return headings
}

function branchKey(node, headings) {
  if (headings?.caption || headings?.title) return headings.caption || headings.title
  // Untitled sections can still serve different roles. Ignore drafts and live totals.
  if (node.kind === 'section') return JSON.stringify([node.style, ...node.children.map(child => child.kind)])
  if (headings) return JSON.stringify(headings)
}

function indexHeadingChanges(current, prior, titles, oldTitles, i) {
  if (!current && !prior) return false
  if (current && prior && current.kind !== prior.kind) {
    indexHeadingChanges(current, undefined, titles, oldTitles, i)
    indexHeadingChanges(undefined, prior, titles, oldTitles, i)
    return true
  }
  let changed = false
  for (const part of headingParts) {
    const title = current?.[part], oldTitle = prior?.[part]
    if (title === oldTitle) continue
    if (title) indexSlot(titles, title, i)
    if (oldTitle) indexSlot(oldTitles, oldTitle, i)
    changed = true
  }
  const children = current?.nested, previous = prior?.nested
  for (let j = 0, length = Math.max(children?.length ?? 0, previous?.length ?? 0); j < length; j++) {
    if (indexHeadingChanges(children?.[j], previous?.[j], titles, oldTitles, i)) changed = true
  }
  return changed
}

// A changed slot can shift indistinguishable peers, even if a caption or payload is derived from its index.
function peerChanges(children, previous, cache) {
  let summary = -1, summaryChanges = 0, groupsShifted = false, shiftedKinds, shiftedTaps, wrappers
  function noteShift(node) {
    if (!node) return
    const {kind} = node
    if (taps.has(kind) && !rowKinds.has(kind)) {
      const peers = shiftedTaps ??= new Map()
      let actions = peers.get(kind)
      if (!actions) peers.set(kind, actions = new Set())
      actions.add(node.action)
    } else (shiftedKinds ??= new Set()).add(kind)
  }
  function noteWrapper(node, i) {
    if (!node) return
    const {kind} = node
    // Include empty wrappers and rows: either can own actions in neighboring slots.
    if (kind !== 'tabs' && kind !== 'screen' &&
        (node.children.length || rowKinds.has(kind) || (!taps.has(kind) && !fields.has(kind)))) {
      indexSlot(wrappers ??= new Map(), kind, i)
    }
  }
  const length = Math.max(children.length, previous.length)
  for (let i = 0; i < length; i++) {
    const child = children[i], before = previous[i]
    const kind = child?.kind, oldKind = before?.kind
    if (kind !== oldKind) {
      noteShift(child)
      noteShift(before)
      groupsShifted ||= groupKinds.has(kind) || groupKinds.has(oldKind)
    } else if (groupKinds.has(kind) && child.text !== before.text) {
      summary = i
      summaryChanges++
    }
    if (length > 1) {
      noteWrapper(child, i)
      noteWrapper(before, i)
    }
  }
  if (shiftedTaps) for (let i = 0; i < length; i++) {
    const child = children[i], before = previous[i]
    // A different action can survive in the last slot of a shifted run of taps.
    if (child && child.kind === before?.kind && shiftedTaps.has(child.kind) && !sameBinding(child, before)) {
      noteShift(child)
      noteShift(before)
    }
  }
  if (groupsShifted || summaryChanges !== 1) summary = -1
  else {
    const {kind, text} = children[summary], oldText = previous[summary].text
    if (children.some((peer, i) => i !== summary && peer.kind === kind && (peer.text === text || peer.text === oldText))) {
      summary = -1
    }
  }
  let moved, stable
  if (wrappers) branches: for (const [kind, slots] of wrappers) {
    if (slots.length < 2) continue
    const shifted = shiftedKinds?.has(kind)
    const keys = shifted && new Map(), oldKeys = shifted && new Map()
    const titles = new Map(), oldTitles = new Map()
    let changed
    for (const i of slots) {
      const child = children[i]?.kind === kind ? children[i] : undefined
      const before = previous[i]?.kind === kind ? previous[i] : undefined
      const current = branchHeadings(child, cache), prior = branchHeadings(before, cache)
      if (indexHeadingChanges(current, prior, titles, oldTitles, i) && shifted && child && before) {
        (changed ??= new Set()).add(i)
      }
      if (shifted && child) indexSlot(keys, branchKey(child, current), i)
      if (shifted && before) indexSlot(oldKeys, branchKey(before, prior), i)
    }
    // Invalidate both ends when the same heading leaves one slot and enters another.
    for (const [title, to] of titles) {
      const from = oldTitles.get(title)
      if (!from || sameArray(from, to)) continue
      moved ??= new Set()
      for (const i of from) moved.add(i)
      for (const i of to) moved.add(i)
    }
    if (!shifted || keys.size === oldKeys.size) continue
    const adding = keys.size > oldKeys.size
    const fewer = adding ? oldKeys : keys, more = adding ? keys : oldKeys
    // Only independent additions or removals can spare a unique, unmoved peer.
    for (const [key, locations] of fewer) if (locations.length !== more.get(key)?.length) continue branches
    for (const [key, locations] of fewer) {
      const i = locations[0]
      if (key !== undefined && locations.length === 1 && more.get(key)[0] === i && !changed?.has(i)) {
        (stable ??= new Set()).add(i)
      }
    }
  }
  if (moved || shiftedKinds || shiftedTaps || summaryChanges) {
    function uncertain(child, before, i) {
      if (stable?.has(i)) return false
      const {kind} = child
      if (shiftedKinds?.has(kind)) return true
      if (shiftedTaps?.get(kind)?.has(child.action)) return true
      return groupKinds.has(kind) && child.text !== before?.text && summary !== i
    }
    return {moved, uncertain}
  }
}

// Coalesce missed ticks without moving the phase. Elapsed is tracked independently.
function nextDeadline(timer, now) {
  const period = Math.max(minimumInterval, timer.interval)
  return timer.deadline + (Math.floor((now - timer.deadline) / period) + 1) * period
}

function reconcileTicker(before, action, interval, now, fired) {
  if (before?.interval !== interval) {
    return {run: Symbol(), action, interval, lastFire: now, deadline: now + Math.max(minimumInterval, interval)}
  }
  const rebound = action !== before.action
  if (!fired && !rebound) return before
  const timer = {...before, action}
  if (rebound) timer.paused = false
  if (fired) {
    timer.lastFire = now
    timer.deadline = nextDeadline(before, now)
  }
  return timer
}

function checkViewBudget(view) {
  let nodes = 0
  // Allow every visible array that could fit the wire budget, but bound hidden panes too.
  let remainingEntries = maxViewArrayEntries
  function visit(value, depth) {
    if (!(value instanceof VeraObjectValue)) return
    if (depth > 8) throw new RuntimeTrap('R0021', 'view tree too deep (max 8)')
    if (++nodes > 550) throw Error('Browser view exceeds 550 nodes')
    for (const name of viewArrayFields) {
      const array = value.fields.get(name)
      // Charge length before materializing any elements, once per decoded occurrence.
      if (array instanceof VeraArrayValue && (remainingEntries -= array.elements.length) < 0) {
        throw Error(`Browser view exceeds ${maxViewArrayEntries} array entries`)
      }
    }
    const children = value.fields.get('children')
    if (children instanceof VeraArrayValue) {
      // The decoder expands each occurrence, even when children share an object.
      for (const child of children.elements) visit(child, depth + 1)
    }
  }
  visit(view, 0)
}

function markFormAction(node) {
  if (node.kind === 'button' || node.kind === 'cell' || node.kind === 'iconbutton') {
    const mode = formActions.get(node.action)
    if (mode) node.formMode = mode
  }
}

function buildView(next, now, previous = live, {pulse = false, firedKey} = {}) {
  const view = vm.executePure('view', [next])
  checkViewBudget(view)
  const tree = decodeVeraUi(view)[0]
  if (!tree) throw Error('view() did not return an interface')
  let surfaces = 0, hasFrames = false, generation = previous.generation
  const active = new Map(), timers = new Map()
  // Keep the scope index only for live tickers; the flat map preserves traversal order.
  const scopedTickerKeys = new Map()
  let back, previousBack, headings, identifiedPanes
  function indexScreens(children) {
    const screens = new Map()
    for (const child of children) {
      if (child.kind !== 'screen' || !child.screenId) continue
      const {screenId} = child
      screens.set(screenId, screens.has(screenId) ? null : child)
    }
    return screens
  }
  function bind(node, before, unchanged) {
    node.webKey = before?.webKey && (unchanged ?? sameBinding(node, before, pulse))
      ? before.webKey : (++generation).toString(36)
    active.set(node.webKey, node)
  }
  function walk(node, before, screen = '', visible = true, branchUncertain = false, targetChanged = false) {
    const {action, kind, eventValue, minimum, maximum} = node
    if (kind === 'screen') screen = node.screenId
    if (kind === 'ticker' && action && node.checked && validNumber(minimum) && minimum > 0 && node.tickerId) {
      const id = node.tickerId
      let key = id
      if (screen) {
        let keys = scopedTickerKeys.get(screen)
        if (!keys) scopedTickerKeys.set(screen, keys = new Map())
        key = keys.get(id) ?? previous.scopedTickerKeys.get(screen)?.get(id) ?? Symbol()
        keys.set(id, key)
      }
      timers.set(key, reconcileTicker(previous.timers.get(key), action, minimum, now, key === firedKey))
    }
    // Hidden panes still own tickers, but not input bindings, back handlers or surfaces.
    if (!visible) {
      for (const child of node.children) walk(child, undefined, screen, false)
      return
    }
    if (formActions) markFormAction(node)
    if (before?.kind !== kind || (kind === 'screen' && before.screenId !== screen)) before = undefined
    if (kind === 'screen') node.screenKey = before?.screenKey ?? (++generation).toString(36)
    const sameTabs = kind === 'tabs' ? !!before && sameBinding(node, before, pulse) : undefined
    if (kind === 'surface') {
      if (++surfaces > 8) throw Error('Browser view exceeds 8 drawing surfaces')
      if (!validNumber(minimum) || !validNumber(maximum) || minimum <= 0 || maximum <= 0) {
        throw Error('Drawing surface must have positive dimensions')
      }
      hasFrames ||= action.length > 0
    }
    if (numericLabels.has(kind) || kind === 'clocktext') {
      // Format before JSON turns non-finite numbers into null. Keep the browser's padding bound.
      const number = kind === 'clocktext' ? formatVeraClock(node.numberValue)
        : formatVeraNumber(node.numberValue, node.decimals, Math.min(256, node.minimumDigits))
      node.display = node.prefix + number + unitAfter(node.numberValue, node.suffix)
    }
    if (kind === 'surface' || (action && node.enabled && (taps.has(kind) || fields.has(kind)))) {
      // A structurally ambiguous branch cannot keep its tap targets, even in an
      // ActionBar beside a group. Keep the prior bindings for independent editors.
      const previousBinding = branchUncertain && taps.has(kind) ? undefined : before
      if (kind === 'backhandler') {
        back = node
        previousBack = previousBinding
      } else {
        if (targetChanged && taps.has(kind)) node.webTargetChanged = true
        bind(node, previousBinding, sameTabs)
      }
    }
    if (kind === 'tabs') {
      const selected = Math.max(0, Math.min(Math.floor(eventValue) || 0, node.children.length - 1))
      node.eventValue = selected
      const pane = node.children[selected], caption = node.options[selected]
      // Identify a Screen before discarding the hidden panes that could share its ID.
      const isScreen = pane?.kind === 'screen'
      const uniqueScreen = isScreen && pane.screenId && indexScreens(node.children).get(pane.screenId) === pane
      if (uniqueScreen) (identifiedPanes ??= new WeakSet()).add(pane)
      const previousSelected = before?.children[before.eventValue]
      const sameScreen = uniqueScreen && previousSelected?.screenId === pane.screenId &&
        previous.identifiedPanes?.has(previousSelected)
      const previousPane = sameScreen ? previousSelected : before?.children[selected]
      const uniqueCaption = options => options.indexOf(caption) === selected && options.lastIndexOf(caption) === selected
      const samePane = previousPane && pane?.kind === previousPane.kind && action === before.action &&
        (!isScreen || pane.screenId === previousPane.screenId) &&
        (sameScreen || sameTabs || (caption !== undefined && uniqueCaption(node.options) && uniqueCaption(before.options)))
      if (pane) node.paneKey = samePane ? before.paneKey : (++generation).toString(36)
      node.children.forEach((child, i) => {
        const shown = i === selected
        walk(child, shown && samePane ? previousPane : undefined, screen, shown, branchUncertain, targetChanged)
        if (!shown) node.children[i] = null
      })
    } else if (node.children.length) {
      const grouped = groupKinds.has(kind)
      const rows = grouped && before && !branchUncertain && compareRows(node.children, before.children)
      const groupChanged = grouped && before && (branchUncertain || (node.text !== before.text && !rows.sameSlots))
      const rowsChanged = groupChanged || rows?.countChanged
      const peers = before?.children.length && peerChanges(node.children, before.children, headings ??= new WeakMap())
      const flatHeaders = grouped || kind === 'section'
      let row, previousRow, rowMoved, previousRowMoved, headerMoved, previousHeaderMoved
      let screens, previousScreens
      node.children.forEach((child, i) => {
        let previousChild = before?.children[i]
        if (before && child.kind === 'screen' && child.screenId) {
          const {screenId} = child
          previousChild = (screens ??= indexScreens(node.children)).get(screenId) === child
            ? (previousScreens ??= indexScreens(before.children)).get(screenId) ?? undefined : undefined
        }
        const matchedScreen = child.kind === 'screen' && !!child.screenId && !!previousChild
        const moved = peers?.moved?.has(i)
        // A flat header owns all bindings up to the next header, not just its actions.
        if (flatHeaders) {
          if (child.kind === 'sectionheader') headerMoved = moved
          if (before?.children[i]?.kind === 'sectionheader') previousHeaderMoved = moved
        }
        let replaced = moved || headerMoved || previousHeaderMoved
        if (grouped) {
          const isRow = rowKinds.has(child.kind)
          // A notice can sit between a row and its actions.
          if (isRow) { row = child; rowMoved = moved }
          if (rowKinds.has(previousChild?.kind)) { previousRow = previousChild; previousRowMoved = moved }
          // A new row in the same slot can even display the same rounded amount.
          const actionBar = child.kind === 'actionbar'
          const rebind = isRow ? rowsChanged : actionBar &&
            (groupChanged || ((row || previousRow) && (rowsChanged || !sameRow(row, previousRow, pulse))))
          if (rebind) previousChild = undefined
          if (actionBar && (rowMoved || previousRowMoved)) replaced = true
        }
        // A matched Screen owns its subtree, not the positional history of its slot.
        const targetReplaced = !matchedScreen && replaced
        const uncertain = branchUncertain || groupChanged || (!matchedScreen && peers?.uncertain(child, previousChild, i))
        walk(child, targetReplaced ? undefined : previousChild, screen, true, uncertain, targetChanged || targetReplaced)
      })
    }
  }
  walk(tree, previous.tree)
  // Only the last handler gets a key. A covered handler cannot reuse its old one on return.
  if (back) bind(back, previousBack)
  return {tree, active, timers, scopedTickerKeys, generation, hasFrames, identifiedPanes}
}

const jsonExtraBytes = /["\\\u0000-\u001f\u0080-\uffff]/
const jsonDelimiters = length => 2 + Math.max(0, length - 1)
const jsonNumberBytes = value => value === 0 ? 1 : Number.isFinite(value) ? String(value).length : 4

function jsonBudget(remaining, message) {
  function charge(bytes) {
    if ((remaining -= bytes) < 0) throw Error(message)
  }
  function string(text) {
    // Charge the minimum before inspecting a possibly long string, once per occurrence.
    const length = text.length
    charge(length + 2)
    if (!length) return
    for (let i = text.search(jsonExtraBytes); i >= 0 && i < length; i++) {
      const code = text.charCodeAt(i)
      if (code < 0x20) {
        charge(code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 1 : 5)
      } else if (code === 0x22 || code === 0x5c || (code >= 0x80 && code < 0x800)) {
        charge(1)
      } else if (code >= 0x800) {
        if (code < 0xd800 || code >= 0xe000) charge(2)
        else if (code < 0xdc00 && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) < 0xe000) {
          charge(2) // Four UTF-8 bytes for the two code units already charged.
          i++
        } else charge(5) // A lone surrogate is escaped as six ASCII bytes.
      }
    }
  }
  return {charge, string}
}

function checkFrameBudget(tree) {
  const {charge, string} = jsonBudget(maxFrameBytes, 'Browser view exceeds 1.5 MB')
  // The wire tree has fixed ASCII field names and dense arrays; hidden panes are null.
  function visit(value) {
    if (typeof value === 'string') string(value)
    else if (typeof value === 'number') charge(jsonNumberBytes(value))
    else if (value === null || value === true) charge(4)
    else if (value === false) charge(5)
    else if (Array.isArray(value)) {
      charge(jsonDelimiters(value.length))
      for (const item of value) visit(item)
    } else {
      const keys = Object.keys(value)
      charge(jsonDelimiters(keys.length))
      for (const key of keys) {
        charge(key.length + 3)
        visit(value[key])
      }
    }
  }
  visit(tree)
}

const drawingNumberFields = ['x', 'y', 'w', 'h', 'r', 'start', 'sweep', 'lineWidth', 'size']

// Draw and serialize only the final view, still inside the turn so a failed draw rolls back state.
function drawView(next, update) {
  const {charge, string} = jsonBudget(1_000_000, 'Browser drawing exceeds 1 MB')
  const maxPaintWork = 100_000
  let index, numbers, drawings, paintWork = 0
  function numberBytes(key, value) {
    if (value === 0) return 1
    if (Number.isFinite(value)) return String(value).length
    // The card codec writes null here. Charge the browser's exception list as we collect it.
    const text = String(value)
    charge((numbers ? 1 : 2) + jsonDelimiters(3) + jsonNumberBytes(index) +
      (typeof key === 'number' ? jsonNumberBytes(key) : key.length + 2) + text.length + 2)
    if (!numbers) numbers = []
    numbers.push([index, key, text])
    return 4
  }
  function measure(list, copies = 1, topLevel = true) {
    charge(jsonDelimiters(list.length))
    for (const op of list) {
      // Only a top-level drift tiles. A repeat also sets up each copy when its child list is empty.
      const tiles = op.kind === 'repeat' ? op.w * op.h : topLevel && op.kind === 'drift' ? 3 : 1
      // Gradient length bounds both parsing and stop creation without parsing the paint string again.
      const gradient = op.color.startsWith('lin:') || op.color.startsWith('rad:')
      paintWork += copies * (Math.max(1, tiles) + op.points.length + op.text.length + (gradient ? op.color.length : 0))
      // Match packGfxOp's omitted defaults and single-letter keys. The codec still writes the drawing.
      charge(6) // {"k":…}
      string(op.kind)
      for (const key of drawingNumberFields) {
        const value = op[key]
        if (value !== 0) charge(5 + numberBytes(key, value))
      }
      if (op.color.length) { charge(5); string(op.color) }
      if (op.text.length) { charge(5); string(op.text) }
      if (op.align !== 'left') { charge(5); string(op.align) }
      if (op.bold) charge(9)
      if (op.fx.length) { charge(5); string(op.fx) }
      if (op.points.length) {
        charge(5 + jsonDelimiters(op.points.length))
        for (let i = 0; i < op.points.length; i++) charge(numberBytes(i, op.points[i]))
      }
      index++
      if (op.children.length) {
        charge(5)
        measure(op.children, copies * tiles, false)
      }
    }
  }
  for (const node of update.active.values()) {
    if (node.kind !== 'surface') continue
    const ops = decodeGfx(vm.executePure(node.label, [next]))
    index = 0
    numbers = undefined
    measure(ops)
    if (!drawings) drawings = []
    drawings.push({node, ops, numbers})
  }
  if (paintWork > maxPaintWork) throw Error('Browser drawing exceeds the paint work limit')
  // Only materialize the payloads once all surfaces fit the shared drawing budgets.
  if (drawings) {
    for (const {node, ops, numbers} of drawings) {
      node.drawing = encodeGfxOps(ops)
      if (numbers) node.drawingNonFinite = JSON.stringify(numbers)
    }
  }
  checkFrameBudget(update.tree)
  const app = update.tree.kind === 'apptheme' ? update.tree : null
  update.theme = resolveTheme(app?.style || 'clean', app?.value || '', false)
  return {next, update}
}

function sameFrameBindings(before, after) {
  let count = 0
  for (const [key, node] of before) {
    if (node.kind !== 'surface' || !node.action) continue
    if (after.get(key)?.action !== node.action) return false
    count++
  }
  for (const node of after.values()) if (node.kind === 'surface' && node.action) count--
  return count === 0
}

function publish(next, update, frameAt = null, resume = false) {
  // Frames run as one batch. Its failure belongs to these bindings and handlers,
  // not to the next batch simply because that view also has animation.
  if ((framesPaused || retrySources.has(null)) &&
      (!update.hasFrames || !sameFrameBindings(live.active, update.active))) {
    framesPaused = false
    retrySources.delete(null)
    frameAt = null
  }
  state = next
  live = update
  lastFrame = frameAt
  if (resume) {
    // As before, a successful control action lets the program resume animation.
    framesPaused = false
    for (const timer of update.timers.values()) if (timer.paused) timer.paused = false
  }
  for (const [key, run] of retrySources) {
    if (key !== null && update.timers.get(key)?.run !== run) retrySources.delete(key)
  }
  frame = {tree: update.tree, theme: update.theme, notice: ''}
  return frame
}

function withTickerHints(result) {
  const now = performance.now()
  let earliest = Infinity, earliestSlow = Infinity
  for (const {interval, deadline, paused} of live.timers.values()) {
    if (paused) continue
    earliest = Math.min(earliest, deadline)
    if (interval >= slowInterval) earliestSlow = Math.min(earliestSlow, deadline)
  }
  const remaining = deadline => deadline === Infinity ? null : Math.max(0, Math.ceil(deadline - now))
  const hasSurfaceFrame = live.hasFrames && !framesPaused
  return {...result, animated: hasSurfaceFrame || earliest !== Infinity, hasSurfaceFrame,
    tickerInMs: remaining(earliest), slowTickerInMs: remaining(earliestSlow)}
}

function start(source) {
  const compiled = compileVeraSource(source)
  formActions = formActionsOf(source)
  const host = new UiHostEnvironment()
  vm = new VirtualMachine(deserializeVbc2(compiled.vbc2), host, 1_000_000,
    {now: () => performance.now(), deadlineMs: 180}, {})
  const {next, update} = transaction(() => {
    const next = vm.execute('init')
    return drawView(next, buildView(next, performance.now()))
  })
  return publish(next, update)
}

function argument(node, value) {
  const {kind} = node
  if (kind === 'surface') {
    if (!node.value || !value || !phases.has(value.phase) || !Number.isSafeInteger(value.id) || value.id < 0 ||
        !validNumber(value.x) || !validNumber(value.y)) {
      throw new InputError('Invalid pointer event')
    }
    // Coordinates are already in Surface units at the time the event was captured.
    return pointerValue(value.phase, value.id, value.x, value.y)
  }
  if (taps.has(kind)) {
    const expected = zeroTaps.has(kind) ? 0 : node.eventValue
    // JSON sends non-finite numbers as null; the VM still receives the original number.
    const wireValue = Number.isFinite(expected) ? expected : null
    if (value !== wireValue) throw new InputError('This control changed; try again')
    return new VeraNumberValue(expected)
  }
  if (kind === 'field') {
    if (typeof value !== 'string' || value.length > 4096) throw new InputError('Text input exceeds 4096 characters')
    return new VeraStringValue(value)
  }
  if (kind === 'toggle' || kind === 'checkbox') {
    if (typeof value !== 'boolean') throw new InputError('Expected an on/off value')
    return new VeraBooleanValue(value)
  }
  if (!validNumber(value)) throw new InputError('Expected a number')
  if ((kind === 'slider' || kind === 'numberfield') && (value < node.minimum || value > node.maximum)) {
    throw new InputError('Value is outside the control range')
  }
  if ((kind === 'tabs' || kind === 'select') && (!Number.isInteger(value) || value < 0 || value >= node.options.length)) {
    throw new InputError('Option is outside the control range')
  }
  if (kind === 'timefield' && (!Number.isInteger(value) || value < 0 || value > 1439)) throw new InputError('Invalid time')
  if (kind === 'datefield' && (!Number.isInteger(value) || Math.abs(value) > 2_932_896)) throw new InputError('Invalid date')
  return new VeraNumberValue(value)
}

function input(event) {
  const now = performance.now(), calls = [], due = []
  const pulse = event.key === undefined
  let frameAt = lastFrame, frames = false
  if (pulse) {
    // Keep deadlines and the frame rate check fractional; round only the
    // timestamps used for elapsed so successive deltas do not accumulate error.
    frames = live.hasFrames && !framesPaused && (lastFrame === null || now - lastFrame >= minimumInterval)
    if (!event.frameOnly) {
      for (const [key, timer] of live.timers) if (!timer.paused && now >= timer.deadline) due.push(key)
    }
    if (!frames && !due.length) return frame
    if (retrySources.size) {
      // Retry the rolled-back sources on separate pulses, so a rebound handler
      // or a final draw failure cannot wrongly implicate another source.
      if (frames && (retrySources.has(null) || !due.length)) {
        due.length = 0
        retrySources.delete(null)
      } else {
        const key = due.find(key => retrySources.has(key)) ?? due[0]
        due[0] = key
        due.length = 1
        frames = false
        retrySources.delete(key)
      }
    }
    if (frames) {
      const elapsed = lastFrame === null ? minimumInterval : Math.min(100, Math.round(now) - Math.round(lastFrame))
      for (const node of live.active.values()) {
        if (node.kind === 'surface' && node.action) calls.push([node.action, new VeraNumberValue(elapsed)])
      }
      frameAt = now
    }
  } else {
    const target = live.active.get(event.key)
    if (!target) throw new InputError('This control is no longer active')
    calls.push([target.kind === 'surface' ? target.value : target.action, argument(target, event.value)])
  }
  try {
    const {next, update} = transaction(() => {
      let next = state
      for (const [action, payload] of calls) next = vm.execute(action, [next, payload])
      let view = calls.length ? buildView(next, now, live, {pulse}) : live
      if (!view.hasFrames) frameAt = null
      for (const key of due) {
        const timer = view.timers.get(key)
        // A rebind keeps the run and its due tick; a restart or removal does not.
        if (timer?.run !== live.timers.get(key).run) continue
        next = vm.execute(timer.action, [next, new VeraNumberValue(Math.round(now) - Math.round(timer.lastFire))])
        view = buildView(next, now, view, {pulse, firedKey: key})
        if (!view.hasFrames) frameAt = null
      }
      return drawView(next, view)
    })
    return publish(next, update, frameAt, !pulse)
  } catch (error) {
    if (pulse) {
      // Nothing in the failed turn was delivered. Only a source that fails on
      // its own is paused; the other sources keep their committed deadlines.
      if (due.length + Number(frames) > 1) {
        if (frames) retrySources.set(null, null)
        for (const key of due) retrySources.set(key, live.timers.get(key).run)
      } else if (frames) {
        framesPaused = true
        lastFrame = null
      } else {
        const timer = live.timers.get(due[0])
        timer.deadline = nextDeadline(timer, performance.now())
        timer.paused = true
      }
    }
    return {...frame, rolledBack: true, notice: phoneCall(error) ? say : `Program error: ${String(error.message).slice(0, 500)}`}
  }
}

let receipt
parentPort.on('message', ({source, event, turn, snapshot}) => {
  try {
    let result
    if (snapshot) result = {...frame, receipt}
    else if (event) {
      receipt = undefined
      result = input(event)
      if (turn !== undefined) receipt = {turn, rolledBack: result.rolledBack, notice: result.notice}
    } else result = start(source)
    parentPort.postMessage({result: withTickerHints(result)})
  }
  catch (error) {
    const text = error.diagnostics ? error.diagnostics.slice(0, 5).map(d => `${d.span?.start?.line ?? '?'}:${d.span?.start?.column ?? '?'} ${d.code} ${d.message}`).join('\n') : error.message
    parentPort.postMessage({status: error instanceof InputError ? 409 : 422,
      error: phoneCall(error) ? say : String(text).slice(0, 2000)})
  }
})
