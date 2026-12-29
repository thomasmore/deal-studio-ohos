export function element(tag, classes) {
  const el = document.createElement(tag);
  if (classes) el.className = classes;
  if (tag === 'button') el.type = 'button';
  return el;
}

export function part(parent, tag, classes) {
  const el = element(tag, classes);
  parent.append(el);
  return el;
}

export function svgElement(tag, attributes = {}) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
  return el;
}

export function attribute(el, key, value) {
  if (value == null) {
    if (el.hasAttribute(key)) el.removeAttribute(key);
  } else if (el.getAttribute(key) !== String(value)) {
    el.setAttribute(key, value);
  }
}

export function text(el, str) {
  if (el.textContent !== str) el.textContent = str;
}

export function optional(el, str) {
  text(el, str);
  el.hidden = !str;
}

export const clamp = (n, min, max) => Math.min(Math.max(n, min), max);
export const finite = (n, fallback = 0) => Number.isFinite(n) ? n : fallback;
const two = n => String(n).padStart(2, '0');
export const sameArray = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export function clockText(minutes) {
  const m = Math.floor(Math.max(0, finite(minutes))) % 1440;
  return `${two(Math.floor(m / 60))}:${two(m % 60)}`;
}

function iconSlot(parent, iconPath, decorative = true) {
  const svg = svgElement('svg', { viewBox: '0 0 100 100', class: 'vera-icon-shape' });
  if (decorative) svg.setAttribute('aria-hidden', 'true');
  else svg.setAttribute('role', 'img');
  const path = svgElement('path', { fill: 'none', stroke: 'currentColor', 'stroke-width': 8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  svg.append(path);
  parent.append(svg);
  return name => {
    const commands = iconPath(name) || null;
    attribute(path, 'd', commands);
    svg.classList.toggle('vera-no-icon', !commands);
    if (!decorative) attribute(svg, 'aria-label', commands ? name : null);
    return Boolean(commands);
  };
}

function cellPosition(record) {
  const parent = record.parent;
  // The reconciler keys cells and rows by their slot within their parent.
  const index = Number(record.key.slice('cell:'.length));
  if (parent?.node.kind === 'grid') {
    const columns = Number(parent.host.style.getPropertyValue('--columns'));
    return `Row ${Math.floor(index / columns) + 1}, column ${index % columns + 1}`;
  }
  if (parent?.node.kind === 'row') {
    const row = Number(parent.key.slice('row:'.length)) + 1;
    return `Row ${row}, column ${index + 1}`;
  }
  return 'Cell';
}

function actionButton(record, initial, { bindButton, actionable, iconPath }) {
  bindButton(record.el, () => record, current => current.node.eventValue);
  const updateIcon = initial.kind === 'iconbutton' ? iconSlot(record.el, iconPath) : null;
  const cell = initial.kind === 'cell';
  const label = cell && record.parent?.node.kind === 'row'
    ? part(record.el, 'span', 'vera-cell-label') : record.el;
  return node => {
    if (updateIcon) {
      updateIcon(node.icon);
      attribute(record.el, 'aria-label', node.label || node.icon || 'Action');
      attribute(record.el, 'title', node.label || null);
    } else {
      text(label, node.text);
      if (cell) attribute(record.el, 'aria-label', node.text.trim() ? null : cellPosition(record));
    }
    record.el.disabled = !actionable(record);
  };
}

function numberText(node) {
  if (typeof node.display === 'string') return node.display;
  // Older frames lack display. JSON null represents a non-finite result, not zero.
  const n = node.numberValue ?? NaN;
  const abs = Math.abs(n);
  let suffix = node.suffix;
  if (abs === 1) suffix = suffix.replace(/^(\s*)([a-z]{3,})$/i, (_, space, unit) => space + unit.replace(/(ss|sh|ch|x|z)es$|([^su])s$/i, '$1$2'));
  suffix = suffix.replace(/^ /, '\u00a0');
  if (!Number.isFinite(n)) return node.prefix + String(n) + suffix;
  const number = node.decimals >= 0 ? abs.toFixed(clamp(Math.floor(node.decimals), 0, 10))
    : Number.isInteger(abs) ? String(abs) : String(Number(abs.toFixed(9)));
  const dot = number.indexOf('.');
  const whole = (dot < 0 ? number : number.slice(0, dot)).padStart(clamp(Math.ceil(node.minimumDigits), 0, 256), '0');
  const fraction = dot < 0 ? '' : number.slice(dot);
  return node.prefix + (n < 0 && Number(number) !== 0 ? '-' : '') + whole + fraction + suffix;
}

function textNode(record) {
  record.el.classList.add('vera-text');
  return node => {
    const value = node.kind === 'numbertext' ? numberText(node)
      : node.kind === 'clocktext' ? (node.display ?? node.prefix + clockText(node.numberValue) + node.suffix)
      : node.text.replace(/(\d) (?=[°%])/g, '$1\u00a0');
    text(record.el, value);
  };
}

export function paintTimer(record, now) {
  const { checked, numberValue } = record.node;
  const seconds = Math.max(0, Math.floor((checked ? numberValue - now : now - numberValue) / 1000));
  const hours = Math.floor(seconds / 3600);
  text(record.el, `${hours ? two(hours) + ':' : ''}${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`);
}

function titleBlock(parent) {
  const title = part(parent, 'h3', 'vera-optional');
  const sub = part(parent, 'p', 'vera-support vera-optional');
  return (body, detail) => { optional(title, body); optional(sub, detail); };
}

function heroOrHeader(record, initial, { iconPath }) {
  if (initial.kind === 'hero') record.el.classList.add('vera-stack');
  const box = part(record.el, 'div', 'vera-titleblock');
  const eyebrow = part(box, 'p', 'vera-eyebrow vera-optional');
  const title = part(box, 'h2', 'vera-optional');
  const supporting = part(box, 'p', 'vera-support vera-optional');
  let icon;
  if (initial.kind === 'hero') record.host = part(record.el, 'div', 'vera-stack');
  else {
    icon = iconSlot(record.el, iconPath);
    record.el.prepend(record.el.lastElementChild);
  }
  return node => {
    optional(eyebrow, node.label);
    optional(title, node.text);
    optional(supporting, node.value);
    if (icon) record.el.classList.toggle('vera-with-icon', icon(node.icon));
  };
}

function section(record) {
  const box = part(record.el, 'div', 'vera-titleblock');
  const updateTitle = titleBlock(box);
  record.host = part(record.el, 'div', 'vera-stack');
  return node => {
    updateTitle(node.text, node.label);
    box.hidden = !node.text && !node.label;
  };
}

function sectionHeader(record) {
  const title = titleBlock(part(record.el, 'div', 'vera-titleblock'));
  const count = part(record.el, 'span', 'vera-support vera-optional');
  return node => { title(node.text, node.label); optional(count, node.value); };
}

function titledGroup(record) {
  const title = part(record.el, 'h3', 'vera-optional');
  record.host = part(record.el, 'div', 'vera-children');
  return node => optional(title, node.text);
}

function callout(record, initial, { bindButton, actionable, iconPath }) {
  const snackbar = initial.kind === 'snackbar';
  const host = snackbar ? element('aside', 'vera-node vera-snackbar') : record.el;
  if (snackbar) {
    // Keep the reconciler's slot in the tree; show the callout outside nested scrollers.
    record.el.hidden = true;
    record.el.classList.remove('vera-snackbar');
    record.snackbarHost = host;
    record.release = () => host.remove();
  }
  const icon = snackbar ? null : iconSlot(host, iconPath);
  const title = snackbar ? null : titleBlock(part(host, 'div', 'vera-titleblock'));
  const message = snackbar ? part(host, 'p', 'vera-optional') : null;
  message?.setAttribute('role', 'status');
  const button = part(host, 'button', 'vera-callout-action');
  bindButton(button, () => button.hidden ? null : record, () => 0);
  return (node, previous) => {
    if (snackbar) {
      if (previous?.style !== node.style) host.dataset.style = node.style;
      text(message, node.text);
      attribute(message, 'hidden', node.text ? null : '');
    } else {
      title(node.text, node.label);
      icon(initial.kind === 'banner' && ['warning', 'danger'].includes(node.style) ? 'warning' : node.icon);
    }
    text(button, node.value);
    const hidden = !node.value || !node.action;
    const disabled = !actionable(record);
    if (button.hidden !== hidden) button.hidden = hidden;
    if (button.disabled !== disabled) button.disabled = disabled;
  };
}

function infoRow(record, initial, { bindButton, actionable, iconPath }) {
  const body = part(record.el, 'span', 'vera-row-body');
  let button = null;
  const icon = iconSlot(body, iconPath);
  const dot = initial.kind === 'timelineitem' ? part(body, 'span', 'vera-timeline-dot') : null;
  const titles = part(body, 'span', 'vera-titleblock');
  const title = part(titles, 'strong', 'vera-optional');
  const detail = part(titles, 'span', 'vera-support vera-optional');
  const trailing = part(body, 'span', 'vera-trailing vera-optional');
  return node => {
    if (node.action && !button) {
      button = element('button', 'vera-row-action');
      bindButton(button, () => record, current => current.node.eventValue);
      record.el.append(button);
      button.append(body);
    } else if (!node.action && button?.parentNode === record.el) {
      record.el.append(body);
      button.remove();
      button = null;
    }
    if (button) button.disabled = !actionable(record);
    optional(title, node.text);
    optional(detail, node.label);
    optional(trailing, node.kind === 'numberlistitem' ? numberText(node) : node.value);
    const hasIcon = icon(node.icon);
    if (dot) dot.hidden = hasIcon;
  };
}

function statistic(record, initial, { iconPath }) {
  const fact = initial.kind === 'kvitem';
  const icon = fact ? null : iconSlot(record.el, iconPath);
  const caption = part(record.el, 'p', 'vera-caption vera-optional');
  const value = part(record.el, 'p', fact ? 'vera-stat-value vera-optional' : 'vera-stat-value vera-figure vera-optional');
  const detail = part(record.el, 'p', 'vera-support vera-optional');
  return node => {
    if (icon) icon(node.icon);
    optional(caption, node.label);
    optional(value, node.kind === 'numberstat' ? numberText(node) : node.text);
    optional(detail, node.value);
    if (node.kind === 'tile') record.el.style.setProperty('--span', String(node.columns >= 2 ? 2 : 1));
  };
}

function badge(record, _, { iconPath }) {
  const icon = iconSlot(record.el, iconPath);
  const label = part(record.el, 'span', 'vera-optional');
  return node => { icon(node.icon); optional(label, node.text); };
}

function tableCells(row, list, tag) {
  while (row.children.length > list.length) row.lastElementChild.remove();
  for (let i = 0; i < list.length; i++) {
    const cell = row.children[i] || part(row, tag);
    if (tag === 'th') attribute(cell, 'scope', 'col');
    text(cell, list[i]);
  }
}

function table(record) {
  const table = part(record.el, 'table');
  const head = part(table, 'thead');
  const row = part(head, 'tr');
  record.host = part(table, 'tbody');
  return (node, previous) => {
    if (!previous || !sameArray(node.options, previous.options)) tableCells(row, node.options, 'th');
    head.hidden = !node.options.length;
  };
}

function progress(record, initial) {
  const ring = initial.kind === 'progressring';
  record.el.classList.add('vera-control');
  const label = element('span', 'vera-field-label vera-optional');
  const track = element(ring ? 'div' : 'progress', ring ? 'vera-ring' : '');
  const figure = ring ? part(track, 'span') : null;
  if (ring) {
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-valuemin', '0');
    record.el.append(track, label);
  } else record.el.append(label, track);
  return node => {
    const max = node.maximum > 0 ? node.maximum : 100;
    const value = clamp(node.eventValue, 0, max);
    optional(label, node.label);
    attribute(track, 'aria-label', node.label || 'Progress');
    if (ring) {
      const caption = node.text || `${Math.round(100 * node.eventValue / max)}%`;
      track.style.setProperty('--fraction', String(value / max));
      attribute(track, 'aria-valuemax', max);
      attribute(track, 'aria-valuenow', value);
      attribute(track, 'aria-valuetext', caption);
      text(figure, caption);
    } else {
      attribute(track, 'max', max);
      attribute(track, 'value', value);
    }
  };
}

function columns(record, initial) {
  if (initial.kind === 'adaptivecolumns') return node => {
    record.el.style.setProperty('--column-min', `${node.minimum > 0 ? Math.max(160, node.minimum) : 240}px`);
  };
  // Grid's explicit tracks can scroll, but must not exceed the player's view node budget.
  const grid = initial.kind === 'grid';
  const max = grid ? 550 : 32;
  const tracks = grid ? (record.host = part(record.el, 'div', 'vera-grid-tracks')) : record.el;
  return node => {
    const count = clamp(Math.floor(finite(node.columns, 1)), 1, max);
    tracks.style.setProperty('--columns', String(count));
  };
}

function imageNode(record) {
  const image = part(record.el, 'img');
  const note = part(record.el, 'p', 'vera-image-note');
  image.addEventListener('error', () => { image.hidden = true; note.hidden = false; });
  return (node, previous) => {
    const sourceChanged = !previous || previous.source !== node.source;
    if (!sourceChanged && previous.alt === node.alt) return;
    image.alt = node.alt;
    // A program cannot perform requests by supplying an image URL (even to another local API).
    const embedded = /^data:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon|svg\+xml)(?:;[^,]*)?,/i.test(node.source);
    text(note, (node.alt ? `${node.alt} — ` : '') + (embedded ? 'This image could not be displayed.' : 'External images are not loaded by the player.'));
    if (sourceChanged) {
      note.hidden = embedded;
      image.hidden = !embedded;
      attribute(image, 'src', embedded ? node.source : null);
    }
  };
}

function layers(record) {
  return node => {
    record.el.style.inlineSize = node.minimum > 0 ? `${node.minimum}px` : '';
    record.el.style.aspectRatio = node.minimum > 0 && node.maximum > 0 ? `${node.minimum} / ${node.maximum}` : '';
  };
}

function chartPath(values, length, y, center, barWidth) {
  const cell = 320 / Math.max(1, length);
  const digits = n => n.toFixed(2);
  if (!barWidth) {
    if (values.length === 1) return `M${digits(cell * center)} ${digits(y(values[0]))}h.01`;
    return values.map((value, i) => `${i ? 'L' : 'M'}${digits(cell * (i + center))} ${digits(y(value))}`).join('');
  }
  const width = digits(cell * barWidth);
  const base = digits(y(0));
  return values.map((value, i) => {
    const x = digits(cell * (i + center - barWidth / 2));
    return `M${x} ${base}V${digits(y(value))}h${width}V${base}Z`;
  }).join('');
}

function chartPoints(series, label, categories) {
  if (!series.length) return '';
  let description = `${label}: `;
  for (let i = 0; i < series.length; i++) {
    if (i) description += ', ';
    description += `${categories[i] || `Point ${i + 1}`}: ${series[i] ?? 'no value'}`;
  }
  return `${description}.`;
}

function sparkline(record) {
  const label = part(record.el, 'figcaption', 'vera-field-label vera-optional');
  const ticks = part(record.el, 'div', 'vera-chart-ticks');
  const plot = part(record.el, 'div', 'vera-chart-plot');
  const chart = svgElement('svg', { class: 'vera-chart', viewBox: '0 0 320 120', preserveAspectRatio: 'none', role: 'img' });
  const description = svgElement('desc');
  const grid = svgElement('path', { class: 'vera-chart-grid', d: 'M0 12H320 M0 44H320 M0 76H320 M0 108H320' });
  const first = svgElement('path');
  const second = svgElement('path', { class: 'vera-node' });
  chart.append(description, grid, first, second);
  plot.append(chart);
  const values = part(plot, 'div', 'vera-chart-values');
  const axis = part(record.el, 'div', 'vera-chart-axis');
  const legend = part(record.el, 'div', 'vera-chart-keys');
  const key1 = part(legend, 'span', 'vera-chart-key');
  const key2 = part(legend, 'span', 'vera-node vera-chart-key');
  return (node, previous) => {
    optional(label, node.label);
    attribute(chart, 'aria-label', node.label || 'Trend chart');
    const length = Math.max(node.series.length, node.series2.length);
    const bars = node.bars;
    const modeChanged = !previous || bars !== previous.bars;
    const categoriesChanged = !previous || !sameArray(node.categories, previous.categories);
    const seriesChanged = !previous || !sameArray(node.series, previous.series) || !sameArray(node.series2, previous.series2);
    if (modeChanged || categoriesChanged || length !== Math.max(previous.series.length, previous.series2.length)) {
      const slots = node.categories.length ? length : 0;
      const step = bars ? 1 : Math.max(1, Math.ceil((slots - 1) / 5));
      while (axis.children.length > slots) axis.lastElementChild.remove();
      for (let i = 0; i < slots; i++) {
        text(axis.children[i] || part(axis, 'span'), i % step === 0 ? (node.categories[i] ?? '') : '');
      }
      axis.hidden = !slots;
    }
    legend.hidden = !node.series2.length;
    const firstLabel = node.seriesLabel || 'Series 1';
    const secondLabel = node.series2Label || 'Series 2';
    text(key1, firstLabel);
    text(key2, secondLabel);
    attribute(key2, 'data-style', node.series2Style || 'muted');
    attribute(second, 'data-style', node.series2Style || 'muted');
    if (modeChanged) {
      chart.toggleAttribute('data-bars', bars);
      ticks.hidden = bars;
      values.hidden = !bars;
      if (bars) text(description, '');
    }
    if (!bars && (modeChanged || seriesChanged || categoriesChanged ||
        node.seriesLabel !== previous.seriesLabel || node.series2Label !== previous.series2Label)) {
      const firstPoints = chartPoints(node.series, firstLabel, node.categories);
      const secondPoints = chartPoints(node.series2, secondLabel, node.categories);
      text(description, firstPoints && secondPoints ? `${firstPoints} ${secondPoints}` : firstPoints || secondPoints);
    }
    const scaleChanged = modeChanged || node.maximum !== previous.maximum || (!bars && node.minimum !== previous.minimum);
    if (!scaleChanged && !seriesChanged) return;

    const min = bars ? 0 : finite(node.minimum);
    const maximum = finite(node.maximum);
    const max = maximum > min ? maximum : min + 1;
    // Halve the inputs only when subtracting the endpoints would overflow.
    const scale = Number.isFinite(max - min) ? 1 : 2;
    const floor = min / scale;
    const range = max / scale - floor;
    // Lines leave 10% at each end for the grid labels; bars leave 20% above their values.
    const bottom = bars ? 120 : 108;
    const y = value => bottom - 96 * clamp((finite(value) / scale - floor) / (range || 1), 0, 1);
    const grouped = bars && node.series2.length > 0;
    const firstCenter = grouped ? .32 : .5;
    const secondCenter = grouped ? .68 : .5;
    const barWidth = bars ? (grouped ? .32 : .65) : 0;
    attribute(first, 'd', chartPath(node.series, length, y, firstCenter, barWidth));
    attribute(second, 'd', chartPath(node.series2, length, y, secondCenter, barWidth));

    if (!bars && scaleChanged) {
      const step = Math.max(Number.MIN_VALUE, range / 3 * scale);
      // Round one decimal place finer than the tick step, regardless of magnitude.
      const place = Math.floor(Math.log10(step)) - 1;
      const zero = 10 ** place / 2;
      for (let i = 0; i < 4; i++) {
        const tick = i === 0 ? max : i === 3 ? min : (floor + range * ((3 - i) / 3)) * scale;
        const magnitude = Math.abs(tick);
        const digits = clamp(1 + Math.floor(Math.log10(magnitude)) - place, 1, 17);
        const rounded = i !== 0 && i !== 3 && magnitude <= zero ? 0 : finite(Number(tick.toPrecision(digits)), tick);
        text(ticks.children[i] || part(ticks, 'span'), Math.abs(rounded) >= 1e12 ? rounded.toExponential() : String(rounded));
      }
    }
    if (bars) {
      const count = node.series.length + node.series2.length;
      while (values.children.length > count) values.lastElementChild.remove();
      const width = `${(grouped ? 36 : 100) / length}%`;
      const barValues = (series, center, start) => series.forEach((value, i) => {
        const el = values.children[start + i] || part(values, 'span', 'vera-chart-value');
        const raw = String(value ?? NaN);
        text(el, raw);
        attribute(el, 'title', raw);
        el.style.left = `${100 * (i + center) / length}%`;
        el.style.top = `${100 * y(value) / 120}%`;
        el.style.inlineSize = width;
      });
      barValues(node.series, firstCenter, 0);
      barValues(node.series2, secondCenter, node.series.length);
    }
  };
}

export const STACKS = new Set(['apptheme', 'screen', 'column', 'scroll', 'card', 'section', 'listgroup', 'timeline', 'motion']);
export const GROUPS = new Set([...STACKS, 'row', 'actionbar', 'grid', 'canvas', 'adaptivecolumns', 'metricgroup', 'tilegrid', 'kvgroup', 'layers', 'transform']);
export const TAGS = {
  button: 'button', cell: 'button', iconbutton: 'button', divider: 'hr', tablerow: 'tr', sparkline: 'figure',
  header: 'header', section: 'section', banner: 'aside', snackbar: 'aside', text: 'p', numbertext: 'p', clocktext: 'p', timer: 'p',
};
export const BUILD = {
  hero: heroOrHeader, header: heroOrHeader, section, sectionheader: sectionHeader,
  listgroup: titledGroup, timeline: titledGroup, banner: callout, emptystate: callout, snackbar: callout,
  listitem: infoRow, numberlistitem: infoRow, timelineitem: infoRow,
  stat: statistic, numberstat: statistic, tile: statistic, kvitem: statistic,
  text: textNode, numbertext: textNode, clocktext: textNode,
  timer: record => { record.el.classList.add('vera-text'); },
  // Named builders use the player's session and input state.
  field: 'textField', numberfield: 'numberField', timefield: 'timeOrDateField', datefield: 'timeOrDateField',
  checkbox: 'checkField', toggle: 'checkField', slider: 'sliderField', select: 'selectField', tabs: 'tabs',
  button: actionButton, cell: actionButton, iconbutton: actionButton, badge, icon: (record, _, { iconPath }) => {
    const icon = iconSlot(record.el, iconPath, false);
    return node => icon(node.icon);
  },
  table, tablerow: record => (node, previous) => {
    if (!previous || !sameArray(node.options, previous.options)) tableCells(record.el, node.options, 'td');
  },
  progress, progressring: progress, grid: columns, adaptivecolumns: columns, metricgroup: columns, kvgroup: columns,
  surface: 'surface', image: imageNode, path: 'vectorPath', layers, transform: 'transform', motion: 'motion', sparkline,
  spacer: record => node => {
    // Grid auto-placement needs a slot even when When produced no content.
    record.el.hidden = node.style === 'none' && record.parent?.node.kind !== 'grid';
  },
  skeleton: record => node => {
    record.el.setAttribute('aria-hidden', 'true');
    record.el.style.inlineSize = `${node.minimum > 0 ? node.minimum : 120}px`;
    record.el.style.blockSize = `${node.maximum > 0 ? node.maximum : 16}px`;
    record.el.toggleAttribute('data-rounded', node.checked);
  },
  spinner: record => {
    part(record.el, 'span', 'vera-spinner-mark').setAttribute('aria-hidden', 'true');
    const label = part(record.el, 'span', 'vera-support vera-optional');
    record.el.setAttribute('role', 'status');
    return node => { optional(label, node.label); attribute(record.el, 'aria-label', node.label ? null : 'Loading'); };
  },
};

const STATIC = new Set(['divider', 'ticker', 'backhandler']);

export function supportsKind(kind) {
  return Object.hasOwn(BUILD, kind) || GROUPS.has(kind) || STATIC.has(kind);
}
