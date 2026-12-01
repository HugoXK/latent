import test from "node:test";
import assert from "node:assert/strict";
import { tokenize } from "../src/tokenize.js";

test("English words keep tokenizing one word at a time", () => {
  assert.deepEqual(tokenize("inhibits protein synthesis"), [
    "inhibits",
    "protein",
    "synthesis",
  ]);
});

test("a CJK run splits into several contiguous tokens", () => {
  const text = "抑制蛋白质合成";
  const tokens = tokenize(text);
  assert.ok(
    tokens.length >= 3,
    `expected at least 3 tokens, got ${tokens.length}: ${JSON.stringify(tokens)}`,
  );
  for (const token of tokens) {
    assert.ok(
      text.includes(token),
      `${JSON.stringify(token)} is not a contiguous substring of ${JSON.stringify(text)}`,
    );
    assert.notEqual(
      token,
      text,
      "the whole CJK run must not stay one token",
    );
  }
  assert.deepEqual(tokenize(text), tokens, "tokenization must be deterministic");
});

test("not is a scoring token and does not swallow the next word", () => {
  // Shape chosen for #173: `not` and `inhibits` are two tokens; `not` leaves
  // STOPWORDS. No `not:inhibits` compound is invented.
  assert.deepEqual(tokenize("not inhibits"), ["not", "inhibits"]);
  assert.deepEqual(tokenize("inhibits"), ["inhibits"]);
});

test("a number and its unit collapse into one token and stay distinct", () => {
  assert.deepEqual(tokenize("5 mg"), ["5mg"]);
  assert.deepEqual(tokenize("10 mg"), ["10mg"]);
  assert.notDeepEqual(tokenize("5 mg"), tokenize("10 mg"));
});

test("stopwords are still dropped; only not is exempted", () => {
  assert.deepEqual(tokenize("the and was"), []);
  assert.deepEqual(tokenize("not"), ["not"]);
});
