// The interface. Everything it renders comes from the registry, so this file
// knows about controls and layout but never about individual tools.

import { TOOLS, TOOL_CATEGORIES, TOOLS_BY_ID, searchTools, dependentOptions } from "./registry.js";
import { formatBytes } from "./lib/bytes.js";
import { detectText, detectFile, suggestTools } from "./lib/detect.js";
import { createAuditViewer } from "./audit-viewer.js";
import { icon, hydrateIcons, categoryStyle } from "./icons.js";
import { highlightHtml, languageFor, HIGHLIGHT_LIMIT } from "./lib/highlight.js";
import { jsonChanges, jsonValueSpans } from "./lib/json.js";
import { parseCsv, detectDelimiter } from "./lib/csv.js";

const $ = (selector) => document.querySelector(selector);

const dom = {
  rail: $("#rail"),
  flyout: $("#flyout"),
  flyoutTitle: $("#flyoutTitle"),
  flyoutList: $("#flyoutList"),
  flyoutFilter: $("#flyoutFilter"),
  scrim: $("#scrim"),
  crumbs: $("#crumbs"),
  home: $("#home"),
  homeInput: $("#homeInput"),
  homeFile: $("#homeFile"),
  dropZone: $("#dropZone"),
  detectLine: $("#detectLine"),
  suggestions: $("#suggestions"),
  pinnedList: $("#pinnedList"),
  recentList: $("#recentList"),
  catalogue: $("#catalogue"),
  viewGroups: $("#viewGroups"),
  viewList: $("#viewList"),
  workbench: $("#workbench"),
  toolIcon: $("#toolIcon"),
  toolTitle: $("#toolTitle"),
  toolBlurb: $("#toolBlurb"),
  pinButton: $("#pinButton"),
  actionBar: $("#actionBar"),
  fieldBar: $("#fieldBar"),
  panes: $("#panes"),
  inputPane: $("#inputPane"),
  inputLabel: $("#inputLabel"),
  inputArea: $("#inputArea"),
  inputMeter: $("#inputMeter"),
  secondaryPane: $("#secondaryPane"),
  secondaryLabel: $("#secondaryLabel"),
  secondaryArea: $("#secondaryArea"),
  secondaryMeter: $("#secondaryMeter"),
  outputPane: $("#outputPane"),
  outputArea: $("#outputArea"),
  outputMeter: $("#outputMeter"),
  report: $("#report"),
  cards: $("#cards"),
  diff: $("#diff"),
  rawButton: $("#rawButton"),
  preview: $("#preview"),
  previewButton: $("#previewButton"),
  swatches: $("#swatches"),
  status: $("#status"),
  statusLeft: $("#statusLeft"),
  fileButton: $("#fileButton"),
  fileInput: $("#fileInput"),
  fileChip: $("#fileChip"),
  runButton: $("#runButton"),
  dialog: $("#commandDialog"),
  commandInput: $("#commandInput"),
  commandResults: $("#commandResults"),
  tabbar: $("#tabbar"),
  dropOverlay: $("#dropOverlay"),
  toast: $("#toast"),
  sendButton: $("#sendButton"),
  fileSteps: $("#fileSteps"),
  stepSource: $("#stepSource"),
  stepFormat: $("#stepFormat"),
  stepResult: $("#stepResult"),
  stepDownload: $("#stepDownload"),
  tablePreview: $("#tablePreview"),
  sendMenu: $("#sendMenu"),
};

const auditViewer = createAuditViewer($("#auditViewer"));

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_GUTTER_LINES = 20000;

const state = {
  tool: null,
  action: null,
  options: {},
  file: null,
  download: null,
  previewHtml: "",
  previewOpen: false,
  rows: null,
  cardValues: null,
  diffLines: null,
  rawOpen: false,
  commandIndex: 0,
  commandMatches: [],
  liveTimer: 0,
  running: false,
  flyout: null,
  homeFile: null,
  catalogueView: "groups",
};

/* ------------------------------------------------------------- utilities */

function escapeHtml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function toast(message) {
  dom.toast.textContent = message;
  dom.toast.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => dom.toast.classList.remove("show"), 2200);
}

function byteSize(value) {
  return formatBytes(new TextEncoder().encode(value).length);
}

const isApple = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || "");

function tile(tool, size = "") {
  const style = categoryStyle(tool.category);
  return `<span class="tile ${size}" data-hue="${style.hue}" aria-hidden="true">${escapeHtml(tool.icon)}</span>`;
}

function categoryTile(name, size = "") {
  const style = categoryStyle(name);
  return `<span class="tile ${size}" data-hue="${style.hue}" aria-hidden="true">${icon(style.icon, size === "small" ? 13 : 15)}</span>`;
}

/* ------------------------------------------------- pinned and recent tools */
// Only tool ids and times are stored, never anything you typed or opened.

const store = {
  read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  },
  write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage may be disabled */ }
  },
};

const DEFAULT_PINS = ["json", "audit-logs", "spreadsheet", "base64"];

function pinnedIds() {
  const ids = store.read("converter-pinned", null) ?? DEFAULT_PINS;
  return ids.filter((id) => TOOLS_BY_ID.has(id));
}

function togglePin(id) {
  const ids = pinnedIds();
  const next = ids.includes(id) ? ids.filter((entry) => entry !== id) : [...ids, id].slice(-8);
  store.write("converter-pinned", next);
  return next.includes(id);
}

function recentEntries() {
  return store.read("converter-recent", []).filter((entry) => TOOLS_BY_ID.has(entry.id));
}

function rememberRecent(id) {
  const next = [{ id, at: Date.now() }, ...recentEntries().filter((entry) => entry.id !== id)].slice(0, 6);
  store.write("converter-recent", next);
}

function timeAgo(at) {
  const seconds = Math.max(0, (Date.now() - at) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} hr ago`;
  const days = Math.round(seconds / 86400);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/* ------------------------------------------------------------ rail & flyout */

function renderRail() {
  const current = state.tool?.category;
  const button = (id, iconName, label, extra = "") => `
    <button class="rail-button" type="button" data-rail="${escapeHtml(id)}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}" ${extra}>${icon(iconName, 18)}</button>`;
  dom.rail.innerHTML = [
    button("home", "home", "Home", !state.tool ? 'aria-current="true"' : ""),
    button("pinned", "star", "Pinned tools", `aria-expanded="${state.flyout === "pinned"}"`),
    '<span class="rail-sep" aria-hidden="true"></span>',
    ...TOOL_CATEGORIES.map((name) => {
      const style = categoryStyle(name);
      const attrs = `data-hue="${style.hue}" style="--hue: var(--hue-${style.hue})" aria-expanded="${state.flyout === name}" ${current === name ? 'aria-current="true"' : ""}`;
      return button(name, style.icon, name, attrs);
    }),
  ].join("");
}

function openFlyout(which) {
  state.flyout = which;
  dom.flyout.hidden = false;
  dom.scrim.hidden = false;
  dom.flyoutFilter.value = "";
  dom.flyoutTitle.textContent = which === "pinned" ? "Pinned tools" : which === "all" ? "All tools" : which;
  renderFlyout();
  renderRail();
  if (window.matchMedia?.("(hover: hover)").matches) dom.flyoutFilter.focus();
}

function closeFlyout() {
  if (!state.flyout) return;
  state.flyout = null;
  dom.flyout.hidden = true;
  dom.scrim.hidden = true;
  renderRail();
}

function toolLink(tool, { detail = false } = {}) {
  return `<button class="tool-link" type="button" data-tool="${tool.id}" ${state.tool?.id === tool.id ? 'aria-current="true"' : ""}>
    ${tile(tool, "small")}
    <span class="tool-link-text"><span>${escapeHtml(tool.name)}</span>${detail ? `<small>${escapeHtml(tool.blurb)}</small>` : ""}</span>
  </button>`;
}

function renderFlyout() {
  const filter = dom.flyoutFilter.value.trim();
  const which = state.flyout;
  let tools;
  if (which === "pinned") tools = pinnedIds().map((id) => TOOLS_BY_ID.get(id));
  else if (which === "all") tools = TOOLS;
  else tools = TOOLS.filter((tool) => tool.category === which);
  if (filter) {
    const matches = new Set(searchTools(filter).map((tool) => tool.id));
    tools = tools.filter((tool) => matches.has(tool.id));
  }
  if (!tools.length) {
    dom.flyoutList.innerHTML = `<p class="empty">${which === "pinned" && !filter ? "Star a tool to pin it here." : "No tools match that filter."}</p>`;
    return;
  }
  if (which === "all") {
    dom.flyoutList.innerHTML = TOOL_CATEGORIES.map((category) => {
      const group = tools.filter((tool) => tool.category === category);
      return group.length ? `<p class="flyout-group">${escapeHtml(category)}</p>${group.map((tool) => toolLink(tool)).join("")}` : "";
    }).join("");
  } else {
    dom.flyoutList.innerHTML = tools.map((tool) => toolLink(tool, { detail: true })).join("");
  }
}

/* ----------------------------------------------------------------- home */

function renderPinned() {
  const tools = pinnedIds().map((id) => TOOLS_BY_ID.get(id));
  dom.pinnedList.innerHTML = tools.length
    ? tools.map((tool) => `<button class="pin-card" type="button" data-tool="${tool.id}">${tile(tool)}<span><strong>${escapeHtml(tool.name)}</strong><small>${escapeHtml(tool.category)}</small></span></button>`).join("")
    : '<p class="empty-note">Open a tool and press its star to pin it here.</p>';
}

function renderRecent() {
  const entries = recentEntries().slice(0, 4);
  $("#clearRecent").hidden = !entries.length;
  dom.recentList.innerHTML = entries.length
    ? entries.map(({ id, at }) => {
      const tool = TOOLS_BY_ID.get(id);
      return `<button class="recent-item" type="button" data-tool="${id}">${tile(tool, "small")}<span><strong>${escapeHtml(tool.name)}</strong><small>${escapeHtml(tool.category)}</small></span><time datetime="${new Date(at).toISOString()}">${timeAgo(at)}</time></button>`;
    }).join("")
    : '<p class="empty-note">Tools you open show up here. Only the tool name is remembered.</p>';
}

function renderCatalogue() {
  dom.viewGroups.setAttribute("aria-pressed", String(state.catalogueView === "groups"));
  dom.viewList.setAttribute("aria-pressed", String(state.catalogueView === "list"));
  if (state.catalogueView === "list") {
    dom.catalogue.className = "az-list";
    dom.catalogue.innerHTML = [...TOOLS].sort((a, b) => a.name.localeCompare(b.name)).map((tool) => toolLink(tool, { detail: true })).join("");
    return;
  }
  dom.catalogue.className = "catalogue";
  dom.catalogue.innerHTML = TOOL_CATEGORIES.map((category) => {
    const tools = TOOLS.filter((tool) => tool.category === category);
    const shown = tools.slice(0, 3);
    const rest = tools.length - shown.length;
    return `<section class="category-card" aria-label="${escapeHtml(category)}">
      <button class="category-card-head" type="button" data-rail="${escapeHtml(category)}">
        ${categoryTile(category)}<strong>${escapeHtml(category)}</strong><span class="count">${tools.length}</span>
      </button>
      <div class="tag-list">
        ${shown.map((tool) => `<button class="tag" type="button" data-tool="${tool.id}">${escapeHtml(tool.name)}</button>`).join("")}
        ${rest > 0 ? `<button class="tag" type="button" data-rail="${escapeHtml(category)}" aria-label="Show all ${tools.length} ${escapeHtml(category)} tools">+${rest}</button>` : ""}
      </div>
    </section>`;
  }).join("");
}

function renderHome() {
  renderPinned();
  renderRecent();
  renderCatalogue();
}

/* ------------------------------------------- detection on the home input */

function renderSuggestions() {
  const text = dom.homeInput.value;
  let detection = null;
  let chips = [];
  if (state.homeFile) {
    detection = detectFile(state.homeFile.name, state.homeFile.head);
    chips = suggestTools(detection, TOOLS_BY_ID, { file: true });
    dom.detectLine.innerHTML = `${icon("wand", 14)}<span>${escapeHtml(state.homeFile.name)} looks like ${escapeHtml(detection.label)} · ${formatBytes(state.homeFile.size)}</span>`;
  } else {
    detection = detectText(text);
    const trimmed = text.trim();
    // A short single line may be a tool name rather than data.
    const named = trimmed && trimmed.length < 40 && !trimmed.includes("\n") ? searchTools(trimmed).slice(0, 3) : [];
    if (detection && detection.type !== "text") chips = suggestTools(detection, TOOLS_BY_ID);
    else if (named.length) chips = named.map((tool) => ({ tool: tool.id, action: null, label: tool.name, named: true }));
    else if (detection) chips = suggestTools(detection, TOOLS_BY_ID);
    if (!detection) dom.detectLine.innerHTML = `${icon("wand", 14)}<span>Paste something and the matching tools appear here.</span>`;
    else {
      const lines = trimmed.split("\n").length;
      const what = detection.type === "text" && named.length ? `Tools matching “${trimmed}”` : `Looks like ${detection.label} · ${lines} line${lines === 1 ? "" : "s"} · ${byteSize(trimmed)}`;
      dom.detectLine.innerHTML = `${icon("wand", 14)}<span>${escapeHtml(what)}</span>`;
    }
  }
  dom.detectLine.dataset.tone = detection && detection.type !== "text" ? "good" : "";
  dom.suggestions.innerHTML = chips.slice(0, 5).map((chip, index) => `
    <button class="chip ${index === 0 ? "primary" : ""}" type="button" data-suggest="${chip.tool}" data-action="${escapeHtml(chip.action ?? "")}" data-named="${chip.named ? "true" : ""}">
      ${index === 0 ? icon(categoryStyle(TOOLS_BY_ID.get(chip.tool).category).icon, 13) : ""}${escapeHtml(chip.label)}
    </button>`).join("");
}

async function launch(id, action, { text, file } = {}) {
  if (state.tool?.id === id) state.tool = null; // start the tool afresh with the new input
  openTool(id, { action, input: text });
  if (state.tool.id === "audit-logs") {
    if (file) auditViewer.open(file);
    return;
  }
  if (file) { await acceptFile(file); return; }
  if (text !== undefined && !shouldAutoRun()) await run({ silent: true });
}

async function takeHomeFile(file) {
  if (!file) return;
  const head = await file.slice(0, 8).arrayBuffer();
  state.homeFile = { name: file.name, size: file.size, head: new Uint8Array(head), file };
  renderSuggestions();
}

/* -------------------------------------------------------------- controls */

function visibleFields() {
  if (!state.tool) return [];
  return state.tool.fields.filter((field) => !field.when || field.when.includes(state.action));
}

function renderActions() {
  const tool = state.tool;
  if (!tool.actions.length) {
    dom.actionBar.innerHTML = "";
    dom.actionBar.hidden = true;
    return;
  }
  dom.actionBar.hidden = false;
  dom.actionBar.innerHTML = tool.actions.map((action) => `
    <button class="action-pill" type="button" data-action="${escapeHtml(action)}" aria-pressed="${action === state.action}">
      ${actionLabel(action)}
    </button>`).join("");
}

const FORMAT_WORDS = new Set(["csv", "xlsx", "docx", "markdown", "pdf", "base64", "json", "xml", "yaml", "toml", "png", "jpeg", "webp", "html"]);

/** "csv to xlsx" reads as CSV → XLSX in the file layout; other actions keep their words. */
function actionLabel(action) {
  const match = /^(.+?) to (.+)$/.exec(action);
  const nice = (part) => part.split(" ").map((word) => (FORMAT_WORDS.has(word) ? word.toUpperCase() : word)).join(" ").replace(/^\w/, (letter) => letter.toUpperCase());
  if (fileMode(state.tool) && match) return `${escapeHtml(nice(match[1]))} <span class="arrow" aria-hidden="true">→</span><span class="visually-hidden"> to </span> ${escapeHtml(nice(match[2]))}`;
  return escapeHtml(action.replace(/^\w/, (letter) => letter.toUpperCase()));
}

/* ------------------------------------------------------------- file layout */
// Tools that take a file get three steps: choose it, pick the conversion, download.

function fileMode(tool) {
  return Boolean(tool?.input.accept) && tool.id !== "audit-logs";
}

function renderFileSteps() {
  const tool = state.tool;
  const on = fileMode(tool);
  dom.fileSteps.hidden = !on;
  dom.workbench.dataset.mode = on ? "file" : "text";
  if (!on) return;
  const typed = !inputHidden(tool, state.action) && dom.inputArea.value.trim();
  const source = state.file ? "done" : typed ? "done" : "current";
  const accepts = tool.input.accept === "*/*" ? "any file" : tool.input.accept.split(",").filter((part) => part.startsWith(".")).join(", ");
  dom.stepSource.textContent = state.file
    ? `${state.file.name} · ${formatBytes(state.file.size)}`
    : typed ? `Using the text in the editor, or drop ${accepts}` : `Drop ${accepts} anywhere on the page`;
  dom.stepFormat.textContent = state.action ? actionLabel(state.action).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").replace(" → to ", " → ") : tool.name;
  const ready = Boolean(state.download) || Boolean(dom.outputArea.value.trim());
  const name = state.download?.name ?? tool.output.filename;
  const size = state.download?.blob?.size;
  dom.stepResult.textContent = ready ? `${name}${size ? ` · ${formatBytes(size)}` : ""}` : "Your result appears here";
  dom.stepDownload.disabled = !ready;
  const steps = dom.fileSteps.querySelectorAll("li");
  steps[0].dataset.state = source;
  steps[1].dataset.state = source === "done" ? (ready ? "done" : "current") : "";
  steps[2].dataset.state = ready ? "current" : "";
}

/** Rows for a table preview: CSV read back from a workbook, or the CSV going into one. */
function tableRowsFor(payload) {
  const tool = state.tool;
  if (!fileMode(tool)) return null;
  let source = null;
  let caption = "";
  if (tool.id === "spreadsheet" && state.action === "csv to xlsx") {
    source = state.file && /\.csv$/i.test(state.file.name) ? new TextDecoder("utf-8", { fatal: false }).decode(state.file.buffer) : dom.inputArea.value;
    caption = "What goes into the workbook";
  } else if (detectText(payload.text ?? "")?.type === "csv") {
    source = payload.text;
    caption = payload.note ?? "Result";
  }
  if (!source || source.length > 5_000_000) return null;
  const rows = parseCsv(source, detectDelimiter(source)).filter((row) => row.some((cell) => String(cell ?? "").trim()));
  if (rows.length < 2) return null;
  return { rows, caption };
}

const TABLE_PREVIEW_ROWS = 100;

function renderTable(table) {
  const [head, ...body] = table.rows;
  const columns = Math.max(...table.rows.map((row) => row.length));
  const cell = (value) => escapeHtml(value ?? "");
  const shown = body.slice(0, TABLE_PREVIEW_ROWS);
  dom.tablePreview.innerHTML = `<p class="table-caption">${icon("table", 14)}<span>${escapeHtml(table.caption)}</span><span class="meter">${body.length} row${body.length === 1 ? "" : "s"} · ${columns} column${columns === 1 ? "" : "s"}${body.length > shown.length ? ` · first ${shown.length} shown` : ""}</span></p>
    <div class="table-scroll"><table>
      <thead><tr><th class="row-n" scope="col">#</th>${Array.from({ length: columns }, (_, index) => `<th scope="col">${cell(head[index])}</th>`).join("")}</tr></thead>
      <tbody>${shown.map((row, rowIndex) => `<tr><td class="row-n">${rowIndex + 1}</td>${Array.from({ length: columns }, (_, index) => `<td>${cell(row[index])}</td>`).join("")}</tr>`).join("")}</tbody>
    </table></div>`;
}

function renderFields() {
  const fields = visibleFields();
  dom.fieldBar.hidden = fields.length === 0;
  dom.fieldBar.innerHTML = fields.map((field) => {
    const value = state.options[field.id];
    const id = `field-${field.id}`;
    if (field.type === "toggle") {
      return `<label class="field field-toggle" for="${id}">
        <input type="checkbox" id="${id}" data-field="${field.id}"${value ? " checked" : ""}>
        <span>${escapeHtml(field.label)}</span>
      </label>`;
    }
    if (field.type === "color") {
      return `<label class="field field-color" for="${id}">
        <input type="color" id="${id}" data-field="${field.id}" value="${escapeHtml(normalizeColor(value))}">
        <span>${escapeHtml(field.label)}</span>
      </label>`;
    }
    if (field.type === "select") {
      const choices = field.dependsOn ? dependentOptions(state.tool, field, state.options) : field.options ?? [];
      return `<label class="field" for="${id}">
        <span>${escapeHtml(field.label)}</span>
        <select id="${id}" data-field="${field.id}">
          ${choices.map((choice) => `<option value="${escapeHtml(choice)}"${String(choice) === String(value) ? " selected" : ""}>${escapeHtml(field.labels?.[choice] ?? choice)}</option>`).join("")}
        </select>
      </label>`;
    }
    const numeric = field.type === "number";
    return `<label class="field" for="${id}">
      <span>${escapeHtml(field.label)}</span>
      <input type="${numeric ? "number" : "text"}" id="${id}" data-field="${field.id}" value="${escapeHtml(value ?? "")}"
        ${field.placeholder ? `placeholder="${escapeHtml(field.placeholder)}"` : ""}
        ${field.min !== undefined ? `min="${field.min}"` : ""}
        ${field.max !== undefined ? `max="${field.max}"` : ""}
        ${field.step !== undefined ? `step="${field.step}"` : ""}>
      ${field.help ? `<small>${escapeHtml(field.help)}</small>` : ""}
    </label>`;
  }).join("");
}

function normalizeColor(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value)) ? value : "#000000";
}

function defaultOptions(tool) {
  const options = {};
  for (const field of tool.fields) {
    let value = field.value;
    if (field.dependsOn) {
      const choices = dependentOptions(tool, field, options);
      if (!choices.includes(value)) value = choices[0];
    }
    options[field.id] = value;
  }
  return options;
}

/* -------------------------------------------------------------- editors */

// Each editor stacks a coloured <pre> under a transparent textarea. Marks are
// ranges (from JSON Diff) kept with the exact text they were computed for.
const editorMarks = new WeakMap();

function editorOf(textarea) {
  return textarea.closest(".editor");
}

function updateHighlight(textarea) {
  const editor = editorOf(textarea);
  const layer = editor?.querySelector(".highlight");
  if (!layer) return;
  const value = textarea.value;
  const saved = editorMarks.get(textarea);
  const marks = saved && saved.text === value ? saved.marks : [];
  const wrapped = editor.dataset.wrap === "true";
  const language = !wrapped && value.length <= HIGHLIGHT_LIMIT ? languageFor(detectText(value)?.type) : null;
  const on = Boolean(language || marks.length) && !wrapped;
  editor.dataset.highlight = on ? "on" : "off";
  const key = `${language}|${marks.length}|${marks.map((mark) => `${mark.start}-${mark.end}${mark.kind}`).join(",")}`;
  if (!on) { layer.textContent = ""; layer.dataset.key = ""; layer.cachedValue = null; return; }
  if (layer.cachedValue !== value || layer.dataset.key !== key) {
    // The trailing space keeps a final empty line the same height as in the textarea.
    layer.innerHTML = `${highlightHtml(value, language, marks)} `;
    layer.cachedValue = value;
    layer.dataset.key = key;
  }
  layer.scrollTop = textarea.scrollTop;
  layer.scrollLeft = textarea.scrollLeft;
}

function updateGutter(textarea) {
  const editor = editorOf(textarea);
  const gutter = editor?.querySelector(".gutter");
  updateHighlight(textarea);
  if (!gutter || editor.dataset.wrap === "true") return;
  const lines = Math.min(textarea.value.split("\n").length || 1, MAX_GUTTER_LINES);
  if (Number(gutter.dataset.lines) !== lines) {
    gutter.textContent = Array.from({ length: lines }, (_, index) => index + 1).join("\n");
    gutter.dataset.lines = String(lines);
  }
  gutter.scrollTop = textarea.scrollTop;
}

function syncScroll(textarea) {
  const editor = editorOf(textarea);
  const gutter = editor?.querySelector(".gutter");
  const layer = editor?.querySelector(".highlight");
  if (gutter) gutter.scrollTop = textarea.scrollTop;
  if (layer) { layer.scrollTop = textarea.scrollTop; layer.scrollLeft = textarea.scrollLeft; }
}

function updateGutters() {
  for (const area of [dom.inputArea, dom.secondaryArea, dom.outputArea]) updateGutter(area);
}

/** Marks what changed inside the two JSON Diff editors: removals on the left, additions on the right. */
function markJsonDiff() {
  const left = dom.inputArea.value;
  const right = dom.secondaryArea.value;
  editorMarks.delete(dom.inputArea);
  editorMarks.delete(dom.secondaryArea);
  if (state.tool?.id !== "json-diff" || left.length > HIGHLIGHT_LIMIT || right.length > HIGHLIGHT_LIMIT) return;
  const leftSpans = jsonValueSpans(left);
  const rightSpans = jsonValueSpans(right);
  if (!leftSpans || !rightSpans) return;
  let changes;
  try { changes = jsonChanges(left, right); } catch { return; }
  const leftMarks = [];
  const rightMarks = [];
  for (const change of changes) {
    const before = leftSpans.get(change.path);
    const after = rightSpans.get(change.path);
    if (change.kind === "removed" && before) leftMarks.push({ start: before.keyStart, end: before.end, kind: "del" });
    if (change.kind === "added" && after) rightMarks.push({ start: after.keyStart, end: after.end, kind: "add" });
    if (change.kind === "changed") {
      if (before) leftMarks.push({ start: before.start, end: before.end, kind: "del" });
      if (after) rightMarks.push({ start: after.start, end: after.end, kind: "add" });
    }
  }
  const tidy = (marks) => marks.sort((a, b) => a.start - b.start).filter((mark, index, all) => index === 0 || mark.start >= all[index - 1].end);
  editorMarks.set(dom.inputArea, { text: left, marks: tidy(leftMarks) });
  editorMarks.set(dom.secondaryArea, { text: right, marks: tidy(rightMarks) });
}

function setWrapping(tool) {
  const prose = tool.category === "Text";
  const small = tool.layout === "stack" || tool.layout === "canvas";
  editorOf(dom.inputArea).dataset.wrap = String(prose || small);
  editorOf(dom.secondaryArea).dataset.wrap = String(prose);
  editorOf(dom.outputArea).dataset.wrap = String(prose);
}

/* ------------------------------------------------------------ open a tool */

function sampleFor(tool, action) {
  return tool.input.samples?.[action] ?? tool.input.sample ?? "";
}

function inputHidden(tool, action) {
  if (tool.input.hidden) return true;
  return Boolean(tool.input.hiddenWhen?.includes(action));
}

function renderCrumbs() {
  if (!state.tool) { dom.crumbs.innerHTML = ""; return; }
  dom.crumbs.innerHTML = `${icon("chevronRight", 14)}<a href="#/" data-rail="${escapeHtml(state.tool.category)}">${escapeHtml(state.tool.category)}</a><span class="sep">/</span><span aria-current="page">${escapeHtml(state.tool.name)}</span>`;
}

function renderPinButton() {
  const pinned = state.tool && pinnedIds().includes(state.tool.id);
  dom.pinButton.setAttribute("aria-pressed", String(Boolean(pinned)));
  dom.pinButton.setAttribute("aria-label", pinned ? "Unpin this tool from the home page" : "Pin this tool to the home page");
}

function openTool(id, { push = true, keepInput = false, input, action } = {}) {
  const tool = TOOLS_BY_ID.get(id);
  if (!tool) { showHome(); return; }

  const sameTool = state.tool?.id === id;
  state.tool = tool;
  if (!sameTool) {
    state.action = action && tool.actions.includes(action) ? action : tool.actions[0] ?? null;
    state.options = defaultOptions(tool);
    state.file = null;
    rememberRecent(id);
  }
  state.download = null;
  state.previewHtml = "";
  state.previewOpen = false;
  closeFlyout();

  dom.home.hidden = true;
  dom.workbench.hidden = false;
  const isAuditViewer = tool.id === "audit-logs";
  $("#auditViewer").hidden = !isAuditViewer;
  $("#genericControls").hidden = isAuditViewer;
  $("#genericFooter").hidden = isAuditViewer;
  dom.panes.hidden = isAuditViewer;
  dom.toolIcon.textContent = tool.icon;
  dom.toolIcon.dataset.hue = categoryStyle(tool.category).hue;
  dom.toolTitle.textContent = tool.name;
  dom.toolBlurb.textContent = tool.blurb;
  renderPinButton();
  renderCrumbs();

  renderActions();
  renderFields();
  setWrapping(tool);

  dom.inputLabel.textContent = tool.input.label ?? "Input";
  dom.inputArea.placeholder = tool.input.placeholder ?? "Paste or type here…";
  if (input !== undefined && !inputHidden(tool, state.action)) dom.inputArea.value = input;
  else if (!keepInput) dom.inputArea.value = sampleFor(tool, state.action);
  dom.inputPane.hidden = inputHidden(tool, state.action);

  dom.secondaryPane.hidden = !tool.secondary;
  if (tool.secondary) {
    dom.secondaryLabel.textContent = tool.secondary.label ?? "Compare with";
    if (!keepInput) dom.secondaryArea.value = tool.secondary.sample ?? "";
  }

  dom.fileButton.hidden = !tool.input.accept;
  if (tool.input.accept) dom.fileInput.accept = tool.input.accept;
  renderFileCard();

  dom.outputArea.value = "";
  state.rawOpen = false;
  clearResultViews();
  dom.preview.hidden = true;
  dom.previewButton.hidden = true;
  dom.previewButton.setAttribute("aria-pressed", "false");
  dom.swatches.hidden = true;
  dom.status.hidden = true;
  dom.statusLeft.textContent = `${tool.category} · ${tool.name}`;
  dom.statusLeft.dataset.tone = "";
  dom.runButton.firstChild.nodeValue = runLabel();

  layoutPanes();
  updateMeters();
  updateGutters();
  renderRail();
  renderTabbar();

  if (push && location.hash !== `#/${id}`) history.pushState({ tool: id }, "", `#/${id}`);
  document.title = `${tool.name} — Converter`;
  window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });

  if (!isAuditViewer && shouldAutoRun()) run({ silent: true });
}

function renderFileCard() {
  dom.fileChip.hidden = !state.file;
  if (!state.file) return;
  dom.fileChip.innerHTML = `${tile(state.tool)}<span><strong>${escapeHtml(state.file.name)}</strong><small>${formatBytes(state.file.size)} · held in memory only</small></span>
    <button class="icon-button small" type="button" data-clear-file aria-label="Remove ${escapeHtml(state.file.name)}">${icon("x", 14)}</button>`;
}

function selectAction(next, { run: rerun = true } = {}) {
  if (next === state.action) return;
  const previousSample = sampleFor(state.tool, state.action);
  state.action = next;
  renderActions();
  renderFields();
  dom.inputPane.hidden = inputHidden(state.tool, state.action);
  layoutPanes();
  const nextSample = sampleFor(state.tool, state.action);
  if (nextSample && dom.inputArea.value.trim() === previousSample.trim()) dom.inputArea.value = nextSample;
  dom.runButton.firstChild.nodeValue = runLabel();
  updateMeters();
  updateGutters();
  if (rerun && shouldAutoRun()) run({ silent: true });
}

function runLabel() {
  if (!state.tool || !state.action) return "Run";
  const target = /^.+? to (.+)$/.exec(state.action);
  if (fileMode(state.tool) && target) return `Convert to ${target[1].split(" ").map((word) => (FORMAT_WORDS.has(word) ? word.toUpperCase() : word)).join(" ")}`;
  return state.action.replace(/^\w/, (letter) => letter.toUpperCase());
}

function layoutPanes() {
  const panes = 1 + (dom.inputPane.hidden ? 0 : 1) + (dom.secondaryPane.hidden ? 0 : 1);
  dom.panes.dataset.panes = String(panes);
  // With no input to show, every layout collapses to a full-width result.
  dom.panes.dataset.layout = dom.inputPane.hidden ? "stack" : state.tool?.layout ?? "split";
}

function shouldAutoRun() {
  // A file tool with nothing to read waits for a file instead of reporting that one is missing.
  if (fileMode(state.tool) && inputHidden(state.tool, state.action) && !state.file) return false;
  return Boolean(state.tool?.live) || inputHidden(state.tool, state.action);
}

function showHome({ push = true } = {}) {
  state.tool = null;
  closeFlyout();
  dom.workbench.hidden = true;
  dom.home.hidden = false;
  document.title = `Converter — ${TOOLS.length} developer tools, one workspace`;
  dom.statusLeft.textContent = `${TOOLS.length} tools`;
  dom.statusLeft.dataset.tone = "";
  renderCrumbs();
  renderHome();
  renderRail();
  renderTabbar();
  if (push && location.hash !== "#/") history.pushState({}, "", "#/");
}

function renderTabbar() {
  for (const tab of dom.tabbar.querySelectorAll("[data-tab]")) {
    const active = tab.dataset.tab === "home" ? !state.tool && !state.flyout : (tab.dataset.tab === "tools" && state.flyout === "all") || (tab.dataset.tab === "pinned" && state.flyout === "pinned");
    tab.setAttribute("aria-current", String(active));
  }
}

/* ------------------------------------------------------------------- run */

async function run({ silent = false } = {}) {
  const tool = state.tool;
  if (!tool || tool.id === "audit-logs") return;
  // A run asked for while one is in flight happens straight after it, with the newest input.
  if (state.running) { state.queued = { silent: state.queued ? state.queued.silent && silent : silent }; return; }
  state.running = true;
  const started = performance.now();
  try {
    const result = await tool.run({
      input: dom.inputArea.value,
      secondary: dom.secondaryArea.value,
      action: state.action,
      options: state.options,
      file: state.file,
      tool,
    });
    const payload = typeof result === "string" ? { text: result } : result ?? { text: "" };
    dom.outputArea.value = payload.text ?? "";
    dom.outputArea.scrollTop = 0;
    state.download = payload.download ?? null;
    // A binary file has nothing another tool could read, so it is not offered on.
    dom.sendButton.hidden = Boolean(state.download && !/^text\/|json|csv|xml|yaml/i.test(state.download.blob?.type ?? ""));

    state.previewHtml = payload.html ?? (tool.output.preview ? payload.text ?? "" : "");
    dom.previewButton.hidden = !state.previewHtml;
    if (state.previewHtml && (payload.html || state.previewOpen)) setPreview(true);
    else setPreview(false);

    renderResult(payload);
    markJsonDiff();

    if (payload.swatches?.length) {
      dom.swatches.hidden = false;
      dom.swatches.innerHTML = payload.swatches.slice(0, 24).map((value) => `<span class="swatch"><i style="background:${escapeHtml(value)}"></i>${escapeHtml(value)}</span>`).join("");
    } else dom.swatches.hidden = true;

    const elapsed = performance.now() - started;
    const note = payload.note ? ` · ${payload.note}` : "";
    setStatus(`Done locally in ${elapsed < 1 ? elapsed.toFixed(2) : elapsed.toFixed(1)} ms${note}`, "good");
  } catch (error) {
    dom.outputArea.value = "";
    markJsonDiff();
    dom.swatches.hidden = true;
    setPreview(false);
    dom.previewButton.hidden = true;
    clearResultViews();
    // An automatic run over an empty box should not nag; a deliberate one should.
    if (silent && !dom.inputArea.value.trim() && !inputHidden(tool, state.action)) {
      dom.status.hidden = true;
      return;
    }
    const message = tool.describeError ? tool.describeError(error, dom.inputArea.value) : error.message;
    setStatus(message || "Something went wrong.", "bad");
  } finally {
    state.running = false;
    updateMeters();
    updateGutters();
    const queued = state.queued;
    state.queued = null;
    if (queued) run(queued);
  }
}

function setStatus(message, tone) {
  dom.status.hidden = false;
  dom.status.innerHTML = `${icon(tone === "bad" ? "x" : "check", 14)}<span>${escapeHtml(message)}</span>`;
  dom.status.dataset.tone = tone;
  dom.statusLeft.textContent = message;
  dom.statusLeft.dataset.tone = tone;
}

/** Picks the richest view the result supports: rows, cards, or plain text. */
function renderResult(payload) {
  state.rows = payload.rows ?? null;
  state.cardValues = cardValuesFor(payload);
  state.diffLines = diffLinesFor(payload);
  state.table = state.rows ? null : tableRowsFor(payload);

  if (state.diffLines) renderDiff(state.diffLines);
  if (state.table) renderTable(state.table);
  if (state.rows) {
    dom.report.innerHTML = state.rows.map(renderReportRow).join("");
    dom.cards.hidden = true;
  } else if (state.cardValues) {
    dom.cards.innerHTML = state.cardValues.map((value, index) => `
      <button class="value-card" type="button" data-value="${escapeHtml(value)}">
        <span class="index" aria-hidden="true">${index + 1}</span>
        <code>${escapeHtml(value)}</code>
        <span class="hint">Copy</span>
      </button>`).join("");
    dom.report.hidden = true;
  }

  const structured = Boolean(state.rows || state.cardValues || state.diffLines || state.table);
  dom.rawButton.hidden = !structured;
  dom.rawButton.setAttribute("aria-pressed", String(state.rawOpen));
  applyResultView();
}

const MARKS = { add: "+", remove: "−", change: "~" };

function renderDiff(lines) {
  const [first, ...rest] = lines;
  const summary = first && /difference|identical|no change|change/i.test(first.text) && first.kind === "same" ? first.text : null;
  const body = (summary ? rest : lines).filter((line, index, all) => line.text.trim() || (index > 0 && index < all.length - 1));
  const counts = summary ? summary.split("·").map((part) => part.trim()).filter(Boolean) : [];
  const tone = (part) => (/added|insert/i.test(part) ? "good" : /removed|delet/i.test(part) ? "bad" : /changed/i.test(part) ? "warn" : "");
  dom.diff.innerHTML = `${summary ? `<div class="diff-summary">${counts.map((part) => `<span class="chip" data-tone="${tone(part)}">${escapeHtml(part)}</span>`).join("")}</div>` : ""}
    ${body.map(({ kind, text }) => {
      if (kind === "detail") {
        const sign = text.trim()[0];
        return `<div class="diff-line" data-kind="detail" data-sign="${sign === "+" ? "+" : "-"}">${escapeHtml(text.trim())}</div>`;
      }
      if (MARKS[kind]) return `<div class="diff-line" data-kind="${kind}"><span class="mark" aria-hidden="true">${MARKS[kind]}</span><span>${escapeHtml(text.replace(/^[+~-] /, ""))}</span></div>`;
      return `<div class="diff-line" data-kind="same">${escapeHtml(text) || "&nbsp;"}</div>`;
    }).join("")}`;
}

/** Splits a unified-style listing so additions and removals can be marked. */
function diffLinesFor(payload) {
  if (!state.tool?.output.diff || payload.rows) return null;
  const text = payload.text ?? "";
  if (!text.trim() || text.split("\n").length > 4000) return null;
  return text.split("\n").map((line) => {
    if (/^ {2,}[+-] /.test(line)) return { kind: "detail", text: line };
    if (/^\+ /.test(line)) return { kind: "add", text: line };
    if (/^- /.test(line)) return { kind: "remove", text: line };
    if (/^~ /.test(line)) return { kind: "change", text: line };
    return { kind: "same", text: line };
  });
}

function cardValuesFor(payload) {
  if (!state.tool?.cards || payload.rows) return null;
  const lines = (payload.text ?? "").split("\n").filter((line) => line.trim());
  if (!lines.length || lines.length > 200) return null;
  return lines.every((line) => line.length <= 96) ? lines : null;
}

function renderReportRow(row) {
  if (row.type === "blank") return "";
  if (row.type === "heading") return `<div class="report-heading">${escapeHtml(row.label)}</div>`;
  const tone = row.tone ? ` data-tone="${escapeHtml(row.tone)}"` : "";
  return `<div class="report-row"${tone}>
    <dt>${escapeHtml(row.label)}</dt>
    <dd><span>${escapeHtml(row.value)}</span><button class="copy-value" type="button" data-value="${escapeHtml(row.value)}">Copy</button></dd>
  </div>`;
}

function clearResultViews() {
  state.rows = null;
  state.cardValues = null;
  state.diffLines = null;
  state.table = null;
  dom.tablePreview.hidden = true;
  dom.tablePreview.innerHTML = "";
  dom.report.hidden = true;
  dom.report.innerHTML = "";
  dom.cards.hidden = true;
  dom.cards.innerHTML = "";
  dom.diff.hidden = true;
  dom.diff.innerHTML = "";
  dom.rawButton.hidden = true;
  editorOf(dom.outputArea).hidden = false;
}

/** Shows exactly one of: preview, report, cards, diff, or the raw text editor. */
function applyResultView() {
  const plain = state.rawOpen;
  const previewReady = Boolean(state.previewHtml) && state.previewOpen;
  // A visual tool can show its picture and its numbers at the same time.
  const paired = !plain && previewReady && Boolean(state.rows) && state.tool?.layout === "canvas";
  const showPreview = !plain && previewReady;
  const showReport = !plain && Boolean(state.rows) && (paired || !showPreview);
  const showCards = !plain && !showPreview && !showReport && Boolean(state.cardValues);
  const showDiff = !plain && !showPreview && !showReport && !showCards && Boolean(state.diffLines);
  const showTable = !plain && !showPreview && !showReport && !showCards && !showDiff && Boolean(state.table);
  dom.tablePreview.hidden = !showTable;
  dom.preview.hidden = !showPreview;
  dom.report.hidden = !showReport;
  dom.cards.hidden = !showCards;
  dom.diff.hidden = !showDiff;
  editorOf(dom.outputArea).hidden = showPreview || showReport || showCards || showDiff || showTable;
  dom.outputPane.dataset.view = paired ? "paired" : "single";
}

function setPreview(open) {
  state.previewOpen = open && Boolean(state.previewHtml);
  dom.previewButton.setAttribute("aria-pressed", String(state.previewOpen));
  if (state.previewOpen) dom.preview.innerHTML = sanitize(state.previewHtml);
  applyResultView();
}

/** Renders generated markup for preview with scripts and event handlers removed. */
function sanitize(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const node of template.content.querySelectorAll("script, iframe, object, embed, link, meta, base")) node.remove();
  for (const node of template.content.querySelectorAll("*")) {
    for (const attribute of [...node.attributes]) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim().toLowerCase();
      if (name.startsWith("on")) node.removeAttribute(attribute.name);
      else if ((name === "href" || name === "src" || name === "xlink:href") && /^(javascript|vbscript):/i.test(value)) node.removeAttribute(attribute.name);
    }
  }
  return template.innerHTML;
}

function updateMeters() {
  dom.inputMeter.textContent = byteSize(dom.inputArea.value);
  dom.secondaryMeter.textContent = byteSize(dom.secondaryArea.value);
  dom.outputMeter.textContent = byteSize(dom.outputArea.value);
  if (state.tool) renderFileSteps();
}

function scheduleLive() {
  if (!state.tool?.live) return;
  clearTimeout(state.liveTimer);
  state.liveTimer = setTimeout(() => run({ silent: true }), 160);
}

/* ------------------------------------------------------------- palette */

function renderCommandResults(query = "") {
  const detection = query.trim().length > 6 ? detectText(query) : null;
  const pasted = detection && detection.type !== "text" ? suggestTools(detection, TOOLS_BY_ID).slice(0, 3) : [];
  const tools = (query ? searchTools(query) : TOOLS).slice(0, 60);
  state.commandMatches = [
    ...pasted.map((chip) => ({ tool: TOOLS_BY_ID.get(chip.tool), action: chip.action, label: chip.label, text: query })),
    ...tools.map((tool) => ({ tool })),
  ];
  state.commandIndex = 0;
  if (!state.commandMatches.length) {
    dom.commandResults.innerHTML = `<p class="empty">No tool matches “${escapeHtml(query)}”.</p>`;
    return;
  }
  const row = (match, index) => `
    <button class="command-result" type="button" role="option" data-command="${index}" data-active="${index === 0}">
      ${tile(match.tool)}
      <span>
        <strong>${escapeHtml(match.label ?? match.tool.name)}</strong>
        <small>${escapeHtml(match.label ? `Opens ${match.tool.name} with what you pasted` : `${match.tool.category} · ${match.tool.blurb}`)}</small>
      </span>
    </button>`;
  dom.commandResults.innerHTML = [
    pasted.length ? `<p class="command-section">Looks like ${escapeHtml(detection.label)}</p>` : "",
    ...state.commandMatches.slice(0, pasted.length).map(row),
    pasted.length && tools.length ? '<p class="command-section">Tools</p>' : "",
    ...state.commandMatches.slice(pasted.length).map((match, index) => row(match, index + pasted.length)),
  ].join("");
}

function chooseCommand(index) {
  const match = state.commandMatches[index];
  if (!match) return;
  const sent = state.sendText;
  dom.dialog.close();
  if (match.text !== undefined) launch(match.tool.id, match.action, { text: match.text });
  else if (sent) launch(match.tool.id, null, { text: sent });
  else openTool(match.tool.id);
}

function moveCommandSelection(delta) {
  const items = [...dom.commandResults.querySelectorAll(".command-result")];
  if (!items.length) return;
  items[state.commandIndex]?.setAttribute("data-active", "false");
  state.commandIndex = (state.commandIndex + delta + items.length) % items.length;
  const active = items[state.commandIndex];
  active.setAttribute("data-active", "true");
  active.scrollIntoView({ block: "nearest" });
}

function openPalette() {
  closeFlyout();
  renderCommandResults();
  dom.commandInput.value = "";
  dom.commandInput.placeholder = state.sendText ? "Pick a tool to open the result in…" : "Search every tool, or paste something…";
  if (!dom.dialog.open) dom.dialog.showModal();
  dom.commandInput.focus();
}

dom.dialog.addEventListener("close", () => { state.sendText = null; });

/* ----------------------------------------------------------------- files */

async function acceptFile(file) {
  if (!file) return;
  if (file.size > MAX_FILE_BYTES) {
    setStatus(`That file is ${formatBytes(file.size)}. Files above ${formatBytes(MAX_FILE_BYTES)} are not opened, to keep this tab responsive.`, "bad");
    return;
  }
  const buffer = await file.arrayBuffer();
  state.file = { name: file.name, size: file.size, type: file.type, buffer, blob: file };
  renderFileCard();
  if (!inputHidden(state.tool, state.action) && /\.(txt|csv|tsv|json|ya?ml|toml|xml|md|markdown|html?|css|js|sql|log|svg|ndjson)$/i.test(file.name)) {
    dom.inputArea.value = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  }
  updateMeters();
  updateGutters();
  toast(`${file.name} opened locally`);
  await run({ silent: true });
}

/* --------------------------------------------------------------- send to */
// Offers the tools that fit the current result, and opens one with the result as its input.

function sendTargets() {
  const output = dom.outputArea.value;
  if (!output.trim()) return [];
  const detection = detectText(output);
  const seen = new Set([state.tool?.id]);
  const targets = [];
  for (const entry of [...suggestTools(detection, TOOLS_BY_ID), ...suggestTools({ type: "text" }, TOOLS_BY_ID)]) {
    const target = TOOLS_BY_ID.get(entry.tool);
    if (!target || seen.has(entry.tool) || target.input.hidden || target.id === "audit-logs") continue;
    seen.add(entry.tool);
    targets.push({ ...entry, name: target.name, category: target.category });
    if (targets.length === 6) break;
  }
  return { detection, targets };
}

function openSendMenu() {
  const result = sendTargets();
  if (!result.targets?.length) { toast("Run the tool first, then send its result on"); return; }
  const { detection, targets } = result;
  dom.sendMenu.innerHTML = `<p class="send-head">Result looks like ${escapeHtml(detection.label)}</p>
    ${targets.map((target) => `<button type="button" role="menuitem" data-send="${target.tool}" data-action="${escapeHtml(target.action ?? "")}">
      ${categoryTile(target.category, "small")}<span><strong>${escapeHtml(target.name)}</strong><small>${escapeHtml(target.label)}</small></span>
    </button>`).join("")}
    <button type="button" role="menuitem" data-send-search>${icon("search", 14)}<span><strong>Another tool…</strong><small>Search all ${TOOLS.length} tools</small></span></button>`;
  dom.sendMenu.hidden = false;
  const box = dom.sendButton.getBoundingClientRect();
  const width = Math.min(300, window.innerWidth - 16);
  dom.sendMenu.style.width = `${width}px`;
  dom.sendMenu.style.left = `${Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8))}px`;
  const below = box.bottom + 6;
  const room = window.innerHeight - below;
  dom.sendMenu.style.top = room > 240 ? `${below}px` : "";
  dom.sendMenu.style.bottom = room > 240 ? "" : `${window.innerHeight - box.top + 6}px`;
  dom.sendButton.setAttribute("aria-expanded", "true");
  dom.sendMenu.querySelector("button")?.focus();
}

function closeSendMenu({ focus = false } = {}) {
  if (dom.sendMenu.hidden) return;
  dom.sendMenu.hidden = true;
  dom.sendButton.setAttribute("aria-expanded", "false");
  if (focus) dom.sendButton.focus();
}

dom.sendButton.addEventListener("click", (event) => {
  event.stopPropagation();
  if (dom.sendMenu.hidden) openSendMenu();
  else closeSendMenu();
});

dom.sendMenu.addEventListener("click", (event) => {
  event.stopPropagation();
  const output = dom.outputArea.value;
  const search = event.target.closest("[data-send-search]");
  const choice = event.target.closest("[data-send]");
  if (!search && !choice) return;
  closeSendMenu();
  if (search) {
    state.sendText = output;
    openPalette();
    return;
  }
  const from = state.tool?.name;
  launch(choice.dataset.send, choice.dataset.action || null, { text: output });
  if (from) toast(`Opened with the result from ${from}`);
});

dom.sendMenu.addEventListener("keydown", (event) => {
  const items = [...dom.sendMenu.querySelectorAll("button")];
  const index = items.indexOf(document.activeElement);
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  } else if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeSendMenu({ focus: true });
  }
});

document.addEventListener("click", (event) => {
  if (!event.target.closest(".send-to")) closeSendMenu();
});
window.addEventListener("resize", () => closeSendMenu());
document.addEventListener("scroll", (event) => { if (!dom.sendMenu.contains(event.target)) closeSendMenu(); }, { capture: true, passive: true });

/* ----------------------------------------------------------------- wiring */

document.addEventListener("click", (event) => {
  const suggestion = event.target.closest("[data-suggest]");
  if (suggestion) {
    const named = suggestion.dataset.named === "true";
    const file = state.homeFile?.file;
    const text = named ? undefined : dom.homeInput.value;
    launch(suggestion.dataset.suggest, suggestion.dataset.action || null, file ? { file } : { text });
    return;
  }
  const command = event.target.closest("[data-command]");
  if (command) { chooseCommand(Number(command.dataset.command)); return; }
  const toolTarget = event.target.closest("[data-tool]");
  if (toolTarget) {
    if (dom.dialog.open) dom.dialog.close();
    openTool(toolTarget.dataset.tool);
    return;
  }
  const railTarget = event.target.closest("[data-rail]");
  if (railTarget) {
    event.preventDefault();
    const which = railTarget.dataset.rail;
    if (which === "home") { showHome(); return; }
    if (state.flyout === which) closeFlyout();
    else openFlyout(which);
    return;
  }
  const tab = event.target.closest("[data-tab]");
  if (tab) {
    const which = tab.dataset.tab;
    if (which === "home") { event.preventDefault(); showHome(); return; }
    if (which === "search") { openPalette(); return; }
    const target = which === "tools" ? "all" : "pinned";
    if (state.flyout === target) closeFlyout(); else openFlyout(target);
    renderTabbar();
    return;
  }
  if (event.target.closest("[data-clear-file]")) {
    state.file = null;
    dom.fileInput.value = "";
    renderFileCard();
    updateMeters();
    toast("File removed");
    return;
  }
  const actionPill = event.target.closest(".action-pill");
  if (actionPill) selectAction(actionPill.dataset.action);
});

dom.fieldBar.addEventListener("input", (event) => {
  const control = event.target.closest("[data-field]");
  if (!control) return;
  const field = state.tool.fields.find((entry) => entry.id === control.dataset.field);
  if (!field) return;
  const value = field.type === "toggle" ? control.checked : field.type === "number" ? Number(control.value) : control.value;
  state.options[field.id] = value;
  if (field.binds === "input") { dom.inputArea.value = value; updateGutters(); }
  if (state.tool.fields.some((entry) => entry.dependsOn === field.id)) {
    for (const dependent of state.tool.fields.filter((entry) => entry.dependsOn === field.id)) {
      const choices = dependentOptions(state.tool, dependent, state.options);
      if (!choices.includes(state.options[dependent.id])) state.options[dependent.id] = choices[0];
    }
    renderFields();
  }
  updateMeters();
  if (state.tool.live) scheduleLive();
});

dom.inputArea.addEventListener("input", () => {
  const picker = state.tool?.fields.find((field) => field.binds === "input");
  if (picker) {
    const value = dom.inputArea.value.trim();
    if (/^#[0-9a-f]{6}$/i.test(value)) {
      state.options[picker.id] = value;
      const control = dom.fieldBar.querySelector(`[data-field="${picker.id}"]`);
      if (control) control.value = value;
    }
  }
  updateMeters();
  updateGutter(dom.inputArea);
  scheduleLive();
});

dom.secondaryArea.addEventListener("input", () => { updateMeters(); updateGutter(dom.secondaryArea); scheduleLive(); });
for (const area of [dom.inputArea, dom.secondaryArea, dom.outputArea]) area.addEventListener("scroll", () => syncScroll(area), { passive: true });

// The key-code tool identifies whatever you press. Tab and Escape are left
// alone so the field never becomes a keyboard trap.
const PASS_THROUGH_KEYS = new Set(["Tab", "Escape"]);

dom.inputArea.addEventListener("keydown", (event) => {
  if (!state.tool?.captureKeys) return;
  if (PASS_THROUGH_KEYS.has(event.key) || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  dom.inputArea.value = String(event.keyCode);
  updateMeters();
  run({ silent: true });
});

dom.runButton.addEventListener("click", () => run());
$("#resetButton").addEventListener("click", () => {
  state.file = null;
  dom.fileInput.value = "";
  if (state.tool.id === "audit-logs") auditViewer.reset();
  const id = state.tool.id;
  state.tool = null;
  openTool(id, { push: false });
  toast("Tool reset");
});
$("#closeTool").addEventListener("click", () => showHome());
dom.pinButton.addEventListener("click", () => {
  const pinned = togglePin(state.tool.id);
  renderPinButton();
  toast(pinned ? `${state.tool.name} pinned to Home` : `${state.tool.name} unpinned`);
});
$("#linkButton").addEventListener("click", () => copyValue(location.href, "Link copied"));
$("#clearButton").addEventListener("click", () => {
  dom.inputArea.value = "";
  dom.inputArea.focus();
  updateMeters();
  updateGutters();
  scheduleLive();
});
$("#pasteButton").addEventListener("click", async () => {
  try {
    const value = await navigator.clipboard.readText();
    if (!value) { toast("The clipboard is empty"); return; }
    dom.inputArea.value = value;
    updateMeters();
    updateGutters();
    await run({ silent: true });
    toast("Pasted from the clipboard");
  } catch {
    toast("This browser blocked clipboard reading — paste with the keyboard instead");
    dom.inputArea.focus();
  }
});
$("#copyButton").addEventListener("click", async () => {
  if (!dom.outputArea.value) { toast("There is nothing to copy yet"); return; }
  try {
    await navigator.clipboard.writeText(dom.outputArea.value);
    toast("Result copied");
  } catch {
    dom.outputArea.select();
    document.execCommand?.("copy");
    toast("Result copied");
  }
});
$("#swapButton").addEventListener("click", () => {
  if (!dom.outputArea.value) { toast("Run the tool first, then use its result"); return; }
  dom.inputArea.value = dom.outputArea.value;
  dom.outputArea.value = "";
  updateMeters();
  updateGutters();
  toast("Result moved into the input");
  if (state.tool?.live) run({ silent: true });
});
$("#downloadButton").addEventListener("click", () => {
  const output = dom.outputArea.value;
  if (!state.download && !output) { toast("There is nothing to download yet"); return; }
  const blob = state.download?.blob ?? new Blob([output], { type: "text/plain;charset=utf-8" });
  const name = state.download?.name ?? state.tool?.output.filename ?? `converter-${state.tool?.id ?? "output"}.txt`;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`Saving ${name}`);
});
dom.previewButton.addEventListener("click", () => setPreview(!state.previewOpen));
dom.stepDownload.addEventListener("click", () => $("#downloadButton").click());
dom.rawButton.addEventListener("click", () => {
  state.rawOpen = !state.rawOpen;
  dom.rawButton.setAttribute("aria-pressed", String(state.rawOpen));
  applyResultView();
  updateGutters();
});

dom.outputPane.addEventListener("click", async (event) => {
  const trigger = event.target.closest("[data-value]");
  if (!trigger) return;
  await copyValue(trigger.dataset.value);
  if (trigger.classList.contains("value-card")) {
    trigger.classList.add("copied");
    trigger.querySelector(".hint").textContent = "Copied";
    setTimeout(() => {
      trigger.classList.remove("copied");
      const hint = trigger.querySelector(".hint");
      if (hint) hint.textContent = "Copy";
    }, 1400);
  }
});

async function copyValue(value, message = "Copied") {
  try {
    await navigator.clipboard.writeText(value);
    toast(message);
  } catch {
    toast("This browser blocked copying — select the value instead");
  }
}

dom.fileInput.addEventListener("change", (event) => acceptFile(event.target.files[0]));

/* -------------------------------------------- home input and file drops */

dom.homeInput.addEventListener("input", () => {
  state.homeFile = null;
  renderSuggestions();
});
dom.homeInput.addEventListener("keydown", (event) => {
  const modifier = isApple ? event.metaKey : event.ctrlKey;
  if (modifier && event.key === "Enter") {
    event.preventDefault();
    dom.suggestions.querySelector("[data-suggest]")?.click();
  }
});
dom.homeFile.addEventListener("change", (event) => takeHomeFile(event.target.files[0]));
$("#clearRecent").addEventListener("click", () => { store.write("converter-recent", []); renderRecent(); });
dom.viewGroups.addEventListener("click", () => { state.catalogueView = "groups"; renderCatalogue(); });
dom.viewList.addEventListener("click", () => { state.catalogueView = "list"; renderCatalogue(); });

let dragDepth = 0;
const draggingFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes("Files");
window.addEventListener("dragenter", (event) => {
  if (!draggingFiles(event)) return;
  dragDepth += 1;
  dom.dropOverlay.hidden = false;
});
window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dom.dropOverlay.hidden = true;
});
window.addEventListener("dragover", (event) => { if (draggingFiles(event)) event.preventDefault(); });
window.addEventListener("drop", (event) => {
  dragDepth = 0;
  dom.dropOverlay.hidden = true;
  const file = event.dataTransfer?.files?.[0];
  if (!file) return;
  event.preventDefault();
  if (event.target.closest?.("[data-audit-drop]")) return; // the audit viewer takes its own drops
  if (!state.tool) takeHomeFile(file);
  else if (state.tool.id === "audit-logs") auditViewer.open(file);
  else acceptFile(file);
});

/* ------------------------------------------------------------- flyout */

dom.flyoutFilter.addEventListener("input", renderFlyout);
dom.scrim.addEventListener("click", () => { closeFlyout(); renderTabbar(); });
$("#flyoutClose").addEventListener("click", () => { closeFlyout(); renderTabbar(); });

$("#commandButton").addEventListener("click", openPalette);
dom.commandInput.addEventListener("input", (event) => renderCommandResults(event.target.value));
dom.commandInput.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown") { event.preventDefault(); moveCommandSelection(1); }
  else if (event.key === "ArrowUp") { event.preventDefault(); moveCommandSelection(-1); }
  else if (event.key === "Enter") { event.preventDefault(); chooseCommand(state.commandIndex); }
});

document.addEventListener("keydown", (event) => {
  const modifier = isApple ? event.metaKey : event.ctrlKey;
  if (modifier && event.key.toLowerCase() === "k") { event.preventDefault(); openPalette(); return; }
  if (modifier && event.key === "Enter" && state.tool) { event.preventDefault(); run(); return; }
  if (event.key === "Escape") {
    if (dom.dialog.open) dom.dialog.close();
    else if (state.flyout) { closeFlyout(); renderTabbar(); }
  }
  if (event.key === "/" && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? "")) {
    event.preventDefault();
    openPalette();
  }
});

$("#themeButton").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  applyTheme(next);
  store.write("converter-theme", next);
});

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const themeIcon = $("#themeIcon");
  themeIcon.dataset.icon = theme === "light" ? "sun" : "moon";
  hydrateIcons(themeIcon.parentElement);
  $("#themeButton").setAttribute("aria-label", `Switch to the ${theme === "light" ? "dark" : "light"} theme`);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#ffffff" : "#14171d");
}

window.addEventListener("popstate", () => routeFromHash({ push: false }));

function routeFromHash({ push = true } = {}) {
  const id = location.hash.replace(/^#\/?/, "");
  if (id && TOOLS_BY_ID.has(id)) openTool(id, { push });
  else showHome({ push: push && location.hash !== "" });
}

/* ------------------------------------------------------------------ boot */

function boot() {
  const stored = store.read("converter-theme", null) ?? localStorage.getItem?.("converter-theme");
  applyTheme(stored === "light" || stored === "dark" ? stored : (window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark"));
  hydrateIcons();

  const shortcut = isApple ? "⌘ K" : "Ctrl K";
  $("#commandHint").textContent = shortcut;
  const count = String(TOOLS.length);
  document.querySelector(".command-trigger-label").textContent = `Search ${count} tools, or paste anything…`;
  $("#allToolsCount").textContent = `${count} tools in ${TOOL_CATEGORIES.length} groups`;
  $("#statusRight").innerHTML = `<span><kbd>${shortcut}</kbd> search</span><span><kbd>${isApple ? "⌘" : "Ctrl"} Enter</kbd> run</span><span><kbd>/</kbd> search</span>`;

  renderSuggestions();
  routeFromHash({ push: false });
}

boot();
