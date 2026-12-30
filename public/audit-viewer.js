import { readAuditWorkbook, readAuditCsv, decodeAuditCsv, auditTimeline, sortAuditTimeline, formatPayload, trackField } from './lib/audit-log.js';
import { formatBytes } from './lib/bytes.js';
import { icon } from './icons.js';

const PAYLOADS = [['FE_Request', 'FE request'], ['FE_Response', 'FE response'], ['Bank_API_Request', 'BE request'], ['Bank_API_Response', 'BE response']];
const BASE_COLUMNS = new Set(['audit_log_id', 'journey_ref_no', 'created_on', 'operation_type', 'service_name', 'status_code', 'status_message', ...PAYLOADS.map(([key]) => key.toLowerCase())]);
const EVENT_LABELS = { first: 'appears', changed: 'changes', dropped: 'missing', returned: 'back' };
const HIGHLIGHT_LIMIT = 400 * 1024;

const escape = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const shown = value => value ? escape(value) : '<span class="audit-muted">—</span>';

/** 2xx and 000 good, 4xx warning, 5xx bad; words like SUCCESS or FAILED count too. */
export function statusTone(status) {
  const value = String(status ?? '').trim();
  if (value === '000') return 'good';
  const code = Number(value);
  if (value && Number.isInteger(code) && code >= 100 && code < 600) return code >= 500 ? 'bad' : code >= 400 ? 'warn' : code >= 200 && code < 300 ? 'good' : '';
  if (/^(success|ok|done|completed?|true)$/i.test(value)) return 'good';
  if (/(fail|error|exception|timeout|denied)/i.test(value)) return 'bad';
  return '';
}

/** JSON text with keys, strings, numbers and literals wrapped for colour. */
function highlightJson(text, key) {
  if (text.length > HIGHLIGHT_LIMIT) return escape(text);
  const pattern = /("(?:[^"\\]|\\.)*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  let html = '', last = 0;
  for (const match of text.matchAll(pattern)) {
    html += escape(text.slice(last, match.index));
    const [whole, string, colon, literal, number] = match;
    if (string && colon) {
      const name = escape(string);
      html += key && string === `"${key}"` ? `<mark class="k">${name}</mark>${colon}` : `<span class="k">${name}</span>${colon}`;
    } else if (string) html += `<span class="s">${escape(string)}</span>`;
    else if (literal) html += `<span class="b">${literal}</span>`;
    else if (number) html += `<span class="n">${number}</span>`;
    else html += escape(whole);
    last = match.index + whole.length;
  }
  return html + escape(text.slice(last));
}

const FILE_ACCEPT = '.xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv';

export function createAuditViewer(root) {
  root.innerHTML = `
    <section class="audit-start" data-start data-audit-drop>
      <span class="tile large" data-hue="green">${icon('activity', 18)}</span>
      <h2>Open an audit export</h2>
      <p>Drop an XLSX or comma-delimited CSV export here, or choose one. Calls are shown oldest first, and nothing leaves this browser.</p>
      <label class="button primary">${icon('upload', 15)}Choose XLSX or CSV<input type="file" data-file accept="${FILE_ACCEPT}" hidden></label>
      <details class="audit-advanced">
        <summary>Import settings</summary>
        <div class="audit-settings">
          <label data-sheet-setting>Worksheet <input data-sheet type="number" value="1" min="1" step="1"></label>
          <label>Continuation chunk size <input data-chunk type="number" value="32759" min="1" step="1"></label>
          <label data-encoding-setting>CSV encoding <select data-encoding><option value="auto">Auto (UTF-8 / Windows-1252)</option><option value="utf-8">UTF-8</option><option value="windows-1252">Windows-1252</option></select></label>
          <button class="button tiny" data-reload type="button">Reload file</button>
        </div>
      </details>
      <p class="audit-message" data-message role="status" aria-live="polite"></p>
    </section>
    <div data-loaded hidden>
      <div class="audit-file-head">
        <div class="audit-file-meta">${icon('file', 14)}<strong data-filename></strong><span data-filemeta></span></div>
        <div class="audit-file-actions">
          <label class="button">${icon('upload', 15)}Open another file<input type="file" data-file accept="${FILE_ACCEPT}" hidden></label>
          <button class="button" type="button" data-settings>${icon('settings', 15)}Import settings</button>
        </div>
      </div>
      <div class="audit-filters">
        <label class="audit-search">${icon('search', 14)}<input data-search type="search" placeholder="Filter operation, service, status, ID…" aria-label="Filter the timeline"></label>
        <div class="chips" role="group" aria-label="Filter by status">
          <button class="chip" type="button" data-status="all" aria-pressed="true">All</button>
          <button class="chip" type="button" data-status="good" data-tone="good" aria-pressed="false">2xx, 000 and success</button>
          <button class="chip" type="button" data-status="warn" data-tone="warn" aria-pressed="false">4xx</button>
          <button class="chip" type="button" data-status="bad" data-tone="bad" aria-pressed="false">5xx and errors</button>
        </div>
        <span class="audit-track-chip" data-track-chip hidden>${icon('target', 13)}<span data-track-label></span><button type="button" data-untrack aria-label="Stop tracking this field">${icon('x', 12)}</button></span>
        <label class="audit-sort">${icon('sort', 14)}<span>Sort</span>
          <select data-sort aria-label="Sort the timeline">
            <option value="time-asc">Oldest first</option>
            <option value="time-desc">Newest first</option>
            <option value="operation-asc">Operation A–Z</option>
            <option value="operation-desc">Operation Z–A</option>
          </select>
        </label>
      </div>
      <div class="audit-workspace" data-workspace>
        <section class="audit-list-panel" aria-label="API call timeline">
          <div class="audit-list-head"><span data-count></span><span data-span></span></div>
          <div class="audit-strip" data-strip aria-hidden="true"></div>
          <div class="audit-timeline" data-timeline></div>
        </section>
        <section class="audit-detail" data-detail aria-label="API call details"></section>
      </div>
    </div>
    <dialog class="audit-dialog" data-dialog aria-labelledby="audit-dialog-title">
      <div class="audit-dialog-head"><div><h2 id="audit-dialog-title"></h2><p class="audit-muted" data-format></p></div><button class="button tiny" data-close type="button">Close</button></div>
      <pre class="audit-json" data-json tabindex="0"></pre>
    </dialog>`;

  const $ = sel => root.querySelector(sel);
  const $$ = sel => [...root.querySelectorAll(sel)];
  let file = null, records = [], header = [], selected = null, generation = 0;
  let tab = 'Bank_API_Response', raw = false, statusFilter = 'all', tracked = null, visible = [];

  const message = (text, tone = '') => { $('[data-message]').textContent = text; $('[data-message]').dataset.tone = tone; };
  const field = (row, name) => row[header.findIndex(h => h.toLowerCase() === name.toLowerCase())] ?? '';
  const recordByOrder = order => records.find(r => r.order === order);

  function filtered() {
    const term = $('[data-search]').value.trim().toLowerCase();
    return records.filter(item => {
      if (statusFilter !== 'all' && statusTone(item.status) !== statusFilter) return false;
      return !term || [item.operation, item.timestamp, item.service, item.status, item.message, item.auditId, item.journey].some(v => String(v).toLowerCase().includes(term));
    });
  }

  function renderTimeline() {
    visible = filtered();
    $('[data-count]').textContent = `${visible.length} of ${records.length} calls`;
    const times = visible.map(item => item.time).filter(Number.isFinite);
    const span = times.length > 1 ? (Math.max(...times) - Math.min(...times)) / 1000 : 0;
    $('[data-span]').textContent = span ? `${span < 120 ? `${Math.round(span)} s` : span < 7200 ? `${Math.round(span / 60)} min` : `${(span / 3600).toFixed(1)} h`} span` : '';
    $('[data-strip]').innerHTML = visible.slice(0, 160).map(item => `<i data-tone="${statusTone(item.status)}" data-selected="${item.order === selected}"></i>`).join('');
    $('[data-timeline]').innerHTML = visible.length ? visible.map(item => {
      const tone = statusTone(item.status);
      const track = tracked?.byOrder.get(item.order);
      const flag = track?.event ? `<span class="audit-flag" data-event="${track.event}">${escape(tracked.key)} ${EVENT_LABELS[track.event]}</span>` : '';
      return `<button type="button" class="audit-call" data-record="${item.order}" aria-pressed="${item.order === selected}">
        <span class="audit-rail" aria-hidden="true"><span class="audit-dot" data-tone="${tone}"></span></span>
        <span class="audit-call-card">
          <span class="audit-call-row"><span class="audit-call-title">${shown(item.operation || 'Unnamed operation')}</span>${item.status ? `<span class="pill" data-tone="${tone}">${escape(item.status)}</span>` : ''}</span>
          <span class="audit-call-row"><span class="audit-call-meta"><span class="mono">${shown(item.timestamp)}</span><span>·</span><span>${shown(item.service)}</span></span>${flag}</span>
        </span>
      </button>`;
    }).join('') : '<p class="audit-empty">No calls match this filter.</p>';
  }

  function trackingNote(item) {
    if (!tracked) return '';
    const key = `<code>${escape(tracked.key)}</code>`;
    const first = tracked.events.find(e => e.event === 'first');
    if (!first) return `<div class="audit-note">${icon('target', 15)}<span>No payload in this file contains ${key}.</span></div>`;
    const here = tracked.byOrder.get(item.order);
    const firstCall = recordByOrder(first.order);
    const dropped = tracked.events.find(e => e.event === 'dropped');
    const droppedCall = dropped && recordByOrder(dropped.order);
    const label = PAYLOADS.find(([name]) => name === here?.where)?.[1];
    let text;
    if (here?.event === 'first') text = `${key} first appears here, in the ${escape(label)}`;
    else if (here?.event === 'dropped') text = `${key} is missing here, after being present earlier`;
    else if (here?.present) text = `${key} is present here, in the ${escape(label)}, with the value ${escape(here.value)}`;
    else text = `${key} is not in this call`;
    if (here?.event !== 'first') text += `. It first appears in ${escape(firstCall?.operation || 'a call')} at ${escape(firstCall?.timestamp || 'an unknown time')}`;
    if (droppedCall && here?.event !== 'dropped') text += ` and goes missing in ${escape(droppedCall.operation || 'a call')} at ${escape(droppedCall.timestamp || 'an unknown time')}`;
    return `<div class="audit-note">${icon('target', 15)}<span>${text}.</span></div>`;
  }

  function renderPayload(item) {
    const viewer = $('[data-viewer]');
    if (!viewer) return;
    const value = field(item.row, tab);
    const parsed = value ? formatPayload(value) : { text: '', valid: false };
    let meta;
    if (!value) meta = 'No data in this field';
    else if (value.startsWith('See json/')) meta = 'This payload is in a separate JSON file and is not loaded. Open the original export to view it.';
    else meta = `${formatBytes(new TextEncoder().encode(value).length)} · ${parsed.valid ? 'valid JSON, shown formatted' : 'not JSON, shown as raw text'}`;
    viewer.querySelector('[data-viewer-meta]').textContent = meta;
    const rawButton = viewer.querySelector('[data-raw]');
    rawButton.hidden = !parsed.valid;
    rawButton.setAttribute('aria-pressed', String(raw));
    const text = raw || !parsed.valid ? value : parsed.text;
    viewer.querySelector('[data-payload-text]').innerHTML = !value ? '<span class="audit-muted">—</span>' : parsed.valid && !raw ? highlightJson(text, tracked?.key) : escape(text);
    for (const button of viewer.querySelectorAll('[data-tab]')) {
      button.setAttribute('aria-pressed', String(button.dataset.tab === tab));
      button.disabled = !field(item.row, button.dataset.tab);
    }
  }

  function renderDetail(item) {
    selected = item.order;
    const tone = statusTone(item.status);
    const extra = header.map((name, i) => [name, item.row[i] ?? '']).filter(([name, value]) => !BASE_COLUMNS.has(name.toLowerCase()) && value);
    const position = visible.findIndex(entry => entry.order === item.order);
    // Open the first payload tab that has data, preferring the one already chosen.
    if (!field(item.row, tab)) tab = PAYLOADS.map(([key]) => key).find(key => field(item.row, key)) ?? tab;
    const tiles = [['Audit ID', item.auditId], ['Journey', item.journey], ['Service', item.service], ['Timestamp', item.timestamp], ['Status', [item.status, item.message].filter(Boolean).join(' · ')]];
    $('[data-detail]').innerHTML = `
      <div class="audit-detail-head">
        <h2>${shown(item.operation || 'Unnamed operation')}${item.status ? `<span class="pill" data-tone="${tone}">${escape(item.status)}</span>` : ''}</h2>
        <div class="audit-nav">
          <button class="icon-button small" type="button" data-step="-1" aria-label="Previous call" ${position <= 0 ? 'disabled' : ''}>${icon('chevronUp', 15)}</button>
          <button class="icon-button small" type="button" data-step="1" aria-label="Next call" ${position < 0 || position >= visible.length - 1 ? 'disabled' : ''}>${icon('chevronDown', 15)}</button>
          <span>${position >= 0 ? `${position + 1} of ${visible.length}` : 'hidden by the filter'}</span>
        </div>
      </div>
      <div class="audit-tiles">${tiles.map(([name, value]) => `<div class="audit-tile"><span>${escape(name)}</span><strong>${shown(value)}</strong></div>`).join('')}</div>
      ${extra.length ? `<details class="audit-more"><summary>${extra.length} more field${extra.length === 1 ? '' : 's'}</summary><div class="audit-tiles">${extra.map(([name, value]) => `<div class="audit-tile"><span>${escape(name.replaceAll('_', ' '))}</span><strong>${shown(value)}</strong></div>`).join('')}</div></details>` : ''}
      ${trackingNote(item)}
      <section class="audit-viewer" data-viewer aria-label="Request and response">
        <div class="audit-viewer-head">
          <div class="segmented" role="group" aria-label="Payload">${PAYLOADS.map(([key, label]) => `<button type="button" data-tab="${key}" aria-pressed="${key === tab}">${label}</button>`).join('')}</div>
          <div class="audit-viewer-tools">
            <button class="button tiny quiet" type="button" data-raw aria-pressed="false">Raw</button>
            <button class="button tiny" type="button" data-copy>${icon('copy', 13)}<span>Copy</span></button>
            <button class="button tiny" type="button" data-full>${icon('eye', 13)}<span>Open full</span></button>
          </div>
        </div>
        <div class="audit-viewer-meta"><span data-viewer-meta></span>
          <form class="audit-track-form" data-track-form>
            <input type="text" data-track-input placeholder="Field to track, e.g. mobile" aria-label="Field name to follow through the timeline" value="${escape(tracked?.key ?? '')}">
            <button class="button tiny" type="submit">${icon('target', 13)}<span>Track</span></button>
          </form>
        </div>
        <pre class="audit-json" data-payload-text tabindex="0"></pre>
      </section>`;
    renderPayload(item);
    renderTimeline();
    root.querySelector(`[data-record="${item.order}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  function step(delta) {
    const position = visible.findIndex(entry => entry.order === selected);
    const next = visible[position + delta];
    if (next) renderDetail(next);
  }

  function setTracking(key) {
    tracked = key ? trackField(records, header, key) : null;
    $('[data-track-chip]').hidden = !tracked;
    if (tracked) $('[data-track-label]').textContent = `Tracking ${key}`;
    const item = recordByOrder(selected);
    if (item) renderDetail(item); else renderTimeline();
  }

  function showStart() { $('[data-start]').hidden = false; $('[data-loaded]').hidden = true; }

  async function load() {
    if (!file) { message('Choose an XLSX or CSV file first.', 'bad'); return; }
    const token = ++generation;
    records = []; header = []; selected = null; tracked = null;
    if (!/\.(xlsx|csv)$/i.test(file.name)) { showStart(); message('Please choose an XLSX or CSV file.', 'bad'); return; }
    if (file.size > 64 * 1024 * 1024) { showStart(); message('The file exceeds the 64 MB limit.', 'bad'); return; }
    const isCsv = /\.csv$/i.test(file.name);
    $('[data-sheet-setting]').hidden = isCsv;
    $('[data-encoding-setting]').hidden = !isCsv;
    message('Reading the file locally…');
    try {
      const buffer = await file.arrayBuffer();
      let parsed, source;
      if (isCsv) {
        const decoded = decodeAuditCsv(buffer, $('[data-encoding]').value);
        parsed = readAuditCsv(decoded.text, { chunkSize: Number($('[data-chunk]').value) });
        source = `CSV · ${decoded.encoding}`;
      } else {
        parsed = await readAuditWorkbook(buffer, { sheet: Number($('[data-sheet]').value), chunkSize: Number($('[data-chunk]').value) });
        source = `sheet ${parsed.sheetName}`;
      }
      if (token !== generation) return;
      header = parsed.header; records = auditTimeline(parsed, $('[data-sort]').value);
      $('[data-search]').value = '';
      $('[data-track-chip]').hidden = true;
      $('[data-filename]').textContent = file.name;
      $('[data-filemeta]').textContent = `· ${formatBytes(file.size)} · ${records.length} calls · ${source}${parsed.continuations ? ` · ${parsed.continuations} continuation rows rebuilt` : ''}`;
      $('[data-start]').hidden = true;
      $('[data-loaded]').hidden = false;
      message('');
      renderTimeline();
      if (visible.length) renderDetail(visible[0]);
      else $('[data-detail]').innerHTML = '<p class="audit-empty">No calls in this worksheet.</p>';
    } catch (error) {
      if (token === generation) { showStart(); message(`Could not read the file: ${error.message}`, 'bad'); }
    }
  }

  function open(next) { file = next ?? null; if (file) load(); }

  for (const input of $$('[data-file]')) input.addEventListener('change', event => { open(event.target.files[0]); event.target.value = ''; });
  const start = $('[data-start]');
  start.addEventListener('dragover', event => { event.preventDefault(); start.dataset.over = 'true'; });
  start.addEventListener('dragleave', () => { start.dataset.over = 'false'; });
  start.addEventListener('drop', event => { event.preventDefault(); start.dataset.over = 'false'; open(event.dataTransfer?.files?.[0]); });
  $('[data-reload]').addEventListener('click', load);
  $('[data-settings]').addEventListener('click', () => {
    showStart();
    $('details.audit-advanced').open = true;
    message(`Change the settings, then choose Reload file to read ${file?.name ?? 'the file'} again.`);
  });
  $('[data-search]').addEventListener('input', renderTimeline);
  for (const chip of $$('[data-status]')) chip.addEventListener('click', () => {
    statusFilter = chip.dataset.status;
    for (const other of $$('[data-status]')) other.setAttribute('aria-pressed', String(other === chip));
    renderTimeline();
  });
  $('[data-sort]').addEventListener('change', event => {
    sortAuditTimeline(records, event.target.value);
    if (tracked) tracked = trackField(records, header, tracked.key);
    renderTimeline();
    $('[data-timeline]').scrollTop = 0;
  });
  $('[data-untrack]').addEventListener('click', () => setTracking(null));
  $('[data-timeline]').addEventListener('click', event => {
    const button = event.target.closest('[data-record]');
    if (button) { const item = recordByOrder(Number(button.dataset.record)); if (item) renderDetail(item); }
  });
  $('[data-timeline]').addEventListener('keydown', event => {
    const delta = event.key === 'j' || event.key === 'ArrowDown' ? 1 : event.key === 'k' || event.key === 'ArrowUp' ? -1 : 0;
    if (!delta) return;
    event.preventDefault();
    step(delta);
    root.querySelector('.audit-call[aria-pressed="true"]')?.focus();
  });
  $('[data-detail]').addEventListener('click', async event => {
    const item = recordByOrder(selected);
    if (!item) return;
    const stepper = event.target.closest('[data-step]');
    if (stepper) { step(Number(stepper.dataset.step)); return; }
    const tabButton = event.target.closest('[data-tab]');
    if (tabButton) { tab = tabButton.dataset.tab; raw = false; renderPayload(item); return; }
    if (event.target.closest('[data-raw]')) { raw = !raw; renderPayload(item); return; }
    const value = field(item.row, tab);
    const parsed = formatPayload(value);
    const copy = event.target.closest('[data-copy]');
    if (copy) {
      const label = copy.querySelector('span:last-child');
      try { await navigator.clipboard.writeText(raw || !parsed.valid ? value : parsed.text); label.textContent = 'Copied'; }
      catch { label.textContent = 'Copy blocked'; }
      setTimeout(() => { label.textContent = 'Copy'; }, 1400);
      return;
    }
    if (event.target.closest('[data-full]')) {
      $('#audit-dialog-title').textContent = `${PAYLOADS.find(([key]) => key === tab)?.[1] ?? 'Payload'} · ${item.operation || item.auditId}`;
      $('[data-format]').textContent = parsed.valid ? 'Formatted JSON · original data remains unchanged' : 'Raw text · this field is not valid JSON';
      $('[data-json]').innerHTML = parsed.valid && !raw ? highlightJson(parsed.text, tracked?.key) : escape(value);
      $('[data-dialog]').showModal();
    }
  });
  $('[data-detail]').addEventListener('submit', event => {
    if (!event.target.closest('[data-track-form]')) return;
    event.preventDefault();
    setTracking($('[data-track-input]').value.trim() || null);
  });
  $('[data-close]').addEventListener('click', () => $('[data-dialog]').close());

  return {
    open,
    reset() {
      generation++; file = null; records = []; header = []; selected = null; tracked = null;
      showStart(); $('details.audit-advanced').open = false; message('');
    },
  };
}
