import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { buildServer } from "../src/index.js";
import { ROUTE_SCOPES } from "../src/auth.js";

const errorOf = (res: { json(): unknown }) =>
  (res.json() as { error: { code: string; message?: string } }).error;
import { FixtureExistenceProvider, type Claim } from "@latent/core";
import { Store } from "@latent/store";
import { seedDecidedIdea } from "../../../packages/core/test/support/entries.js";

test("API: fragment -> idea -> decide -> brief", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const fragmentRes = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "soil biosensor for heavy metals" },
    });
    assert.equal(fragmentRes.statusCode, 201);
    const fragment = fragmentRes.json() as { id: string };

    const ideaRes = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: fragment.id, vertical: "igem" },
    });
    assert.equal(ideaRes.statusCode, 201);
    const body = ideaRes.json() as {
      idea: { id: string; assumptions: Array<{ id: string }> };
      gates: Array<{ id: string }>;
    };

    const blocked = await app.inject({
      method: "POST",
      url: `/v1/ideas/${body.idea.id}/brief`,
    });
    assert.equal(blocked.statusCode, 409);

    const constraintsRes = await app.inject({
      method: "GET",
      url: `/v1/ideas/${body.idea.id}/constraints`,
    });
    assert.equal(constraintsRes.statusCode, 200);
    const constraints = constraintsRes.json() as {
      blocking: string[];
      next_question: { blocking?: boolean } | null;
    };
    assert.ok(constraints.blocking.length > 0);
    assert.equal(constraints.next_question?.blocking, true);

    const answers: Array<[string, number | string]> = [
      ["lab.bsl", 1],
      ["lab.readers", "plate_reader"],
      ["time.summer_weeks", 6],
      ["success.metric", "detection_limit"],
    ];
    for (const [variable, value] of answers) {
      const res = await app.inject({
        method: "POST",
        url: `/v1/ideas/${body.idea.id}/constraints/answer`,
        payload: { variable, value },
      });
      assert.equal(res.statusCode, 200);
    }

    const multi = await app.inject({
      method: "POST",
      url: `/v1/ideas/${body.idea.id}/constraints/answer`,
      payload: { variable: "lab.equipment", value: ["plate_reader", "hplc"] },
    });
    assert.equal(multi.statusCode, 200);

    const text = await app.inject({
      method: "POST",
      url: `/v1/ideas/${body.idea.id}/constraints/answer`,
      payload: { variable: "candidate.a", value: "soil biosensor for arsenic" },
    });
    assert.equal(text.statusCode, 200);

    for (const assumption of body.idea.assumptions) {
      const res = await app.inject({
        method: "POST",
        url: `/v1/ideas/${body.idea.id}/assumptions/${assumption.id}/decide`,
        payload: { status: "confirmed" },
      });
      assert.equal(res.statusCode, 200);
    }

    for (const gate of body.gates) {
      const res = await app.inject({
        method: "POST",
        url: `/v1/ideas/${body.idea.id}/gates/${gate.id}/decide`,
        payload: { status: "pass", reason: "test" },
      });
      assert.equal(res.statusCode, 200);
    }

    // The HTTP surface is the second place a human decision enters; it must land
    // in the ledger the same way the CLI's does, one event per gate (#281).
    const decisions = store
      .listEvents("local", body.idea.id)
      .filter((event) => event.type === "gate.decided");
    assert.equal(decisions.length, body.gates.length);
    assert.deepEqual(
      decisions.map((event) => (event.data as { gate_id: string }).gate_id).sort(),
      body.gates.map((gate) => gate.id).sort(),
    );
    for (const event of decisions) {
      assert.equal((event.data as { decided_by: string }).decided_by, "human");
    }

    const briefRes = await app.inject({
      method: "POST",
      url: `/v1/ideas/${body.idea.id}/brief`,
    });
    assert.equal(briefRes.statusCode, 201);
    const brief = briefRes.json() as {
      unknowns: string[];
      validators: unknown[];
      evidence: string[];
    };
    assert.ok(brief.unknowns.length >= 1);
    assert.equal(brief.validators.length, 4);

    const stored = await app.inject({
      method: "GET",
      url: `/v1/ideas/${body.idea.id}`,
    });
    assert.equal(stored.statusCode, 200);
  } finally {
    await app.close();
    store.close();
  }
});

test("API: a contradicted claim blocks the brief with its own code", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const fragmentRes = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "soil biosensor for heavy metals" },
    });
    const fragment = fragmentRes.json() as { id: string };
    const ideaRes = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: fragment.id, vertical: "igem" },
    });
    const body = ideaRes.json() as {
      idea: { id: string; assumptions: Array<{ id: string }> };
      gates: Array<{ id: string }>;
    };

    const answers: Array<[string, number | string]> = [
      ["lab.bsl", 1],
      ["lab.readers", "plate_reader"],
      ["time.summer_weeks", 6],
      ["success.metric", "detection_limit"],
    ];
    for (const [variable, value] of answers) {
      const res = await app.inject({
        method: "POST",
        url: `/v1/ideas/${body.idea.id}/constraints/answer`,
        payload: { variable, value },
      });
      assert.equal(res.statusCode, 200);
    }
    for (const assumption of body.idea.assumptions) {
      const res = await app.inject({
        method: "POST",
        url: `/v1/ideas/${body.idea.id}/assumptions/${assumption.id}/decide`,
        payload: { status: "confirmed" },
      });
      assert.equal(res.statusCode, 200);
    }
    for (const gate of body.gates) {
      const res = await app.inject({
        method: "POST",
        url: `/v1/ideas/${body.idea.id}/gates/${gate.id}/decide`,
        payload: { status: "pass", reason: "test" },
      });
      assert.equal(res.statusCode, 200);
    }

    store.putClaims(body.idea.id, [
      {
        id: "clm_probe0003",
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
            accessed_at: "2026-12-01T00:00:00Z",
          },
        ],
        verifier: "contradiction-v1",
        verified_at: "2026-12-01T00:00:00Z",
      },
    ], "local");

    const briefRes = await app.inject({
      method: "POST",
      url: `/v1/ideas/${body.idea.id}/brief`,
    });
    assert.equal(briefRes.statusCode, 422);
    const failure = briefRes.json() as {
      error: { code: string; details: string[] };
    };
    assert.equal(failure.error.code, "BRIEF_VALIDATION_FAILED");
    assert.ok(
      failure.error.details.includes("CONTRADICTED_CLAIMS: clm_probe0003"),
      failure.error.details.join("; "),
    );
  } finally {
    await app.close();
    store.close();
  }
});

// #190 A2: the route carries `kind`, `media`, `language` and `source` through to
// the application, refuses only a kind the schema does not have, and keeps
// `{content}` a text capture. #348's guard refused every non-text kind because
// the application layer could only write text; that layer now takes one.
test("API: POST /v1/fragments stores the kind, media, language and source it is given", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const media = "b".repeat(64);
    const voice = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: {
        kind: "voice",
        content: "hi",
        media,
        language: "en",
        source: "transcript:fake-whisper.sh@1.2.3",
      },
    });
    assert.equal(voice.statusCode, 201);
    const recorded = voice.json() as {
      id: string;
      kind: string;
      media: string | null;
      language: string | null;
      source: string | null;
      privacy: string;
    };
    assert.equal(recorded.kind, "voice");
    assert.equal(recorded.media, media);
    assert.equal(recorded.language, "en");
    assert.equal(recorded.source, "transcript:fake-whisper.sh@1.2.3");
    assert.equal(recorded.privacy, "private");
    const readBack = (
      (await app.inject({ method: "GET", url: `/v1/fragments/${recorded.id}` })).json() as {
        kind: string;
        media: string | null;
      }
    );
    assert.equal(readBack.kind, "voice");
    assert.equal(readBack.media, media);

    const bogus = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "hi", kind: "bogus" },
    });
    assert.equal(bogus.statusCode, 400);
    assert.equal(
      (bogus.json() as { error: { code: string } }).error.code,
      "INVALID_KIND",
    );

    const numeric = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "a numeric kind", kind: 5 },
    });
    assert.equal(numeric.statusCode, 400);
    assert.equal(
      (numeric.json() as { error: { code: string } }).error.code,
      "INVALID_KIND",
    );

    const plain = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "hi" },
    });
    assert.equal(plain.statusCode, 201);
    assert.equal((plain.json() as { kind: string }).kind, "text");

    const listed = (
      (await app.inject({ method: "GET", url: "/v1/fragments" })).json() as {
        items: { kind: string }[];
      }
    ).items.map((item) => item.kind);
    assert.deepEqual(listed, ["text", "voice"], "a refused capture wrote a fragment");
  } finally {
    await app.close();
    store.close();
  }
});

test("API: POST /v1/fragments still stores text with and without kind", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const absent = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "no kind field at all" },
    });
    assert.equal(absent.statusCode, 201);
    assert.equal((absent.json() as { kind: string }).kind, "text");

    const explicit = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "an explicit text kind", kind: "text" },
    });
    assert.equal(explicit.statusCode, 201);
    assert.equal((explicit.json() as { kind: string }).kind, "text");

    const publicOne = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "a public capture", privacy: "public" },
    });
    assert.equal(publicOne.statusCode, 201);
    assert.equal((publicOne.json() as { privacy: string }).privacy, "public");
  } finally {
    await app.close();
  }
});

test("API: POST /v1/fragments refuses media that is not a sha256 (#190)", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    for (const media of ["not-a-hash", "../../../etc/passwd", "A".repeat(64), 7]) {
      const response = await app.inject({
        method: "POST",
        url: "/v1/fragments",
        payload: { kind: "voice", content: "hi", media },
      });
      assert.equal(response.statusCode, 400, String(media));
      assert.equal(response.json().error.code, "INVALID_MEDIA");
    }
  } finally {
    await app.close();
    store.close();
  }
});

test("API: POST /v1/ideas/:id/brief uses an injected existence provider (#782)", async () => {
  const at = "2026-12-01T00:00:00Z";
  const store = new Store(":memory:");
  const { ideaId } = await seedDecidedIdea(store);
  const claim: Claim = {
    id: "clm_server0001", text: "The limit of detection is 10 ng/mL.",
    status: "verified", confidence: 0.8, confidence_basis: "A",
    sources: [
      { kind: "paper", url: "https://example.org/paper", span: "the limit of detection was 10 ng/mL", accessed_at: at },
    ],
    verified_at: at, verifier: "deterministic-span-v1",
  };
  store.putClaims(ideaId, [claim], "local");
  const app = buildServer({
    auth: "off",
    store,
    existence: new FixtureExistenceProvider({ offline: true, now: () => at }),
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: `/v1/ideas/${ideaId}/brief`,
    });
    assert.equal(response.statusCode, 201);
    const brief = response.json() as {
      validators: Array<{ name: string; status: string; detail: string | null }>;
    };
    assert.deepEqual(
      brief.validators.find((validator) => validator.name === "existence"),
      {
        name: "existence",
        status: "fail",
        detail: "clm_server0001: EXISTENCE_UNKNOWN (paper example.org)",
      },
    );
    assert.equal(store.listClaims(ideaId, "local")[0]?.status, "unknown");
  } finally {
    await app.close();
    store.close();
  }
});

test("API: POST /promote is the only way to viable, and a blocking gate answers 422 (#158)", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url, payload });
  try {
    const fragment = (
      await post("/v1/fragments", { content: "a soil biosensor for arsenic" })
    ).json() as { id: string };
    const created = (
      await post("/v1/ideas", { fragment_id: fragment.id, vertical: "igem" })
    ).json() as {
      idea: { id: string; assumptions: Array<{ id: string }> };
      gates: Array<{ id: string }>;
    };
    const ideaUrl = `/v1/ideas/${created.idea.id}`;

    const badMode = await post(`${ideaUrl}/promote`, { mode: "whatever" });
    assert.equal(badMode.statusCode, 400, badMode.payload);
    assert.equal(errorOf(badMode).code, "INVALID_PROMOTION_MODE");

    for (const assumption of created.idea.assumptions) {
      const res = await post(`${ideaUrl}/assumptions/${assumption.id}/decide`, {
        status: "confirmed",
      });
      assert.equal(res.statusCode, 200, res.payload);
    }

    // The actor is the authenticated principal, never a request field: a body
    // that claims another kind is refused before any state moves.
    const spoofed = await post(`${ideaUrl}/promote`, {
      mode: "waiver", reason: "x", actor: { kind: "model" },
    });
    assert.equal(spoofed.statusCode, 400, spoofed.payload);
    assert.equal(errorOf(spoofed).code, "ACTOR_KIND_MISMATCH");
    assert.equal(store.getIdea(created.idea.id, "local")?.status, "developed");

    const badReason = await post(`${ideaUrl}/promote`, { mode: "waiver", reason: 123 });
    assert.equal(badReason.statusCode, 422, badReason.payload);
    assert.equal(errorOf(badReason).code, "REASON_REQUIRED");

    const blocked = await post(`${ideaUrl}/promote`, { mode: "gates" });
    assert.equal(blocked.statusCode, 422, blocked.payload);
    const refusal = errorOf(blocked);
    assert.equal(refusal.code, "NOT_PROMOTABLE");
    assert.ok(refusal.message?.includes(created.gates[0]!.id), refusal.message);

    for (const gate of created.gates) {
      const res = await post(`${ideaUrl}/gates/${gate.id}/decide`, {
        status: "pass", reason: "pilot data",
      });
      assert.equal(res.statusCode, 200, res.payload);
    }

    const promoted = await post(`${ideaUrl}/promote`, { mode: "gates" });
    assert.equal(promoted.statusCode, 200, promoted.payload);
    const row = promoted.json() as {
      id: string;
      status: string;
      promotion: { gate_ids: string[]; mode: string; actor: { kind: string; id: string } };
    };
    assert.equal(row.status, "viable");
    assert.equal(row.promotion.mode, "gates");
    assert.deepEqual(row.promotion.actor, { kind: "human", id: "local" });
    assert.deepEqual(row.promotion.gate_ids.sort(), created.gates.map((g) => g.id).sort());

    const stored = store.getIdea(row.id, "local");
    assert.equal(stored?.status, "viable");
    assert.deepEqual(stored?.promotion, row.promotion);
    const events = store.listEvents("local", row.id).filter((e) => e.type === "idea.promoted");
    assert.equal(events.length, 1);
    assert.equal((events[0]?.data as { actor_kind: string }).actor_kind, "human");
  } finally {
    await app.close();
    store.close();
  }
});

test("API: promote takes its actor from the token; a model token cannot waive and needs ideas:write (#158)", async () => {
  const store = new Store(":memory:");
  const at = "2026-12-17T00:00:00.000Z";
  const humanToken = randomBytes(32).toString("base64url");
  const modelToken = randomBytes(32).toString("base64url");
  const readerToken = randomBytes(32).toString("base64url");
  const scopes = ["fragments:write", "ideas:write", "gates:write"] as const;
  store.putPrincipal({ id: "prn_human", kind: "human", ownerId: "local", scopes, createdAt: at });
  store.putPrincipal({ id: "prn_model", kind: "agent", ownerId: "local", scopes, createdAt: at });
  store.putPrincipal({ id: "prn_reader", kind: "human", ownerId: "local", scopes: ["ideas:read"], createdAt: at });
  store.putToken({ principalId: "prn_human", token: humanToken, at });
  store.putToken({ principalId: "prn_model", token: modelToken, at });
  store.putToken({ principalId: "prn_reader", token: readerToken, at });
  const app = buildServer({
    store, auth: { token: humanToken }, host: "127.0.0.1", port: 4399,
  });
  const post = (url: string, payload: Record<string, unknown>, token: string) =>
    app.inject({ method: "POST", url, payload, headers: { authorization: `Bearer ${token}` } });
  try {
    assert.equal(ROUTE_SCOPES["POST /v1/ideas/:id/promote"], "ideas:write");

    const fragment = (
      await post("/v1/fragments", { content: "a soil biosensor for arsenic" }, humanToken)
    ).json() as { id: string };
    const created = (
      await post("/v1/ideas", { fragment_id: fragment.id, vertical: "igem" }, humanToken)
    ).json() as {
      idea: { id: string; assumptions: Array<{ id: string }> };
      gates: Array<{ id: string }>;
    };
    const ideaUrl = `/v1/ideas/${created.idea.id}`;

    for (const assumption of created.idea.assumptions) {
      const res = await post(`${ideaUrl}/assumptions/${assumption.id}/decide`, {
        status: "confirmed",
      }, humanToken);
      assert.equal(res.statusCode, 200, res.payload);
    }

    // A model token asking for a waiver is a rule refusal (422), not a 400 and
    // not a write: the actor comes from the token's principal.
    const waiver = await post(`${ideaUrl}/promote`, {
      mode: "waiver", reason: "the model says so",
    }, modelToken);
    assert.equal(waiver.statusCode, 422, waiver.payload);
    assert.equal(errorOf(waiver).code, "HUMAN_REQUIRED");

    const forged = await post(`${ideaUrl}/promote`, {
      mode: "waiver", reason: "trust me", actor: { kind: "human" },
    }, modelToken);
    assert.equal(forged.statusCode, 400, forged.payload);
    assert.equal(errorOf(forged).code, "ACTOR_KIND_MISMATCH");

    const denied = await post(`${ideaUrl}/promote`, { mode: "gates" }, readerToken);
    assert.equal(denied.statusCode, 403, denied.payload);
    assert.equal(errorOf(denied).code, "SCOPE_DENIED");
    assert.equal(store.getIdea(created.idea.id, "local")?.status, "developed");
    assert.equal(
      store.listEvents("local", created.idea.id).filter((e) => e.type === "idea.promoted").length,
      0,
    );

    for (const gate of created.gates) {
      const res = await post(`${ideaUrl}/gates/${gate.id}/decide`, {
        status: "pass", reason: "pilot data",
      }, humanToken);
      assert.equal(res.statusCode, 200, res.payload);
    }

    // `{mode: "gates"}` with no actor records the token principal's kind/id.
    const promoted = await post(`${ideaUrl}/promote`, { mode: "gates" }, modelToken);
    assert.equal(promoted.statusCode, 200, promoted.payload);
    const row = promoted.json() as {
      status: string;
      promotion: { actor: { kind: string; id: string } };
    };
    assert.equal(row.status, "viable");
    assert.deepEqual(row.promotion.actor, { kind: "model", id: "prn_model" });
    assert.deepEqual(store.getIdea(created.idea.id, "local")?.promotion, row.promotion);
  } finally {
    await app.close();
    store.close();
  }
});
