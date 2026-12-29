import { attachClaimSource } from "./claim-sources.js";
import type { AttachSourceInput, AttachSourceResult } from "./claim-sources.js";
import type {
  FetchedSource,
  SourceAdapter,
  SourceCandidate,
} from "./ports.js";
import { createSnapshot, hashContent } from "./snapshots.js";
import type { ContentSnapshot } from "./snapshots.js";
import type { Claim, Source } from "./types.js";
import type { ClaimVerifier } from "./verifier.js";

/**
 * External acquisition (#573). The adapter fetches bytes; this module decides
 * whether the bytes may become evidence, then hands them to the one promotion
 * rule (`attachClaimSource`). It is deliberately pure: no clock, no network, no
 * store write. A caller persists the snapshot and the returned claim.
 */

export type SourceAcquisitionCode =
  | "SOURCE_NOT_FOUND"
  | "SOURCE_AFTER_CUTOFF"
  | "SOURCE_HASH_MISMATCH"
  | "SOURCE_URL_MISSING"
  | "SOURCE_ADAPTER_FAILED";

/** A typed refusal. Nothing is written when one of these is thrown. */
export class SourceAcquisitionError extends Error {
  readonly code: SourceAcquisitionCode;

  constructor(code: SourceAcquisitionCode, message: string) {
    super(message);
    this.name = "SourceAcquisitionError";
    this.code = code;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function instant(value: string | null | undefined): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** A date-only ISO 8601 value: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. */
const DATE_ONLY = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;

/**
 * The leading date of a value that also carries a time or an offset.
 * `Date.parse` also reads a one-digit month or day, a lower-case `t` and a tab
 * as the separator, and skips the calendar rule for any form this does not
 * match — the value then rolls forward (#684), so the guard takes those forms.
 */
const LEADING_DATE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[Tt\s]|$)/;

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * Whether `year-month-day` names a day the month has. Arithmetic, not
 * `Date.UTC`, because `Date.UTC` rolls an impossible day forward and treats a
 * year in `0..99` as `19xx`; both would answer about a date other than the one
 * it was given (#658).
 */
function isRealDay(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const limit = month === 2 && leap ? 29 : (MONTH_DAYS[month - 1] ?? 31);
  return day <= limit;
}

function utcEndOfDay(year: number, monthIndex: number, dayIndex: number): number {
  // `Date.UTC` reads a year in 0..99 as 1900+year; `setUTCFullYear` does not.
  // A cutoff of 0050 bounded at 1950 through the constructor (#678).
  const date = new Date(0);
  date.setUTCFullYear(year, monthIndex, dayIndex);
  date.setUTCHours(23, 59, 59, 999);
  return date.getTime();
}

/**
 * The latest instant a reported date can denote. A date without a day is a
 * range, not an instant: `2019` means the source may have been published on any
 * day of 2019, and `2019-06` any day of June. Comparing the end of that range is
 * what stops a year-only record from clearing a mid-year cutoff it cannot prove
 * it predates (#573). A value that carries a time is compared exactly.
 */
function latestInstant(value: string | null | undefined): number | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const matched = DATE_ONLY.exec(trimmed);
  if (matched === null) {
    // A value that carries a time (`2019-04-31T00:00:00Z`) leaves through
    // `Date.parse`, which rolls the impossible day forward too, so the calendar
    // rule has to be applied to the leading date before the parser sees it
    // (#658). Otherwise the guard covers only the date-only syntax.
    const leading = LEADING_DATE.exec(trimmed);
    if (leading !== null) {
      if (!isRealDay(Number(leading[1]), Number(leading[2]), Number(leading[3]))) {
        return null;
      }
    }
    // A leading sign hides the year from `^\d{4}`; V8 still reads
    // `+0050-06-30` as 1950 (#700), so inspect the unsigned prefix.
    const unsigned = trimmed.replace(/^[+-]/, "");
    if (/^\d{4}/.test(unsigned) && Number(unsigned.slice(0, 4)) < 100) {
      // `Date.parse` reads a space- or tab-separated time for a year below 100
      // as 19xx (`0050-06-30 12:00:00Z` becomes 1950), while the `T` form keeps
      // the year (#694). A one-digit month/day or a year-month time also
      // bypasses `DATE_ONLY` and the day rule; V8 reads those as 19xx/20xx too
      // (#698). A signed lower-century value likewise has no canonical
      // date-with-day form here and fails closed. Keep the canonical date-only
      // and date-with-day forms, which are normalized to `T` and parsed at the
      // year they name.
      if (leading === null || !/^\d{4}-\d{2}-\d{2}[Tt\s]/.test(trimmed)) {
        return null;
      }
      return instant(trimmed.replace(/^(\d{4}-\d{2}-\d{2})\s+/, "$1T"));
    }
    // The guard above starts at four digits, so a one- to three-digit leading
    // year below 100 still reaches Date.parse: `050-06-30` becomes 1950,
    // `99` becomes 1999 and `005-06-30` becomes 2030. These have no canonical
    // form here, so refuse them before the parser can widen the cutoff (#702).
    // The boundary must stop at any non-digit, not only `-` or end of string:
    // `50 12:00:00Z`, `050/06/30` and `050.06.30` reach Date.parse too.
    const shortYear = /^(\d{1,3})(?!\d)/.exec(unsigned);
    if (shortYear !== null && Number(shortYear[1]) < 100) {
      return null;
    }
    return instant(value);
  }
  const year = Number(matched[1]);
  const month = matched[2] === undefined ? null : Number(matched[2]);
  if (month === null) return utcEndOfDay(year, 11, 31);
  if (month < 1 || month > 12) return null;
  const day = matched[3] === undefined ? null : Number(matched[3]);
  // A cutoff that moves is a cutoff that can be passed by a source it should
  // refuse: `2019-04-31` must not become May 1 (#658), the same class of value
  // `isIsoDateTime` in `apps/server/src/index.ts` refuses.
  if (day !== null && !isRealDay(year, month, day)) return null;
  // `Date.UTC` takes a 0-based month; day 0 of the next month is the last day of
  // the reported one, which is the end of a month-precision range.
  if (day === null) return utcEndOfDay(year, month, 0);
  return utcEndOfDay(year, month - 1, day);
}

/**
 * A cutoff is a hard upper bound on publication, not on retrieval. An unknown
 * publication date cannot be proven to predate a cutoff, so it is refused with
 * the same code rather than accepted by default. A date without a day is
 * compared at the end of its range, so imprecision can never help a source slip
 * past the bound.
 */
export function publishedOnOrBefore(
  publishedAt: string | null | undefined,
  cutoff: string | null | undefined,
): boolean {
  const bound = latestInstant(cutoff);
  // An absent cutoff is no bound at all, and everything predates it. A cutoff
  // that is present but cannot be read is a different thing: the caller asked
  // for a bound the code cannot honour, and `latestInstant` refuses exactly the
  // values that would widen it (#658). Passing those through as "no bound"
  // re-opens the hole one level up, so a present-but-unreadable cutoff refuses.
  if (bound === null) {
    return typeof cutoff !== "string" || cutoff.trim() === "";
  }
  const published = latestInstant(publishedAt);
  if (published === null) return false;
  return published <= bound;
}

const STOPWORDS = new Set([
  "the", "and", "was", "were", "with", "from", "that", "this", "for",
  "are", "has", "have", "not", "but", "its", "into", "than", "then",
  "over", "under", "between", "within", "can", "may", "will", "would",
  "could", "should", "our", "their", "there", "these", "those", "which",
  "what", "when", "where", "who", "how", "why", "all", "any", "each",
  "more", "most", "some", "such", "only", "also", "been", "being", "does",
  "did", "doing", "about", "above", "after", "again", "against", "because",
  "before", "below", "during", "once", "here", "just", "very",
]);

function words(text: string): Set<string> {
  const matches = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(
    matches.filter((token) => token.length >= 3 && !STOPWORDS.has(token)),
  );
}

function overlap(claim: Set<string>, sentence: Set<string>): number {
  let shared = 0;
  for (const token of claim) if (sentence.has(token)) shared += 1;
  return shared;
}

const SENTENCE_BREAK = /(?<=[.!?])\s+|\n+/u;

/**
 * True when the claim carries at least one term the sentence scorer can use.
 * A claim made only of short tokens or stopwords (`pH 7`, `n = 3`) has none:
 * it can still be found verbatim, but never by term overlap (#624).
 */
export function hasIndexableTokens(claimText: string): boolean {
  return words(claimText).size > 0;
}

/** Keep a verbatim window around `anchor` when the sentence is longer than the cap. */
function window(sentence: string, anchor: number, maxLength: number): string {
  if (sentence.length <= maxLength) return sentence;
  const start = Math.max(0, anchor - Math.floor(maxLength / 3));
  return sentence.slice(start, start + maxLength).trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Characters that join two numbers, or sign a negative one (#681, #692, #696,
 * #704, #706, #732). Colon-like joiners are ambiguous: punctuation after a word,
 * or a ratio between values, so they get a numeric-context lookbehind below.
 * U+2063 INVISIBLE SEPARATOR and U+2216 SET MINUS are intentionally outside the
 * enumerated class (#732).
 */
const NUMERIC_JOINERS = "[\\u2010-\\u2015\\u2212\\uFE63\\uFF0D\\u00D7\\u00B7\\u22C5+*\\/\\^÷\\u00B1\\uFF0B\\uFE62\\uFF0A\\uFE61\\u2217\\uFF0F\\u2215\\u2044\\uFF3E\\u2219\\u2213~\\u301C\\uFF5E\\u223C\\u2062\\u2064\\u22C6\\u29F8-]";
const COLON_JOINERS = "[:\\u2236\\uFF1A]";
const NUMERIC_JOINERS_OR_COLON = `(?:${NUMERIC_JOINERS}|${COLON_JOINERS})`;

/**
 * The claim side of a colon pair is numeric when it begins with a digit or a
 * numeric sign/decimal mark followed by a digit (#708). It reuses the joiner
 * set the right boundary already treats as numeric, so signed and decimal
 * forms such as `5：-5` and `5：.5` stay blocked.
 */
const NUMERIC_CLAIM_START = new RegExp(
  `^(?:${NUMERIC_JOINERS})?[.,]?\\p{N}`,
  "u",
);

/**
 * A claim with no indexable token can still be supported verbatim: take the
 * sentence that carries it as whole words. The match is on a word boundary on
 * both sides, so `pH 7` does not match inside `pH 70`, `pH 7.4` or `n = 3–5`,
 * and `5 mg` does not match inside `3.5 mg`; the returned text is the sentence
 * itself — never a rewrite (#624).
 */
function verbatimShortTokenSpan(
  content: string,
  claimText: string,
  maxLength: number,
): string | null {
  const needle = claimText.trim().toLowerCase();
  if (needle === "") return null;
  const boundary = new RegExp(
    // A colon before the claim is a joiner only when both sides are numeric:
    // `5：10`, `5：-5` and `5：.5` are ratios; `温度：5°C` and `5：pH 7` are
    // labels. A numeric start may carry a sign or a leading decimal mark.
    `(?<![\\p{L}\\p{N}])(?<![\\p{N}][.,])(?<!${NUMERIC_JOINERS})` +
      (NUMERIC_CLAIM_START.test(needle) ? `(?<!\\p{N}${COLON_JOINERS})` : "") +
      `${escapeRegExp(needle)}` +
      `(?![\\p{L}\\p{N}]|[.,]\\p{N}|${NUMERIC_JOINERS_OR_COLON}\\p{N})`,
    "u",
  );
  for (const raw of content.split(SENTENCE_BREAK)) {
    const sentence = raw.trim();
    if (sentence === "") continue;
    const at = sentence.toLowerCase().search(boundary);
    if (at >= 0) return window(sentence, at, maxLength);
  }
  return null;
}

/**
 * Pick one verbatim sentence from the fetched content that shares the claim's
 * key terms. The whole point is to store the supporting text, not a URL: a
 * claim is `verified` only when a span supports it. A sentence that does not
 * share enough of the claim returns null, and the claim stays `inferred`.
 *
 * A claim with no indexable token does not skip this step: it falls back to a
 * verbatim, whole-word search, so `pH 7` can be supported by the sentence that
 * states it and still report null when no sentence carries it (#624).
 */
export function extractSupportingSpan(
  content: string,
  claimText: string,
  options: { maxLength?: number } = {},
): string | null {
  const maxLength = options.maxLength ?? 500;
  const claimTokens = words(claimText);
  if (claimTokens.size === 0) {
    return verbatimShortTokenSpan(content, claimText, maxLength);
  }
  const needed = Math.min(2, claimTokens.size);

  let best: string | null = null;
  let bestOverlap = 0;
  for (const raw of content.split(SENTENCE_BREAK)) {
    const sentence = raw.trim();
    if (sentence === "") continue;
    const score = overlap(claimTokens, words(sentence));
    if (score > bestOverlap) {
      bestOverlap = score;
      best = sentence;
    }
  }
  if (best === null || bestOverlap < needed) return null;

  // Never invent text: keep a verbatim window around the first shared term.
  const lower = best.toLowerCase();
  let anchor = 0;
  for (const token of claimTokens) {
    const at = lower.indexOf(token);
    if (at >= 0 && (anchor === 0 || at < anchor)) anchor = at;
  }
  return window(best, anchor, maxLength);
}

export interface AcquireSourceInput {
  claim: Claim;
  adapter: SourceAdapter;
  query: string;
  /** ISO date or date-time; absent means no temporal bound. */
  cutoff?: string | null;
  limit?: number;
  verifier?: ClaimVerifier;
  now?: () => string;
}

/**
 * Why a span-less acquisition is span-less, when the reason is the claim
 * rather than the source. The promoter is frozen, so this names the refusal
 * instead of changing it: "the claim cannot be indexed" and "the source does
 * not carry the claim" must not print the same silence (#624).
 */
export type SpanRefusal = "SOURCE_SPAN_UNSUPPORTED";

export interface AcquireSourceResult {
  claim: Claim;
  source: Source;
  snapshot: ContentSnapshot;
  fetched: FetchedSource;
  candidate: SourceCandidate;
  candidates: SourceCandidate[];
  span: string | null;
  /**
   * `SOURCE_SPAN_UNSUPPORTED` when no span was found *because* the claim text
   * carries no key term of three or more characters, so no sentence can be
   * scored; `null` when a span was found or the content genuinely does not
   * carry a matching sentence.
   */
  span_refusal: SpanRefusal | null;
  attach: AttachSourceResult;
  /** Exactly what was attached, so the application layer can persist it. */
  attachInput: AttachSourceInput;
}

/**
 * The reason a caller reports for a span-less acquisition. A refusal is a
 * property of the claim, so it replaces the promoter's "no source span"
 * instead of being folded into it; without a refusal the promoter's own reason
 * is returned untouched.
 */
export function spanRefusalReason(
  refusal: SpanRefusal | null,
  promotionReason: string,
): string {
  if (refusal === null) return promotionReason;
  return `${refusal}: the claim text has no key term of three or more characters after stopword removal, so no sentence in the fetched content can be scored`;
}

/**
 * Search, fetch, snapshot and attach. A source published after the cutoff, a
 * hash the adapter cannot explain, an empty result or a network failure is a
 * typed refusal; the caller must not persist anything on the error path.
 */
export async function acquireSource(
  input: AcquireSourceInput,
): Promise<AcquireSourceResult> {
  const now = input.now ?? (() => new Date().toISOString());

  let candidates: SourceCandidate[];
  try {
    candidates = await input.adapter.search(input.query, {
      cutoff: input.cutoff ?? null,
      limit: input.limit ?? 5,
    });
  } catch (error) {
    throw new SourceAcquisitionError(
      "SOURCE_ADAPTER_FAILED",
      `${input.adapter.id} search failed: ${message(error)}`,
    );
  }
  if (candidates.length === 0) {
    throw new SourceAcquisitionError(
      "SOURCE_NOT_FOUND",
      `no source matched ${JSON.stringify(input.query)}`,
    );
  }

  const candidate = candidates.find((item) =>
    publishedOnOrBefore(item.published_at, input.cutoff),
  );
  if (!candidate) {
    throw new SourceAcquisitionError(
      "SOURCE_AFTER_CUTOFF",
      cutoffMessage(candidates, input.cutoff),
    );
  }

  let fetched: FetchedSource;
  try {
    fetched = await input.adapter.fetch(candidate, { now: now() });
  } catch (error) {
    throw new SourceAcquisitionError(
      "SOURCE_ADAPTER_FAILED",
      `${input.adapter.id} fetch failed: ${message(error)}`,
    );
  }

  if (!publishedOnOrBefore(fetched.published_at, input.cutoff)) {
    throw new SourceAcquisitionError(
      "SOURCE_AFTER_CUTOFF",
      cutoffMessage([fetched.candidate], input.cutoff),
    );
  }

  const actualHash = hashContent(fetched.content);
  if (fetched.content_hash !== actualHash) {
    throw new SourceAcquisitionError(
      "SOURCE_HASH_MISMATCH",
      `${input.adapter.id} returned content that does not match its hash`,
    );
  }

  const url = fetched.url || candidate.url;
  if (url.trim() === "") {
    throw new SourceAcquisitionError(
      "SOURCE_URL_MISSING",
      `${input.adapter.id} returned no URL for ${candidate.id}; a source is not minted from an id`,
    );
  }

  const title = fetched.title ?? candidate.title;
  const snapshot = createSnapshot({
    content: fetched.content,
    url,
    title,
    fetched_at: fetched.retrieved_at,
  });
  const span = extractSupportingSpan(fetched.content, input.claim.text);
  const spanRefusal: SpanRefusal | null =
    span === null && !hasIndexableTokens(input.claim.text)
      ? "SOURCE_SPAN_UNSUPPORTED"
      : null;
  const attachInput: AttachSourceInput = {
    kind: candidate.kind,
    url,
    title,
    span,
    content: fetched.content,
    accessed_at: fetched.retrieved_at,
    published_at: fetched.published_at,
    license: fetched.license,
    now: now(),
  };
  const attach = await attachClaimSource(
    input.claim,
    attachInput,
    input.verifier ? { verifier: input.verifier } : {},
  );
  if (attach.source.snapshot_hash !== snapshot.hash) {
    throw new SourceAcquisitionError(
      "SOURCE_HASH_MISMATCH",
      "the attach path hashed different bytes than the snapshot",
    );
  }

  return {
    claim: attach.claim,
    source: attach.source,
    snapshot,
    fetched,
    candidate,
    candidates,
    span,
    span_refusal: spanRefusal,
    attach,
    attachInput,
  };
}

function cutoffMessage(
  candidates: readonly SourceCandidate[],
  cutoff: string | null | undefined,
): string {
  const missing = candidates.filter(
    (candidate) => instant(candidate.published_at) === null,
  );
  if (missing.length === candidates.length) {
    return `no candidate has a publication date; cannot prove it predates ${cutoff}`;
  }
  const latest = candidates
    .map((candidate) => candidate.published_at)
    .filter((value): value is string => typeof value === "string")
    .sort()
    .at(-1);
  if (
    latest !== undefined &&
    DATE_ONLY.test(latest) &&
    !/^\d{4}-\d{2}-\d{2}$/.test(latest)
  ) {
    const precision = /^\d{4}$/.test(latest) ? "to the year" : "to the month";
    return `source published at ${latest} (reported ${precision} only) cannot be proven to predate the cutoff ${cutoff}`;
  }
  return `source published at ${latest ?? "an unknown date"} is after the cutoff ${cutoff}`;
}
