import test from "node:test";
import assert from "node:assert/strict";
import { highlightHtml, tokenize, languageFor, HIGHLIGHT_LIMIT } from "../public/lib/highlight.js";
import { jsonChanges, jsonValueSpans } from "../public/lib/json.js";

const classes = (text, language) => tokenize(text, language).filter((token) => token.cls).map((token) => [text.slice(token.start, token.end), token.cls]);

test("colours JSON keys, strings, numbers and literals", () => {
  assert.deepEqual(classes('{"a": "x", "n": -1.5e3, "t": true, "z": null}', "json").filter(([, cls]) => cls !== "punct"), [
    ['"a"', "key"], ['"x"', "str"], ['"n"', "key"], ["-1.5e3", "num"], ['"t"', "key"], ["true", "bool"], ['"z"', "key"], ["null", "null"],
  ]);
});

test("colours YAML, XML, SQL, TOML and CSV", () => {
  assert.deepEqual(classes("name: test # note\nok: true", "yaml"), [["name", "key"], [":", "punct"], ["# note", "comment"], ["ok", "key"], [":", "punct"], ["true", "bool"]]);
  assert.deepEqual(classes('<a href="x">hi</a>', "xml"), [["<a", "tag"], ["href", "attr"], ['"x"', "str"], [">", "tag"], ["</a", "tag"], [">", "tag"]]);
  assert.deepEqual(classes("select id from t -- c", "sql"), [["select", "kw"], ["from", "kw"], ["-- c", "comment"]]);
  assert.deepEqual(classes('[server]\nport = 80', "toml"), [["[server]", "tag"], ["port", "key"], ["=", "punct"], ["80", "num"]]);
  assert.deepEqual(classes("a,b", "csv"), [["a", "col0"], [",", "punct"], ["b", "col1"]]);
});

test("escapes markup and keeps every character", () => {
  const text = '<b a="1">&</b>\n{"x":"<y>"}';
  for (const language of ["xml", "json", "markdown", null]) {
    const html = highlightHtml(text, language);
    assert.ok(!/<b /.test(html), "no raw tags");
    const plain = html.replace(/<[^>]+>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
    assert.equal(plain, text);
  }
});

test("wraps marked ranges, splitting runs where a mark starts or ends", () => {
  const html = highlightHtml('{"v":"abc"}', "json", [{ start: 7, end: 9, kind: "add" }]);
  assert.match(html, /<span class="tk-str">&quot;a<\/span><mark data-kind="add"><span class="tk-str">bc<\/span><\/mark><span class="tk-str">&quot;<\/span>/);
});

test("skips colouring past the size limit and for unknown languages", () => {
  assert.equal(tokenize("x".repeat(HIGHLIGHT_LIMIT + 1), "json").length, 1);
  assert.equal(languageFor("text"), null);
  assert.equal(languageFor("json"), "json");
});

test("finds the text of every path that JSON Diff reports", () => {
  const left = '{"name":"a","tags":["x"],"odd key":{"n":1},"gone":true}';
  const right = '{\n  "name": "b",\n  "tags": ["x", "y"],\n  "odd key": {"n": 2}\n}';
  const leftSpans = jsonValueSpans(left);
  const rightSpans = jsonValueSpans(right);
  const found = jsonChanges(left, right).map((change) => {
    const span = (change.kind === "removed" ? leftSpans : rightSpans).get(change.path);
    const source = change.kind === "removed" ? left : right;
    return [change.kind, change.path, source.slice(span.start, span.end)];
  });
  assert.deepEqual(found, [
    ["removed", "$.gone", "true"],
    ["changed", "$.name", '"b"'],
    ["changed", '$["odd key"].n', "2"],
    ["added", "$.tags[1]", '"y"'],
  ]);
  assert.equal(left.slice(leftSpans.get("$.gone").keyStart, leftSpans.get("$.gone").end), '"gone":true');
  assert.equal(jsonValueSpans("{oops"), null);
  assert.equal(jsonValueSpans('{"a":1} trailing'), null);
});
