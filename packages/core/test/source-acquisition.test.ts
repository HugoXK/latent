import test from "node:test";
import assert from "node:assert/strict";
import {
  SourceAcquisitionError,
  acquireSource,
  extractSupportingSpan,
  hashContent,
  publishedOnOrBefore,
  spanRefusalReason,
} from "../src/index.js";
import type {
  Claim,
  FetchedSource,
  SourceAdapter,
  SourceCandidate,
  SourceSearchOptions,
} from "../src/index.js";

const CANDIDATE: SourceCandidate = {
  id: "candidate-1",
  url: "https://example.org/source-1",
  title: "Example source",
  kind: "paper",
  published_at: "2020-01-01",
};

function claim(overrides: Partial<Claim> = {}): Claim {
  return {
    id: "clm_acq00001",
    text: "The readout is quantitative.",
    status: "inferred",
    confidence: 0.5,
    confidence_basis: "B",
    sources: [],
    ...overrides,
  };
}

function adapter(options: {
  candidates?: SourceCandidate[];
  content?: string;
  contentHash?: string;
  license?: string | null;
  publishedAt?: string | null;
  searchError?: Error;
  fetchError?: Error;
} = {}): SourceAdapter {
  const content = options.content ?? "The readout is quantitative and reproducible.";
  return {
    id: "stub",
    async search(
      _query: string,
      _options?: SourceSearchOptions,
    ): Promise<SourceCandidate[]> {
      if (options.searchError) throw options.searchError;
      return options.candidates ?? [CANDIDATE];
    },
    async fetch(candidate: SourceCandidate): Promise<FetchedSource> {
      if (options.fetchError) throw options.fetchError;
      return {
        candidate,
        content,
        url: candidate.url,
        title: candidate.title,
        published_at:
          options.publishedAt === undefined
            ? candidate.published_at
            : options.publishedAt,
        retrieved_at: "2024-01-01T00:00:00.000Z",
        license: options.license ?? "CC-BY-4.0",
        content_hash: options.contentHash ?? hashContent(content),
      };
    },
  };
}

test("a supporting span verifies the claim and binds the snapshot", async () => {
  const result = await acquireSource({
    claim: claim(),
    adapter: adapter(),
    query: "readout",
  });
  assert.equal(result.span, "The readout is quantitative and reproducible.");
  assert.equal(result.claim.status, "verified");
  assert.equal(result.attach.promotion.outcome, "verified");
  assert.equal(result.source.snapshot_hash, result.snapshot.hash);
  assert.equal(result.source.license, "CC-BY-4.0");
  assert.equal(result.source.published_at, "2020-01-01");
  assert.equal(result.source.accessed_at, "2024-01-01T00:00:00.000Z");
});

test("a grade-C claim keeps its status: the span is stored but does not promote", async () => {
  const result = await acquireSource({
    claim: claim({ confidence_basis: "C" }),
    adapter: adapter(),
    query: "readout",
  });
  assert.equal(result.span, "The readout is quantitative and reproducible.");
  assert.equal(result.claim.status, "inferred");
  assert.equal(result.attach.promotion.outcome, "unchanged");
  assert.match(result.attach.promotion.reason, /C_CANNOT_BE_VERIFIED/);
});

test("content that does not support the claim leaves it inferred with no span", async () => {
  const result = await acquireSource({
    claim: claim(),
    adapter: adapter({ content: "The weather was mild and the sea was calm." }),
    query: "readout",
  });
  assert.equal(result.span, null);
  assert.equal(result.claim.status, "inferred");
  assert.equal(result.source.span, null);
  assert.equal(result.source.snapshot_hash, result.snapshot.hash);
});

test("a source published after the cutoff is refused and nothing is attached", async () => {
  await assert.rejects(
    acquireSource({
      claim: claim(),
      adapter: adapter({ publishedAt: "2024-01-01" }),
      query: "readout",
      cutoff: "2023-01-01",
    }),
    (error: unknown) =>
      error instanceof SourceAcquisitionError &&
      error.code === "SOURCE_AFTER_CUTOFF",
  );
});

test("an unknown publication date cannot pass a cutoff", async () => {
  await assert.rejects(
    acquireSource({
      claim: claim(),
      adapter: adapter({ publishedAt: null }),
      query: "readout",
      cutoff: "2023-01-01",
    }),
    (error: unknown) =>
      error instanceof SourceAcquisitionError &&
      error.code === "SOURCE_AFTER_CUTOFF",
  );
  assert.equal(publishedOnOrBefore(null, null), true);
  assert.equal(publishedOnOrBefore("2020-01-01", null), true);
  assert.equal(publishedOnOrBefore("2020-01-01", "2020-01-01"), true);
});

test("a year-only date is judged by the latest day it can denote (#573)", () => {
  // Crossref reports many records to the year only: "2019" means somewhere in
  // 2019, not 2019-01-01. Padding it to January 1 would let the record clear a
  // mid-year cutoff it cannot prove it predates, and would write a date the
  // source never stated.
  assert.equal(publishedOnOrBefore("2019", "2019-06-01"), false);
  assert.equal(publishedOnOrBefore("2019", "2020-01-01"), true);
  assert.equal(publishedOnOrBefore("2019-06", "2019-06-01"), false);
  assert.equal(publishedOnOrBefore("2019-05", "2019-06-01"), true);
  assert.equal(publishedOnOrBefore("2019-12", "2019-12-31"), true);
  assert.equal(publishedOnOrBefore("2019-12", "2019-12-01"), false);
});

test("a cutoff naming a day the month does not have is refused, not widened (#658)", () => {
  // `2019-04-31` is not a date. `Date.UTC` rolls it forward to May 1, which
  // widens the bound: a source published in early May then "predates" a cutoff
  // of April 31. The cutoff is the thing that must hold, so an unusable one is
  // refused rather than repaired, the same way `isIsoDateTime` refuses it.
  assert.equal(publishedOnOrBefore("2019-05-01", "2019-04-31"), false);
  assert.equal(publishedOnOrBefore("2019-03-01", "2019-02-30"), false);
  assert.equal(publishedOnOrBefore("2019-03-01", "2019-02-29"), false);
  // A real leap day still works: the fix may not reject 29-31 across the board.
  assert.equal(publishedOnOrBefore("2020-02-29", "2020-02-29"), true);
  assert.equal(publishedOnOrBefore("2020-03-01", "2020-02-29"), false);
  // The calendar rule belongs to the date, not to the syntax: a value that
  // carries a time leaves through `Date.parse`, which also rolls an impossible
  // day forward (`2019-04-31T00:00:00Z` -> May 1). Measured on node v22.23.5.
  assert.equal(publishedOnOrBefore("2019-05-01T00:00:00Z", "2019-04-31T00:00:00Z"), false);
  assert.equal(publishedOnOrBefore("2019-03-01T00:00:00Z", "2019-02-30T00:00:00Z"), false);
  assert.equal(publishedOnOrBefore("2019-03-01", "2019-02-30T00:00:00Z"), false);
  assert.equal(publishedOnOrBefore("2020-02-29T00:00:00Z", "2020-02-29T00:00:00Z"), true);
});

test("a cutoff with a lower-case t or a tab still refuses an impossible day (#684)", () => {
  // `LEADING_DATE` matched only an upper-case `T` or a space, so the calendar
  // guard was skipped for separators `Date.parse` also accepts; the value then
  // rolled forward (`2019-02-29t12:00:00Z` -> Mar 1 12:00Z) and widened the
  // bound. Measured on node v22.23.5.
  assert.equal(publishedOnOrBefore("2019-03-01T00:00:00Z", "2019-02-29t12:00:00Z"), false);
  assert.equal(publishedOnOrBefore("2019-03-01T00:00:00Z", "2019-02-29\t12:00:00Z"), false);
  assert.equal(publishedOnOrBefore("2019-05-01T00:00:00Z", "2019-04-31t00:00:00Z"), false);
  // A real leap day in the lower-case form is still a usable cutoff.
  assert.equal(publishedOnOrBefore("2020-02-29t12:00:00Z", "2020-02-29t12:00:00Z"), true);
  assert.equal(publishedOnOrBefore("2020-03-01T00:00:00Z", "2020-02-29t12:00:00Z"), false);
});

test("a cutoff year below 100 is not read as 19xx (#678)", () => {
  // Date.UTC reads a year in 0..99 as 1900+year, and the end of a date-only
  // range is built with it. A cutoff of 0050 bounded at 1950 and let a 1950
  // source through, while Date.parse reads the same year literally (#678).
  assert.equal(publishedOnOrBefore("1950-06-01", "0050-06-30"), false);
  assert.equal(publishedOnOrBefore("1999-01-01", "0099-12-31"), false);
  assert.equal(publishedOnOrBefore("1950", "0050"), false);
  assert.equal(publishedOnOrBefore("0050-06-01", "0050-06-30"), true);
  assert.equal(publishedOnOrBefore("0050-06-01", "0050-06"), true);
  assert.equal(publishedOnOrBefore("0050-07-01", "0050-06"), false);
});

test("a cutoff year below 100 with a space-separated time is not read as 19xx (#694)", () => {
  // Date.parse reads `0050-06-30 12:00:00Z` as 1950, while the T form keeps
  // year 0050. `latestInstant` validated the leading date and then handed the
  // whole value to Date.parse, so the space/tab separators the CLI accepts
  // widened the bound to 1950 (#694).
  assert.equal(
    publishedOnOrBefore("1950-06-01", "0050-06-30 12:00:00Z"),
    false,
    "the space-separated 0050 cutoff must not bound at 1950",
  );
  assert.equal(
    publishedOnOrBefore("1950-06-01", "0050-06-30\t12:00:00Z"),
    false,
    "the tab-separated 0050 cutoff must not bound at 1950",
  );
  assert.equal(publishedOnOrBefore("0050-06-01", "0050-06-30 12:00:00Z"), true);
  assert.equal(publishedOnOrBefore("0050-07-01", "0050-06-30 12:00:00Z"), false);
  // The T form and the date-only forms already bound at 0050 (#678).
  assert.equal(publishedOnOrBefore("1950-06-01", "0050-06-30T12:00:00Z"), false);
  assert.equal(publishedOnOrBefore("0050-06-01", "0050-06-30T12:00:00Z"), true);
});

test("a cutoff below year 100 does not widen for one-digit date-only or year-month forms (#698)", () => {
  // `DATE_ONLY` requires two-digit parts and `LEADING_DATE` requires a day, so
  // these shapes bypassed the lower-century guard and let Date.parse read the
  // year as 1950 or 1999 (#698).
  const cases = [
    ["1950-05-01", "0050-6"],
    ["1950-06-01", "0050-6-30"],
    ["1950-06-01", "0050-06-3"],
    ["1950-05-01", "0050-06 12:00:00Z"],
    ["1950-05-01", "0050-06\t12:00:00Z"],
    ["1950-05-01", "0099-6-30"],
  ];
  for (const [source, cutoff] of cases) {
    assert.equal(
      publishedOnOrBefore(source, cutoff),
      false,
      `${cutoff} must not widen below year 100`,
    );
  }
  // Canonical date-only and date-with-day time forms still bound at 0050.
  assert.equal(publishedOnOrBefore("0050-06-01", "0050-06-30"), true);
  assert.equal(publishedOnOrBefore("0050-06-01", "0050-06-30 12:00:00Z"), true);
});

test("a signed cutoff below year 100 never widens to 1950 (#700)", () => {
  // The below-100 guard ran only when the trimmed value starts with four
  // digits, so a leading sign let Date.parse read `+0050-06-30` and
  // `-0050-06-30` as 1950 (#700). A signed lower-century value is refused as a
  // non-ISO form.
  const cases = [
    ["1950-06-01", "+0050-06-30"],
    ["1950-06-01", "-0050-06-30"],
    ["1950-06-01", "+0050-06-30 12:00:00Z"],
    ["1950-06-01", "-0050-06-30 12:00:00Z"],
    ["1950-01-01", "+0050-06"],
  ];
  for (const [source, cutoff] of cases) {
    assert.equal(
      publishedOnOrBefore(source, cutoff),
      false,
      `${cutoff} must not widen below year 100`,
    );
  }
  // Canonical lower-century values keep the year they name.
  assert.equal(publishedOnOrBefore("0050-06-01", "0050-06-30"), true);
  assert.equal(publishedOnOrBefore("0050-06-01", "0050-06-30 12:00:00Z"), true);
});

test("a cutoff below year 100 with fewer than four digits never widens (#702)", () => {
  // The lower-century guard starts at `^\d{4}`, so one- to three-digit leading
  // years still reached Date.parse: `050` and `050-06-30` became 1950, `99`
  // became 1999 and `005-06-30` became 2030. All of them name a year below 100
  // and must fail closed; a source dated 1949 is after every one.
  const cases = [
    ["1949-01-01", "050"],
    ["1949-01-01", "50"],
    ["1949-01-01", "99"],
    ["1949-01-01", "005"],
    ["1949-01-01", "050-06-30"],
    ["1949-01-01", "50-06-30"],
    ["1949-01-01", "005-06-30"],
    ["1949-01-01", "050-06-30 12:00:00Z"],
    ["1949-01-01", "50-06-30 12:00:00Z"],
    ["1949-01-01", "005-06-30 12:00:00Z"],
    ["1949-01-01", "50 12:00:00Z"],
    ["1949-01-01", "050 12:00:00Z"],
    ["1949-01-01", "50\t12:00:00Z"],
    ["1949-01-01", "+50 12:00:00Z"],
    ["1949-01-01", "+050 12:00:00Z"],
    ["1949-01-01", "050/06/30"],
    ["1949-01-01", "050.06.30"],
    ["1949-01-01", "50/06/30"],
  ];
  for (const [source, cutoff] of cases) {
    assert.equal(
      publishedOnOrBefore(source, cutoff),
      false,
      `${cutoff} must not widen below year 100`,
    );
  }
  // Canonical four-digit lower-century forms still bound at the year they name.
  assert.equal(publishedOnOrBefore("0050-06-01", "0050-06-30"), true);
});

test("a year-only candidate is refused by a mid-year cutoff, not accepted", async () => {
  await assert.rejects(
    acquireSource({
      claim: claim(),
      adapter: adapter({
        candidates: [{ ...CANDIDATE, published_at: "2019" }],
        publishedAt: "2019",
      }),
      query: "readout",
      cutoff: "2019-06-01",
    }),
    (error: unknown) =>
      error instanceof SourceAcquisitionError &&
      error.code === "SOURCE_AFTER_CUTOFF",
  );
});

test("an empty search is SOURCE_NOT_FOUND", async () => {
  await assert.rejects(
    acquireSource({
      claim: claim(),
      adapter: adapter({ candidates: [] }),
      query: "readout",
    }),
    (error: unknown) =>
      error instanceof SourceAcquisitionError &&
      error.code === "SOURCE_NOT_FOUND",
  );
});

test("a hash the adapter cannot explain is refused", async () => {
  await assert.rejects(
    acquireSource({
      claim: claim(),
      adapter: adapter({ contentHash: "0".repeat(64) }),
      query: "readout",
    }),
    (error: unknown) =>
      error instanceof SourceAcquisitionError &&
      error.code === "SOURCE_HASH_MISMATCH",
  );
});

test("a network failure is SOURCE_ADAPTER_FAILED, never a fabricated source", async () => {
  await assert.rejects(
    acquireSource({
      claim: claim(),
      adapter: adapter({ searchError: new Error("socket closed") }),
      query: "readout",
    }),
    (error: unknown) =>
      error instanceof SourceAcquisitionError &&
      error.code === "SOURCE_ADAPTER_FAILED",
  );
  await assert.rejects(
    acquireSource({
      claim: claim(),
      adapter: adapter({ fetchError: new Error("timeout") }),
      query: "readout",
    }),
    (error: unknown) =>
      error instanceof SourceAcquisitionError &&
      error.code === "SOURCE_ADAPTER_FAILED",
  );
});

test("extractSupportingSpan keeps a verbatim window when a sentence is long", () => {
  const longSentence = `The readout is quantitative ${"and reproducible ".repeat(20)}in every run.`;
  assert.ok(longSentence.length > 120);
  const span = extractSupportingSpan(longSentence, "The readout is quantitative.", {
    maxLength: 120,
  });
  assert.ok(span !== null);
  assert.ok(span.length <= 120);
  assert.ok(span.includes("readout"));
  assert.ok(longSentence.includes(span as string));
});

test("extractSupportingSpan matches a claim made only of short tokens verbatim", () => {
  const content =
    "At 37 °C the strain grew well. The buffer was held at pH 7 for an hour.";
  // `pH 7` carries no token of three or more characters, so the sentence
  // scorer sees an empty claim token set. The verbatim sentence is still the
  // span; today it returns null and the source is attached with no evidence.
  assert.equal(
    extractSupportingSpan(content, "pH 7"),
    "The buffer was held at pH 7 for an hour.",
  );
  // Verbatim means on a boundary: `pH 7` must not match inside `pH 70`.
  assert.equal(
    extractSupportingSpan("The pH 70 stock was diluted.", "pH 7"),
    null,
  );
  assert.equal(extractSupportingSpan("The weather was mild.", "pH 7"), null);
});

test("a short-token claim that is verbatim in the content attaches its span", async () => {
  const sentence = "The buffer was held at pH 7 for an hour.";
  const result = await acquireSource({
    claim: claim({ text: "pH 7" }),
    adapter: adapter({ content: sentence }),
    query: "buffer",
  });
  assert.equal(result.span, sentence);
  assert.equal(result.source.span, sentence);
  assert.equal(result.span_refusal, null);
  assert.equal(result.source.snapshot_hash, result.snapshot.hash);
});

test("a short-token claim with no verbatim sentence refuses by a distinct code", async () => {
  const silent = await acquireSource({
    claim: claim({ text: "n = 3" }),
    adapter: adapter({ content: "The weather was mild and the sea was calm." }),
    query: "weather",
  });
  assert.equal(silent.span, null);
  assert.equal(silent.span_refusal, "SOURCE_SPAN_UNSUPPORTED");

  // The same content against a claim the scorer can index keeps the old
  // silence: "no source span" means the source really does not carry it.
  const ordinary = await acquireSource({
    claim: claim(),
    adapter: adapter({ content: "The weather was mild and the sea was calm." }),
    query: "readout",
  });
  assert.equal(ordinary.span, null);
  assert.equal(ordinary.span_refusal, null);
  assert.equal(ordinary.attach.promotion.outcome, "unchanged");
  assert.equal(ordinary.attach.promotion.reason, "no source span");

  const shortReason = spanRefusalReason(
    silent.span_refusal,
    silent.attach.promotion.reason,
  );
  assert.match(shortReason, /^SOURCE_SPAN_UNSUPPORTED: /);
  assert.notEqual(shortReason, ordinary.attach.promotion.reason);
});

test("a short-token claim does not match inside a longer numeric value", async () => {
  // Reviewer 1 (#654, 15:48Z): the verbatim boundary ended at a letter or
  // digit only, so `pH 7` matched inside `pH 7.4` and `n = 3` inside `n = 3–5`,
  // storing a sentence that states a different value. Each of the three
  // continuations has to end the match: a decimal point, a decimal zero and an
  // en dash range.
  const cases = [
    { claim: "pH 7", content: "The buffer was held at pH 7.4 for an hour." },
    { claim: "pH 7", content: "The buffer was held at pH 7.40 for an hour." },
    { claim: "n = 3", content: "We used n = 3–5 replicates per condition." },
  ];
  for (const item of cases) {
    const result = await acquireSource({
      claim: claim({ text: item.claim }),
      adapter: adapter({ content: item.content }),
      query: "protocol",
    });
    assert.equal(result.span, null, `${item.claim} must not match inside ${item.content}`);
    assert.equal(result.span_refusal, "SOURCE_SPAN_UNSUPPORTED");
  }

  // The exact value still matches, so the boundary is tighter, not broken.
  const exact = await acquireSource({
    claim: claim({ text: "pH 7" }),
    adapter: adapter({ content: "The buffer was held at pH 7 for an hour." }),
    query: "protocol",
  });
  assert.equal(exact.span, "The buffer was held at pH 7 for an hour.");
});

test("a short-token claim does not match inside a longer numeric value from the left", () => {
  // Reviewer 1 (#654, 16:30Z): the right boundary was fixed, the left one was
  // not. `5 mg` still matched inside `3.5 mg` — the preceding `.` passes a
  // "not a letter or digit" lookbehind — and a bare `5` inside `n = 3–5`.
  const cases = [
    { claim: "5 mg", blocked: "3.5 mg", content: "The dose was 3.5 mg per kg." },
    { claim: "5 mg", blocked: "3,5 mg", content: "The dose was 3,5 mg per kg." },
    { claim: "5", blocked: "3–5", content: "Diluted to n = 3–5 before use." },
    { claim: "5", blocked: "3-5", content: "We used n = 3-5 replicates." },
    { claim: "5", blocked: "3—5", content: "We used n = 3—5 replicates." },
  ];
  for (const item of cases) {
    assert.equal(
      extractSupportingSpan(item.content, item.claim),
      null,
      `${item.claim} must not match inside ${item.blocked}`,
    );
  }

  // A value that stands alone still matches: the left boundary is tighter,
  // not broken.
  assert.equal(
    extractSupportingSpan("The dose was 5 mg per kg.", "5 mg"),
    "The dose was 5 mg per kg.",
  );
});

test("a short-token claim does not match inside a signed number (#681)", () => {
  // The joiner set listed `-`, en dash and em dash but not the minus sign
  // (U+2212) scientific text uses for a negative value, nor the non-breaking
  // hyphen (U+2011). A claim of `5 °C` matched inside `−5 °C`, a sentence that
  // states the opposite value, and `5` matched inside `n = 3−5` (#681).
  const cases = [
    { claim: "5 °C", blocked: "-5 °C", content: "The sample was held at -5 °C for an hour." },
    { claim: "5 °C", blocked: "−5 °C", content: "The sample was held at −5 °C for an hour." },
    { claim: "5", blocked: "3−5", content: "We used n = 3−5 replicates." },
    { claim: "5", blocked: "3‑5", content: "We used n = 3‑5 replicates." },
    { claim: "3", blocked: "3−5", content: "We used n = 3−5 replicates." },
  ];
  for (const item of cases) {
    assert.equal(
      extractSupportingSpan(item.content, item.claim),
      null,
      `${item.claim} must not match inside ${item.blocked}`,
    );
  }

  // A value that stands alone still matches: the boundary is tighter, not
  // broken.
  assert.equal(
    extractSupportingSpan("The sample was held at 5 °C for an hour.", "5 °C"),
    "The sample was held at 5 °C for an hour.",
  );
});

test("a short-token claim does not match inside a multiplicative expression (#692)", () => {
  // The shared joiner set held only dashes, so a value stated in scientific
  // notation was treated as if the factor were the whole value: `5` matched
  // inside `5×10^3` (5000), the analogue of the signed-number hole of #681.
  const cases = [
    { claim: "5", blocked: "5×10^3", content: "The yield was 5×10^3 cells." },
    { claim: "5", blocked: "5·10^3", content: "The yield was 5·10^3 cells." },
    { claim: "5", blocked: "5⋅10^3", content: "The yield was 5⋅10^3 cells." },
    { claim: "10", blocked: "5×10^3", content: "The yield was 5×10^3 cells." },
  ];
  for (const item of cases) {
    assert.equal(
      extractSupportingSpan(item.content, item.claim),
      null,
      `${item.claim} must not match inside ${item.blocked}`,
    );
  }

  // The whole expression and a value that stands alone still match: the
  // boundary is tighter, not broken.
  assert.equal(
    extractSupportingSpan("The yield was 5×10^3 cells.", "5×10^3"),
    "The yield was 5×10^3 cells.",
  );
  assert.equal(
    extractSupportingSpan("The sample was held at 5 °C for an hour.", "5 °C"),
    "The sample was held at 5 °C for an hour.",
  );
});

test("a short-token claim does not match inside an exponent or ASCII arithmetic (#696)", () => {
  // #681 and #692 tightened the same shared boundary for signed numbers and
  // Unicode multiplication signs. The class still omitted `^`, `*`, `/`, `÷`
  // and `+`, so the exponent in `5×10^3` (5000) still supported a claim of
  // `3`, and the factors of ASCII expressions still supported `5` or `10`.
  const cases = [
    { claim: "3", blocked: "5×10^3", content: "The yield was 5×10^3 cells." },
    { claim: "5", blocked: "5*10^3", content: "The yield was 5*10^3 cells." },
    { claim: "10", blocked: "5*10^3", content: "The yield was 5*10^3 cells." },
    { claim: "5", blocked: "5^3", content: "The volume was 5^3 units." },
    { claim: "3", blocked: "5^3", content: "The volume was 5^3 units." },
    { claim: "5", blocked: "5/10", content: "The ratio was 5/10." },
    { claim: "10", blocked: "5/10", content: "The ratio was 5/10." },
    { claim: "5", blocked: "5÷10", content: "The yield was 5÷10 mmol." },
    { claim: "5", blocked: "5+10", content: "The count was 5+10." },
  ];
  for (const item of cases) {
    assert.equal(
      extractSupportingSpan(item.content, item.claim),
      null,
      `${item.claim} must not match inside ${item.blocked}`,
    );
  }

  // The whole expressions and standalone values still match: the boundary is
  // tighter, not broken.
  assert.equal(
    extractSupportingSpan("The yield was 5*10^3 cells.", "5*10^3"),
    "The yield was 5*10^3 cells.",
  );
  assert.equal(
    extractSupportingSpan("The sample was held at 5 °C for an hour.", "5 °C"),
    "The sample was held at 5 °C for an hour.",
  );
  assert.equal(
    extractSupportingSpan("The buffer was held at pH 7 for an hour.", "pH 7"),
    "The buffer was held at pH 7 for an hour.",
  );
});

test("a short-token claim does not match inside a colon or plus-minus expression (#704)", () => {
  // #696 added the arithmetic joiners, but the shared class still omitted the
  // colon and the plus-minus sign. `5` still matched inside the ratio/time
  // `5:10` and inside `5±0.2`, sentences that state a different value.
  const cases = [
    { claim: "5", blocked: "5:10", content: "The ratio was 5:10." },
    { claim: "10", blocked: "5:10", content: "The ratio was 5:10." },
    { claim: "5", blocked: "5±0.2", content: "The temperature was 5±0.2 °C." },
    { claim: "0.2", blocked: "5±0.2", content: "The temperature was 5±0.2 °C." },
  ];
  for (const item of cases) {
    assert.equal(
      extractSupportingSpan(item.content, item.claim),
      null,
      `${item.claim} must not match inside ${item.blocked}`,
    );
  }

  // The whole expressions and standalone units still match: the boundary is
  // tighter, not broken.
  assert.equal(
    extractSupportingSpan("The ratio was 5:10.", "5:10"),
    "The ratio was 5:10.",
  );
  assert.equal(
    extractSupportingSpan("The temperature was 5±0.2 °C.", "5±0.2"),
    "The temperature was 5±0.2 °C.",
  );
  assert.equal(
    extractSupportingSpan("The sample was held at 5 °C for an hour.", "5 °C"),
    "The sample was held at 5 °C for an hour.",
  );
});

test("a short-token claim does not match inside Unicode variants of its numeric joiners (#706)", () => {
  // #704 closed the ASCII colon and plus-minus gap. The shared class still
  // misses the fullwidth and typographic equivalents and the range tildes.
  const cases = [
    { claim: "5", content: "The ratio was 5∶10.", blocked: "5∶10" },
    { claim: "5", content: "The ratio was 5：10.", blocked: "5：10" },
    { claim: "5", content: "The sum was 5＋10.", blocked: "5＋10" },
    { claim: "5", content: "The sum was 5﹢10.", blocked: "5﹢10" },
    { claim: "5", content: "The product was 5＊10.", blocked: "5＊10" },
    { claim: "5", content: "The product was 5﹡10.", blocked: "5﹡10" },
    { claim: "5", content: "The product was 5∗10.", blocked: "5∗10" },
    { claim: "5", content: "The ratio was 5／10.", blocked: "5／10" },
    { claim: "5", content: "The ratio was 5∕10.", blocked: "5∕10" },
    { claim: "5", content: "The ratio was 5⁄10.", blocked: "5⁄10" },
    { claim: "5", content: "The power was 5＾2.", blocked: "5＾2" },
    { claim: "5", content: "The product was 5∙10.", blocked: "5∙10" },
    { claim: "5", content: "The temperature was 5∓0.2 °C.", blocked: "5∓0.2" },
    { claim: "5", content: "The range was 5~10.", blocked: "5~10" },
    { claim: "5", content: "The range was 5〜10.", blocked: "5〜10" },
    { claim: "5", content: "The range was 5～10.", blocked: "5～10" },
    { claim: "5", content: "The range was 5∼10.", blocked: "5∼10" },
    // Lookbehind cases: the same joiners must stop the second operand too.
    { claim: "10", content: "The ratio was 5∶10.", blocked: "5∶10" },
    { claim: "10", content: "The sum was 5＋10.", blocked: "5＋10" },
    { claim: "10", content: "The range was 5~10.", blocked: "5~10" },
    { claim: "0.2", content: "The temperature was 5∓0.2 °C.", blocked: "5∓0.2" },
  ];
  for (const item of cases) {
    assert.equal(
      extractSupportingSpan(item.content, item.claim),
      null,
      `${item.claim} must not match inside ${item.blocked}`,
    );
  }

  // The whole expressions and standalone values still match: the boundary is
  // tighter, not broken.
  assert.equal(
    extractSupportingSpan("The ratio was 5∶10.", "5∶10"),
    "The ratio was 5∶10.",
  );
  assert.equal(
    extractSupportingSpan("The sum was 5＋10.", "5＋10"),
    "The sum was 5＋10.",
  );
  assert.equal(
    extractSupportingSpan("The range was 5~10.", "5~10"),
    "The range was 5~10.",
  );
  assert.equal(
    extractSupportingSpan("The sample was held at 5 °C for an hour.", "5 °C"),
    "The sample was held at 5 °C for an hour.",
  );
  assert.equal(
    extractSupportingSpan("The buffer was held at pH 7 for an hour.", "pH 7"),
    "The buffer was held at pH 7 for an hour.",
  );
});

test("a short-token claim does not match inside invisible or Unicode arithmetic operators (#732)", () => {
  // Product kept the enumerated class and added only the four arithmetic
  // operators. U+2063 INVISIBLE SEPARATOR and U+2216 SET MINUS stay out.
  const cases = [
    { claim: "5", content: "The product was 5⁢10.", blocked: "5⁢10" },
    { claim: "5", content: "The sum was 5⁤10.", blocked: "5⁤10" },
    { claim: "5", content: "The product was 5⋆10.", blocked: "5⋆10" },
    { claim: "5", content: "The ratio was 5⧸10.", blocked: "5⧸10" },
    // Lookbehind cases: the same joiners must stop the second operand too.
    { claim: "10", content: "The product was 5⁢10.", blocked: "5⁢10" },
    { claim: "10", content: "The sum was 5⁤10.", blocked: "5⁤10" },
    { claim: "10", content: "The product was 5⋆10.", blocked: "5⋆10" },
    { claim: "10", content: "The ratio was 5⧸10.", blocked: "5⧸10" },
  ];
  for (const item of cases) {
    assert.equal(
      extractSupportingSpan(item.content, item.claim),
      null,
      `${item.claim} must not match inside ${item.blocked}`,
    );
  }

  // The whole expressions and standalone units still match: the boundary is
  // tighter, not broken.
  assert.equal(
    extractSupportingSpan("The product was 5⁢10.", "5⁢10"),
    "The product was 5⁢10.",
  );
  assert.equal(
    extractSupportingSpan("The sum was 5⁤10.", "5⁤10"),
    "The sum was 5⁤10.",
  );
  assert.equal(
    extractSupportingSpan("The product was 5⋆10.", "5⋆10"),
    "The product was 5⋆10.",
  );
  assert.equal(
    extractSupportingSpan("The ratio was 5⧸10.", "5⧸10"),
    "The ratio was 5⧸10.",
  );
  assert.equal(
    extractSupportingSpan("The sample was held at 5 °C for an hour.", "5 °C"),
    "The sample was held at 5 °C for an hour.",
  );
  assert.equal(
    extractSupportingSpan("The buffer was held at pH 7 for an hour.", "pH 7"),
    "The buffer was held at pH 7 for an hour.",
  );
});

test("a punctuation colon before a short-token claim is not a numeric joiner (#706)", () => {
  // The colon is a numeric joiner only when it follows a numeric expression.
  // A label colon (ASCII or fullwidth) is punctuation, not a ratio.
  assert.equal(
    extractSupportingSpan("温度：5°C。", "5°C"),
    "温度：5°C。",
  );
  assert.equal(
    extractSupportingSpan("温度：5°C。", "5"),
    "温度：5°C。",
  );
  assert.equal(
    extractSupportingSpan("Note:5 samples", "5"),
    "Note:5 samples",
  );
  // A colon after a numeric expression still refuses the second operand.
  assert.equal(extractSupportingSpan("The ratio was 5：10.", "10"), null);
});

test("a numbered-label colon does not hide a non-numeric short-token claim (#708)", () => {
  // #707 made the colon guard require a numeric left context, but it still
  // refused a non-numeric claim after a numbered label. The guard applies only
  // when both sides are numeric: `5：10` is a ratio, `5：pH 7` is a label.
  assert.equal(
    extractSupportingSpan("Sample 5：pH 7 was measured.", "pH 7"),
    "Sample 5：pH 7 was measured.",
  );
  assert.equal(
    extractSupportingSpan("Sample 5：n = 3 was measured.", "n = 3"),
    "Sample 5：n = 3 was measured.",
  );
});

test("signed and decimal numeric claims stay blocked after a numeric colon (#708)", () => {
  // The colon guard is symmetric: the claim side is numeric when it starts
  // with a sign, a decimal mark or a digit. A signed/decimal second operand is
  // still a numeric pair, not a labeled measurement.
  const cases = [
    { claim: "-5", content: "The ratio was 5：-5." },
    { claim: "−5", content: "The ratio was 5：−5." },
    { claim: "+5", content: "The ratio was 5：+5." },
    { claim: ".5", content: "The ratio was 5：.5." },
  ];
  for (const item of cases) {
    assert.equal(
      extractSupportingSpan(item.content, item.claim),
      null,
      `${item.claim} must not match after the numeric colon in ${item.content}`,
    );
  }
});
