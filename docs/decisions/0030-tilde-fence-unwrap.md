# 0030 — A model reply's fence is unwrapped by one shared helper, both fence characters, fail-closed

- Status: accepted — merged as `e397f17a061d1ca86d4b926edd2ba60fd8da7fdb` at
  2026-12-01T01:39:40Z at head `8866291cc7f41ec27ee387001883be4c7fd7d16b`. The T3
  gate carries the delegated owner approval line `7297748561` (2026-12-01T01:39:32Z)
- Date: 2026-12-01
- Decision owner: HugoXK (repository owner)
- Context issue: #139
- Risk tier: **T3**. The issue judged this T2 and `docs/code-standards.md:63`
  lists the verifier under T2, but `:64` makes "a frozen path" T3 and `:93`
  freezes the verifiers (`AGENTS.md:58-60`); this change moves the verifier's
  accept set, so the conservative reading is T3. The tier was raised by the
  Lead, not by the author and not by a reviewer.

## Context

Two independent consumers of a model reply unwrapped a code fence, each in its own
way, and neither read CommonMark's tilde fence:

- `packages/adapters/src/model-reconstructor.ts:442-446` matched only
  `/^```(?:json)?\s*([\s\S]*?)\s*```$/i`. A `~~~json … ~~~` reply was not
  unwrapped, `JSON.parse` threw, and after the single repair attempt the whole
  `develop` job failed with `MODEL_INVALID_OUTPUT` / `response is not valid JSON`
  on a payload that was valid.
- `packages/core/src/verifier.ts:309-313` stripped the opening and closing
  backtick runs with two independent replaces. A tilde-fenced verdict was not
  stripped at all and fell into the catch, so the claim was recorded
  `supported: false, reason: "model returned invalid JSON"` — a verdict the model
  actually gave was demoted to unsupported. The same two-sided strip is the worse
  direction the other way: an **unclosed** ```` ```json ```` opener had its marker
  removed and the JSON underneath parsed, so a truncated reply was read as a
  verdict (measured: `supported: true` on `main` `c4005b042`).

The failure direction was fail-closed on the ledger, but the record still said the
model could not be understood when it could, and the adapter lost a job outright.

## Decision

1. **One helper, one reading.** `packages/core/src/fences.ts` exports
   `stripCodeFences(text)`, re-exported from `@latent/core` and used by both call
   sites. The adapter's local `stripFences` and the verifier's two replaces are
   deleted; no second regex lives beside the helper.
2. **Both fence characters, CommonMark's run rule.** An opener is a run of three
   or more backticks **or** three or more tildes, indented at most three spaces,
   with an optional info string; it is closed by a run of the **same** character
   at least as long as the opener that holds nothing but spaces after it (the rule
   ADR `0025` pinned for the review gate in `#140`). Four leading spaces or a tab
   make the run an indented code block, not a fence.
3. **Fail-closed, no partial unwrap.** If the opener is malformed, the closer
   never arrives, the closer uses the other character, the closer is shorter than
   the opener, or prose follows the closing fence, the text is returned with its
   surrounding whitespace trimmed and the fence markers left in place. `JSON.parse`
   then fails, so a truncated reply is `MODEL_INVALID_OUTPUT` in the adapter and
   `supported: false, reason: "model returned invalid JSON"` in the verifier —
   never a half-read verdict. Nothing is extracted from the middle of the text.
4. **Single-line fences of exactly three backticks keep the old reading.** A
   one-line ```` ```json{"a":1}``` ```` is not a CommonMark block, but the
   two-sided strip the verifier used read it, so the helper still reads it.
   Keeping a working input working is not a scope increase; it is why this is a
   helper and not a stricter grammar. The qualifier "exactly three" is a later
   correction: the two one-sided replaces recorded under Consequences removed
   exactly three backticks at each end, so a single-line four-backtick shape
   kept one backtick on each side and `JSON.parse` failed on it. That shape is
   not read by the old strip; it is read by the fence scanner, and the
   paragraph after the up list states where the corpus stands on it.
5. **Scope.** Claim semantics, the `ClaimVerification` shape, the `verifier`
   string (`model-span-v1`), the prompt and the repair attempt are unchanged.
   Nothing renders Markdown, and no stored claim is re-verified. The **set of
   replies the verifier will read does change** — see Consequences. This ADR is
   not a "the algorithm moved, behaviour is neutral" precedent.

## Alternatives

- **Two more regexes, one per site.** Rejected: the issue asks for one shared
  helper, and the two sites already drifted into different behaviour (one
  two-sided, one whole-match), which is the defect class being fixed.
- **A CommonMark dependency.** Rejected: a parser is far more than an unwrapper,
  and the repository does not take a dependency for a 40-line read.
- **Extract the first `{` … last `}` as a fallback.** Rejected: it invents JSON
  out of prose and would let a truncated reply pass. Explicitly listed as a
  non-goal in `#139`.
- **Keep the verifier's two-sided strip and only add tilde support.** Rejected:
  it preserves the measured partial-unwrap hole (unclosed backtick opener read as
  a verdict), which the acceptance criteria call out.

## Consequences

- A `~~~json … ~~~` reply now produces the same reconstruction as the
  backtick-wrapped one, and a tilde-fenced verdict keeps the model's answer
  instead of demoting it.
- **The verifier's input accept set widens, and that is the reason for T3.** On
  `main` `c4005b042` a reply of the shapes below was recorded `supported: false,
  reason: "model returned invalid JSON"`; on this branch the model's own verdict
  is read. Measured by running the base and the head verifier against the same
  claim over 32 reply shapes × 2 verdict bodies (64 runs): **10 runs flip
  unsupported → supported, in ten shapes** (shapes 5, 6, 7, 12, 13, 14, 15, 16,
  26 and 27, each on the supporting body; six families). The list below is the
  corpus's six families, not the whole accept set: a single-line run longer than
  three, with or without an info string, also unpacks, which makes the measured
  total **at least 12 runs in 12 shapes** (see the paragraph after the list and
  the `single-line four-backtick` class it names). In every flipping run the
  accepted text is exactly the reply's one fenced block body — nothing is lifted
  from the middle of a reply:
  - a backtick fence whose info string is not `json` (` ```js `, ` ```jsonc `);
  - a backtick fence with whitespace between the run and the info string
    (` ``` json `);
  - a run longer than three backticks (` ````json `), or a closer longer than the
    opener;
  - a tilde fence (` ~~~json `, ` ~~~ `), including a closer longer than the
    opener;
  - a single-line tilde fence (` ~~~json{…}~~~ `);
  - a single-line backtick fence with a non-`json` info string.

  The corpus above is narrower than the accept set, and the gap is one class of
  shape: the backtick blocks in the corpus cover a **multi-line** run of any
  length,
  while their single-line cases cover exactly three backticks. A single-line
  backtick run longer than three — the `single-line four-backtick` shape, with or
  without an info string — is also unwrapped, and its body is still taken only
  from the fence body: measured on `0e209fc1`, two shapes / two runs, each
  returning exactly `{"a":1}` and parsing as JSON:

  ```
  with-info: "{\"a\":1}" true parsed: {"a":1}
  no-info:   "{\"a\":1}" true parsed: {"a":1}
  ```

  The same 64 runs flip **5 runs in 5 shapes** the other way,
  `supported: true` → `false`: an unclosed backtick opener, a closing fence with
  no opener, and an opener or closer indented four spaces or by a tab. Those were
  the two-sided strip's accidental acceptances. A further **15 runs** keep
  `supported: false` on both sides but change the `reason`, and they run in two
  opposite directions:
  - 10 runs (shapes 5, 6, 7, 12, 13, 14, 15, 16, 26 and 27 on the non-supporting
    body — the same ten shapes that flip up): base `reason` is `"model returned
    invalid JSON"`, head reports the model's own reason, `"the span does not
    state the limit"`;
  - 5 runs (shapes 9, 10, 11, 18 and 20 on the non-supporting body — the five
    shapes that flip down): the opposite direction, base reports the model's own
    reason and head reports `"model returned invalid JSON"`. They are the
    reason-only face of those five down flips.

  The adapter half, measured on this head: the pre-`47572557` adapter
  (`stripFences` in `packages/adapters/src/model-reconstructor.ts`, one regex plus
  a fallback to the trimmed reply) reaches a parseable reply in **20 more runs and
  6 fewer** than `stripCodeFences` over the same 64 runs; deduped to distinct
  shapes that is **10 up, 3 down**. Up: an info string other than `json`,
  whitespace between the run and the info string, a run longer than three, a closer
  longer than the opener, a tilde fence, and the two single-line shapes. Down: an
  opener indented four spaces or by a tab, and a closer indented four spaces — the
  old fallback parsed the whole reply, which is now `MODEL_INVALID_OUTPUT`.

  The figure this ADR carried before (`8 flips up, 1 down`) was **shape-level**,
  measured on a separate 15-shape adapter-only corpus with one verdict body and
  against the pre-`47572557` regex helper. It is not reproducible from the
  32-shape corpus below, so it is deleted rather than left unsourced in a T3 ADR.

  Reproduce: replace `{body}` in each of the 32 replies below with
  `{"supported":true,"reason":"the span states the limit"}`, then with
  `{"supported":false,"reason":"the span does not state the limit"}`. A
  verifier-level run is classified by `supported`: **up** when base records
  `supported: false` and head records `true`; **down** when base records `true`
  and head `false`; **reason-only** when both record `false` but the `reason`
  changes — base `"model returned invalid JSON"` and head the model's own reason
  (10 runs), or the reverse (5 runs); **same** for the remaining 34. The adapter
  half is measured at its own strip, which is why its down count differs: **up**
  when `oldStrip` yields no parseable reply and `stripCodeFences` does; **down**
  the reverse.

  - **Verifier** (10 up / 5 down / 15 reason-only / 34 same over 64 runs): the
    base strip is the one `packages/core/src/verifier.ts` ships at `c4005b042`,
    two one-sided replaces —
    `text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")`. That
    reading accepts an unclosed opener and a closer-only reply, so shapes 18 and
    20 count as down here.
  - **Adapter** (20 up / 6 down by run, 10 up / 3 down deduped): `oldStrip` is
    the adapter's `/^```(?:json)?\s*([\s\S]*?)\s*```$/i` against the trimmed
    reply, falling back to the trimmed reply. That reading rejects an unclosed
    opener by itself, so shapes 18 and 20 are *same* here — the reason the
    adapter has 3 down shapes and the verifier 5.

  Commands run on a checkout with `node_modules` (the comparators are not
  committed, because they are one-off harness scripts kept outside the repo):

  ```
  TMPDIR=/tmp/l139 ./node_modules/.bin/tsx /tmp/l139/ab-verifier64.ts
  # rows=64 UP=10 DOWN=5 reason-changed=15 same=34
  # up runs=10 in shapes (10): 5,6,7,12,13,14,15,16,26,27
  # down runs=5 in shapes (5): 9,10,11,18,20
  # reason-only base-invalid -> head-model-reason (10 runs, 10 shapes): 5,6,7,12,13,14,15,16,26,27
  # reason-only base-model-reason -> head-invalid (5 runs, 5 shapes): 9,10,11,18,20

  TMPDIR=/tmp/l139 ./node_modules/.bin/tsx /tmp/l139/ab-adapter-crlf.ts
  runs=64 up=20 down=6 same=38 | shapes=32 up=10 down=3 same=19
  ```

  The 32 replies (`\n`, `\t` and `\r` are literal escapes):

  ```
   1  {body}
   2  ```json\n{body}\n```
   3  ```\n{body}\n```
   4  ```JSON\n{body}\n```
   5  ```js\n{body}\n```
   6  ```jsonc\n{body}\n```
   7  ``` json\n{body}\n```
   8     ```json\n{body}\n```
   9      ```json\n{body}\n```
  10  \t```json\n{body}\n```
  11  ```json\n{body}\n    ```
  12  ````json\n{body}\n````
  13  ```json\n{body}\n````
  14  ~~~json\n{body}\n~~~
  15  ~~~\n{body}\n~~~
  16  ~~~json\n{body}\n~~~~
  17  ~~~json\n{body}\n~~~\nHere you go.
  18  ```json\n{body}
  19  ~~~json\n{body}
  20  {body}\n```
  21  ```json\n{body}\n```\nDone.
  22  Here is the verdict:\n```json\n{body}\n```
  23  ```json\n{body}\n```\n\n```json\n{body}\n```
  24  ~~~json\n{body}\n```
  25  ```json{body}```
  26  ~~~json{body}~~~
  27  ```js{body}```
  28  ```json\r\n{body}\r\n```
  29  ```json\n{body}\n```   
  30  ```json\n{body}\n  ```
  31  (empty reply)
  32  The span does not state the limit.
  ```
- A truncated reply is now rejected at both sites where one site used to accept
  it. That is a deliberate behaviour change for the verifier, pinned by
  `test_the_model_verifier_fails_closed_on_an_unclosed_backtick_fence`.
- Line endings are normalised before the scan, and that is parity, not a new
  acceptance. CRLF (and a lone CR) is read as `\n`, so
  `"```json\r\n{…}\r\n```\r\n"` — the shape a Windows client or a proxy
  produces — is unwrapped again. Base `c4005b042` read it too (`trim()` and the
  strip's `\s*` ate the CR); an earlier head of this branch rejected it, which
  is the regression `test_a_crlf_reply_is_unwrapped_like_the_lf_one` pins. A raw
  CR inside JSON is whitespace, so `JSON.parse` reads the same body, and prose
  after a CRLF closer still fails closed
  (`test_crlf_after_the_closer_followed_by_prose_still_fails_closed`).
- The helper is a line scanner: a fence inside an HTML comment or inside another
  fence is out of scope, as in ADR `0025`. A fence whose closing run is followed
  by prose is not unwrapped, so a chatty model reply keeps failing closed rather
  than being read.
- `stripCodeFences` joins the public `@latent/core` surface; it is a pure
  string→string function with no state and no I/O.

## Risk and rollback

The change touches `packages/core/src/verifier.ts`, a frozen path (`AGENTS.md`
hard rule 5, `docs/code-standards.md:93`), so it carries this ADR, needs a PASS at
the tip and the repository owner's approval at the head SHA; the merge is the
repository owner's own action (`HugoXK`). It does **not** touch the ledger, the
gate engine or the promotion rule, and it cannot manufacture support: no new
acceptance invents a span or a verdict — each one reads a verdict the model
actually returned for the same claim and span, and no accepted text is taken from
outside the reply's one fenced block. What it does change is **which replies can
be read at all**: the verifier's input acceptance surface widens in the
fail-closed direction (a reply that used to be "invalid JSON" is now read; a
reply that used to be half-read is now rejected). Do not cite this ADR as
evidence that a fence change is behaviour-neutral.

Rollback is one revert: restore the two local strips and drop
`packages/core/src/fences.ts`. No persisted data changes shape, so a rollback
needs no migration.

## Reconsider when

- A model produces a fence shape the helper rejects as malformed but a human
  reads as intended (for example an info string with spaces, or a close followed
  by a second fenced block). Then the helper's grammar needs a case, not a
  per-site regex.
- The adapter and the verifier ever need different readings again; that would be
  the signal to split the helper by consumer rather than grow it.

Written-by: Latent Dev 1
