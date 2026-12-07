/**
 * `#166`: a gate decision records *who* decided it and, for a waiver, the human
 * approval that authorised it. The engine refuses an agent or a service on a
 * hard gate and refuses a waiver that carries only half of its evidence; the
 * API and the CLI answer the same code the engine raised.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  GateError,
  createApplication,
  decideGate,
} from "../src/index.js";
import type { Gate, Principal } from "../src/index.js";
import { Store } from "../../store/src/index.js";
import { TemplateReconstructor } from "../../adapters/src/index.js";
import { igem } from "../../vertical-igem/src/index.js";
import { buildServer } from "../../../apps/server/src/index.js";

const AGENT: Principal = { id: "agent_audit1", kind: "agent", ownerId: "local" };
const SERVICE: Principal = { id: "svc_ci1", kind: "service", ownerId: "local" };
const ANALYST: Principal = {
  id: "analyst_audit1",
  kind: "human",
  ownerId: "local",
};

function gate(overrides: Partial<Gate> = {}): Gate {
  return {
    id: "gate_principal1",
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

function decision(principal: Principal, approvalId: string | null = null) {
  return { principal, approval_id: approvalId };
}

test("an agent principal cannot pass a hard gate", () => {
  assert.throws(
    () => decideGate(gate(), "pass", decision(AGENT)),
    (error: unknown) =>
      error instanceof GateError && error.code === "HUMAN_REQUIRED",
  );
});

test("a service principal cannot waive even a soft gate", () => {
  assert.throws(
    () =>
      decideGate(
        gate({ hard: false }),
        "waived",
        decision(SERVICE, "evt_approval0001"),
        "accepted risk",
      ),
    (error: unknown) =>
      error instanceof GateError && error.code === "HUMAN_REQUIRED",
  );
});

test("a soft gate accepts an agent pass and names the decider the schema allows", () => {
  const byAgent = decideGate(gate({ hard: false }), "pass", decision(AGENT));
  assert.equal(byAgent.status, "pass");
  assert.equal(byAgent.decided_by, "model");
  const byService = decideGate(gate({ hard: false }), "pass", decision(SERVICE));
  assert.equal(byService.decided_by, "rule");
});

test("a waiver needs a reason as well as an approval id", () => {
  assert.throws(
    () => decideGate(gate(), "waived", decision(ANALYST), "accepted risk"),
    (error: unknown) =>
      error instanceof GateError && error.code === "APPROVAL_REQUIRED",
    "a reason without the approval record is refused",
  );
  assert.throws(
    () =>
      decideGate(
        gate(),
        "waived",
        decision(ANALYST, "evt_approval0001"),
        "   ",
      ),
    (error: unknown) =>
      error instanceof GateError && error.code === "APPROVAL_REQUIRED",
    "an approval id without a reason is refused",
  );
});

test("a human waiver carrying both halves is accepted", () => {
  const waived = decideGate(
    gate(),
    "waived",
    decision(ANALYST, "evt_approval0001"),
    "out of scope for this pilot",
  );
  assert.equal(waived.status, "waived");
  assert.equal(waived.decided_by, "human");
  assert.equal(waived.reason, "out of scope for this pilot");
});

async function seeded(principal?: Principal) {
  const store = new Store(":memory:");
  const app = createApplication({
    store,
    reconstructor: new TemplateReconstructor(),
    vertical: igem,
    ...(principal === undefined ? {} : { principal }),
  });
  const fragment = app.capture("soil biosensor for arsenic");
  const developed = await app.develop(fragment.id);
  return { store, app, ideaId: developed.idea.id, gates: developed.gates };
}

test("the application refuses an agent hard-gate pass and writes no event", async () => {
  const { store, app, ideaId, gates } = await seeded(AGENT);
  try {
    assert.throws(
      () => app.decideGate(ideaId, gates[0]!.id, "pass"),
      (error: unknown) =>
        error instanceof GateError && error.code === "HUMAN_REQUIRED",
    );
    assert.equal(
      store.listEvents("local").filter((event) => event.type === "gate.decided")
        .length,
      0,
      "a refused decision must not leave an audit row",
    );
  } finally {
    store.close();
  }
});

test("the gate.decided event carries the principal, the approval and the reason", async () => {
  const { store, app, ideaId, gates } = await seeded(ANALYST);
  try {
    app.decideGate(ideaId, gates[0]!.id, "waive", {
      reason: "out of scope for this pilot",
      approval_id: "evt_approval0001",
    });
    const event = store
      .listEvents("local", ideaId)
      .find((item) => item.type === "gate.decided");
    assert.ok(event, "the decision appends one audit event");
    const data = event.data as Record<string, unknown>;
    assert.equal(data.gate_id, gates[0]!.id);
    assert.equal(data.status, "waived");
    assert.equal(data.decided_by, "human");
    assert.equal(data.principal_id, "analyst_audit1");
    assert.equal(data.principal_kind, "human");
    assert.equal(data.approval_id, "evt_approval0001");
    assert.equal(data.reason, "out of scope for this pilot");
    assert.doesNotMatch(JSON.stringify(event), /gh[pousr]_[A-Za-z0-9]{8,}|Bearer /);
  } finally {
    store.close();
  }
});

test("the API answers an agent hard-gate pass with 403", async () => {
  const { store, ideaId, gates } = await seeded();
  const app = buildServer({ auth: "off", store, principal: AGENT });
  try {
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${ideaId}/gates/${gates[0]!.id}/decide`,
      payload: { status: "pass" },
    });
    assert.equal(res.statusCode, 403, res.body);
    assert.equal(
      (res.json() as { error: { code: string } }).error.code,
      "HUMAN_REQUIRED",
    );
  } finally {
    await app.close();
    store.close();
  }
});

test("the API refuses a waiver with no approval id and accepts one with it", async () => {
  const { store, ideaId, gates } = await seeded();
  const app = buildServer({ auth: "off", store, principal: ANALYST });
  try {
    const refused = await app.inject({
      method: "POST",
      url: `/v1/ideas/${ideaId}/gates/${gates[0]!.id}/decide`,
      payload: { status: "waive", reason: "out of scope" },
    });
    assert.equal(refused.statusCode, 400, refused.body);
    assert.equal(
      (refused.json() as { error: { code: string } }).error.code,
      "APPROVAL_REQUIRED",
    );
    const accepted = await app.inject({
      method: "POST",
      url: `/v1/ideas/${ideaId}/gates/${gates[0]!.id}/decide`,
      payload: {
        status: "waive",
        reason: "out of scope",
        approval_id: "evt_approval0001",
      },
    });
    assert.equal(accepted.statusCode, 200, accepted.body);
    assert.equal((accepted.json() as Gate).status, "waived");
    const event = store
      .listEvents("local", ideaId)
      .find((item) => item.type === "gate.decided");
    assert.equal(
      (event?.data as { approval_id?: unknown } | undefined)?.approval_id,
      "evt_approval0001",
    );
  } finally {
    await app.close();
    store.close();
  }
});

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");

function runCli(
  args: string[],
  dbPath: string,
  extraEnv: NodeJS.ProcessEnv = {},
): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: {
      ...process.env,
      LATENT_DB_PATH: dbPath,
      LATENT_RECONSTRUCTOR: "template",
      ...extraEnv,
    },
    encoding: "utf8",
  });
}

test("the CLI refuses an agent hard-gate pass and a waiver without an approval id", async () => {
  const place = mkdtempSync(join(tmpdir(), "latent-gate-principal-"));
  const dbPath = join(place, "latent.sqlite");
  try {
    const cliStore = new Store(dbPath);
    const cliApp = createApplication({
      store: cliStore,
      reconstructor: new TemplateReconstructor(),
      vertical: igem,
    });
    const fragment = cliApp.capture("soil biosensor for arsenic");
    const developed = await cliApp.develop(fragment.id);
    cliStore.close();

    const asAgent = runCli(
      ["decide", developed.idea.id, developed.gates[0]!.id, "pass", "--json"],
      dbPath,
      { LATENT_PRINCIPAL_ID: "agent_cli1", LATENT_PRINCIPAL_KIND: "agent" },
    );
    assert.equal(asAgent.status, 3, asAgent.stderr);
    assert.equal(
      (JSON.parse(asAgent.stderr) as { error: { code: string } }).error.code,
      "HUMAN_REQUIRED",
    );

    const noApproval = runCli(
      [
        "decide",
        developed.idea.id,
        developed.gates[0]!.id,
        "waive",
        "--reason",
        "out of scope",
        "--json",
      ],
      dbPath,
      { LATENT_PRINCIPAL_ID: "analyst_cli1", LATENT_PRINCIPAL_KIND: "human" },
    );
    assert.equal(noApproval.status, 3, noApproval.stderr);
    assert.equal(
      (JSON.parse(noApproval.stderr) as { error: { code: string } }).error.code,
      "APPROVAL_REQUIRED",
    );

    const approved = runCli(
      [
        "decide",
        developed.idea.id,
        developed.gates[0]!.id,
        "waive",
        "--reason",
        "out of scope",
        "--approval-id",
        "evt_approval0001",
        "--json",
      ],
      dbPath,
      { LATENT_PRINCIPAL_ID: "analyst_cli1", LATENT_PRINCIPAL_KIND: "human" },
    );
    assert.equal(approved.status, 0, approved.stderr);
    const reopened = new Store(dbPath);
    try {
      const event = reopened
        .listEvents("local", developed.idea.id)
        .find((item) => item.type === "gate.decided");
      const data = event?.data as Record<string, unknown>;
      assert.equal(data.principal_id, "analyst_cli1");
      assert.equal(data.approval_id, "evt_approval0001");
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(place, { recursive: true, force: true });
  }
});
