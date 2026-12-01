import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Claim } from "@latent/core";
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

test("API: a legacy claim the schema refuses is a 422, not a 500", async () => {
  // #163 makes the span/value rules schema rules and the store validates every
  // write, while `compileBrief` writes the verified claims back before it
  // compiles. A store holding a row the pre-schema binary wrote therefore used
  // to fail the *write* and report 500. The refusal must be the same typed 422
  // the compiler produces, and nothing may be written.
  const dir = mkdtempSync(join(tmpdir(), "latent-server-legacy-"));
  const dbPath = join(dir, "latent.sqlite");
  const store = new Store(dbPath);
  const app = buildServer({ store });
  let ideaId: string;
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
    assert.equal(ideaRes.statusCode, 201, ideaRes.body);
    ideaId = (ideaRes.json() as { idea: { id: string } }).idea.id;
  } finally {
    await app.close();
    store.close();
  }

  // The shape the pre-#163 binary wrote: a numeric claim with no unit.
  const legacy: Claim = {
    id: "clm_legacy0001",
    text: "the reporter detects cadmium at 1 ppb",
    status: "inferred",
    confidence: 0.4,
    confidence_basis: "B",
    sources: [
      {
        kind: "paper",
        url: "https://example.invalid/legacy",
        title: "A characterised whole-cell reporter",
        span: "The reporter detects cadmium at 1 ppb in soil extract.",
        snapshot_hash: null,
        accessed_at: "2026-12-01T00:00:00.000Z",
      },
    ],
    value: 42,
    unit: null,
  };
  const raw = new DatabaseSync(dbPath);
  try {
    raw
      .prepare(
        "INSERT INTO claims (id, idea_id, status, data) VALUES (?, ?, ?, ?)",
      )
      .run(legacy.id, ideaId, legacy.status, JSON.stringify(legacy));
  } finally {
    raw.close();
  }

  const reopened = new Store(dbPath);
  const server = buildServer({ store: reopened });
  try {
    const briefRes = await server.inject({
      method: "POST",
      url: `/v1/ideas/${ideaId}/brief`,
    });
    assert.equal(briefRes.statusCode, 422, briefRes.body);
    const body = briefRes.json() as {
      error: { code: string; message: string; details: string[] };
    };
    assert.equal(body.error.code, "BRIEF_VALIDATION_FAILED", briefRes.body);
    assert.ok(
      body.error.details.some((detail) =>
        detail.startsWith("NUMERIC_WITHOUT_UNIT:"),
      ),
      body.error.details.join("; "),
    );
    // Nothing was written: the legacy row keeps the status it was read with and
    // no brief exists.
    assert.equal(
      reopened.listClaims(ideaId).find((item) => item.id === legacy.id)?.status,
      "inferred",
    );
    assert.equal(reopened.getBriefByIdea(ideaId), null);
  } finally {
    await server.close();
    reopened.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
