// Recognises what someone pasted or dropped, so the home page can suggest the
// tools that fit. Everything here is a cheap, local heuristic: nothing is sent
// anywhere, and a wrong guess only costs a suggestion chip.

const BASE64URL = /^[A-Za-z0-9_-]+$/;

function decodeBase64Url(part) {
  const padded = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  if (typeof atob === "function") return atob(padded);
  return Buffer.from(padded, "base64").toString("binary");
}

function looksLikeJwt(text) {
  const parts = text.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || parts.some((part) => part && !BASE64URL.test(part))) return false;
  try {
    const header = JSON.parse(decodeBase64Url(parts[0]));
    return typeof header === "object" && header !== null && "alg" in header;
  } catch {
    return false;
  }
}

function looksLikeBase64(text) {
  const compact = text.replace(/\s+/g, "");
  if (compact.length < 12 || compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return false;
  // Plain words and hex strings are valid Base64 too; insist on a mix of cases or digits.
  if (/^[a-z]+$/i.test(compact) || /^[0-9a-f]+$/i.test(compact)) return false;
  try {
    const decoded = typeof atob === "function" ? atob(compact) : Buffer.from(compact, "base64").toString("binary");
    const printable = [...decoded].filter((ch) => /[\x20-\x7e\n\r\t]/.test(ch)).length;
    return printable / decoded.length > 0.85 || compact.length > 64;
  } catch {
    return false;
  }
}

function jsonKind(text) {
  if (!/^[[{]/.test(text)) return null;
  try {
    JSON.parse(text);
    return "json";
  } catch {
    // NDJSON: every non-empty line is a JSON value.
    const lines = text.split("\n").filter((line) => line.trim());
    if (lines.length > 1 && lines.every((line) => { try { JSON.parse(line); return true; } catch { return false; } })) return "ndjson";
    return null;
  }
}

function looksLikeCsv(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim()).slice(0, 20);
  if (lines.length < 2) return null;
  for (const delimiter of [",", "\t", ";", "|"]) {
    const counts = lines.map((line) => line.split(delimiter).length - 1);
    if (counts[0] > 0 && counts.every((count) => count === counts[0])) return delimiter;
  }
  return null;
}

function looksLikeYaml(text) {
  const lines = text.split("\n").filter((line) => line.trim() && !line.trim().startsWith("#"));
  if (lines.length < 2) return false;
  const yamlish = lines.filter((line) => /^\s*(- )?[\w"'.-]+:(\s|$)/.test(line) || /^\s*- /.test(line));
  return yamlish.length / lines.length > 0.7 && !/[{};]$/.test(lines[0].trim());
}

function looksLikeToml(text) {
  const lines = text.split("\n").filter((line) => line.trim() && !line.trim().startsWith("#"));
  if (!lines.length) return false;
  const tomlish = lines.filter((line) => /^\s*\[\[?[\w."-]+\]\]?\s*$/.test(line) || /^\s*[\w."-]+\s*=\s*\S/.test(line));
  return tomlish.length / lines.length > 0.7;
}

function looksLikeMarkdown(text) {
  return /^#{1,6} \S/m.test(text) || /^```/m.test(text) || (/^\s*[-*] \S/m.test(text) && /\[[^\]]+\]\([^)]+\)/.test(text));
}

const CRON = /^(@(yearly|annually|monthly|weekly|daily|hourly|reboot)|([\d*/,?LW#-]+|[A-Z]{3})(\s+([\d*/,?LW#-]+|[A-Z]{3})){4,5})$/i;

/**
 * Describes pasted text. Returns `{ type, label, detail }` or null for empty
 * input; `type: "text"` means nothing more specific was recognised.
 */
export function detectText(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const lines = text.split("\n").length;
  const single = lines === 1;

  const kind = jsonKind(text);
  if (kind === "json") return { type: "json", label: "JSON" };
  if (kind === "ndjson") return { type: "ndjson", label: "newline-delimited JSON" };
  if (single && looksLikeJwt(text)) return { type: "jwt", label: "a JWT" };
  if (/^<\?xml\b/.test(text)) return { type: "xml", label: "XML" };
  if (/^<(!doctype html|html|head|body|div|p|span|section|main|table|ul|a)\b/i.test(text)) return { type: "html", label: "HTML" };
  if (/^<[\w:-]+[\s>]/.test(text) && /<\/[\w:-]+>\s*$/.test(text)) return { type: "xml", label: "XML" };
  if (single && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) return { type: "uuid", label: "a UUID" };
  if (single && /^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(text)) return { type: "url", label: "a URL" };
  if (single && /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(text)) return { type: "color", label: "a colour" };
  if (single && /^(rgb|hsl|oklch)a?\(/i.test(text)) return { type: "color", label: "a colour" };
  if (single && /^\d{10}(\d{3})?$/.test(text)) return { type: "timestamp", label: "a Unix timestamp" };
  if (single && /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(text)) return { type: "timestamp", label: "a date" };
  if (single && /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(text)) return { type: "cidr", label: "a CIDR block" };
  if (single && /^(\d{1,3}\.){3}\d{1,3}$/.test(text)) return { type: "ipv4", label: "an IPv4 address" };
  if (single && ((/^[0-9a-f:]+(\/\d{1,3})?$/i.test(text) && text.includes("::")) || /^([0-9a-f]{1,4}:){7}[0-9a-f]{1,4}$/i.test(text))) return { type: "ipv6", label: "an IPv6 address" };
  if (single && CRON.test(text)) return { type: "cron", label: "a cron expression" };
  if (/^\s*(select|insert|update|delete|create|alter|with)\s/i.test(text) && /\b(from|into|table|set|values)\b/i.test(text)) return { type: "sql", label: "SQL" };
  if (single && /^(0x)?[0-9a-f\s]+$/i.test(text) && text.replace(/\s|0x/gi, "").length % 2 === 0 && text.replace(/\s/g, "").length >= 8) return { type: "hex", label: "hexadecimal" };
  if (single && /%[0-9a-f]{2}/i.test(text) && !/\s/.test(text)) return { type: "urlencoded", label: "percent-encoded text" };
  if (looksLikeBase64(text)) return { type: "base64", label: "Base64" };
  const delimiter = looksLikeCsv(text);
  if (delimiter) return { type: "csv", label: delimiter === "\t" ? "tab-separated values" : "CSV", detail: delimiter };
  if (looksLikeToml(text) && /=/.test(text)) return { type: "toml", label: "TOML" };
  if (looksLikeYaml(text)) return { type: "yaml", label: "YAML" };
  if (looksLikeMarkdown(text)) return { type: "markdown", label: "Markdown" };
  return { type: "text", label: "plain text" };
}

/** Describes a dropped file by its name and, when the name is vague, its first bytes. */
export function detectFile(name, bytes) {
  const lower = String(name ?? "").toLowerCase();
  const head = bytes ? new Uint8Array(bytes.slice ? bytes.slice(0, 8) : bytes).subarray(0, 8) : new Uint8Array();
  const zip = head[0] === 0x50 && head[1] === 0x4b;
  if (lower.endsWith(".xlsx")) return { type: "xlsx", label: "an Excel workbook" };
  if (lower.endsWith(".docx")) return { type: "docx", label: "a Word document" };
  if (lower.endsWith(".csv") || lower.endsWith(".tsv")) return { type: "csv-file", label: "a CSV file" };
  if (/\.(md|markdown)$/.test(lower)) return { type: "markdown-file", label: "a Markdown file" };
  if (lower.endsWith(".json")) return { type: "json-file", label: "a JSON file" };
  if (/\.(ya?ml)$/.test(lower)) return { type: "yaml-file", label: "a YAML file" };
  if (/\.(png|jpe?g|gif|webp|bmp|avif)$/.test(lower)) return { type: "image", label: "an image" };
  if (lower.endsWith(".svg")) return { type: "svg", label: "an SVG image" };
  if (lower.endsWith(".zip") || zip) return { type: "zip", label: "a ZIP archive" };
  return { type: "file", label: "a file" };
}

// Which tools to offer for each type, best first. An entry may pin the action
// the tool should open with.
const TEXT_SUGGESTIONS = {
  json: [["json", "format", "Format JSON"], ["json-yaml", "json to yaml", "JSON → YAML"], ["json-typescript", null, "JSON → TypeScript"], ["json-diff", null, "Compare with…"], ["json-query", null, "Query $.path"]],
  ndjson: [["ndjson", "to json array", "NDJSON → JSON array"], ["json", "format", "Format JSON"]],
  jwt: [["jwt", "inspect", "Inspect JWT"], ["jwt", "verify", "Verify signature"], ["base64", "decode", "Base64 decode"]],
  xml: [["xml", "format", "Format XML"], ["json-xml", "xml to json", "XML → JSON"]],
  html: [["html", "format", "Format HTML"], ["html-text", null, "HTML → text"], ["markdown-html", "html to markdown", "HTML → Markdown"]],
  uuid: [["uuid", "inspect", "Inspect UUID"]],
  url: [["url-parse", null, "Parse URL"], ["url", "encode component", "Encode URL"]],
  urlencoded: [["url", "decode component", "Decode URL"]],
  color: [["color", null, "Colour converter"], ["contrast", null, "Contrast check"], ["palette", null, "Build a palette"]],
  timestamp: [["datetime", null, "Convert timestamp"], ["date-diff", null, "Date difference"]],
  cidr: [["subnet", null, "Subnet calculator"], ["ip-range", null, "IP range tools"]],
  ipv4: [["subnet", null, "Subnet calculator"], ["ip-convert", null, "IP notations"]],
  ipv6: [["ipv6", null, "IPv6 tools"]],
  cron: [["cron", null, "Explain cron"]],
  sql: [["sql", null, "Format SQL"]],
  hex: [["hex", "hex to text", "Hex → text"]],
  base64: [["base64", "decode", "Decode Base64"], ["base64-file", "base64 to file", "Base64 → file"]],
  csv: [["csv-convert", "to json", "CSV → JSON"], ["csv-convert", "to markdown table", "CSV → Markdown table"], ["json-csv", "csv to json", "Typed JSON"], ["csv-convert", "to sql", "CSV → SQL"]],
  toml: [["json-toml", "toml to json", "TOML → JSON"], ["yaml-toml", "toml to yaml", "TOML → YAML"]],
  yaml: [["json-yaml", "yaml to json", "YAML → JSON"], ["yaml-toml", "yaml to toml", "YAML → TOML"]],
  markdown: [["markdown-html", "markdown to html", "Markdown → HTML"], ["document", "markdown to docx", "Markdown → DOCX"], ["pdf", null, "Markdown → PDF"]],
  text: [["case", null, "Change case"], ["text-stats", null, "Count words"], ["hash", null, "Hash it"], ["base64", "encode", "Base64 encode"]],
};

const FILE_SUGGESTIONS = {
  xlsx: [["spreadsheet", "xlsx to csv", "XLSX → CSV"], ["audit-logs", null, "Open as audit log"]],
  docx: [["document", "docx to markdown", "DOCX → Markdown"]],
  "csv-file": [["spreadsheet", "csv to xlsx", "CSV → XLSX"], ["csv-convert", "to json", "CSV → JSON"], ["audit-logs", null, "Open as audit log"]],
  "markdown-file": [["markdown-html", "markdown to html", "Markdown → HTML"], ["document", "markdown to docx", "Markdown → DOCX"], ["pdf", null, "Markdown → PDF"]],
  "json-file": [["json", "format", "Format JSON"], ["json-yaml", "json to yaml", "JSON → YAML"]],
  "yaml-file": [["json-yaml", "yaml to json", "YAML → JSON"]],
  image: [["image", "convert", "Convert image"], ["base64-file", "file to data uri", "Image → data URI"]],
  svg: [["svg", null, "Optimise SVG"], ["base64-file", "file to data uri", "SVG → data URI"]],
  zip: [["archive", "list entries", "Inspect archive"]],
  file: [["file-hash", null, "Checksum"], ["hexdump", null, "Hex dump"], ["base64-file", "file to base64", "File → Base64"]],
};

/**
 * Turns a detection into suggestion chips for tools that exist in `known`
 * (a Map or Set of tool ids). Every chip is `{ tool, action, label }`.
 */
export function suggestTools(detection, known, { file = false } = {}) {
  if (!detection) return [];
  const table = file ? FILE_SUGGESTIONS : TEXT_SUGGESTIONS;
  const has = (id) => (known ? known.has(id) : true);
  const list = (table[detection.type] ?? table[file ? "file" : "text"]).filter(([tool]) => has(tool));
  if (file && detection.type !== "file") list.push(...FILE_SUGGESTIONS.file.filter(([tool]) => has(tool)).slice(0, 1));
  return list.map(([tool, action, label]) => ({ tool, action, label }));
}
