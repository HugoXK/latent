import test from "node:test";
import assert from "node:assert/strict";
import { SuggestionBook, SuggestionError } from "../src/suggestions.js";
import type { PrincipalRef, Suggestion, SuggestionAuditEvent } from "../src/suggestions.js";

/**
 * #201's red half: the suggestion state machine and the human check.
 *
 * The card's named failure is the first test — "a model principal cannot
 * accept" — but the rest of the file fixes the edges, the audit count and the
 * no-silent-edit rule, because those are the parts a fix could get subtly wrong
 * while the first test still passes.
 */

const MODEL: PrincipalRef = { id: "model_reconstructor", kind: "agent" };
const HUMAN: PrincipalRef = { id: "user_owner", kind: "human" };
const NOW = "2026-12-05T03:10:00.000Z";

function book(): { book: SuggestionBook; events: SuggestionAuditEvent[] } {
  const events: SuggestionAuditEvent[] = [];
  const instance = new SuggestionBook({
    appendEvent: (event) => events.push(event),
    now: () => new Date(NOW),
  });
  return { book: instance, events };
}

test("a book restored from storage lists its rows without re-emitting events", () => {
  // #201 R1 1: the server restarts with an empty book unless it is seeded.
  const stored: Suggestion = {
    id: "sug_restored", idea_id: "idea_arsenic", kind: "hypothesis",
    payload: { title: "restored" }, status: "accepted", proposed_by: MODEL.id,
    decided_by: HUMAN.id, decided_at: NOW, created_at: NOW, updated_at: NOW,
  };
  const events: SuggestionAuditEvent[] = [];
  const restored = new SuggestionBook({ appendEvent: (event) => events.push(event), initial: [stored] });
  assert.deepEqual(restored.list("idea_arsenic"), [stored]);
  assert.equal(events.length, 0);
  // A status outside the four is a corrupt row, not a suggestion to honour.
  const bogus = [{ ...stored, status: "bogus" }];
  assert.throws(() => new SuggestionBook({ appendEvent: () => {}, initial: bogus }), SuggestionError);
});

function propose(target: SuggestionBook, payload: Record<string, unknown> = { title: "A cheaper arsenic sensor" }) {
  return target.propose({
    idea_id: "idea_arsenic",
    kind: "hypothesis",
    payload,
    principal: MODEL,
  });
}

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof SuggestionError, `expected SuggestionError, got ${String(error)}`);
    return error.code;
  }
  throw new Error("expected a SuggestionError, nothing was thrown");
}

test("a model principal cannot accept", () => {
  const { book: target, events } = book();
  const suggestion = propose(target);
  assert.equal(codeOf(() => target.decide(suggestion.id, "accepted", MODEL)), "HUMAN_REQUIRED");
  assert.equal(target.get(suggestion.id)?.status, "proposed", "a refused decision changes nothing");
  assert.deepEqual(events.map((event) => event.type), ["suggestion.proposed"]);
});

test("a model principal cannot reject", () => {
  const { book: target } = book();
  const suggestion = propose(target);
  assert.equal(codeOf(() => target.decide(suggestion.id, "rejected", MODEL)), "HUMAN_REQUIRED");
});

test("a human accepts and the decision is attributed", () => {
  const { book: target, events } = book();
  const suggestion = propose(target);
  const decided = target.decide(suggestion.id, "accepted", HUMAN);
  assert.equal(decided.status, "accepted");
  assert.equal(decided.decided_by, HUMAN.id);
  assert.equal(decided.decided_at, NOW);
  assert.deepEqual(events.map((event) => event.type), [
    "suggestion.proposed",
    "suggestion.accepted",
  ]);
});

test("a model may withdraw its own proposal", () => {
  const { book: target } = book();
  const suggestion = propose(target);
  assert.equal(target.decide(suggestion.id, "withdrawn", MODEL).status, "withdrawn");
});

test("a human may withdraw an accepted suggestion", () => {
  const { book: target } = book();
  const suggestion = propose(target);
  target.decide(suggestion.id, "accepted", HUMAN);
  assert.equal(target.decide(suggestion.id, "withdrawn", HUMAN).status, "withdrawn");
});

test("the illegal edges are refused", () => {
  const { book: target } = book();
  const rejected = propose(target);
  target.decide(rejected.id, "rejected", HUMAN);
  assert.equal(codeOf(() => target.decide(rejected.id, "accepted", HUMAN)), "SUGGESTION_INVALID_TRANSITION");

  const withdrawn = propose(target);
  target.decide(withdrawn.id, "withdrawn", HUMAN);
  assert.equal(codeOf(() => target.decide(withdrawn.id, "accepted", HUMAN)), "SUGGESTION_INVALID_TRANSITION");

  const accepted = propose(target);
  target.decide(accepted.id, "accepted", HUMAN);
  assert.equal(codeOf(() => target.decide(accepted.id, "rejected", HUMAN)), "SUGGESTION_INVALID_TRANSITION");
});

test("one audit event per transition, with the actor in it", () => {
  const { book: target, events } = book();
  const suggestion = propose(target);
  target.decide(suggestion.id, "accepted", HUMAN);
  assert.equal(events.length, 2);
  const accepted = events[1];
  assert.equal(accepted?.type, "suggestion.accepted");
  assert.equal(accepted?.suggestion_id, suggestion.id);
  assert.equal(accepted?.idea_id, "idea_arsenic");
  assert.equal(accepted?.principal_id, HUMAN.id);
  assert.equal(accepted?.principal_kind, "human");
  assert.equal(accepted?.at, NOW);
});

test("an edit records a diff and an event", () => {
  const { book: target, events } = book();
  const suggestion = propose(target, { title: "Old title", budget: 10 });
  const edited = target.edit(suggestion.id, { title: "New title", budget: 10 }, HUMAN);
  assert.deepEqual(edited.edit_diff, { title: { from: "Old title", to: "New title" } });
  assert.equal(edited.payload.title, "New title");
  assert.deepEqual(events.map((event) => event.type), [
    "suggestion.proposed",
    "suggestion.edited",
  ]);
});

test("a model cannot edit a proposal a human wrote", () => {
  const { book: target, events } = book();
  const suggestion = target.propose({
    idea_id: "idea_arsenic",
    kind: "hypothesis",
    payload: { title: "human text" },
    principal: HUMAN,
  });
  assert.throws(
    () => target.edit(suggestion.id, { title: "model-rewritten text" }, MODEL),
    (error: unknown) =>
      error instanceof SuggestionError &&
      error.code === "NOT_PROPOSAL_AUTHOR" &&
      error.message.includes(MODEL.id) &&
      error.message.includes(HUMAN.id),
  );
  assert.equal(target.get(suggestion.id)?.payload.title, "human text");
  assert.deepEqual(events.map((event) => event.type), ["suggestion.proposed"]);
});

test("a model cannot edit another model's open proposal", () => {
  const { book: target } = book();
  const suggestion = propose(target);
  const otherModel: PrincipalRef = { id: "model_second", kind: "agent" };
  assert.equal(
    codeOf(() => target.edit(suggestion.id, { title: "mine now" }, otherModel)),
    "NOT_PROPOSAL_AUTHOR",
  );
});

test("the author may edit their own open proposal", () => {
  const { book: target } = book();
  const byModel = propose(target, { title: "draft" });
  assert.equal(
    target.edit(byModel.id, { title: "draft v2" }, MODEL).payload.title,
    "draft v2",
  );
  const byHuman = target.propose({
    idea_id: "idea_arsenic",
    kind: "hypothesis",
    payload: { title: "my text" },
    principal: HUMAN,
  });
  assert.equal(
    target.edit(byHuman.id, { title: "my text v2" }, HUMAN).payload.title,
    "my text v2",
  );
});

test("a human may edit a model draft", () => {
  const { book: target } = book();
  const suggestion = propose(target, { title: "model draft" });
  assert.equal(
    target.edit(suggestion.id, { title: "human edit" }, HUMAN).payload.title,
    "human edit",
  );
});

test("an edit with no change is refused rather than written", () => {
  const { book: target, events } = book();
  const suggestion = propose(target, { title: "Same" });
  assert.equal(codeOf(() => target.edit(suggestion.id, { title: "Same" }, HUMAN)), "SUGGESTION_NO_CHANGE");
  assert.equal(events.length, 1, "a refused edit writes no event");
});

test("a decided suggestion cannot be edited", () => {
  const { book: target } = book();
  const suggestion = propose(target);
  target.decide(suggestion.id, "accepted", HUMAN);
  assert.equal(
    codeOf(() => target.edit(suggestion.id, { title: "After the fact" }, HUMAN)),
    "SUGGESTION_INVALID_TRANSITION",
  );
});

test("an unknown suggestion is a typed error", () => {
  const { book: target } = book();
  assert.equal(codeOf(() => target.decide("sugg_missing", "accepted", HUMAN)), "SUGGESTION_NOT_FOUND");
});

test("a failing audit log leaves the row undecided", () => {
  // #201 review B5: the event is written before the row, so a log that throws
  // leaves no decision that the log does not record — "no write path is silent".
  const events: SuggestionAuditEvent[] = [];
  let logDown = false;
  const target = new SuggestionBook({
    appendEvent: (event) => {
      if (logDown) throw new Error("event log down");
      events.push(event);
    },
    now: () => new Date(NOW),
  });
  const suggestion = propose(target);
  logDown = true;
  assert.throws(() => target.decide(suggestion.id, "accepted", HUMAN), /event log down/);
  const after = target.get(suggestion.id);
  assert.equal(after?.status, "proposed", "a failed audit write must not decide the row");
  assert.equal(after?.decided_by, null);
  assert.equal(after?.decided_at, null);
  assert.deepEqual(events.map((event) => event.type), ["suggestion.proposed"]);
});
