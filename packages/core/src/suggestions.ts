import { newId } from "./ids.js";
import type { PrincipalKind } from "./principal.js";

/**
 * Suggestions are the data structure behind "a model proposes, a human decides"
 * (#201). Before this module that principle lived in prose: `grep -rn
 * "suggestion" packages` returned nothing, so nothing stopped a model principal
 * from accepting its own proposal and nothing recorded who decided what.
 *
 * `PrincipalRef` is the narrow part of the API's `Principal` (`#164`) that the
 * suggestion state machine needs: an id and a kind. A full `Principal` is
 * assignable to it, so the local shape did collapse into the identity model when
 * it landed, as `docs/decisions/0061-suggestion-state-machine.md` said it would.
 * See `docs/decisions/0076-local-api-principal.md`.
 */
export interface PrincipalRef {
  id: string;
  kind: PrincipalKind;
}

export type SuggestionStatus = "proposed" | "accepted" | "rejected" | "withdrawn";

/** The three decisions a suggestion can be moved to. */
export type SuggestionDecision = "accepted" | "rejected" | "withdrawn";

export type SuggestionEventType =
  | "suggestion.proposed"
  | "suggestion.accepted"
  | "suggestion.rejected"
  | "suggestion.withdrawn"
  | "suggestion.edited";

/** A field-level before/after record; there is no write path without one. */
export type SuggestionDiff = Record<string, { from: unknown; to: unknown }>;

export interface Suggestion {
  id: string;
  idea_id: string;
  /** Free-form tag the proposer chose ("hypothesis", "claim", …). */
  kind: string;
  payload: Record<string, unknown>;
  status: SuggestionStatus;
  proposed_by: string;
  /** Null until a human decides; a model may withdraw, it may not decide. */
  decided_by: string | null;
  decided_at: string | null;
  edit_diff?: SuggestionDiff;
  created_at: string;
  updated_at: string;
}

/** A row as storage hands it back: `status` is a raw string until it is checked. */
export type StoredSuggestion = Omit<Suggestion, "status"> & { status: string };

export interface SuggestionAuditEvent {
  type: SuggestionEventType;
  suggestion_id: string;
  idea_id: string;
  principal_id: string;
  principal_kind: PrincipalRef["kind"];
  at: string;
  edit_diff?: SuggestionDiff;
}

export type SuggestionErrorCode =
  | "HUMAN_REQUIRED"
  | "SUGGESTION_INVALID_TRANSITION"
  | "SUGGESTION_NOT_FOUND"
  | "SUGGESTION_NO_CHANGE"
  | "NOT_PROPOSAL_AUTHOR";

export class SuggestionError extends Error {
  readonly code: SuggestionErrorCode;
  readonly status: number;

  constructor(code: SuggestionErrorCode, message: string) {
    super(message);
    this.name = "SuggestionError";
    this.code = code;
    // 403 for the human check, 404 for a missing row, 409 for a state conflict.
    this.status =
      code === "HUMAN_REQUIRED" ? 403 : code === "SUGGESTION_NOT_FOUND" ? 404 : 409;
  }
}

/**
 * The legal edges, and only these four: a proposal is decided once, and an
 * accepted suggestion can still be withdrawn but never re-decided. Keeping the
 * table data (rather than a `switch`) is what lets the illegal edges be tested as
 * a set instead of one case at a time.
 */
export const SUGGESTION_TRANSITIONS: Readonly<
  Record<SuggestionStatus, readonly SuggestionStatus[]>
> = {
  proposed: ["accepted", "rejected", "withdrawn"],
  accepted: ["withdrawn"],
  rejected: [],
  withdrawn: [],
};

/** Decisions a model principal may never take, whatever the current status. */
const HUMAN_DECISIONS: ReadonlySet<SuggestionDecision> = new Set([
  "accepted",
  "rejected",
]);

export interface SuggestionBookOptions {
  appendEvent: (event: SuggestionAuditEvent) => void;
  now?: () => Date;
  /** Injected for deterministic ids in tests; defaults to `newId("sug")`. */
  idFactory?: () => string;
  /**
   * Rows already in the store, or restored from storage on a restart; seeding
   * emits no audit event. The book is in memory, so a server that builds a
   * fresh one on restart must hand the persisted rows back or it answers an
   * empty list and `404` on decide (#447 finding 1).
   */
  initial?: readonly StoredSuggestion[];
}

/**
 * An in-memory book of suggestions whose every transition writes an audit event
 * through `appendEvent`. Persistence (#201 AC5's `suggestions` table) wraps this
 * rather than reimplementing the rules, so the API and the CLI cannot disagree
 * about who may accept.
 */
export class SuggestionBook {
  readonly #suggestions = new Map<string, Suggestion>();
  readonly #appendEvent: (event: SuggestionAuditEvent) => void;
  readonly #now: () => Date;
  readonly #idFactory: () => string;

  constructor(options: SuggestionBookOptions) {
    this.#appendEvent = options.appendEvent;
    this.#now = options.now ?? (() => new Date());
    this.#idFactory = options.idFactory ?? (() => newId("sug"));
    for (const row of options.initial ?? []) {
      // Storage is untyped text: a row whose status is not one of the four is a
      // corrupt table, not a suggestion we can honour.
      const status = row.status as SuggestionStatus;
      if (!(status in SUGGESTION_TRANSITIONS)) {
        throw new SuggestionError("SUGGESTION_INVALID_TRANSITION", `stored status ${row.status}`);
      }
      const { edit_diff, ...rest } = row;
      this.#suggestions.set(row.id, structuredClone(edit_diff ? { ...rest, status, edit_diff } : { ...rest, status }));
    }
  }

  #at(): string {
    return this.#now().toISOString();
  }

  #require(id: string): Suggestion {
    const suggestion = this.#suggestions.get(id);
    if (!suggestion) {
      throw new SuggestionError("SUGGESTION_NOT_FOUND", `no suggestion ${id}`);
    }
    return suggestion;
  }

  #emit(
    type: SuggestionEventType,
    suggestion: Suggestion,
    principal: PrincipalRef,
    at: string,
    editDiff?: SuggestionDiff,
  ): void {
    const event: SuggestionAuditEvent = {
      type,
      suggestion_id: suggestion.id,
      idea_id: suggestion.idea_id,
      principal_id: principal.id,
      principal_kind: principal.kind,
      at,
    };
    if (editDiff) event.edit_diff = editDiff;
    this.#appendEvent(event);
  }

  /** A model or a human proposes; only a model's proposal can be withdrawn by it. */
  propose(input: {
    idea_id: string;
    kind: string;
    payload: Record<string, unknown>;
    principal: PrincipalRef;
  }): Suggestion {
    const at = this.#at();
    const suggestion: Suggestion = {
      id: this.#idFactory(),
      idea_id: input.idea_id,
      kind: input.kind,
      payload: structuredClone(input.payload),
      status: "proposed",
      proposed_by: input.principal.id,
      decided_by: null,
      decided_at: null,
      created_at: at,
      updated_at: at,
    };
    this.#suggestions.set(suggestion.id, suggestion);
    this.#emit("suggestion.proposed", suggestion, input.principal, at);
    return structuredClone(suggestion);
  }

  /**
   * Move a suggestion to `accepted`, `rejected` or `withdrawn`.
   *
   * Authorization is checked before state: a model asking to accept gets
   * `HUMAN_REQUIRED` even when the edge it asked for was illegal anyway,
   * because "you may not decide this" is the answer that must not depend on the
   * row's current status.
   */
  decide(
    id: string,
    decision: SuggestionDecision,
    principal: PrincipalRef,
  ): Suggestion {
    const suggestion = this.#require(id);
    if (HUMAN_DECISIONS.has(decision) && principal.kind !== "human") {
      throw new SuggestionError(
        "HUMAN_REQUIRED",
        `${decision} requires a human principal, got ${principal.kind} ${principal.id}`,
      );
    }
    // A model may withdraw its own proposal, not someone else's and not an
    // accepted one — both of those are human acts.
    if (decision === "withdrawn" && principal.kind !== "human") {
      if (suggestion.proposed_by !== principal.id || suggestion.status !== "proposed") {
        throw new SuggestionError(
          "HUMAN_REQUIRED",
          "a model may only withdraw its own open proposal",
        );
      }
    }
    const allowed = SUGGESTION_TRANSITIONS[suggestion.status];
    if (!allowed.includes(decision)) {
      throw new SuggestionError(
        "SUGGESTION_INVALID_TRANSITION",
        `cannot move a ${suggestion.status} suggestion to ${decision}`,
      );
    }
    const at = this.#at();
    // The audit event is written before the row: if the log throws, the
    // decision did not happen. The event is built from id/idea_id/principal/at
    // only, so appending it first cannot record the wrong state.
    this.#emit(`suggestion.${decision}` as SuggestionEventType, suggestion, principal, at);
    suggestion.status = decision;
    suggestion.decided_by = principal.id;
    suggestion.decided_at = at;
    suggestion.updated_at = at;
    return structuredClone(suggestion);
  }

  /**
   * Edit a proposal's payload, recording exactly which fields changed.
   *
   * Editing to the same content is refused rather than written: a no-op write
   * would add an `suggestion.edited` event that claims something happened.
   */
  edit(
    id: string,
    payload: Record<string, unknown>,
    principal: PrincipalRef,
  ): Suggestion {
    const suggestion = this.#require(id);
    if (SUGGESTION_TRANSITIONS[suggestion.status].length === 0 || suggestion.status !== "proposed") {
      throw new SuggestionError(
        "SUGGESTION_INVALID_TRANSITION",
        `a ${suggestion.status} suggestion cannot be edited`,
      );
    }
    // A model may edit only what it proposed: a human body rewritten by a model
    // and then accepted reads like consent to text the human never wrote (#480).
    // Humans keep editing model drafts — that is a normal pre-decision act — and
    // a human may also edit another human's body: `Suggestion` stores no author
    // kind, so refusing that row would refuse the draft case too. Ids are
    // compared verbatim; `propose()` copies `principal.id` unchanged and there
    // is no normalisation layer, so an id that differs in case is another id.
    if (principal.kind !== "human" && suggestion.proposed_by !== principal.id) {
      throw new SuggestionError(
        "NOT_PROPOSAL_AUTHOR",
        `${principal.kind} ${principal.id} may not edit a proposal written by ${suggestion.proposed_by}`,
      );
    }
    const diff: SuggestionDiff = {};
    const fields = new Set([...Object.keys(suggestion.payload), ...Object.keys(payload)]);
    for (const field of fields) {
      const before = suggestion.payload[field];
      const after = payload[field];
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      diff[field] = { from: before, to: after };
    }
    if (Object.keys(diff).length === 0) {
      throw new SuggestionError("SUGGESTION_NO_CHANGE", `edit of ${id} changes nothing`);
    }
    const at = this.#at();
    suggestion.payload = structuredClone(payload);
    // The row keeps the latest diff; the event log keeps every edit, and that is
    // where history is read from. Dropping the earlier diffs here is deliberate.
    suggestion.edit_diff = diff;
    suggestion.updated_at = at;
    this.#emit("suggestion.edited", suggestion, principal, at, diff);
    return structuredClone(suggestion);
  }

  get(id: string): Suggestion | undefined {
    const suggestion = this.#suggestions.get(id);
    return suggestion ? structuredClone(suggestion) : undefined;
  }

  list(ideaId?: string): Suggestion[] {
    return [...this.#suggestions.values()]
      .filter((suggestion) => ideaId === undefined || suggestion.idea_id === ideaId)
      .map((suggestion) => structuredClone(suggestion));
  }
}
