import test from "node:test";
import assert from "node:assert/strict";
import { stripCodeFences } from "../src/index.js";

const payload = '{"supported": true, "reason": "the span states the limit"}';

test("a backtick fence with an info string is unwrapped", () => {
  assert.equal(stripCodeFences("```json\n" + payload + "\n```"), payload);
});

test("a tilde fence with an info string is unwrapped", () => {
  assert.equal(stripCodeFences("~~~json\n" + payload + "\n~~~"), payload);
});

test("a fence without an info string is unwrapped", () => {
  assert.equal(stripCodeFences("~~~\n" + payload + "\n~~~"), payload);
});

test("text without a fence is returned unchanged", () => {
  assert.equal(stripCodeFences(payload), payload);
});

test("a longer opening run needs a close of at least the same length", () => {
  assert.equal(stripCodeFences("````json\n" + payload + "\n````"), payload);
  assert.equal(
    stripCodeFences("````json\n" + payload + "\n```"),
    "````json\n" + payload + "\n```",
  );
});

test("a close of the other fence character does not close the block", () => {
  const text = "~~~json\n" + payload + "\n```";
  assert.equal(stripCodeFences(text), text);
});

test("a fence that is never closed is not partially unwrapped", () => {
  assert.equal(stripCodeFences("~~~json\n" + payload), "~~~json\n" + payload);
  assert.equal(stripCodeFences("```json\n" + payload), "```json\n" + payload);
});

test("prose after the closing fence keeps the text whole", () => {
  const text = "```json\n" + payload + "\n```\n\nhere you go";
  assert.equal(stripCodeFences(text), text);
});

test("a close-looking line with trailing text is content, not a close", () => {
  const text = "~~~\n" + payload + "\n~~~ not a close";
  assert.equal(stripCodeFences(text), text);
});

test("four spaces or a tab before the run is an indented code block, not a fence", () => {
  const indented = "    ```json\n" + payload + "\n    ```";
  assert.equal(stripCodeFences(indented), indented.trim());
  const tabbed = "\t~~~json\n" + payload + "\n\t~~~";
  assert.equal(stripCodeFences(tabbed), tabbed.trim());
});

test("a single-line fence is still read the way the old two-sided strip read it", () => {
  assert.equal(stripCodeFences("```" + payload + "```"), payload);
  assert.equal(stripCodeFences("~~~json\n" + payload + "\n~~~"), payload);
});

test("an empty reply stays empty", () => {
  assert.equal(stripCodeFences("   \n  "), "");
});
