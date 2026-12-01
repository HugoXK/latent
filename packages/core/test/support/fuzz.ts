/**
 * Seeded fuzz inputs for the invariant harness.
 *
 * The card forbids a property/fuzz dependency: the generator is an explicit LCG
 * seeded from `LATENT_FUZZ_SEED` (default `1`) and the case list is a pure
 * function of the seed, so two runs of the same seed produce the same digest
 * list byte for byte. `digest` is the first 8 hex of sha256 over the case, which
 * is what a failing run prints.
 */
import { createHash } from "node:crypto";
import type { Entry } from "./invariants.js";

export const DEFAULT_FUZZ_SEED = 1;
export const CASES_PER_ENTRY = 200;

/**
 * A 1 MiB string cannot cross `execve` (Linux caps one argument at 128 KiB), so
 * the CLI entry uses the largest argument the kernel accepts and records why.
 * The other entries carry the full 1 MiB string.
 */
export const OVERSIZED_BYTES = 1024 * 1024;
export const CLI_ARGUMENT_BYTES = 120 * 1024;

export type FuzzKind =
  | "status"
  | "nan"
  | "oversized"
  | "duplicate-url"
  | "concurrent"
  | "garbage";

export const FUZZ_KINDS: readonly FuzzKind[] = [
  "status",
  "nan",
  "oversized",
  "duplicate-url",
  "concurrent",
  "garbage",
];

export interface FuzzCase {
  /** 0-based index in the case list for this entry. */
  index: number;
  kind: FuzzKind;
  /** The payload the driver feeds to the entry. */
  text: string;
}

/** The seed, from `LATENT_FUZZ_SEED`; a malformed value is an error, not a fallback. */
export function fuzzSeed(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.LATENT_FUZZ_SEED;
  if (raw === undefined || raw === "") return DEFAULT_FUZZ_SEED;
  const seed = Number(raw);
  if (!Number.isInteger(seed) || seed < 0) {
    throw new Error(
      `LATENT_FUZZ_SEED must be a non-negative integer, got ${JSON.stringify(raw)}`,
    );
  }
  return seed;
}

/** The LCG: deterministic, explicit, and independent of `Math.random`. */
function next(state: number): number {
  return (Math.imul(state, 1664525) + 1013904223) >>> 0;
}

const GARBAGE_ALPHABET = "abcXYZ019 _-./:|;#@[]{}\"'`\\\n\t\u0001\u00ff\ud83d\ude00";

function garbage(state: { value: number }, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    state.value = next(state.value);
    out += GARBAGE_ALPHABET[state.value % GARBAGE_ALPHABET.length] as string;
  }
  return out;
}

const STATUS_WORDS = [
  "pass",
  "fail",
  "unknown",
  "waived",
  "waive",
  "PASS",
  " pass",
  "pass ",
  "passed",
  "",
  "pass\r\n",
  "pass\u0000",
  "1",
  "NaN",
  "undefined",
  "null",
] as const;

export interface FuzzOptions {
  count?: number;
  /** Per-entry argument ceiling; the CLI passes `CLI_ARGUMENT_BYTES`. */
  oversizedBytes?: number;
}

/**
 * The case list for one entry at one seed. Pure: no clock, no randomness beyond
 * the seed, no environment read.
 */
export function fuzzCases(
  seed: number,
  entry: Entry,
  options: FuzzOptions = {},
): FuzzCase[] {
  const count = options.count ?? CASES_PER_ENTRY;
  const oversizedBytes = options.oversizedBytes ?? OVERSIZED_BYTES;
  const state = { value: (Math.imul(seed, 2654435761) ^ 0x9e3779b9) >>> 0 };
  const cases: FuzzCase[] = [];
  for (let index = 0; index < count; index += 1) {
    const kind = FUZZ_KINDS[index % FUZZ_KINDS.length] as FuzzKind;
    state.value = next(state.value);
    const roll = state.value;
    let text: string;
    switch (kind) {
      case "status": {
        const word = STATUS_WORDS[roll % STATUS_WORDS.length] as string;
        text = word;
        break;
      }
      case "nan":
        text = [Number.NaN, -Number.NaN, Number.POSITIVE_INFINITY][
          roll % 3
        ] as unknown as string;
        break;
      case "oversized":
        text = `${entry}:${index}:`.padEnd(oversizedBytes, "x");
        break;
      case "duplicate-url":
        text = `https://example.invalid/${entry}/${index}#dup`;
        break;
      case "concurrent":
        text = `concurrent-${index}-${roll}`;
        break;
      default:
        text = garbage(state, 1 + (roll % 64));
        break;
    }
    cases.push({ index, kind, text });
  }
  return cases;
}

/** First 8 hex of sha256 over the case identity; the failure fingerprint. */
export function caseDigest(entry: Entry, item: FuzzCase): string {
  return createHash("sha256")
    .update(`${entry}\u0000${item.index}\u0000${item.kind}\u0000${item.text}`)
    .digest("hex")
    .slice(0, 8);
}

/** The digest list a seed produces; two runs must be byte-identical. */
export function digestList(
  seed: number,
  entry: Entry,
  options: FuzzOptions = {},
): string[] {
  return fuzzCases(seed, entry, options).map((item) => caseDigest(entry, item));
}

/**
 * The one failure shape the card asks for:
 * `FUZZ_SEED=<n> case=<i> digest=<sha256 first 8>`.
 */
export function fuzzFailure(
  seed: number,
  entry: Entry,
  item: FuzzCase,
  detail: string,
): Error {
  return new Error(
    `FUZZ_SEED=${seed} case=${item.index} digest=${caseDigest(entry, item)} entry=${entry} kind=${item.kind}: ${detail}`,
  );
}
