import test from "node:test";
import assert from "node:assert/strict";
import { detectText, detectFile, suggestTools } from "../public/lib/detect.js";
import { TOOLS_BY_ID } from "../public/registry.js";

const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";

test("recognises common pasted formats", () => {
  const cases = [
    ['{"a": 1, "b": [true]}', "json"],
    ['{"a":1}\n{"a":2}', "ndjson"],
    [jwt, "jwt"],
    ['<?xml version="1.0"?><a/>', "xml"],
    ["<note><to>Ada</to></note>", "xml"],
    ["<div class=\"x\">hi</div>", "html"],
    ["3f2504e0-4f89-11d3-9a0c-0305e82c3301", "uuid"],
    ["https://example.com/a?b=1", "url"],
    ["#3b82f6", "color"],
    ["1767225600", "timestamp"],
    ["2026-12-30T07:00:00Z", "timestamp"],
    ["10.0.0.0/24", "cidr"],
    ["192.168.1.10", "ipv4"],
    ["2001:db8::1", "ipv6"],
    ["*/5 * * * *", "cron"],
    ["SELECT id, name FROM users WHERE id = 1", "sql"],
    ["48656c6c6f20776f726c64", "hex"],
    ["SGVsbG8sIHdvcmxkISBUaGlzIGlzIEJhc2U2NC4=", "base64"],
    ["name,age\nAda,36\nAlan,41", "csv"],
    ["[server]\nhost = \"x\"\nport = 80", "toml"],
    ["name: converter\nversion: 2\ntags:\n  - local", "yaml"],
    ["# Title\n\nSome *text* here.", "markdown"],
    ["The quick brown fox jumps over the lazy dog.", "text"],
  ];
  for (const [input, type] of cases) assert.equal(detectText(input)?.type, type, input);
  assert.equal(detectText("   "), null);
});

test("recognises dropped files by name and signature", () => {
  assert.equal(detectFile("q4.xlsx").type, "xlsx");
  assert.equal(detectFile("export.csv").type, "csv-file");
  assert.equal(detectFile("notes.md").type, "markdown-file");
  assert.equal(detectFile("bundle", new Uint8Array([0x50, 0x4b, 3, 4])).type, "zip");
  assert.equal(detectFile("mystery.bin").type, "file");
});

test("every suggestion points at a real tool and action", () => {
  const types = ["json", "ndjson", "jwt", "xml", "html", "uuid", "url", "urlencoded", "color", "timestamp", "cidr", "ipv4", "ipv6", "cron", "sql", "hex", "base64", "csv", "toml", "yaml", "markdown", "text"];
  for (const type of types) {
    const chips = suggestTools({ type }, TOOLS_BY_ID);
    assert.ok(chips.length > 0, type);
    for (const chip of chips) {
      const tool = TOOLS_BY_ID.get(chip.tool);
      assert.ok(tool, `${type} → ${chip.tool}`);
      if (chip.action) assert.ok(tool.actions.includes(chip.action), `${chip.tool} has no action ${chip.action}`);
    }
  }
  for (const type of ["xlsx", "docx", "csv-file", "markdown-file", "json-file", "yaml-file", "image", "svg", "zip", "file"]) {
    for (const chip of suggestTools({ type }, TOOLS_BY_ID, { file: true })) {
      const tool = TOOLS_BY_ID.get(chip.tool);
      assert.ok(tool, `${type} → ${chip.tool}`);
      if (chip.action) assert.ok(tool.actions.includes(chip.action), `${chip.tool} has no action ${chip.action}`);
    }
  }
});
