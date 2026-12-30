/**
 * Per-entry drivers for the invariant harness.
 *
 * Each driver touches *only* the public surface of its entry: exported core
 * functions, the `Store` class, the HTTP routes, the CLI binary. Fixtures are
 * built here and nowhere else, so `invariants.test.ts` stays a table.
 *
 * A driver fails by throwing; the table test wraps it so every failure names
 * `layer=<entry> invariant=<id>` — which is what the guard-deletion proof greps.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BriefValidationError,
  DeterministicClaimVerifier,
  GateError,
  PromotionError,
  SchemaValidationError,
  SpecValidationError,
  canTransition,
  compileBrief,
  compileSpec,
  createApplication,
  decideGate,
  isValid,
  promote,
  transition,
  verifyEvidence,
} from "../../src/index.js";
import type { Claim, Fragment, Gate, Idea, Source } from "../../src/index.js";
import type { Entry } from "./invariants.js";
import { fuzzCases, fuzzFailure } from "./fuzz.js";
import type { FuzzCase } from "./fuzz.js";
import { Store } from "../../../store/src/index.js";
import { TemplateReconstructor } from "../../../adapters/src/index.js";
import { igem } from "../../../vertical-igem/src/index.js";
import { buildServer } from "../../../../apps/server/src/index.js";

export const AT = "2026-12-01T00:00:00.000Z";
/** The single owner a local install has (`LOCAL_PRINCIPAL.ownerId`). */
const OWNER = "local";
export const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const CLI = join(ROOT, "apps/cli/src/index.ts");

// --- fixtures --------------------------------------------------------------

function source(overrides: Partial<Source> = {}): Source {
  return {
    kind: "paper",
    url: "https://example.invalid/paper",
    title: "A characterised whole-cell reporter",
    span: "The reporter detects cadmium at 1 ppb in soil extract.",
    snapshot_hash: null,
    accessed_at: AT,
    ...overrides,
  };
}

function claim(overrides: Partial<Claim> = {}): Claim {
  return {
    id: "clm_invariant1",
    text: "The reporter detects cadmium at 1 ppb in soil extract.",
    status: "inferred",
    confidence: 0.4,
    confidence_basis: "B",
    sources: [source()],
    ...overrides,
  };
}

/** A `verified` claim with no span: a URL is not evidence (AGENTS rule 2). */
function verifiedWithoutSpan(): Claim {
  return claim({
    status: "verified",
    sources: [source({ span: null })],
  });
}

function verifiedWithSpan(): Claim {
  return claim({ status: "verified", sources: [source()] });
}

/** A claim a source contradicts: it names the contradiction and must block. */
function contradictedClaim(): Claim {
  return claim({
    status: "contradicted",
    contradictions: [source({ url: "https://example.invalid/contradiction" })],
  });
}

function gate(overrides: Partial<Gate> = {}): Gate {
  return {
    id: "gate_invariant1",
    name: "measurable readout",
    status: "unknown",
    criteria: "dose response above 2x background",
    falsifier: "no response above 2x background",
    fallback: "change_readout",
    controls: [],
    evidence: [],
    hard: true,
    decided_by: "rule",
    ...overrides,
  };
}

function idea(overrides: Partial<Idea> = {}): Idea {
  return {
    id: "idea_invariant1",
    version: 3,
    title: "soil biosensor",
    one_liner: "A soil microbial biosensor for field heavy-metal detection.",
    status: "viable",
    hypotheses: [
      {
        id: "hyp_1",
        variant: "conservative",
        statement: "Use a characterised whole-cell reporter.",
        confidence: 0.4,
        confidence_basis: "B",
      },
    ],
    assumptions: [
      { id: "asm_1", statement: "readout", status: "confirmed", risk: "high" },
    ],
    claims: ["clm_invariant1"],
    ...overrides,
  };
}

/** A captured fragment: the smallest row an owner scopes (#165). */
function fragment(overrides: Partial<Fragment> = {}): Fragment {
  return {
    id: "frg_invariant1",
    captured_at: AT,
    kind: "text",
    content: "soil biosensor for heavy metals",
    privacy: "private",
    schema_version: "1.0.0",
    ...overrides,
  };
}

const ANSWERS: ReadonlyArray<[string, unknown]> = [
  ["lab.bsl", 1],
  ["lab.readers", "plate_reader"],
  ["time.summer_weeks", 6],
  ["success.metric", "detection_limit"],
  ["lab.equipment", ["plate_reader", "hplc"]],
  ["candidate.a", "soil biosensor for arsenic"],
];

export interface SeededIdea {
  ideaId: string;
  gateIds: string[];
  claimIds: string[];
}

/**
 * Drive one idea to a compilable state through the application use cases: every
 * constraint answered, every assumption decided, every gate passed by a human.
 * Setup only — the entry under test is whatever the driver does next.
 */
export async function seedDecidedIdea(store: Store): Promise<SeededIdea> {
  const app = createApplication({
    store,
    reconstructor: new TemplateReconstructor(),
    vertical: igem,
  });
  const fragment = app.capture("soil biosensor for heavy metals");
  const developed = await app.develop(fragment.id);
  for (const [variable, value] of ANSWERS) {
    app.answerConstraint(developed.idea.id, variable, value);
  }
  for (const assumption of developed.idea.assumptions) {
    app.decideAssumption(developed.idea.id, assumption.id);
  }
  for (const item of developed.gates) {
    app.decideGate(developed.idea.id, item.id, "pass", {
      reason: "invariant harness",
    });
  }
  return {
    ideaId: developed.idea.id,
    gateIds: developed.gates.map((item) => item.id),
    claimIds: developed.claims.map((item) => item.id),
  };
}

/** The same store with one extra claim written straight through the store. */
export function appendClaim(store: Store, ideaId: string, extra: Claim): void {
  store.putClaims(ideaId, [...store.listClaims(ideaId, "local"), extra], "local");
}

/**
 * Seed a claim the way a pre-change binary would have written it.
 *
 * `putClaims` validates now (ADR 0037), so the read-old drivers cannot create
 * the legacy rows they are about through the store: they open the database and
 * insert. That is also the realistic shape — the row predates the running code.
 */
export function insertLegacyClaim(
  dbPath: string,
  ideaId: string,
  claim: Claim,
): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare(
      "INSERT INTO claims (id, idea_id, status, data) VALUES (?, ?, ?, ?)",
    ).run(claim.id, ideaId, claim.status, JSON.stringify(claim));
  } finally {
    db.close();
  }
}

// --- CLI plumbing ----------------------------------------------------------

export interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function cliEnv(dbPath: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    LATENT_DB_PATH: dbPath,
    LATENT_RECONSTRUCTOR: "template",
  };
}

function runCliSync(
  args: string[],
  dbPath: string,
  overrides: NodeJS.ProcessEnv = {},
): CliResult {
  const result = spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], {
    cwd: ROOT,
    env: { ...cliEnv(dbPath), ...overrides },
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function runCli(args: string[], dbPath: string): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", CLI, ...args], {
      cwd: ROOT,
      env: cliEnv(dbPath),
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}

/** A private directory per driver; every file under it is removed afterwards. */
function scratch(): { dir: string; dbPath: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "latent-invariants-"));
  return {
    dir,
    dbPath: join(dir, "latent.sqlite"),
    cleanup: () => {
      for (const suffix of ["", "-wal", "-shm"]) {
        const path = `${join(dir, "latent.sqlite")}${suffix}`;
        if (existsSync(path)) rmSync(path, { force: true });
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// --- rejection tests: enforced x entry -------------------------------------

export type Rejection = () => Promise<void>;

/**
 * `id` → `entry` → the public-surface rejection test. The table test runs every
 * function here and reports a missing key as `missing test <id>@<entry>`.
 */
export const REJECTIONS: Readonly<
  Record<string, Partial<Record<Entry, Rejection>>>
> = {
  "hard-gate-human": {
    core: async () => {
      const model = {
        id: "model_invariant1",
        kind: "agent" as const,
        ownerId: "local",
      };
      const human = {
        id: "human_invariant1",
        kind: "human" as const,
        ownerId: "local",
      };
      assert.throws(
        () => decideGate(gate(), "pass", { principal: model }),
        (error: unknown) =>
          error instanceof GateError && error.code === "HUMAN_REQUIRED",
      );
      assert.throws(
        () =>
          decideGate(gate(), "waived", { principal: model }, "the model says so"),
        (error: unknown) =>
          error instanceof GateError && error.code === "HUMAN_REQUIRED",
      );
      assert.throws(
        () =>
          decideGate(gate(), "waived", { principal: human }, "accepted risk"),
        (error: unknown) =>
          error instanceof GateError && error.code === "APPROVAL_REQUIRED",
        "a waiver without the human approval record is refused",
      );
      assert.equal(
        decideGate(gate(), "pass", { principal: human }).decided_by,
        "human",
      );
    },

    server: async () => {
      const store = new Store(":memory:");
      const app = buildServer({ auth: "off", store });
      try {
        const seeded = await seedDecidedIdea(store);
        // The route body has no decider field; a client that sends one is not
        // honoured, and the stored gate stays human-decided.
        const res = await app.inject({
          method: "POST",
          url: `/v1/ideas/${seeded.ideaId}/gates/${seeded.gateIds[0]}/decide`,
          payload: { status: "pass", decided_by: "model", reason: "model says so" },
        });
        assert.equal(res.statusCode, 200, res.body);
        const decided = res.json() as Gate;
        assert.equal(decided.decided_by, "human", res.body);
        const stored = store.listGates(seeded.ideaId, "local")[0];
        assert.equal(stored?.decided_by, "human");
      } finally {
        await app.close();
        store.close();
      }
    },

    cli: async () => {
      const place = scratch();
      const store = new Store(place.dbPath);
      try {
        const seeded = await seedDecidedIdea(store);
        store.close();
        // There is no decider flag: asking the CLI to decide as a model is
        // refused outright, and a decision the CLI does accept is stored as
        // human-decided.
        const smuggled = runCliSync(
          [
            "decide",
            seeded.ideaId,
            seeded.gateIds[0] as string,
            "pass",
            "--by",
            "model",
            "--json",
          ],
          place.dbPath,
        );
        assert.notEqual(smuggled.status, 0, "a decider flag must not be accepted");
        assert.match(smuggled.stderr, /unknown flag: --by/);
        const result = runCliSync(
          [
            "decide",
            seeded.ideaId,
            seeded.gateIds[0] as string,
            "pass",
            "--json",
          ],
          place.dbPath,
        );
        assert.equal(result.status, 0, result.stderr);
        const reopened = new Store(place.dbPath);
        try {
          const decided = reopened
            .listGates(seeded.ideaId, "local")
            .find((item) => item.id === seeded.gateIds[0]);
          assert.equal(decided?.decided_by, "human");
        } finally {
          reopened.close();
        }
      } finally {
        place.cleanup();
      }
    },
  },

  // #158 (W1-01): one promotion rule, four surfaces. Every driver first shows
  // the refusal, then a control that the same input promotes when the gates
  // pass — a rule that refuses everything would fail the control.
  promotion: {
    core: async () => {
      const failing = [gate({ status: "fail", decided_by: "human" })];
      const passing = [gate({ status: "pass", decided_by: "human" })];
      const verifying = idea({ status: "verifying", version: 3 });
      // The adjacent edge is still in the transition table; `transition()`
      // refuses it because only `promote()` may carry the gate evidence.
      assert.equal(canTransition("verifying", "viable"), true);
      assert.throws(
        () => transition(verifying, "viable", AT),
        (error: unknown) =>
          error instanceof PromotionError && error.code === "PROMOTION_REQUIRED",
      );
      // A failed hard gate blocks the promotion and names the gate that did.
      assert.throws(
        () => promote(verifying, failing, { kind: "human" }, { now: AT }),
        (error: unknown) =>
          error instanceof PromotionError &&
          error.code === "NOT_PROMOTABLE" &&
          error.message.includes("gate_invariant1"),
      );
      // A waiver records the decision; it does not bypass the gate, and a model
      // cannot take it.
      assert.throws(
        () => promote(verifying, failing, { kind: "model" }, {
          mode: "waiver",
          reason: "the model says so",
          now: AT,
        }),
        (error: unknown) =>
          error instanceof PromotionError && error.code === "HUMAN_REQUIRED",
      );
      assert.throws(
        () => promote(verifying, failing, { kind: "human" }, {
          mode: "waiver",
          reason: "we accept the risk",
          now: AT,
        }),
        (error: unknown) =>
          error instanceof PromotionError && error.code === "NOT_PROMOTABLE",
      );
      // Control: passing gates promote, and the stored promotion names them.
      const promoted = promote(verifying, passing, { kind: "human" }, { now: AT });
      assert.equal(promoted.status, "viable");
      assert.equal(promoted.version, verifying.version + 1);
      assert.deepEqual(promoted.promotion?.gate_ids, ["gate_invariant1"]);
      assert.equal(promoted.promotion?.mode, "gates");
      assert.equal(promoted.promotion?.at, AT);
    },

    store: async () => {
      const store = new Store(":memory:");
      try {
        const seeded = await seedDecidedIdea(store);
        const stored = store.getIdea(seeded.ideaId, OWNER);
        assert.ok(stored);
        const verifying = transition(stored, "verifying", AT);
        // A bare `viable` written straight through the store fails the schema:
        // the row has no promotion and the schema is the structural half of the
        // rule, so no caller can persist the bypass.
        assert.throws(
          () =>
            store.putIdea({
              ...verifying,
              status: "viable",
              version: verifying.version + 1,
            }, OWNER),
          (error: unknown) => error instanceof SchemaValidationError,
        );
        assert.equal(store.getIdea(seeded.ideaId, OWNER)?.status, "developed");
        // Control: the row `promote()` builds is accepted, promotion included.
        store.putIdea(
          promote(verifying, store.listGates(seeded.ideaId, OWNER), { kind: "human" }, {
            now: AT,
          }),
          OWNER,
        );
        const written = store.getIdea(seeded.ideaId, OWNER);
        assert.equal(written?.status, "viable");
        assert.deepEqual(
          [...(written?.promotion?.gate_ids ?? [])].sort(),
          [...seeded.gateIds].sort(),
        );
      } finally {
        store.close();
      }
    },

    server: async () => {
      const store = new Store(":memory:");
      // The public route runs behind the bearer check; `auth: "off"` is how the
      // invariant harness reaches a route without minting a token per driver.
      const app = buildServer({ auth: "off", store });
      try {
        const seeded = await seedDecidedIdea(store);
        store.putGates(
          seeded.ideaId,
          store
            .listGates(seeded.ideaId, OWNER)
            .map((item) => ({ ...item, status: "fail" as const })),
          OWNER,
        );
        const blocked = await app.inject({
          method: "POST",
          url: `/v1/ideas/${seeded.ideaId}/promote`,
          payload: { mode: "gates" },
        });
        assert.equal(blocked.statusCode, 422, blocked.body);
        const body = blocked.json() as {
          error?: { code?: string; message?: string };
        };
        assert.equal(body.error?.code, "NOT_PROMOTABLE");
        assert.match(JSON.stringify(body.error?.message ?? ""), /gate_/);
        // Mode is validated at the edge: an unknown mode is a bad request, not a
        // refusal dressed up as a gate failure.
        const badMode = await app.inject({
          method: "POST",
          url: `/v1/ideas/${seeded.ideaId}/promote`,
          payload: { mode: "because" },
        });
        assert.equal(badMode.statusCode, 400, badMode.body);
        // Control: passing gates promote through the same route.
        store.putGates(
          seeded.ideaId,
          store
            .listGates(seeded.ideaId, OWNER)
            .map((item) => ({ ...item, status: "pass" as const })),
          OWNER,
        );
        const allowed = await app.inject({
          method: "POST",
          url: `/v1/ideas/${seeded.ideaId}/promote`,
          payload: { mode: "gates" },
        });
        assert.equal(allowed.statusCode, 200, allowed.body);
        const promoted = allowed.json() as Idea;
        assert.equal(promoted.status, "viable");
        assert.equal(store.getIdea(seeded.ideaId, OWNER)?.status, "viable");
      } finally {
        await app.close();
        store.close();
      }
    },

    cli: async () => {
      const place = scratch();
      const store = new Store(place.dbPath);
      try {
        const seeded = await seedDecidedIdea(store);
        store.putGates(
          seeded.ideaId,
          store
            .listGates(seeded.ideaId, OWNER)
            .map((item) => ({ ...item, status: "fail" as const })),
          OWNER,
        );
        store.close();
        const blocked = runCliSync(["promote", seeded.ideaId], place.dbPath);
        assert.equal(blocked.status, 3, `a failed gate must not promote: ${blocked.stdout}`);
        assert.match(blocked.stderr, /NOT_PROMOTABLE/);
        assert.match(blocked.stderr, /gate_/);
        const reopened = new Store(place.dbPath);
        try {
          assert.equal(reopened.getIdea(seeded.ideaId, OWNER)?.status, "developed");
          reopened.putGates(
            seeded.ideaId,
            reopened
              .listGates(seeded.ideaId, OWNER)
              .map((item) => ({ ...item, status: "pass" as const })),
            OWNER,
          );
        } finally {
          reopened.close();
        }
        // Control: the same command promotes once the gates pass.
        const allowed = runCliSync(["promote", seeded.ideaId], place.dbPath);
        assert.equal(allowed.status, 0, allowed.stderr);
        const promoted = new Store(place.dbPath);
        try {
          const written = promoted.getIdea(seeded.ideaId, OWNER);
          assert.equal(written?.status, "viable");
          assert.equal(written?.promotion?.mode, "gates");
        } finally {
          promoted.close();
        }
      } finally {
        place.cleanup();
      }
    },
  },

  "verified-span": {
    core: async () => {
      const report = await verifyEvidence([verifiedWithoutSpan()], {
        verifier: new DeterministicClaimVerifier(),
        now: AT,
      });
      const demoted = report.claims[0];
      assert.equal(demoted?.status, "unsupported");
      assert.throws(
        () =>
          compileSpec({
            idea: idea(),
            claims: report.claims,
            gates: [gate({ status: "pass", decided_by: "human" })],
            now: AT,
          }),
        (error: unknown) =>
          error instanceof SpecValidationError &&
          /UNSUPPORTED_CLAIMS/.test(error.message) &&
          error.message.includes("clm_invariant1"),
      );
      // Control: the same claim with a span survives verification and compiles.
      const supported = await verifyEvidence([verifiedWithSpan()], {
        verifier: new DeterministicClaimVerifier(),
        now: AT,
      });
      assert.equal(supported.claims[0]?.status, "verified");
      assert.doesNotThrow(() =>
        compileSpec({
          idea: idea(),
          claims: supported.claims,
          gates: [gate({ status: "pass", decided_by: "human" })],
          now: AT,
        }),
      );
    },

    server: async () => {
      const place = scratch();
      const seededStore = new Store(place.dbPath);
      let store: Store | null = null;
      let app: ReturnType<typeof buildServer> | null = null;
      try {
        const seeded = await seedDecidedIdea(seededStore);
        seededStore.close();
        // Read-old: a span-less `verified` row written before the schema rule.
        insertLegacyClaim(place.dbPath, seeded.ideaId, verifiedWithoutSpan());
        store = new Store(place.dbPath);
        app = buildServer({ auth: "off", store });
        const blocked = await app.inject({
          method: "POST",
          url: `/v1/ideas/${seeded.ideaId}/brief`,
        });
        assert.equal(blocked.statusCode, 422, blocked.body);
        const body = blocked.json() as {
          error?: { code?: string; message?: string; details?: string[] };
        };
        assert.equal(body.error?.code, "BRIEF_VALIDATION_FAILED");
        assert.match(JSON.stringify(body.error?.details ?? []), /UNSUPPORTED_CLAIMS/);
        assert.match(JSON.stringify(body.error?.details ?? []), /clm_invariant1/);

        // Control: swap the span in and the same route compiles.
        store.putClaims(
          seeded.ideaId,
          store
            .listClaims(seeded.ideaId, "local")
            .map((item) =>
              item.id === "clm_invariant1" ? verifiedWithSpan() : item,
            ), "local",
        );
        const allowed = await app.inject({
          method: "POST",
          url: `/v1/ideas/${seeded.ideaId}/brief`,
        });
        assert.equal(allowed.statusCode, 201, allowed.body);
      } finally {
        await app?.close();
        store?.close();
        place.cleanup();
      }
    },

    cli: async () => {
      const place = scratch();
      const store = new Store(place.dbPath);
      try {
        const seeded = await seedDecidedIdea(store);
        // Control first: the idea compiles.
        const clean = runCliSync(["brief", seeded.ideaId], place.dbPath);
        assert.equal(clean.status, 0, clean.stderr);
        store.close();
        insertLegacyClaim(place.dbPath, seeded.ideaId, verifiedWithoutSpan());
        const blocked = runCliSync(["brief", seeded.ideaId], place.dbPath);
        assert.equal(
          blocked.status,
          3,
          `a span-less verified claim must block the brief: ${blocked.stderr}`,
        );
        assert.match(blocked.stderr, /clm_invariant1/);
      } finally {
        place.cleanup();
      }
    },
  },

  contradiction: {
    core: async () => {
      const blocked = contradictedClaim();
      const gates = [gate({ status: "pass", decided_by: "human" })];
      const input = { idea: idea(), claims: [blocked], gates, now: AT };
      // The statement names both surfaces: the brief (`compileBrief`) and the
      // spec (`compileSpec`), and `spec.ts:100` reaches the same judgement.
      for (const compile of [compileBrief, compileSpec]) {
        assert.throws(
          () => compile(input),
          (error: unknown) =>
            (error instanceof BriefValidationError ||
              error instanceof SpecValidationError) &&
            /CONTRADICTED_CLAIMS/.test(error.message) &&
            error.message.includes("clm_invariant1"),
          `${compile.name} must refuse a contradicted claim with its own code`,
        );
      }
      // Control: the same claim, supported rather than contradicted, compiles.
      const clean = verifiedWithSpan();
      for (const compile of [compileBrief, compileSpec]) {
        assert.doesNotThrow(() =>
          compile({ idea: idea(), claims: [clean], gates, now: AT }),
        );
      }
    },

    server: async () => {
      const store = new Store(":memory:");
      const app = buildServer({ auth: "off", store });
      try {
        const seeded = await seedDecidedIdea(store);
        // Control first: the seeded idea compiles.
        const clean = await app.inject({
          method: "POST",
          url: `/v1/ideas/${seeded.ideaId}/brief`,
        });
        assert.equal(clean.statusCode, 201, clean.body);
        appendClaim(store, seeded.ideaId, contradictedClaim());
        const blocked = await app.inject({
          method: "POST",
          url: `/v1/ideas/${seeded.ideaId}/brief`,
        });
        assert.equal(blocked.statusCode, 422, blocked.body);
        const body = blocked.json() as {
          error?: { code?: string; message?: string; details?: string[] };
        };
        assert.equal(body.error?.code, "BRIEF_VALIDATION_FAILED");
        const details = JSON.stringify(body.error?.details ?? []);
        assert.match(details, /CONTRADICTED_CLAIMS/);
        assert.match(details, /clm_invariant1/);
      } finally {
        await app.close();
        store.close();
      }
    },

    cli: async () => {
      const place = scratch();
      const store = new Store(place.dbPath);
      try {
        const seeded = await seedDecidedIdea(store);
        // Control first: the idea compiles.
        const clean = runCliSync(["brief", seeded.ideaId], place.dbPath);
        assert.equal(clean.status, 0, clean.stderr);
        appendClaim(store, seeded.ideaId, contradictedClaim());
        store.close();
        const blocked = runCliSync(["brief", seeded.ideaId], place.dbPath);
        assert.equal(
          blocked.status,
          3,
          `a contradicted claim must block the brief: ${blocked.stderr}`,
        );
        assert.equal(blocked.stdout, "", "a blocked brief writes nothing to stdout");
        assert.match(blocked.stderr, /CONTRADICTED_CLAIMS: clm_/);
      } finally {
        place.cleanup();
      }
    },
  },

  "schema-shape": {
    core: async () => {
      assert.equal(isValid("claim", claim()), true);
      assert.equal(isValid("claim", claim({ confidence: 2 })), false);
      assert.equal(isValid("claim", claim({ status: "proven" as Claim["status"] })), false);
      assert.equal(isValid("gate", gate()), true);
      assert.equal(isValid("gate", gate({ decided_by: "robot" as Gate["decided_by"] })), false);
    },

    store: async () => {
      const store = new Store(":memory:");
      try {
        assert.throws(
          () => store.putClaims("idea_invariant1", [claim({ confidence: 2 })], "local"),
          (error: unknown) => error instanceof SchemaValidationError,
        );
        assert.deepEqual(store.listClaims("idea_invariant1", "local"), []);
        assert.throws(
          () =>
            store.putGates("idea_invariant1", [
              gate({ decided_by: "robot" as Gate["decided_by"] }),
            ], "local"),
          (error: unknown) => error instanceof SchemaValidationError,
        );
        assert.deepEqual(store.listGates("idea_invariant1", "local"), []);
        store.putClaims("idea_invariant1", [claim()], "local");
        assert.equal(store.listClaims("idea_invariant1", "local").length, 1);
      } finally {
        store.close();
      }
    },

    server: async () => {
      const store = new Store(":memory:");
      const app = buildServer({ auth: "off", store });
      try {
        const bad = await app.inject({
          method: "POST",
          url: "/v1/fragments",
          payload: { content: "", privacy: "not-a-privacy" },
        });
        assert.ok(bad.statusCode >= 400 && bad.statusCode < 500, bad.body);
        const missing = await app.inject({
          method: "POST",
          url: "/v1/ideas",
          payload: { fragment_id: "frg_doesnotexist" },
        });
        assert.ok(
          missing.statusCode >= 400 && missing.statusCode < 500,
          missing.body,
        );
      } finally {
        await app.close();
        store.close();
      }
    },

    cli: async () => {
      const place = scratch();
      const store = new Store(place.dbPath);
      try {
        const seeded = await seedDecidedIdea(store);
        store.close();
        const before = new Store(place.dbPath);
        const statusBefore = before
          .listGates(seeded.ideaId, "local")
          .find((item) => item.id === seeded.gateIds[0])?.status;
        before.close();
        const refused = runCliSync(
          ["decide", seeded.ideaId, seeded.gateIds[0] as string, "passed"],
          place.dbPath,
        );
        assert.notEqual(refused.status, 0, refused.stdout);
        const after = new Store(place.dbPath);
        try {
          assert.equal(
            after.listGates(seeded.ideaId, "local").find((item) => item.id === seeded.gateIds[0])
              ?.status,
            statusBefore,
          );
        } finally {
          after.close();
        }
      } finally {
        place.cleanup();
      }
    },
  },

  "owner-scope": {
    store: async () => {
      const store = new Store(":memory:");
      try {
        const captured = fragment();
        store.putFragment(captured, "owner-a");

        // The same id, read by another owner: null, not a cross-tenant row.
        assert.equal(store.getFragment(captured.id, "owner-b"), null);
        assert.deepEqual(store.listFragments("owner-b"), []);
        // A write cannot take over a row that already belongs to someone else.
        assert.throws(
          () => store.putFragment(captured, "owner-b"),
          /OWNER_MISMATCH/,
        );
        // Omitting the owner is refused rather than defaulted to `local`.
        assert.throws(
          // @ts-expect-error the signature requires an owner; so must the runtime.
          () => store.getFragment(captured.id),
          /OWNER_REQUIRED/,
        );
        // Control: the owner that wrote the row still reads it.
        assert.equal(store.getFragment(captured.id, "owner-a")?.id, captured.id);
      } finally {
        store.close();
      }
    },

    server: async () => {
      const store = new Store(":memory:");
      const local = buildServer({ auth: "off", store });
      const other = buildServer({
        auth: "off",
        store,
        principal: Object.freeze({ id: "owner-b", kind: "human", ownerId: "owner-b" }),
      });
      try {
        await seedDecidedIdea(store);
        const fragmentId = store.listFragments("local")[0]?.id;
        assert.ok(fragmentId);
        // Control: the owner that wrote it reads it through the route.
        const own = await local.inject({
          method: "GET",
          url: `/v1/fragments/${fragmentId}`,
        });
        assert.equal(own.statusCode, 200, own.body);
        // Another owner's server answers "not found" and lists nothing.
        const hidden = await other.inject({
          method: "GET",
          url: `/v1/fragments/${fragmentId}`,
        });
        assert.equal(hidden.statusCode, 404, hidden.body);
        const list = await other.inject({ method: "GET", url: "/v1/fragments" });
        assert.equal(list.statusCode, 200, list.body);
        assert.deepEqual((list.json() as { items: unknown[] }).items, []);
      } finally {
        await other.close();
        await local.close();
        store.close();
      }
    },

    cli: async () => {
      const place = scratch();
      const store = new Store(place.dbPath);
      let fragmentId: string | undefined;
      try {
        await seedDecidedIdea(store);
        fragmentId = store.listFragments("local")[0]?.id;
      } finally {
        store.close();
      }
      assert.ok(fragmentId);
      try {
        // `LATENT_OWNER_ID` is the deployment's principal: another owner's CLI
        // run must not see the row, and the error names it as missing.
        const hidden = runCliSync(["show", fragmentId], place.dbPath, {
          LATENT_OWNER_ID: "owner-b",
        });
        assert.notEqual(hidden.status, 0, hidden.stdout);
        assert.match(hidden.stderr, /fragment not found/);
        // Control: the owner that wrote it still sees it.
        const own = runCliSync(["show", fragmentId], place.dbPath, {
          LATENT_OWNER_ID: "local",
        });
        assert.equal(own.status, 0, own.stderr);
      } finally {
        place.cleanup();
      }
    },
  },
};

// --- feature tests: pending rows pin today's bypass -------------------------

/**
 * One pin per pending invariant. These pass *today* because the bypass exists;
 * when the issue lands the pin turns red, which forces the row to `enforced` and
 * the rejection tests to be written.
 */
export const FEATURE_TESTS: Readonly<Record<string, Rejection>> = {
  // pending:#161 (W1-04) closed this: the row is enforced above, and its
  // rejection drivers live in REJECTIONS.contradiction.
};

// --- fuzz drivers ----------------------------------------------------------

const LEGAL_STATUS = new Set<string>(["pass", "fail", "unknown", "waived"]);

async function fuzzCore(item: FuzzCase): Promise<void> {
  const status = item.kind === "status" ? String(item.text) : "pass";
  const decider = item.kind === "concurrent" ? "model" : "human";
  const principal = {
    id: `${decider}_fuzz1`,
    kind: decider === "human" ? ("human" as const) : ("agent" as const),
    ownerId: "local",
  };
  let decided: Gate | null = null;
  try {
    decided = decideGate(
      gate(),
      status as Gate["status"],
      { principal },
    );
  } catch (error) {
    if (status === "pass" && decider !== "human") return;
    if (status === "waived" && decider !== "human") return;
    if (!(error instanceof GateError)) throw error;
    return;
  }
  if (decided.status === "pass" || decided.status === "waived") {
    assert.equal(
      decided.decided_by,
      "human",
      `a ${decided.status} hard gate must be human-decided`,
    );
  }
  assert.equal(decided.decided_by, decider);
  if (!LEGAL_STATUS.has(String(decided.status))) {
    // An illegal status can be constructed in memory but can never be persisted.
    assert.equal(isValid("gate", decided), false);
  }
}

async function fuzzStore(item: FuzzCase): Promise<void> {
  const store = new Store(":memory:");
  try {
    const payload = claim();
    if (item.kind === "nan") payload.confidence = Number.NaN;
    if (item.kind === "oversized") payload.text = String(item.text);
    if (item.kind === "garbage") payload.text = String(item.text);
    if (item.kind === "status") payload.status = String(item.text) as Claim["status"];
    if (item.kind === "duplicate-url") {
      payload.sources = [source(), source()];
    }
    try {
      store.putClaims("idea_invariant1", [payload], "local");
    } catch (error) {
      if (!(error instanceof SchemaValidationError)) throw error;
      assert.deepEqual(store.listClaims("idea_invariant1", "local"), []);
      return;
    }
    const stored = store.listClaims("idea_invariant1", "local");
    assert.equal(stored.length, 1);
    assert.equal(isValid("claim", stored[0]), true);
  } finally {
    store.close();
  }
}

async function fuzzServer(item: FuzzCase): Promise<void> {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const content =
      item.kind === "nan" ? null : String(item.text).slice(0, 64 * 1024);
    const created = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content },
    });
    if (created.statusCode === 201) {
      const body = created.json() as { id?: string };
      assert.ok(body.id?.startsWith("frg_"));
    } else {
      // The invariant is "an invalid shape is never persisted". The status code
      // is a separate contract: an oversized fragment is still classified
      // INTERNAL rather than 400 today (recorded as a finding in the PR, not
      // fixed by a test-only card), so this driver checks storage, not codes.
      const stored = store
        .listFragments("local", 500)
        .find((fragment) => fragment.content === content);
      assert.equal(stored, undefined, "a refused fragment must not be stored");
    }
    const ideaRes = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: item.kind === "duplicate-url" ? String(item.text) : null },
    });
    assert.ok(
      ideaRes.statusCode < 500,
      `the API must not 500 on fuzz input: ${ideaRes.statusCode} ${ideaRes.body}`,
    );
  } finally {
    await app.close();
    store.close();
  }
}

/** The CLI cannot receive a 1 MiB argument: `execve` caps one at 128 KiB. */
const CLI_FUZZ_OVERSIZED = 120 * 1024;

async function fuzzCli(
  seed: number,
  item: FuzzCase,
  template: { dir: string; dbPath: string; ideaId: string; gateId: string },
): Promise<void> {
  const caseDb = join(template.dir, `case-${item.index}.sqlite`);
  copyFileSync(template.dbPath, caseDb);
  const status = item.kind === "nan" ? "NaN" : String(item.text).slice(0, CLI_FUZZ_OVERSIZED);
  const result = await runCli(
    ["decide", template.ideaId, template.gateId, status],
    caseDb,
  );
  if (result.stderr.includes("TypeError") || result.stderr.includes("ReferenceError")) {
    throw fuzzFailure(seed, "cli", item, `the CLI crashed: ${result.stderr}`);
  }
  assert.ok(
    result.status !== null && [0, 1, 2, 3].includes(result.status),
    `unexpected exit code ${String(result.status)}: ${result.stderr}`,
  );
  if (result.status === 0) {
    const store = new Store(caseDb);
    try {
      const decided = store
        .listGates(template.ideaId, "local")
        .find((entry) => entry.id === template.gateId);
      assert.equal(decided?.decided_by, "human");
    } finally {
      store.close();
    }
  }
}

/** Run every case for one entry; the first failure carries the seed fingerprint. */
export async function fuzzEntry(entry: Entry, seed: number): Promise<void> {
  const options = entry === "cli" ? { oversizedBytes: CLI_FUZZ_OVERSIZED } : {};
  const cases = fuzzCases(seed, entry, options);
  if (entry === "cli") {
    const place = scratch();
    try {
      const store = new Store(place.dbPath);
      const seeded = await seedDecidedIdea(store);
      store.close();
      const template = {
        ...place,
        ideaId: seeded.ideaId,
        gateId: seeded.gateIds[0] as string,
      };
      const batch = 24;
      for (let start = 0; start < cases.length; start += batch) {
        const slice = cases.slice(start, start + batch);
        await Promise.all(
          slice.map(async (item) => {
            try {
              await fuzzCli(seed, item, template);
            } catch (error) {
              if (error instanceof Error && error.message.startsWith("FUZZ_SEED=")) {
                throw error;
              }
              throw fuzzFailure(
                seed,
                "cli",
                item,
                error instanceof Error ? error.message : String(error),
              );
            }
          }),
        );
      }
    } finally {
      place.cleanup();
    }
    return;
  }
  for (const item of cases) {
    try {
      if (entry === "core") await fuzzCore(item);
      else if (entry === "store") await fuzzStore(item);
      else await fuzzServer(item);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("FUZZ_SEED=")) throw error;
      throw fuzzFailure(
        seed,
        entry,
        item,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}

/** Keys the table test counts as covered: rejections plus pending feature tests. */
export function coveredKeys(): string[] {
  const keys: string[] = [];
  for (const [id, byEntry] of Object.entries(REJECTIONS)) {
    for (const entry of Object.keys(byEntry)) keys.push(`${id}@${entry}`);
  }
  for (const id of Object.keys(FEATURE_TESTS)) keys.push(`${id}@pending`);
  return keys;
}

/** Explicit imports kept referenced for the fixtures' contract tests. */
export const FIXTURES = {
  idea,
  gate,
  claim,
  source,
  verifiedWithoutSpan,
  verifiedWithSpan,
  BriefValidationError,
} as const;
