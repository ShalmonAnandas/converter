import test from "node:test";
import assert from "node:assert/strict";
import { statusTone } from "../public/audit-viewer.js";

test("reads status codes and words as good, warning or bad", () => {
  assert.equal(statusTone("200"), "good");
  assert.equal(statusTone("000"), "good");
  assert.equal(statusTone(" 000 "), "good");
  assert.equal(statusTone("SUCCESS"), "good");
  assert.equal(statusTone("422"), "warn");
  assert.equal(statusTone("500"), "bad");
  assert.equal(statusTone("FAILED"), "bad");
  assert.equal(statusTone("0"), "");
  assert.equal(statusTone(""), "");
});
