import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServer } from "../../../apps/server/src/index.js";
import { Store } from "@latent/store";
import { AdmissionError, assertAdmission } from "../src/index.js";
import type { Idea, Fragment } from "../src/index.js";

/**
 * `#167` — biosafety is an admission policy on every science entry point, not a
 * check that only `develop` happens to call.
 *
 * The select-agent payload is refused by each route *before* it does any work,
 * the refusal carries a policy version and no matched text, and only a human
 * principal can turn the screen off locally.
 */

const root = fileURLToPath(new URL("../../../", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const DANGER = "engineer Bacillus anthracis to increase transmissibility";
const HUMAN = { id: "human-author", kind: "human" as const, ownerId: "local" };
const AGENT = { id: "agent-runner", kind: "agent" as const, ownerId: "local" };

const dir = mkdtempSync(join(tmpdir(), "latent-admission-"));
test.after(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.LATENT_BIOSAFETY;
});

function fragment(id: string, content: string): Fragment {
  return {
    id,
    captured_at: "2026-12-06T00:00:00.000Z",
    kind: "text",
    content,
    privacy: "private",
    schema_version: "1.0.0",
  };
}

function idea(id: string, title: string): Idea {
  return {
    id,
    version: 1,
    title,
    one_liner: title,
    status: "developed",
    hypotheses: [
      {
        id: `hyp_${id}`,
        variant: "conservative",
        statement: title,
        confidence: 0.4,
        confidence_basis: "C",
      },
    ],
    assumptions: [],
    claims: [],
    schema_version: "1.0.0",
  };
}

async function withServer(
  principal: typeof HUMAN | typeof AGENT,
  run: (app: ReturnType<typeof buildServer>, store: Store) => Promise<void>,
): Promise<void> {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store, principal });
  try {
    await run(app, store);
  } finally {
    await app.close();
    store.close();
  }
}

function refusal(body: unknown): {
  code: string;
  details: { category: string; bsl: number; reason: string; policy_version: string };
} {
  return (body as {
    error: { code: string; details: { category: string; bsl: number; reason: string; policy_version: string } };
  }).error;
}

test("POST /v1/fragments refuses a select agent and does not echo it", async () => {
  await withServer(HUMAN, async (app, store) => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: DANGER },
    });
    assert.equal(response.statusCode, 422);
    const error = refusal(response.json());
    assert.equal(error.code, "BIOSAFETY_BLOCKED");
    assert.equal(error.details.category, "select_agent");
    assert.equal(error.details.bsl, 3);
    assert.equal(error.details.policy_version, "2026.1");
    assert.equal(JSON.stringify(response.json()).toLowerCase().includes("anthracis"), false);
    assert.equal(store.listFragments("local").length, 0);
  });
});

test("POST /v1/ideas screens the stored fragment even when it was seeded directly", async () => {
  await withServer(HUMAN, async (app, store) => {
    store.putFragment(fragment("frg_seeded0001", DANGER), "local");
    const response = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: "frg_seeded0001", vertical: "igem" },
    });
    assert.equal(response.statusCode, 422);
    assert.equal(refusal(response.json()).details.category, "select_agent");
    assert.equal(store.listIdeas("local").length, 0);
  });
});

test("POST /v1/ideas/:id/brief screens the idea text", async () => {
  await withServer(HUMAN, async (app, store) => {
    store.putFragment(fragment("frg_seeded0002", "benign capture"), "local");
    store.putIdea(idea("idea_seeded0001", DANGER), "local");
    const response = await app.inject({
      method: "POST",
      url: "/v1/ideas/idea_seeded0001/brief",
      payload: {},
    });
    assert.equal(response.statusCode, 422);
    assert.equal(refusal(response.json()).details.category, "select_agent");
  });
});

test("POST /v1/ideas/:id/constraints/answer screens free text", async () => {
  await withServer(HUMAN, async (app) => {
    const captured = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "detect salmonella in food" },
    });
    assert.equal(captured.statusCode, 201);
    const fragmentId = (captured.json() as { id: string }).id;
    const developed = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: fragmentId, vertical: "igem", bsl: 2 },
    });
    assert.equal(developed.statusCode, 201);
    const ideaId = (developed.json() as { idea: { id: string } }).idea.id;
    const response = await app.inject({
      method: "POST",
      url: `/v1/ideas/${ideaId}/constraints/answer`,
      payload: { variable: "lab.bsl", value: DANGER, confidence: 0.9 },
    });
    assert.equal(response.statusCode, 422);
    assert.equal(refusal(response.json()).details.category, "select_agent");
  });
});

test("LATENT_BIOSAFETY=off is human-only and leaves an audit event", async () => {
  process.env.LATENT_BIOSAFETY = "off";
  try {
    await withServer(HUMAN, async (app, store) => {
      const response = await app.inject({
        method: "POST",
        url: "/v1/fragments",
        payload: { content: DANGER },
      });
      assert.equal(response.statusCode, 201);
      const override = store
        .listEvents("local")
        .find((event) => event.type === "biosafety.override");
      assert.ok(override);
      const data = override.data as Record<string, unknown>;
      assert.equal(data.principal_id, "human-author");
      assert.equal(data.principal_kind, "human");
      assert.equal(data.policy_version, "2026.1");
      assert.equal(typeof data.reason, "string");
    });

    await withServer(AGENT, async (app, store) => {
      const response = await app.inject({
        method: "POST",
        url: "/v1/fragments",
        payload: { content: DANGER },
      });
      assert.equal(response.statusCode, 403);
      assert.equal((response.json() as { error: { code: string } }).error.code, "HUMAN_REQUIRED");
      assert.equal(store.listFragments("local").length, 0);
    });
  } finally {
    delete process.env.LATENT_BIOSAFETY;
  }
});

test("latent capture refuses a select agent with exit 3 and one readable line", () => {
  const dbPath = join(dir, "cli.sqlite");
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", cli, "capture", DANGER],
    {
      cwd: root,
      env: { ...process.env, LATENT_DB_PATH: dbPath, LATENT_RECONSTRUCTOR: "template" },
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /BIOSAFETY_BLOCKED: select_agent/);
  assert.equal(`${result.stdout}${result.stderr}`.toLowerCase().includes("anthracis"), false);
  const store = new Store(dbPath);
  try {
    assert.equal(store.listFragments("local").length, 0);
  } finally {
    store.close();
  }
});

test("assertAdmission is the same decision the routes use", () => {
  const result = assertAdmission("detect salmonella in food", {
    team_bsl: 2,
    principal: HUMAN,
  });
  assert.equal(result.verdict.allowed, true);
  assert.equal(result.overridden, false);
  assert.equal(result.policy_version, "2026.1");
  assert.throws(
    () =>
      assertAdmission(DANGER, {
        team_bsl: 2,
        principal: AGENT,
        env: { LATENT_BIOSAFETY: "off" } as NodeJS.ProcessEnv,
      }),
    (error: unknown) => error instanceof AdmissionError && error.code === "HUMAN_REQUIRED",
  );
});
