import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "@latent/store";
import {
  ApplicationNotFoundError,
  ApplicationValidationError,
  BriefValidationError,
  FixtureExistenceProvider,
  SnapshotIntegrityError,
  SnapshotNotFoundError,
  TransitionError,
  createApplication,
  createSnapshot,
} from "../src/index.js";
import type {
  ApplicationCounts,
  ApplicationStore,
  Brief,
  Claim,
  ConstraintState,
  ExistenceProvider,
  Fragment,
  Gate,
  Idea,
  IdeaStatus,
  MemoryEdge,
  Reconstructor,
  VerticalPack,
} from "../src/index.js";

const pack: VerticalPack = {
  id: "test",
  name: "Test vertical",
  variables: ["lab.bsl"],
  questions: [
    {
      id: "q.bsl",
      variable: "lab.bsl",
      prompt: "Which BSL?",
      blocking: true,
      options: [
        { value: 1, label: "BSL-1", prior: 0.5 },
        { value: 2, label: "BSL-2", prior: 0.5 },
      ],
    },
  ],
  gates: [
    {
      key: "gate.feasible",
      name: "Feasible",
      criteria: "the chain fits the calendar",
      falsifier: "it does not fit",
      fallback: "reduce_scope",
      hard: true,
    },
  ],
  briefTemplate: "brief",
};

/** The narrowest store that satisfies the port; every use case is pinned by it. */
function memoryStore(): ApplicationStore & {
  events: string[];
  stamps: { type: string; subject: string; at: string | undefined }[];
} {
  const fragments = new Map<string, Fragment>();
  const ideas = new Map<string, Idea>();
  const claims = new Map<string, Claim[]>();
  const gates = new Map<string, Gate[]>();
  const briefs = new Map<string, Brief>();
  const briefVersions = new Map<string, { version: number; at: string; brief: Brief }[]>();
  const constraints = new Map<string, ConstraintState>();
  const events: string[] = [];
  const stamps: { type: string; subject: string; at: string | undefined }[] = [];
  return {
    events,
    stamps,
    // The fake store runs the callback inline: these tests pin behaviour, not
    // rollback, which `packages/store/test/transaction.test.ts` covers.
    transaction: (fn) => fn(),
    putFragment: (f) => void fragments.set(f.id, f),
    getFragment: (id) => fragments.get(id) ?? null,
    putIdea: (i) => void ideas.set(i.id, i),
    getIdea: (id) => ideas.get(id) ?? null,
    putClaims: (id, c) => void claims.set(id, c),
    listClaims: (id) => claims.get(id) ?? [],
    // The durable snapshot path is covered with a real SQLite Store below.
    getSnapshot: () => null,
    putGates: (id, g) => void gates.set(id, g),
    listGates: (id) => gates.get(id) ?? [],
    putBrief: (b) => void briefs.set(b.idea_id, b),
    putBriefWithVersion: (b) => {
      briefs.set(b.idea_id, b);
      const history = briefVersions.get(b.idea_id) ?? [];
      const version = history.length + 1;
      history.push({ version, at: "2026-01-01T00:00:00.000Z", brief: b });
      briefVersions.set(b.idea_id, history);
      return version;
    },
    appendBriefVersion: (b) => {
      const history = briefVersions.get(b.idea_id) ?? [];
      const version = history.length + 1;
      history.push({ version, at: "2026-01-01T00:00:00.000Z", brief: b });
      briefVersions.set(b.idea_id, history);
      return version;
    },
    getBriefVersions: (id) => briefVersions.get(id) ?? [],
    getBriefVersion: (id, version) =>
      (briefVersions.get(id) ?? []).find((entry) => entry.version === version)?.brief ?? null,
    getBriefByIdea: (id) => briefs.get(id) ?? null,
    putConstraintState: (id, s) => void constraints.set(id, s),
    getConstraintState: (id) => constraints.get(id) ?? null,
    listOutcomes: () => [],
    putEdge: (edge: MemoryEdge) => void edge,
    appendEvent(type, subject, _ownerId, _data, at) {
      events.push(`${type}:${subject}`);
      stamps.push({ type, subject, at });
      return `evt_${events.length}`;
    },
    listFragments: (_ownerId: string, limit = 200) =>
      [...fragments.values()].slice(0, limit),
    listIdeas: (_ownerId: string, status?: IdeaStatus) =>
      [...ideas.values()].filter((i) => (status ? i.status === status : true)),
    counts(): ApplicationCounts {
      return {
        fragments: fragments.size,
        ideas: ideas.size,
        claims: [...claims.values()].reduce((n, c) => n + c.length, 0),
        gates: [...gates.values()].reduce((n, g) => n + g.length, 0),
        briefs: briefs.size,
        constraints: constraints.size,
      };
    },
  };
}

function reconstructor(): Reconstructor {
  return {
    async reconstruct() {
      return {
        title: "Arsenic biosensor",
        one_liner: "A soil biosensor for arsenic",
        hypotheses: [
          {
            variant: "conservative",
            statement: "use an existing chassis",
            confidence: 0.4,
            confidence_basis: "C",
          },
          {
            variant: "ambitious",
            statement: "build a new chassis",
            confidence: 0.3,
            confidence_basis: "C",
          },
          {
            variant: "cross_domain",
            statement: "borrow a field assay",
            confidence: 0.2,
            confidence_basis: "C",
          },
        ],
        assumptions: [],
        claims: [],
        open_questions: [],
      };
    },
  };
}

const at = "2026-12-01T00:00:00Z";

function service(existence?: ExistenceProvider) {
  const store = memoryStore();
  const app = createApplication({
    store,
    reconstructor: reconstructor(),
    vertical: pack,
    clock: () => at,
    ...(existence ? { existence } : {}),
  });
  return { store, app };
}

const existenceUrl = "https://example.org/paper";
const existenceClaimId = "clm_existence0001";

function existenceClaim(status: Claim["status"] = "verified"): Claim {
  return {
    id: existenceClaimId, text: "The limit of detection is 10 ng/mL.",
    status, confidence: 0.8, confidence_basis: "A",
    sources: [
      { kind: "paper", url: existenceUrl, span: "the limit of detection was 10 ng/mL", accessed_at: at },
    ],
    verified_at: at, verifier: "deterministic-span-v1",
  };
}

async function existenceBrief(
  provider: ExistenceProvider | undefined,
  status?: Claim["status"],
) {
  const { store, app } = service(provider);
  const { idea } = await app.develop(app.capture("arsenic in soil").id);
  app.answerConstraint(idea.id, "lab.bsl", "BSL-1");
  app.decideGates(idea.id, "pass");
  if (status) store.putClaims(idea.id, [existenceClaim(status)], "local");
  return { store, app, idea };
}

test("capture records the kind it is given instead of a constant (#190)", () => {
  const { store, app } = service();
  const media = "a".repeat(64);
  const fragment = app.capture("soil sample", {
    kind: "image",
    media,
    language: "en",
    source: "transcript:fake-whisper.sh@1.2.3",
  });
  assert.equal(fragment.kind, "image");
  assert.equal(fragment.media, media);
  assert.equal(fragment.language, "en");
  assert.equal(store.getFragment(fragment.id, "local")?.kind, "image");
});

test("capture refuses an unknown kind instead of downgrading it (#190)", () => {
  const { app } = service();
  assert.throws(
    () => app.capture("hi", { kind: "bogus" as never }),
    (error: unknown) =>
      error instanceof ApplicationValidationError && error.code === "INVALID_KIND",
  );
});

test("capture refuses a media value that is not a sha256 (#190)", () => {
  const { app } = service();
  for (const media of ["not-a-hash", "../../../etc/passwd", "A".repeat(64)]) {
    assert.throws(
      () => app.capture("hi", { kind: "voice", media }),
      (error: unknown) =>
        error instanceof ApplicationValidationError && error.code === "INVALID_MEDIA",
      media,
    );
  }
});

test("capture trims the text, stamps the clock and records one event", () => {
  const { store, app } = service();
  const fragment = app.capture("  a soil biosensor  ");
  assert.equal(fragment.content, "a soil biosensor");
  assert.equal(fragment.captured_at, at);
  assert.equal(fragment.privacy, "private");
  assert.deepEqual(store.events, [`fragment.captured:${fragment.id}`]);
});

test("capture refuses blank content with a validation error", () => {
  const { app } = service();
  assert.throws(
    () => app.capture("   "),
    (error: unknown) =>
      error instanceof ApplicationValidationError && error.code === "INVALID_FRAGMENT",
  );
});

test("develop persists the idea, its claims, gates and constraint state", async () => {
  const { store, app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const result = await app.develop(fragment.id);
  assert.equal(result.idea.status, "developed");
  assert.equal(store.getIdea(result.idea.id, "local")?.id, result.idea.id);
  assert.equal(store.listClaims(result.idea.id, "local").length, result.claims.length);
  assert.equal(store.listGates(result.idea.id, "local").length, result.gates.length);
  assert.ok(store.getConstraintState(result.idea.id, "local"));
});

test("a missing fragment is a not-found error at the service boundary", async () => {
  const { app } = service();
  await assert.rejects(
    () => app.develop("frg_missing"),
    (error: unknown) =>
      error instanceof ApplicationNotFoundError &&
      error.kind === "fragment" &&
      error.id === "frg_missing",
  );
});

test("an answer normalises a label and reports the remaining blocking variable", async () => {
  const { app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const { idea } = await app.develop(fragment.id);
  const view = app.answerConstraint(idea.id, "lab.bsl", "BSL-2");
  assert.equal(view.value, 2);
  assert.deepEqual(view.blocking, []);
  assert.equal(view.question, null);
});

test("a confidence outside 0..1 is rejected before the state changes", async () => {
  const { store, app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const { idea } = await app.develop(fragment.id);
  assert.throws(
    () => app.answerConstraint(idea.id, "lab.bsl", 1, 1.5),
    (error: unknown) =>
      error instanceof ApplicationValidationError &&
      error.code === "INVALID_CONFIDENCE",
  );
  assert.equal(store.events.filter((e) => e.startsWith("constraint.answered")).length, 0);
});

test("an unknown gate status is a validation error, not a silent pass", async () => {
  const { app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const { idea } = await app.develop(fragment.id);
  const gate = app.getIdeaView(idea.id).gates[0]!;
  assert.throws(
    () => app.decideGate(idea.id, gate.id, "ok"),
    (error: unknown) =>
      error instanceof ApplicationValidationError &&
      error.code === "INVALID_GATE_STATUS",
  );
});

test("deciding a gate records a human decision and appends one event", async () => {
  const { store, app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const { idea } = await app.develop(fragment.id);
  const gate = app.getIdeaView(idea.id).gates[0]!;
  const decided = app.decideGate(idea.id, gate.id, "pass", { reason: "fits" });
  assert.equal(decided.status, "pass");
  assert.equal(decided.decided_by, "human");
  assert.equal(decided.reason, "fits");
  assert.equal(
    store.events.filter((e) => e === `gate.decided:${idea.id}`).length,
    1,
  );
});

test("a missing gate is a not-found error naming the gate", async () => {
  const { app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const { idea } = await app.develop(fragment.id);
  assert.throws(
    () => app.decideGate(idea.id, "gate_nope", "pass"),
    (error: unknown) =>
      error instanceof ApplicationNotFoundError &&
      error.kind === "gate" &&
      error.id === "gate_nope",
  );
});

test("decideGates with --all decides every gate and forwards the reason", async () => {
  const { app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const { idea } = await app.develop(fragment.id);
  const decided = app.decideGates(idea.id, "waive", {
    reason: "out of scope",
    approval_id: "evt_approval0001",
  });
  assert.ok(decided.length > 0);
  assert.ok(decided.every((g) => g.status === "waived"));
  assert.ok(decided.every((g) => g.reason === "out of scope"));
});

test("decideGates --all waive without evidence is refused, as one gate is", async () => {
  const { app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const { idea } = await app.develop(fragment.id);
  assert.throws(() => app.decideGates(idea.id, "waive"), /needs a non-empty reason/);
  assert.throws(
    () => app.decideGates(idea.id, "waive", { reason: "out of scope" }),
    /needs a non-empty reason/,
  );
});

test("the brief cannot compile while a blocking question is open", async () => {
  const { app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const { idea } = await app.develop(fragment.id);
  await assert.rejects(
    () => app.compileBrief(idea.id),
    (error: unknown) =>
      error instanceof Error && error.name === "ConstraintError",
  );
});

test("the whole use case chain ends in one brief and one idea view", async () => {
  const { app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const { idea } = await app.develop(fragment.id);
  app.answerConstraint(idea.id, "lab.bsl", "BSL-1");
  app.decideGates(idea.id, "pass");
  const brief = await app.compileBrief(idea.id);
  assert.equal(brief.idea_id, idea.id);
  assert.equal(app.getBriefView(idea.id)?.id, brief.id);
  const view = app.getIdeaView(idea.id);
  assert.equal(view.idea.status, "briefed");
  assert.equal(view.brief?.id, brief.id);
  assert.deepEqual(view.blocking, []);
  assert.equal(view.next_question, null);
  assert.deepEqual(app.counts(), {
    fragments: 1,
    ideas: 1,
    claims: view.claims.length,
    gates: view.gates.length,
    briefs: 1,
    constraints: 1,
  });
});

test("nextQuestion on a missing idea is a not-found error", () => {
  const { app } = service();
  assert.throws(
    () => app.nextQuestion("idea_missing"),
    (error: unknown) =>
      error instanceof ApplicationNotFoundError && error.kind === "idea",
  );
});

test("listFragments caps at the limit and listIdeas filters by status", async () => {
  const { store, app } = service();
  const first = app.capture("arsenic in soil");
  const second = app.capture("cadmium in water");
  const { idea } = await app.develop(first.id);
  assert.deepEqual(
    app.listFragments(1).map((f) => f.id),
    [first.id],
  );
  assert.equal(app.listFragments().length, 2);
  assert.deepEqual(
    app.listIdeas({ status: "developed" }).map((i) => i.id),
    [idea.id],
  );
  assert.deepEqual(app.listIdeas({ status: "viable" }), []);
  await app.develop(second.id);
  assert.equal(app.listIdeas().length, 2);
  assert.equal(app.listIdeas({ limit: 1 }).length, 1);
  assert.equal(store.events.length > 0, true);
});

test("listIdeas puts the most recently updated idea first", async () => {
  const { store, app } = service();
  const { idea } = await app.develop(app.capture("arsenic in soil").id);
  store.putIdea({ ...idea, id: "idea_old", updated_at: "2026-01-01T00:00:00.000Z" }, "local");
  store.putIdea({ ...idea, id: "idea_new", updated_at: "2026-02-01T00:00:00.000Z" }, "local");
  const ids = app.listIdeas().map((i) => i.id);
  assert.ok(ids.indexOf("idea_new") < ids.indexOf("idea_old"));
});

test("compileBrief verifies the evidence, whether or not the caller asks", async () => {
  const { store, app } = service();
  const { idea } = await app.develop(app.capture("arsenic in soil").id);
  app.answerConstraint(idea.id, "lab.bsl", "BSL-1");
  app.decideGates(idea.id, "pass");
  const recorded = store.listClaims(idea.id, "local");
  const brief = await app.compileBrief(idea.id);
  assert.equal(brief.idea_id, idea.id);
  assert.equal(
    store.events.some((e) => e === `claims.verified:${idea.id}`),
    true,
  );
  const verified = store.listClaims(idea.id, "local");
  assert.equal(verified.length, recorded.length);
  for (const claim of verified) {
    assert.ok(
      ["verified", "unsupported", "contradicted", "inferred"].includes(
        claim.status,
      ),
      claim.status,
    );
  }
  const again = await app.compileBrief(idea.id);
  assert.deepEqual(
    store.listClaims(idea.id, "local").map((c) => c.status),
    verified.map((c) => c.status),
  );
  assert.equal(again.idea_id, idea.id);
});

test("compileBrief with an existence provider reports pass and never promotes a claim", async () => {
  const { store, app, idea } = await existenceBrief(
    new FixtureExistenceProvider({ exists: { paper: [existenceUrl] }, now: () => at }),
  );

  // With a provider but no claim carrying an external query, the validator is
  // skipped rather than passing a check that never ran (`#782`).
  const empty = await app.compileBrief(idea.id);
  assert.deepEqual(
    empty.validators.find((validator) => validator.name === "existence"),
    {
      name: "existence",
      status: "skipped",
      detail: "no claim carried an existence query",
    },
  );

  store.putClaims(idea.id, [existenceClaim("inferred")], "local");
  const brief = await app.compileBrief(idea.id);
  assert.deepEqual(
    brief.validators.find((validator) => validator.name === "existence"),
    { name: "existence", status: "pass", detail: null },
  );
  assert.equal(store.listClaims(idea.id, "local")[0]?.status, "inferred");
});

test("compileBrief demotes a verified claim to unknown when the existence provider is offline", async () => {
  const { store, app, idea } = await existenceBrief(
    new FixtureExistenceProvider({ offline: true, now: () => at }), "verified",
  );

  const brief = await app.compileBrief(idea.id);
  assert.deepEqual(
    brief.validators.find((validator) => validator.name === "existence"),
    {
      name: "existence",
      status: "fail",
      detail: `${existenceClaimId}: EXISTENCE_UNKNOWN (paper example.org)`,
    },
  );
  assert.equal(store.listClaims(idea.id, "local")[0]?.status, "unknown");
});

test("compileBrief refuses a verified claim the existence provider marks missing", async () => {
  const { store, app, idea } = await existenceBrief(
    new FixtureExistenceProvider({ missing: { paper: [existenceUrl] }, now: () => at }), "verified",
  );

  // A missing object demotes a verified claim to `unsupported`; the compiler's
  // existing safety rule refuses the brief before a brief exists. This is why
  // the `existence: fail` validator can only be observed when the guarded claim
  // was not verified in the first place (next test).
  await assert.rejects(
    () => app.compileBrief(idea.id),
    (error: unknown) =>
      error instanceof BriefValidationError &&
      error.issues.some(
        (issue) =>
          issue.startsWith("UNSUPPORTED_CLAIMS:") &&
          issue.includes(existenceClaimId),
      ),
  );
  assert.equal(store.listClaims(idea.id, "local")[0]?.status, "unsupported");
  assert.equal(app.getBriefView(idea.id), null);
});

test("compileBrief reports existence fail for a missing source on an already-unverified claim", async () => {
  const { store, app, idea } = await existenceBrief(
    new FixtureExistenceProvider({ missing: { paper: [existenceUrl] }, now: () => at }), "inferred",
  );

  const brief = await app.compileBrief(idea.id);
  assert.deepEqual(
    brief.validators.find((validator) => validator.name === "existence"),
    {
      name: "existence",
      status: "fail",
      detail: `${existenceClaimId}: MISSING_OBJECT (paper example.org)`,
    },
  );
  assert.equal(store.listClaims(idea.id, "local")[0]?.status, "inferred");
});

test("compileBrief keeps the existence validator skipped when no provider is configured", async () => {
  const { store, app, idea } = await existenceBrief(undefined, "verified");

  const brief = await app.compileBrief(idea.id);
  assert.deepEqual(
    brief.validators.find((validator) => validator.name === "existence"),
    { name: "existence", status: "skipped", detail: "not implemented in v0.2" },
  );
  assert.equal(store.listClaims(idea.id, "local")[0]?.status, "verified");
});

test("undoBrief refuses --to the current version with a named code", async () => {
  const { store, app } = service();
  const { idea } = await app.develop(app.capture("arsenic in soil").id);
  app.answerConstraint(idea.id, "lab.bsl", "BSL-1");
  app.decideGates(idea.id, "pass");
  await app.compileBrief(idea.id);
  await app.compileBrief(idea.id);
  assert.deepEqual(
    store.getBriefVersions(idea.id, "local").map((entry) => entry.version),
    [1, 2],
  );

  // `--to <current>` reads like a no-op; refusing it keeps history from growing
  // a byte-identical duplicate and names the reason for the caller.
  assert.throws(
    () => app.undoBrief(idea.id, 2),
    (error: unknown) =>
      error instanceof ApplicationValidationError &&
      error.code === "BRIEF_VERSION_CURRENT",
  );
  assert.throws(
    () => app.undoBrief(idea.id, 3),
    (error: unknown) =>
      error instanceof ApplicationValidationError &&
      error.code === "BRIEF_VERSION_UNKNOWN",
  );

  // An earlier version still appends, and both compiles remain in the history.
  const undone = app.undoBrief(idea.id, 1);
  assert.deepEqual(undone, { from: 2, to: 1, version: 3 });
  assert.deepEqual(
    store.getBriefVersions(idea.id, "local").map((entry) => entry.version),
    [1, 2, 3],
  );
});

test("compileBrief refuses a fabricated span instead of trusting the ledger status", async () => {
  // The probe Latent Security wrote: a claim that says `verified` while its own
  // span does not support it. A compile path that merely calls the verifier, or
  // one whose verifier silently became a no-op, would leave the status inside
  // the accepted set and still compile. This half is what makes the fix a
  // security fix rather than a wiring change.
  const { store, app } = service();
  const { idea } = await app.develop(app.capture("arsenic in soil").id);
  app.answerConstraint(idea.id, "lab.bsl", "BSL-1");
  app.decideGates(idea.id, "pass");
  const fabricated: Claim = {
    id: "clm_probe0001",
    text: "the chassis grows at 45 degrees in arsenic soil",
    status: "verified",
    confidence: 0.9,
    confidence_basis: "A",
    sources: [
      {
        kind: "paper",
        url: "https://example.org/paper",
        accessed_at: at,
        span: "the sample was frozen at minus twenty",
      },
    ],
    verified_at: at,
    verifier: "made-up-v1",
  };
  store.putClaims(idea.id, [fabricated], "local");
  await assert.rejects(
    () => app.compileBrief(idea.id),
    (error: unknown) =>
      error instanceof BriefValidationError &&
      error.issues.some(
        (issue) =>
          issue.startsWith("UNSUPPORTED_CLAIMS:") &&
          issue.includes(fabricated.id),
      ),
  );
  assert.equal(store.listClaims(idea.id, "local")[0]?.status, "unsupported");
  assert.equal(app.getBriefView(idea.id), null);
});

test("one compile chain stamps every event with the injected clock", async () => {
  // Review 6125527488 (B2). `claims.verified` was the only appendEvent call in
  // application.ts with no clock argument, so the real store fell back to wall
  // time (packages/store/src/index.ts:564-568) while every sibling event carried
  // the injected clock; Store.listEvents orders by `at` (:588), so the
  // verification could list after the brief.compiled it causes, which
  // contradicts ADR 0032:39-41. This fake records the fourth argument, which is
  // what the real store orders by, and the order assertion is that consequence.
  const { store, app } = service();
  const { idea } = await app.develop(app.capture("arsenic in soil").id);
  app.answerConstraint(idea.id, "lab.bsl", "BSL-1");
  app.decideGates(idea.id, "pass");
  app.decideAssumptions(idea.id, { all: true });
  await app.compileBrief(idea.id);
  assert.ok(store.stamps.length >= 3);
  for (const event of store.stamps) {
    assert.equal(
      event.at,
      at,
      `${event.type} was not stamped by the injected clock`,
    );
  }
  const ordered = [...store.stamps].sort((left, right) => {
    const a = left.at ?? "";
    const b = right.at ?? "";
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const verifiedAt = ordered.findIndex((e) => e.type === "claims.verified");
  const compiledAt = ordered.findIndex((e) => e.type === "brief.compiled");
  assert.ok(verifiedAt >= 0 && compiledAt >= 0);
  assert.ok(
    verifiedAt < compiledAt,
    "claims.verified lists after the brief.compiled it causes",
  );
});

test("compileBrief refuses a contradicted claim", async () => {
  // A rebuffed claim is not a risk line: `compileBrief` must refuse, and it must
  // refuse before the state machine advances or a `brief.compiled` event lands.
  const { store, app } = service();
  const { idea } = await app.develop(app.capture("arsenic in soil").id);
  app.answerConstraint(idea.id, "lab.bsl", "BSL-1");
  app.decideGates(idea.id, "pass");
  const target: Claim = {
    id: "clm_probe0002",
    text: "the chassis grows at 45 degrees in arsenic soil",
    status: "contradicted",
    confidence: 0.9,
    confidence_basis: "A",
    sources: [],
    contradictions: [
      {
        kind: "paper",
        url: "https://example.org/contradiction",
        span: "the chassis does not grow at 45 degrees",
        accessed_at: at,
      },
    ],
    verifier: "contradiction-v1",
    verified_at: at,
  };
  store.putClaims(idea.id, [target], "local");
  await assert.rejects(
    () => app.compileBrief(idea.id),
    (error: unknown) =>
      error instanceof BriefValidationError &&
      error.issues.some(
        (issue) =>
          issue.startsWith("CONTRADICTED_CLAIMS:") &&
          issue.includes(target.id),
      ),
  );
  assert.equal(
    store.events.some((event) => event === `brief.compiled:${idea.id}`),
    false,
  );
  assert.equal(app.getBriefView(idea.id), null);
});

test("the ApplicationStore port refuses an async callback at compile time too", () => {
  const { store } = service();
  // @ts-expect-error an async callback cannot satisfy the port's Sync<T>, so a
  // TypeScript caller fails `tsc` instead of opening a transaction at runtime.
  store.transaction(async () => {});
});

test("develop writes exactly one shown event, with one entry per variant (#194)", async () => {
  const { store, app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const { idea } = await app.develop(fragment.id);

  const shown = store.events.filter((e) => e.startsWith("reconstruction.shown"));
  assert.equal(shown.length, 1, "the denominator is written once per develop");
  assert.equal(shown[0], `reconstruction.shown:${idea.id}`);
});

test("each reconstruction decision writes exactly one event (#194)", async () => {
  const { store, app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const { idea } = await app.develop(fragment.id);
  const variant = idea.hypotheses[0]?.variant;
  assert.ok(variant, "the fixture develops at least one hypothesis");

  const accepted = app.recordReconstructionDecision(idea.id, variant, "accept");
  assert.equal(accepted.type, "reconstruction.accepted");
  app.recordReconstructionDecision(idea.id, variant, "edit", { diffSize: 7 });
  app.recordReconstructionDecision(idea.id, variant, "keep");

  const written = store.events.filter((e) => e.startsWith("reconstruction."));
  assert.equal(written.length, 4, "one shown plus three decisions, no more");
  assert.deepEqual(
    store.stamps.filter((s) => s.type.startsWith("reconstruction.")).map((s) => s.type),
    ["reconstruction.shown", "reconstruction.accepted", "reconstruction.edited", "reconstruction.kept"],
  );
});

test("a decision about a variant that is not one of the idea's hypotheses is refused (#194)", async () => {
  const { store, app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const { idea } = await app.develop(fragment.id);
  const before = store.events.length;

  assert.throws(
    () => app.recordReconstructionDecision(idea.id, "not-a-variant", "accept"),
    (error: unknown) =>
      error instanceof ApplicationValidationError && error.code === "UNKNOWN_VARIANT",
  );
  assert.equal(store.events.length, before, "a refused decision writes nothing");
});

test("diff_size on a decision that is not an edit is refused, not ignored (#194)", async () => {
  const { store, app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const { idea } = await app.develop(fragment.id);
  const variant = idea.hypotheses[0]?.variant as string;
  const before = store.events.length;

  assert.throws(
    () => app.recordReconstructionDecision(idea.id, variant, "keep", { diffSize: 3 }),
    (error: unknown) =>
      error instanceof ApplicationValidationError &&
      error.code === "DIFF_SIZE_REQUIRES_EDIT",
  );
  assert.throws(
    () => app.recordReconstructionDecision(idea.id, variant, "edit", { diffSize: -1 }),
    (error: unknown) =>
      error instanceof ApplicationValidationError && error.code === "INVALID_DIFF_SIZE",
  );
  assert.equal(store.events.length, before);
});

test("compileBrief refuses an idea with no gates instead of writing a bare viable row (#158)", async () => {
  const { store, app } = service();
  const fragment = app.capture("a soil biosensor for arsenic");
  const { idea } = await app.develop(fragment.id);
  app.answerConstraint(idea.id, "lab.bsl", 1);
  app.decideAssumptions(idea.id, { all: true });
  // A developed idea whose gates were never recorded: the old chain wrote
  // `viable` with no evidence, the promotion rule refuses it by name.
  store.putGates(idea.id, [], "local");
  await assert.rejects(
    () => app.compileBrief(idea.id),
    (error: unknown) =>
      error instanceof TransitionError &&
      error.code === "NOT_PROMOTABLE" &&
      /at least one gate/.test(error.message),
  );
  assert.equal(store.getIdea(idea.id, "local")?.status, "developed");
});

const durableAt = "2026-12-28T00:00:00.000Z";

function durableClaim(snapshotHash: string): Claim {
  return {
    id: "clm_durable0001",
    text: "The limit of detection is 10 ng/mL.",
    status: "verified",
    confidence: 0.8,
    confidence_basis: "A",
    verifier: "deterministic-span-v1",
    verified_at: durableAt,
    sources: [
      {
        kind: "paper",
        url: "https://example.org/paper",
        span: "the limit of detection was 10 ng/mL",
        accessed_at: durableAt,
        snapshot_hash: snapshotHash,
      },
    ],
  };
}

function durableIdea(claimId: string): Idea {
  return {
    id: "idea_durable0001",
    version: 1,
    vertical: "test",
    title: "Arsenic biosensor",
    one_liner: "A soil biosensor for arsenic",
    status: "developed",
    hypotheses: [
      {
        id: "hyp_durable0001",
        variant: "conservative",
        statement: "Use a characterised whole-cell reporter.",
        confidence: 0.4,
        confidence_basis: "B",
      },
    ],
    assumptions: [],
    claims: [claimId],
    schema_version: "1.0.0",
  };
}

function durableFixture(options: { snapshot?: boolean; tamper?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "latent-762-"));
  const path = join(dir, "durable.sqlite");
  const snapshot = createSnapshot({
    content: "the limit of detection was 10 ng/mL",
    url: "https://example.org/paper",
    fetched_at: durableAt,
  });
  const claim = durableClaim(snapshot.hash);
  const idea = durableIdea(claim.id);
  const seed = new Store(path);
  if (options.snapshot) seed.putSnapshot(snapshot);
  seed.putIdea(idea, "local");
  seed.putClaims(idea.id, [claim], "local");
  // `#158`: compiling a brief may only promote a developed idea through
  // `promote()`, which needs at least one gate. The durable-store tests in #762
  // compile a developed idea, so they record a passing gate like any other.
  seed.putGates(
    idea.id,
    [
      {
        id: "gate_durable0001",
        name: "measurable readout",
        status: "pass",
        criteria: "dose response",
        falsifier: "no response",
        evidence: [],
        fallback: "change_readout",
        hard: true,
        decided_by: "human",
      },
    ],
    "local",
  );
  seed.close();
  if (options.tamper) {
    const raw = new DatabaseSync(path);
    raw.prepare("UPDATE snapshots SET content = ? WHERE hash = ?").run(
      "rewritten after the fact",
      snapshot.hash,
    );
    raw.close();
  }
  const store = new Store(path);
  return {
    snapshot,
    claim,
    idea,
    store,
    cleanup() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function durableService(store: Store) {
  return createApplication({
    store,
    reconstructor: reconstructor(),
    vertical: pack,
    clock: () => durableAt,
  });
}

test("compileBrief resolves a verified claim snapshot from a reopened SQLite store (#762)", async () => {
  const fixture = durableFixture({ snapshot: true });
  try {
    const seen: string[] = [];
    const read = fixture.store.getSnapshot.bind(fixture.store);
    fixture.store.getSnapshot = (hash: string) => {
      seen.push(hash);
      return read(hash);
    };
    const brief = await durableService(fixture.store).compileBrief(fixture.idea.id);

    assert.deepEqual(seen, [fixture.snapshot.hash], "the compile must read the durable snapshot");
    assert.deepEqual(brief.evidence, [fixture.claim.id]);
  } finally {
    fixture.cleanup();
  }
});

test("a missing durable snapshot refuses compile and writes no brief (#762)", async () => {
  const fixture = durableFixture();
  try {
    await assert.rejects(
      () => durableService(fixture.store).compileBrief(fixture.idea.id),
      (error: unknown) => {
        assert.ok(error instanceof SnapshotNotFoundError);
        assert.equal(error.code, "SNAPSHOT_NOT_FOUND");
        assert.equal(error.claim_id, fixture.claim.id);
        assert.equal(error.hash, fixture.snapshot.hash);
        return true;
      },
    );
    assert.equal(fixture.store.getBriefByIdea(fixture.idea.id, "local"), null);
    assert.equal(
      fixture.store
        .listEvents("local", fixture.idea.id)
        .some((event) => event.type === "brief.compiled"),
      false,
    );
  } finally {
    fixture.cleanup();
  }
});

test("a tampered durable snapshot is refused, not swallowed (#762)", async () => {
  const fixture = durableFixture({ snapshot: true, tamper: true });
  try {
    await assert.rejects(
      () => durableService(fixture.store).compileBrief(fixture.idea.id),
      (error: unknown) => {
        assert.ok(error instanceof SnapshotIntegrityError);
        assert.equal(error.code, "SNAPSHOT_HASH_MISMATCH");
        assert.equal(error.hash, fixture.snapshot.hash);
        return true;
      },
    );
    assert.equal(fixture.store.getBriefByIdea(fixture.idea.id, "local"), null);
    assert.equal(
      fixture.store
        .listEvents("local", fixture.idea.id)
        .some((event) => event.type === "brief.compiled"),
      false,
    );
  } finally {
    fixture.cleanup();
  }
});
