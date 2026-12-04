import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

test("API: fragment -> idea -> decide -> brief", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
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
      .listEvents(body.idea.id)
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
  const app = buildServer({ store });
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
    ]);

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

// #348: a present `kind` that is not "text" used to be silently dropped, so
// `{kind:"voice"}` returned 201 with `kind:"text"`. The guard now refuses
// before `service.capture`, and a rejected request writes nothing.
test("API: POST /v1/fragments refuses a kind it cannot store", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const before = (
      (await app.inject({ method: "GET", url: "/v1/fragments" })).json() as {
        items: unknown[];
      }
    ).items.length;

    const voice = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "a voice capture the route cannot store", kind: "voice" },
    });
    assert.equal(voice.statusCode, 400);
    assert.equal(
      (voice.json() as { error: { code: string } }).error.code,
      "UNSUPPORTED_KIND",
    );

    const numeric = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "a numeric kind", kind: 5 },
    });
    assert.equal(numeric.statusCode, 400);
    assert.equal(
      (numeric.json() as { error: { code: string } }).error.code,
      "UNSUPPORTED_KIND",
    );

    const after = (
      (await app.inject({ method: "GET", url: "/v1/fragments" })).json() as {
        items: unknown[];
      }
    ).items.length;
    assert.equal(after, before, "a refused capture wrote a fragment");
  } finally {
    await app.close();
  }
});

test("API: POST /v1/fragments still stores text with and without kind", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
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
