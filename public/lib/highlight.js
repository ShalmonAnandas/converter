// Syntax colouring for the editors. Each tokenizer turns text into runs with a
// class name, and `highlightHtml` turns the runs into escaped markup, wrapping
// any marked ranges (used by JSON Diff) in <mark>. Nothing here evaluates input.

export const HIGHLIGHT_LIMIT = 200_000;

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escape = (text) => text.replace(/[&<>"]/g, (character) => ESCAPES[character]);

/** Scans text with one sticky regex whose named groups pick the class of each match. */
function scan(text, pattern, classify) {
  const tokens = [];
  let last = 0;
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match[0] === "") { pattern.lastIndex++; continue; }
    if (match.index > last) tokens.push({ start: last, end: match.index, cls: "" });
    const cls = classify(match, text) ?? "";
    tokens.push({ start: match.index, end: match.index + match[0].length, cls });
    last = match.index + match[0].length;
  }
  if (last < text.length) tokens.push({ start: last, end: text.length, cls: "" });
  return tokens;
}

const JSON_PATTERN = /(?<str>"(?:\\.|[^"\\\n])*"?)|(?<num>-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(?<lit>\b(?:true|false|null)\b)|(?<punct>[{}[\],:])/g;

function jsonTokens(text) {
  return scan(text, JSON_PATTERN, (match, source) => {
    const { str, num, lit, punct } = match.groups;
    if (str) return /^\s*:/.test(source.slice(match.index + str.length, match.index + str.length + 40)) ? "key" : "str";
    if (num) return "num";
    if (lit) return lit === "null" ? "null" : "bool";
    if (punct) return "punct";
    return "";
  });
}

const YAML_PATTERN = /(?<comment>(?:^|(?<=\s))#.*$)|(?<key>^[ \t]*(?:- )?[^\s#:'"\-][^:#\n]*?(?=:(?:\s|$)))|(?<str>"(?:\\.|[^"\\\n])*"|'(?:''|[^'\n])*')|(?<lit>\b(?:true|false|yes|no|on|off|null)\b|~)|(?<num>(?<![\w.])-?\d+(?:\.\d+)?(?![\w.]))|(?<punct>^[ \t]*-(?=\s)|[:|>{}[\],]|^---$)/gm;

function yamlTokens(text) {
  return scan(text, YAML_PATTERN, (match) => {
    const groups = match.groups;
    if (groups.comment) return "comment";
    if (groups.key) return "key";
    if (groups.str) return "str";
    if (groups.lit) return groups.lit === "null" || groups.lit === "~" ? "null" : "bool";
    if (groups.num) return "num";
    if (groups.punct) return "punct";
    return "";
  });
}

const TOML_PATTERN = /(?<comment>#.*$)|(?<section>^[ \t]*\[\[?[^\]\n]*\]\]?)|(?<key>^[ \t]*[\w.\-"']+(?=\s*=))|(?<str>"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'[^'\n]*')|(?<lit>\b(?:true|false)\b)|(?<num>(?<![\w.])[+-]?\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.]))|(?<punct>[=[\]{},])/gm;

function tomlTokens(text) {
  return scan(text, TOML_PATTERN, (match) => {
    const groups = match.groups;
    if (groups.comment) return "comment";
    if (groups.section) return "tag";
    if (groups.key) return "key";
    if (groups.str) return "str";
    if (groups.lit) return "bool";
    if (groups.num) return "num";
    if (groups.punct) return "punct";
    return "";
  });
}

const XML_PATTERN = /(?<comment><!--[\s\S]*?(?:-->|$))|(?<cdata><!\[CDATA\[[\s\S]*?(?:\]\]>|$))|(?<decl><[!?][^>]*>?)|(?<open><\/?[\w:.-]+)|(?<attr>[\w:.-]+(?=\s*=))|(?<str>"[^"]*"|'[^']*')|(?<close>\/?>)/g;

function xmlTokens(text) {
  let inTag = false;
  return scan(text, XML_PATTERN, (match) => {
    const groups = match.groups;
    if (groups.comment) return "comment";
    if (groups.cdata) return "str";
    if (groups.decl) return "punct";
    if (groups.open) { inTag = true; return "tag"; }
    if (groups.close) { const was = inTag; inTag = false; return was ? "tag" : ""; }
    if (!inTag) return "";
    if (groups.attr) return "attr";
    if (groups.str) return "str";
    return "";
  });
}

const SQL_KEYWORDS = "select|from|where|and|or|not|insert|into|values|update|set|delete|create|table|alter|drop|index|view|join|inner|left|right|outer|full|cross|on|as|group|by|order|having|limit|offset|union|all|distinct|case|when|then|else|end|in|is|null|like|between|exists|primary|key|foreign|references|default|returning|with|asc|desc|count|sum|avg|min|max|true|false";
const SQL_PATTERN = new RegExp(String.raw`(?<comment>--.*$|\/\*[\s\S]*?(?:\*\/|$))|(?<str>'(?:''|[^'])*'?)|(?<ident>"[^"\n]*"|\x60[^\x60\n]*\x60)|(?<kw>\b(?:${SQL_KEYWORDS})\b)|(?<num>\b\d+(?:\.\d+)?\b)|(?<punct>[(),;*=<>!+-])`, "gim");

function sqlTokens(text) {
  return scan(text, SQL_PATTERN, (match) => {
    const groups = match.groups;
    if (groups.comment) return "comment";
    if (groups.str) return "str";
    if (groups.ident) return "key";
    if (groups.kw) return "kw";
    if (groups.num) return "num";
    if (groups.punct) return "punct";
    return "";
  });
}

const MARKDOWN_PATTERN = /(?<heading>^#{1,6} .*$)|(?<fence>^```.*$)|(?<code>`[^`\n]+`)|(?<strong>\*\*[^*\n]+\*\*|__[^_\n]+__)|(?<link>\[[^\]\n]*\]\([^)\n]*\))|(?<marker>^[ \t]*(?:[-*+]|\d+\.)(?= )|^>+)/gm;

function markdownTokens(text) {
  return scan(text, MARKDOWN_PATTERN, (match) => {
    const groups = match.groups;
    if (groups.heading) return "heading";
    if (groups.fence || groups.code) return "str";
    if (groups.strong) return "key";
    if (groups.link) return "attr";
    if (groups.marker) return "punct";
    return "";
  });
}

const CSS_PATTERN = /(?<comment>\/\*[\s\S]*?(?:\*\/|$))|(?<str>"[^"\n]*"|'[^'\n]*')|(?<prop>[\w-]+(?=\s*:[^{;]*[;}]))|(?<num>-?\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms|deg)?\b|#[0-9a-f]{3,8}\b)|(?<punct>[{}:;,()])/gi;

function cssTokens(text) {
  return scan(text, CSS_PATTERN, (match) => {
    const groups = match.groups;
    if (groups.comment) return "comment";
    if (groups.str) return "str";
    if (groups.prop) return "key";
    if (groups.num) return "num";
    if (groups.punct) return "punct";
    return "";
  });
}

const CSV_PATTERN = /"(?:""|[^"])*"|[^,\n]+|,|\n/g;

function csvTokens(text) {
  let column = 0;
  return scan(text, CSV_PATTERN, (match) => {
    if (match[0] === ",") { column++; return "punct"; }
    if (match[0] === "\n") { column = 0; return ""; }
    return `col${column % 4}`;
  });
}

const TOKENIZERS = {
  json: jsonTokens, ndjson: jsonTokens, jwt: null,
  yaml: yamlTokens, toml: tomlTokens,
  xml: xmlTokens, html: xmlTokens, svg: xmlTokens,
  sql: sqlTokens, markdown: markdownTokens, css: cssTokens, csv: csvTokens,
};

/** Maps a detected type (from detect.js) to the language used for colouring. */
export function languageFor(type) {
  return TOKENIZERS[type] ? type : null;
}

export function tokenize(text, language) {
  const tokenizer = TOKENIZERS[language];
  if (!tokenizer || text.length > HIGHLIGHT_LIMIT) return [{ start: 0, end: text.length, cls: "" }];
  return tokenizer(text);
}

/**
 * Returns escaped HTML for the text, with each run in a span and every marked
 * range ({ start, end, kind }) wrapped in <mark data-kind>. Marks must not overlap.
 */
export function highlightHtml(text, language, marks = []) {
  const tokens = text.length ? tokenize(text, language) : [];
  const sorted = [...marks].filter((mark) => mark.end > mark.start).sort((a, b) => a.start - b.start);
  let html = "";
  let markIndex = 0;
  let open = null;
  for (const token of tokens) {
    let position = token.start;
    while (position < token.end) {
      while (markIndex < sorted.length && sorted[markIndex].end <= position) markIndex++;
      const mark = sorted[markIndex];
      const inside = Boolean(mark) && mark.start <= position;
      const end = inside ? Math.min(token.end, mark.end) : mark ? Math.min(token.end, mark.start) : token.end;
      // One <mark> spans every run inside its range, so a marked member reads as one box.
      const wanted = inside ? mark : null;
      if (open !== wanted) {
        if (open) html += "</mark>";
        if (wanted) html += `<mark data-kind="${wanted.kind}">`;
        open = wanted;
      }
      const slice = escape(text.slice(position, end));
      html += token.cls ? `<span class="tk-${token.cls}">${slice}</span>` : slice;
      position = end;
    }
  }
  if (open) html += "</mark>";
  return html;
}
