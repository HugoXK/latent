import type { ConstraintState } from "./constraints.js";
import type * as GeneratedSchemas from "./generated/schemas.js";
import type { Fragment, SourceKind } from "./types.js";

export interface ReconstructInput {
  fragment: Fragment;
  verticalId: string;
  constraints?: ConstraintState;
  now?: string;
  /**
   * Spend is accounted per job. Callers that run several reconstructions for
   * one unit of work pass the same id so a cap applies across them; when it is
   * absent the fragment id identifies the job.
   */
  jobId?: string;
}

// The wire contract comes from the canonical schema
// (`data/schemas/reconstruct-output.schema.json`); these aliases are the only
// hand-written names left, so a schema edit that widens or narrows the contract
// reaches the parser without a second definition to keep in sync.
export type ReconstructHypothesis =
  GeneratedSchemas.ReconstructOutputHypothesis;

export type ReconstructAssumption =
  GeneratedSchemas.ReconstructOutputAssumption;

export type ReconstructClaim = GeneratedSchemas.ReconstructOutputClaim;

export type ReconstructQuestion = GeneratedSchemas.ReconstructOutputQuestion;

export type ReconstructOutput = GeneratedSchemas.ReconstructOutput;

export interface Reconstructor {
  reconstruct(input: ReconstructInput): Promise<ReconstructOutput>;
}

export interface ModelProvider {
  complete(input: { prompt: string; system?: string }): Promise<{ text: string }>;
  embed(input: string[]): Promise<number[][]>;
}

export interface SearchHit {
  id: string;
  title: string;
  url: string;
  snippet: string;
}

export interface SearchProvider {
  search(query: string, limit?: number): Promise<SearchHit[]>;
}

/** What a local transcriber or OCR reads: one file, no network (#190). */
export interface MediaInput {
  path: string;
}

/**
 * Text recovered from a local file. `model` is the binary's own version string,
 * so provenance records what produced the text rather than guessing (#190 B2).
 */
export interface Transcript {
  text: string;
  language: string | null;
  model: string;
}

/** Local speech-to-text. No implementation in this package may call a network. */
export interface Transcriber {
  transcribe(input: MediaInput): Promise<Transcript>;
}

/** Local optical character recognition over an image or a sketch. */
export interface Ocr {
  ocr(input: MediaInput): Promise<Transcript>;
}

export interface AgentRuntime {
  schedule(job: { id: string; kind: string; payload: unknown }): Promise<{ ref: string }>;
  cancel(ref: string): Promise<void>;
}

/**
 * One model call, priced. `cost_cny` is what the call was charged at the
 * configured unit prices; zero means unpriced, not free (`usage.unpriced`).
 */
/** How a priced model response ended; every returned response is metered. */
export type UsageOutcome = "accepted" | "rejected" | "truncated";

export interface UsageRecord {
  job_id: string;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  cost_cny: number;
  at: string;
  /** Accepted output, a rejected response, or a `finish_reason: "length"` cut. */
  outcome: UsageOutcome;
  /**
   * The host the call reached, never the full URL: a URL can carry a query
   * string and a key. Absent on a record written before #180, which the store
   * backfills as `unknown`. `Store.record()` rejects a value that is empty or
   * contains `/`, `?`, `#`, `@` or whitespace, so a URL cannot be stored here
   * by accident.
   */
  provider_host?: string;
  /**
   * The sampling seed sent with the request; absent means it was not recorded.
   * `Store.record()` rejects a non-integer, since a fractional seed cannot be
   * the seed the provider was sent.
   */
  seed?: number | null;
}

export interface UsageTotals {
  calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  cost_cny: number;
}

/**
 * One stored usage row (#180): the priced call plus the identity it was made
 * against. `provider_host` is `unknown` and `seed` is null for a row written
 * before those columns existed — "not recorded", never a guessed value.
 */
export interface UsageRow {
  id: string;
  job_id: string;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  cost_cny: number;
  at: string;
  outcome: UsageOutcome;
  provider_host: string;
  seed: number | null;
}

export interface UsageQuery {
  jobId?: string;
  /** UTC calendar day, `YYYY-MM-DD`, matching the `at` prefix. */
  day?: string;
}

export interface UsageMeter {
  record(usage: UsageRecord): void | Promise<void>;
  totals(query?: UsageQuery): UsageTotals | Promise<UsageTotals>;
}

/** The subset of the store the adapter needs to leave an audit trail. */
export interface EventSink {
  appendEvent(type: string, subject: string, data?: unknown, at?: string): string;
}

export interface Calibrator {
  record(prediction: { id: string; confidence: number }, outcome: { id: string; value: boolean }): Promise<void>;
}

/** How a source search is bounded. An absent cutoff means "no temporal bound". */
export interface SourceSearchOptions {
  /** An ISO date or date-time. A candidate published after it must not be used. */
  cutoff?: string | null;
  limit?: number;
}

/** One search result before the adapter fetches it. */
export interface SourceCandidate {
  /** Adapter-scoped id; stable enough to fetch the candidate again. */
  id: string;
  /** The real URL the adapter returned, or `""` when it returned none. */
  url: string;
  title: string;
  kind: SourceKind;
  /** ISO date or date-time, or null when the adapter could not determine one. */
  published_at: string | null;
}

/**
 * The fetched bytes behind a candidate. `content` is what the span is drawn
 * from; `content_hash` is the hash of exactly those bytes, so a caller can
 * refuse a response the adapter altered after hashing.
 */
export interface FetchedSource {
  candidate: SourceCandidate;
  content: string;
  url: string;
  title: string | null;
  published_at: string | null;
  retrieved_at: string;
  license: string | null;
  content_hash: string;
}

/**
 * The external-acquisition port (#573). One port, not one vendor: a fixture
 * adapter is deterministic and offline, a live adapter calls one API behind an
 * explicit opt-in. An implementation must fail closed — a network error is a
 * refusal, never a fabricated source.
 */
export interface SourceAdapter {
  readonly id: string;
  search(query: string, options?: SourceSearchOptions): Promise<SourceCandidate[]>;
  fetch(candidate: SourceCandidate, options?: { now?: string }): Promise<FetchedSource>;
}

/** An evolvable prompt, skill, harness or template: a named set of files. */
export interface Artifact {
  id: string;
  /** Repository-relative POSIX paths; the guard refuses frozen ones. */
  files: readonly { path: string; content: string }[];
}

/**
 * Examples for proposals or evaluation. An `evaluate` caller passes a held-out
 * dataset rather than the one it proposed from; the port cannot prove the split.
 */
export interface Dataset {
  id: string;
  examples: readonly { id: string; input: string; expected: string }[];
}

/**
 * A proposed replacement for an artifact (#783). `files` is the whole candidate,
 * not a patch, so `evaluate` can judge it without the base artifact.
 */
export interface Candidate {
  id: string;
  artifactId: string;
  files: Artifact["files"];
  rationale?: string;
}

/**
 * A held-out evaluation. `passed` is true only after positive held-out evidence;
 * `score` is null when the evaluator could not produce one.
 */
export interface Evaluation {
  candidateId: string;
  datasetId: string;
  passed: boolean;
  score: number | null;
  reason: string;
}

/**
 * The evolution port (#783): propose candidates from examples, then judge each
 * against a held-out dataset. Implementations must refuse frozen-path candidates
 * before evaluation.
 */
export interface Evolver {
  propose(artifact: Artifact, dataset: Dataset): Promise<Candidate[]>;
  evaluate(candidate: Candidate, holdout: Dataset): Promise<Evaluation>;
}
