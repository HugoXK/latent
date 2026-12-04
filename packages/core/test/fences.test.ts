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

test("a run shorter than three characters is not a fence", () => {
  const backticks = "``json\n" + payload + "\n``";
  assert.equal(stripCodeFences(backticks), backticks);
  const tildes = "~~json\n" + payload + "\n~~";
  assert.equal(stripCodeFences(tildes), tildes);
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

test("a single-line 3/3 fence is still read the way the old two-sided strip read it", () => {
  assert.equal(stripCodeFences("```" + payload + "```"), payload);
  assert.equal(stripCodeFences("~~~json\n" + payload + "\n~~~"), payload);
});

// #350: the ADR's up list covered multi-line runs of any length but counted
// single-line runs only at exactly three backticks. This shape is already read
// on `main`; the test is a characterization, not a fix, and it fails if the
// scanner is ever narrowed back to three.
test("a single-line fence with a four-backtick run is read", () => {
  assert.equal(stripCodeFences("````json" + payload + "````"), payload);
  assert.equal(stripCodeFences("````" + payload + "````"), payload);
});

test("a CRLF reply is unwrapped like the LF one", () => {
  // A reply that came through Windows or a proxy carries CRLF, and base
  // `c4005b042` read it: `trim()` plus a `\s*` strip ate the CR. The line
  // scan must not turn a legal reply into a fail-closed rejection, which would
  // only show up in production.
  const text = "```json\r\n" + payload + "\r\n```\r\n";
  assert.equal(stripCodeFences(text), payload);
  assert.equal(JSON.parse(stripCodeFences(text)).supported, true);
});

test("a lone CR is a line break as well", () => {
  const text = "~~~\r" + payload + "\r~~~";
  assert.equal(stripCodeFences(text), payload);
});

test("CRLF after the closer followed by prose still fails closed", () => {
  const text = "```json\r\n" + payload + "\r\n```\r\nhere you go";
  assert.equal(stripCodeFences(text), text);
});

test("an empty reply stays empty", () => {
  assert.equal(stripCodeFences("   \n  "), "");
});

test("tabs may separate the opening run from the info string", () => {
  assert.equal(stripCodeFences("```\tjson\n" + payload + "\n```"), payload);
  assert.equal(stripCodeFences("~~~\tjson\n" + payload + "\n~~~"), payload);
});

test("a long run of tabs does not change the reading", () => {
  const tabs = "\t".repeat(200_000);
  // A marker followed only by tabs is an opener with no info string and no
  // closer: fail-closed, returned trimmed like any other trailing whitespace.
  assert.equal(stripCodeFences("```" + tabs), "```");
  // A backtick after the tabs cannot close that fence (the closer must be a run
  // of the same character at the start of its own line) and leaves the opener
  // malformed, so the whole text comes back.
  assert.equal(stripCodeFences("```" + tabs + "`"), "```" + tabs + "`");
});

test("a single-line fence closes only on a run of the same length", () => {
  // The old two-sided strip read a one-line fence whose closing run was shorter
  // than the opening run with the extra markers left in the body; that reading
  // is 4 backticks then 3, so the body starts one backtick in. Kept because the
  // helper must not change what `JSON.parse` sees beyond the documented cases.
  assert.equal(stripCodeFences("````json" + payload + "```"), "`json" + payload);
});

test("the fence scan stays linear on a long run of tabs", () => {
  // A reply is untrusted model output. `"```" + "\t".repeat(n) + "`"` is the
  // shape that used to wedge the reading: the opening run's info-string slot and
  // the one-line fence both backtracked over the tabs (measured on the review
  // head `69da486a`: n=1 000 → 517 ms for the whole function, n=4 000 → >15 s).
  // The absolute bounds are complexity bounds (a linear scan is microseconds),
  // not speed claims; a quadratic scan fails the first one in well under a
  // second instead of hanging the suite. Each sample is the best of three runs,
  // so a GC pause or a busy runner does not decide the result.
  const reply = (length: number): string => "```" + "\t".repeat(length) + "`";
  const elapsed = (text: string): number => {
    const started = process.hrtime.bigint();
    stripCodeFences(text);
    return Number(process.hrtime.bigint() - started);
  };
  const best = (length: number): number =>
    Math.min(elapsed(reply(length)), elapsed(reply(length)), elapsed(reply(length)));

  stripCodeFences(reply(100)); // warm up the JIT before the samples

  const short = best(1_000);
  const medium = best(4_000);
  const long = best(16_000);
  for (const [length, duration] of [
    [1_000, short],
    [4_000, medium],
    [16_000, long],
  ] as const) {
    assert.ok(
      duration < 100_000_000,
      `${length} tabs took ${(duration / 1e6).toFixed(1)} ms; a linear scan must stay under 100 ms`,
    );
  }

  // 16× the input may cost at most 20× the time. The floor keeps timer noise on
  // a microsecond sample from failing the assertion.
  const baseline = Math.max(short, 50_000);
  assert.ok(
    long <= baseline * 20,
    `16 000 tabs took ${(long / 1e6).toFixed(2)} ms against ${(short / 1e6).toFixed(2)} ms for 1 000; a linear scan stays within 20× the baseline`,
  );
});

// `#273`: a lone CR is a line ending to CommonMark, so `normalizeLineEndings`
// turned one fence line into two before the scan classified it. The scan then
// either failed closed or, when the CR sat before the closer, read a fake
// opener whose info string had swallowed the first half of the body and
// returned `,"b":2}`. A one-line backtick fence must yield its whole body
// wherever the CR is; a one-line tilde fence keeps failing closed.
const crPayload = '{"a":1\r,"b":2}';

test("a lone CR after the opener of a one-line fence is body, not a line break", () => {
  assert.equal(stripCodeFences("```json\r" + crPayload + "```"), crPayload);
});

test("a lone CR inside a one-line fence body is body, not a line break", () => {
  assert.equal(stripCodeFences("```json" + crPayload + "```"), crPayload);
});

test("a lone CR before the closing run never yields a half body", () => {
  const text = "```json" + crPayload + "\r```";
  const body = stripCodeFences(text);
  // The old reading returned `,"b":2}` here: a truncated body that still
  // parses as nothing, so the caller reports the wrong reason.
  assert.notEqual(body, ',"b":2}');
  assert.equal(body, crPayload);
  assert.deepEqual(JSON.parse(body), { a: 1, b: 2 });
});

test("a one-line tilde fence carrying a lone CR still fails closed", () => {
  const text = "~~~json" + crPayload + "~~~";
  assert.equal(stripCodeFences(text), text);
});

test("a multi-line fence whose body carries a lone CR still unwraps", () => {
  const body = stripCodeFences("```json\n" + crPayload + "\n```");
  assert.deepEqual(JSON.parse(body), { a: 1, b: 2 });
});
