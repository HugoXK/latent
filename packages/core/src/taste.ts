import type { Idea } from "./types.js";

/**
 * `#200`: an opt-in taste model over explicit reconstruction decisions.
 *
 * The card asks for personalisation that a person can inspect: a fixed feature
 * order, a declared cold-start policy, deterministic learning and a real
 * opt-out. It is deliberately not a ranker. Learning reads the four explicit
 * decisions `#194` already records (`kept`/`edited`/`deleted`; `accepted` is a
 * conversion, not a taste signal), and the weights are a pure function of those
 * rows, so two runs over the same rows answer the same bytes.
 *
 * Nothing here is persisted in a new table. Weights are recomputed from the
 * `reconstruction.*` events the store already appends, and each recomputation
 * leaves one `taste.learned` audit event through the same append path.
 */

/** The feature order is part of the contract; `explain()` never reorders. */
export const TASTE_FEATURES = [
  "evidence",
  "specificity",
  "hedging",
  "brevity",
] as const;

export type TasteFeature = (typeof TASTE_FEATURES)[number];

/** The three decisions that carry taste. `accept` is a conversion, not a taste. */
export type TasteSignal = "keep" | "edit" | "delete";

/** The declared cold-start policy: no preference, a coin-flip score. */
export const TASTE_DEFAULT_SCORE = 0.5;

/** How much one signal counts; an edit is a keep the person had to repair. */
const SIGN_WEIGHT: Record<TasteSignal, number> = {
  keep: 1,
  edit: 0.5,
  delete: -1,
};

/**
 * Lexicons, not a model: a word a reader can check. They are small on purpose —
 * a feature whose contribution cannot be explained from the text is not one
 * this module is allowed to learn from.
 */
const EVIDENCE_CUES: ReadonlySet<string> = new Set([
  "measured",
  "measure",
  "data",
  "dataset",
  "observed",
  "observation",
  "experiment",
  "study",
  "source",
  "reported",
  "result",
  "results",
  "because",
  "cited",
]);

const HEDGE_CUES: ReadonlySet<string> = new Set([
  "may",
  "might",
  "could",
  "perhaps",
  "possibly",
  "likely",
  "probably",
  "seems",
  "appears",
]);

export type TasteWeights = Record<TasteFeature, number>;

export interface TasteFeatureRow {
  name: TasteFeature;
  weight: number;
  contribution: number;
}

export interface TasteExplanation {
  disabled: boolean;
  features: TasteFeatureRow[];
  score: number | null;
  reason: string;
}

export interface TasteShow {
  enabled: boolean;
  features: Array<{ name: TasteFeature; weight: number }>;
  samples: number;
}

export interface StoredTasteEvent {
  id: string;
  at: string;
  type: string;
  subject: string;
  data: unknown;
}

/**
 * The slice of the store the model needs. `appendEvent` is the store's own
 * signature (`#200` AC6: the existing append path, no new table) and
 * `listEvents` is how the weights are recomputed on every read.
 */
export interface TasteStore {
  appendEvent(
    type: string,
    subject: string,
    ownerId: string,
    data?: unknown,
    at?: string,
  ): string;
  listEvents(ownerId: string): readonly StoredTasteEvent[];
  getIdea(id: string, ownerId: string): Idea | null;
}

export type TasteErrorCode = "TASTE_DISABLED" | "TASTE_UNKNOWN_SIGNAL";

export class TasteError extends Error {
  readonly code: TasteErrorCode;
  readonly status: number;

  constructor(code: TasteErrorCode, message: string) {
    super(message);
    this.name = "TasteError";
    this.code = code;
    this.status = code === "TASTE_DISABLED" ? 409 : 422;
  }
}

/** `reconstruction.*` event type to taste signal; the names are `#194`'s. */
export const TASTE_EVENT_SIGNALS: Readonly<Record<string, TasteSignal>> = {
  "reconstruction.kept": "keep",
  "reconstruction.edited": "edit",
  "reconstruction.deleted": "delete",
};

/** Fixed-precision arithmetic keeps two runs byte-identical, including `-0`. */
function round4(value: number): number {
  const rounded = Math.round(value * 10000) / 10000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function clamp(value: number, low: number, high: number): number {
  return value < low ? low : value > high ? high : value;
}

/**
 * The one feature extractor. Word counts are normalised to `[0, 1]` so a long
 * statement is not "more evidence" than a short one.
 */
export function extractFeatures(text: string): TasteWeights {
  const tokens = text.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) ?? [];
  if (tokens.length === 0) {
    return { evidence: 0, specificity: 0, hedging: 0, brevity: 0 };
  }
  let evidence = 0;
  let hedging = 0;
  let numeric = 0;
  for (const token of tokens) {
    if (EVIDENCE_CUES.has(token)) evidence += 1;
    if (HEDGE_CUES.has(token)) hedging += 1;
    if (/\d/.test(token)) numeric += 1;
  }
  return {
    // A density, not a count: padding a sentence must not make it look better
    // evidenced, which is the per-word normalisation the card asks for.
    evidence: round4(Math.min(1, evidence / Math.max(1, tokens.length / 20))),
    specificity: round4(Math.min(1, numeric / 3)),
    hedging: round4(Math.min(1, hedging / 3)),
    brevity: round4(Math.max(0, 1 - tokens.length / 40)),
  };
}

/**
 * Weights are the mean signed feature vector, clamped to `[-1, 1]`. There is no
 * random initialisation, no clock and no iteration order beyond the signal
 * list, which is why the same signals always produce the same weights.
 */
export function learnWeights(
  signals: ReadonlyArray<{ signal: TasteSignal; text: string }>,
): TasteWeights {
  const acc: TasteWeights = { evidence: 0, specificity: 0, hedging: 0, brevity: 0 };
  for (const entry of signals) {
    const features = extractFeatures(entry.text);
    const sign = SIGN_WEIGHT[entry.signal];
    for (const name of TASTE_FEATURES) acc[name] += sign * features[name];
  }
  const divisor = Math.max(1, signals.length);
  const weights = {} as TasteWeights;
  for (const name of TASTE_FEATURES) {
    weights[name] = round4(clamp(acc[name] / divisor, -1, 1));
  }
  return weights;
}

export interface TasteModelOptions {
  store: TasteStore;
  ownerId: string;
  /** `LATENT_TASTE=off` disables learning regardless of the stored marker. */
  env?: Record<string, string | undefined>;
  now?: () => Date;
}

/**
 * An event-sourced preference model. Every read rebuilds the state from the
 * owner's events: the last `taste.cleared` is the baseline, the last
 * `taste.enabled`/`taste.disabled` decides whether leaning is on, and the
 * `reconstruction.*` events after the baseline are the samples.
 */
export class TasteModel {
  readonly #store: TasteStore;
  readonly #ownerId: string;
  readonly #env: Record<string, string | undefined>;
  readonly #now: () => Date;

  constructor(options: TasteModelOptions) {
    this.#store = options.store;
    this.#ownerId = options.ownerId;
    this.#env = options.env ?? {};
    this.#now = options.now ?? (() => new Date());
  }

  #at(): string {
    return this.#now().toISOString();
  }

  /** Ordered by instant, ties broken by id so the fold is total. */
  #events(): StoredTasteEvent[] {
    return [...this.#store.listEvents(this.#ownerId)].sort((a, b) =>
      a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
  }

  #state(): { enabled: boolean; weights: TasteWeights; samples: number } {
    const events = this.#events();
    let baseline = -1;
    let enabled = true;
    for (let index = 0; index < events.length; index += 1) {
      const type = events[index]!.type;
      if (type === "taste.cleared") {
        // Clearing moves the window; it does not switch a disabled model on.
        baseline = index;
      } else if (type === "taste.disabled") {
        enabled = false;
      } else if (type === "taste.enabled") {
        // Enabling starts a fresh window: the decisions made while the model
        // was off were not opted in, so they are never learned retroactively.
        enabled = true;
        baseline = index;
      }
    }
    if (this.#env.LATENT_TASTE === "off") enabled = false;

    const signals: Array<{ signal: TasteSignal; text: string }> = [];
    for (const event of events.slice(baseline + 1)) {
      const signal = TASTE_EVENT_SIGNALS[event.type];
      if (signal === undefined) continue;
      const text = this.#signalText(event);
      if (text === null) continue;
      signals.push({ signal, text });
    }
    return { enabled, weights: learnWeights(signals), samples: signals.length };
  }

  /**
   * The statement a signal judged. A signal whose idea or variant no longer
   * resolves is skipped rather than guessed: a missing row is not evidence of a
   * preference, and inventing text would make `explain()` lie.
   */
  #signalText(event: StoredTasteEvent): string | null {
    const data = event.data as { idea_id?: unknown; variant?: unknown } | null;
    if (!data || typeof data.idea_id !== "string" || typeof data.variant !== "string") {
      return null;
    }
    const idea = this.#store.getIdea(data.idea_id, this.#ownerId);
    if (!idea) return null;
    const hypothesis = idea.hypotheses.find((h) => h.variant === data.variant);
    return hypothesis?.statement ?? null;
  }

  /** The three numbers `latent taste show` prints; byte-stable by construction. */
  show(): TasteShow {
    const state = this.#state();
    if (!state.enabled) return { enabled: false, features: [], samples: 0 };
    return {
      enabled: true,
      features: TASTE_FEATURES.map((name) => ({ name, weight: state.weights[name] })),
      samples: state.samples,
    };
  }

  /**
   * `#200` AC1/AC2: fixed order, a null score while disabled, and a named
   * cold-start reason instead of a bare 0.5.
   */
  explain(text: string): TasteExplanation {
    const state = this.#state();
    if (!state.enabled) {
      return { disabled: true, features: [], score: null, reason: "taste disabled" };
    }
    const features = extractFeatures(text);
    const rows = TASTE_FEATURES.map((name) => ({
      name,
      weight: state.weights[name],
      contribution: round4(state.weights[name] * features[name]),
    }));
    const contributed = rows.reduce((sum, row) => sum + row.contribution, 0);
    return {
      disabled: false,
      features: rows,
      score: round4(clamp(TASTE_DEFAULT_SCORE + contributed, 0, 1)),
      reason:
        state.samples === 0
          ? "cold-start default"
          : `learned from ${state.samples} signals`,
    };
  }

  /**
   * Record that one decision has been made. The caller appends the
   * `reconstruction.*` event first; this recomputes the weights from the rows
   * the store now holds and leaves one `taste.learned` audit event.
   *
   * Disabled is a real opt-out: it writes nothing at all (`AC4`), so a test can
   * assert zero writes rather than a silent no-op on the weights.
   */
  record(input: {
    idea_id: string;
    variant: string;
    signal: TasteSignal;
  }): { learned: boolean; samples: number; reason?: string } {
    const state = this.#state();
    if (!state.enabled) {
      return { learned: false, samples: state.samples, reason: "taste disabled" };
    }
    // A signal with no resolvable text would not change a weight; appending a
    // `taste.learned` row for it would claim a learning step that did not happen.
    const idea = this.#store.getIdea(input.idea_id, this.#ownerId);
    const hypothesis = idea?.hypotheses.find((h) => h.variant === input.variant);
    if (!hypothesis) {
      throw new TasteError(
        "TASTE_UNKNOWN_SIGNAL",
        `variant "${input.variant}" of idea ${input.idea_id} is not a hypothesis`,
      );
    }
    const at = this.#at();
    this.#store.appendEvent(
      "taste.learned",
      input.idea_id,
      this.#ownerId,
      { idea_id: input.idea_id, variant: input.variant, signal: input.signal, samples: state.samples, weights: state.weights },
      at,
    );
    return { learned: true, samples: state.samples };
  }

  /** Clear empties the learned window; the next `show` is the cold-start output. */
  clear(): { cleared: true } {
    this.#store.appendEvent("taste.cleared", this.#ownerId, this.#ownerId, {}, this.#at());
    return { cleared: true };
  }

  /**
   * The stored marker. This is a control write, so it is allowed while
   * disabled: otherwise an operator who set `LATENT_TASTE=off` could not record
   * that the preference is off for the next process.
   */
  disable(): { enabled: false } {
    this.#store.appendEvent("taste.disabled", this.#ownerId, this.#ownerId, {}, this.#at());
    return { enabled: false };
  }

  enable(): { enabled: true } {
    this.#store.appendEvent("taste.enabled", this.#ownerId, this.#ownerId, {}, this.#at());
    return { enabled: true };
  }

  /** True unless `LATENT_TASTE=off` or the last stored marker disabled it. */
  enabled(): boolean {
    return this.#state().enabled;
  }
}
