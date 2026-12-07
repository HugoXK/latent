import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { buildServer, VERTICAL_PACKS } from "../src/index.js";
import { Store } from "@latent/store";
import { validateVerticalPack } from "@latent/core";

test("every shipped pack passes the pack contract", () => {
  for (const pack of VERTICAL_PACKS) {
    assert.deepEqual(
      validateVerticalPack(pack),
      [],
      `${pack.id} must satisfy the pack contract`,
    );
  }
  assert.deepEqual(
    VERTICAL_PACKS.map((pack) => pack.id),
    ["igem", "research", "startup", "grant"],
  );
});

test("the vertical registry is public and complete", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const res = await app.inject({ method: "GET", url: "/v1/verticals" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      items: Array<{ id: string; name: string; questions: number; gates: number }>;
    };
    assert.deepEqual(
      body.items.map((item) => item.id),
      ["igem", "research", "startup", "grant"],
    );
    for (const item of body.items) {
      assert.ok(item.name.length > 0, item.id);
      assert.ok(item.questions > 0, item.id);
      assert.ok(item.gates > 0, item.id);
    }
  } finally {
    await app.close();
    store.close();
  }
});

test("an idea developed against a non-default pack resolves that pack everywhere", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const fragment = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "does a bilingual retrieval prompt change recall" },
    });
    assert.equal(fragment.statusCode, 201);
    const fragmentId = (fragment.json() as { id: string }).id;

    const developed = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: fragmentId, vertical: "research" },
    });
    assert.equal(developed.statusCode, 201, developed.body);
    const body = developed.json() as {
      idea: { id: string; vertical: string };
      gates: Array<{ name: string }>;
    };
    assert.equal(body.idea.vertical, "research");
    assert.ok(body.gates.some((gate) => gate.name === "falsifiable question"));

    // The interview is the research pack's, not the iGEM default's.
    const constraints = await app.inject({
      method: "GET",
      url: `/v1/ideas/${body.idea.id}/constraints`,
    });
    assert.equal(constraints.statusCode, 200);
    const constraintBody = constraints.json() as {
      questions: Array<{ variable: string }>;
      next_question: { variable: string } | null;
    };
    assert.ok(
      constraintBody.questions.some((question) => question.variable === "field"),
    );
    assert.ok(
      constraintBody.next_question &&
        constraintBody.questions.some(
          (question) => question.variable === constraintBody.next_question?.variable,
        ),
      "the next question must belong to the research pack",
    );

    // An iGEM variable is not in the research pack, so the server refuses it
    // instead of writing a answer no gate can read.
    const wrong = await app.inject({
      method: "POST",
      url: `/v1/ideas/${body.idea.id}/constraints/answer`,
      payload: { variable: "lab.readers", value: "plate_reader" },
    });
    assert.equal(wrong.statusCode, 400);

    const answered = await app.inject({
      method: "POST",
      url: `/v1/ideas/${body.idea.id}/constraints/answer`,
      payload: { variable: "question", value: "Does a bilingual prompt raise recall?" },
    });
    assert.equal(answered.statusCode, 200, answered.body);
  } finally {
    await app.close();
    store.close();
  }
});

test("an unknown vertical is refused by name", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const fragment = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "a fragment" },
    });
    const fragmentId = (fragment.json() as { id: string }).id;
    const res = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: fragmentId, vertical: "startup-pack" },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(
      (res.json() as { error: { code: string } }).error.code,
      "UNKNOWN_VERTICAL",
    );
  } finally {
    await app.close();
    store.close();
  }
});

test("the plan projection is read-only and marks a template timeline illustrative", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const fragment = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "arsenic biosensor for soil" },
    });
    const fragmentId = (fragment.json() as { id: string }).id;
    const developed = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: fragmentId, vertical: "igem" },
    });
    const ideaId = (developed.json() as { idea: { id: string } }).idea.id;
    await app.inject({
      method: "POST",
      url: `/v1/ideas/${ideaId}/constraints/answer`,
      payload: { variable: "time.summer_weeks", value: 6 },
    });

    const plan = await app.inject({
      method: "GET",
      url: `/v1/ideas/${ideaId}/plan`,
    });
    assert.equal(plan.statusCode, 200);
    const body = plan.json() as {
      vertical: string;
      illustrative: boolean;
      timeline: { p50_weeks: number; p90_weeks: number } | null;
      answers: Array<{ variable: string; value: unknown }>;
    };
    assert.equal(body.vertical, "igem");
    assert.equal(body.illustrative, true);
    assert.ok(body.timeline);
    assert.ok(body.timeline!.p50_weeks > 0);
    assert.ok(
      body.answers.some(
        (answer) => answer.variable === "time.summer_weeks" && answer.value === 6,
      ),
    );

    // A plan read writes nothing: the same idea is still readable at v1.
    const readBack = await app.inject({
      method: "GET",
      url: `/v1/ideas/${ideaId}`,
    });
    assert.equal(
      (readBack.json() as { idea: { version: number } }).idea.version,
      1,
    );
  } finally {
    await app.close();
    store.close();
  }
});

test("the component planner refuses an unknown grade and never writes", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const empty = await app.inject({
      method: "POST",
      url: "/v1/verticals/igem/components",
      payload: { components: [] },
    });
    assert.equal(empty.statusCode, 400);

    const bad = await app.inject({
      method: "POST",
      url: "/v1/verticals/igem/components",
      payload: { components: [{ name: "arsR", source: "doi:10.1/x", grade: "D" }] },
    });
    assert.equal(bad.statusCode, 400);
    assert.equal(
      (bad.json() as { error: { code: string } }).error.code,
      "INVALID_COMPONENT_GRADE",
    );

    const ok = await app.inject({
      method: "POST",
      url: "/v1/verticals/igem/components",
      payload: {
        components: [
          { name: "arsR", source: "doi:10.1/x", grade: "A" },
          { name: "pLac-mRFP", source: "Registry", grade: "B" },
          { name: "novel part", source: "sequence", grade: "C", length_bp: 900 },
        ],
      },
    });
    assert.equal(ok.statusCode, 200, ok.body);
    const body = ok.json() as {
      table: { reuse: number; recharacterise: number; build: number; total_weeks: number };
      markdown: string;
    };
    assert.equal(body.table.reuse, 1);
    assert.equal(body.table.recharacterise, 1);
    assert.equal(body.table.build, 1);
    assert.ok(body.table.total_weeks > 0);
    assert.match(body.markdown, /arsR/);
    // The calculation stores nothing: there is still no idea in the store.
    const ideas = await app.inject({ method: "GET", url: "/v1/ideas" });
    assert.deepEqual((ideas.json() as { items: unknown[] }).items, []);
  } finally {
    await app.close();
    store.close();
  }
});

test("pack routes declare their scope, so a token can read them", async () => {
  const store = new Store(":memory:");
  const token = randomBytes(32).toString("base64url");
  const app = buildServer({ store, auth: { token } });
  try {
    for (const url of ["/healthz", "/readyz", "/", "/assets/app.js"]) {
      const res = await app.inject({ method: "GET", url });
      assert.equal(res.statusCode, 200, url);
    }

    const denied = await app.inject({ method: "GET", url: "/v1/verticals" });
    assert.equal(denied.statusCode, 401);
    assert.match(String(denied.headers["www-authenticate"] ?? ""), /^Bearer /);

    const packs = await app.inject({
      method: "GET",
      url: "/v1/verticals",
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(packs.statusCode, 200, packs.body);
    const ids = (packs.json() as { items: Array<{ id: string }> }).items.map((pack) => pack.id);
    assert.deepEqual(ids, ["igem", "research", "startup", "grant"]);

    const ideas = await app.inject({
      method: "GET",
      url: "/v1/ideas",
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(ideas.statusCode, 200);
  } finally {
    await app.close();
    store.close();
  }
});

test("a public deployment refuses a foreign Host header", async () => {
  const store = new Store(":memory:");
  const app = buildServer({
    auth: "off",
    store,
    allowedHosts: ["latent.example.test"],
  });
  try {
    const foreign = await app.inject({
      method: "GET",
      url: "/healthz",
      headers: { host: "attacker.example" },
    });
    assert.equal(foreign.statusCode, 421);
    assert.equal(
      (foreign.json() as { error: { code: string } }).error.code,
      "HOST_NOT_ALLOWED",
    );

    const named = await app.inject({
      method: "GET",
      url: "/healthz",
      headers: { host: "latent.example.test" },
    });
    assert.equal(named.statusCode, 200);

    const loopback = await app.inject({ method: "GET", url: "/healthz" });
    assert.equal(loopback.statusCode, 200);
  } finally {
    await app.close();
    store.close();
  }
});
