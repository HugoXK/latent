import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

// #172 (B-first-step): the retrieval library can already tell "no evidence" from
// "weak evidence" (#336), but nothing exposes that answer. This route is the
// surface: one query in, `{hits, weak, no_match, evidence_sufficiency}` out —
// the same field names `packages/retrieval/src/index.ts:53-56` defines.

interface Evidence {
  hits: Array<{ id: string; score: number }>;
  weak: Array<{ id: string; score: number }>;
  no_match: boolean;
  evidence_sufficiency: "sufficient" | "weak" | "none";
}

function seeded(): Store {
  const store = new Store(":memory:");
  store.putFragment({
    id: "frg_arsenic001",
    captured_at: "2026-12-01T00:00:00.000Z",
    kind: "text",
    content: "a paper strip detects arsenic in drinking water",
    privacy: "private",
  });
  store.putFragment({
    id: "frg_lead0001",
    captured_at: "2026-12-01T00:00:00.000Z",
    kind: "text",
    content: "a whole-cell sensor reports lead in soil",
    privacy: "private",
  });
  return store;
}

test("zero-overlap query answers none, not an arbitrary document", async () => {
  const store = seeded();
  const app = buildServer({ store });
  try {
    const res = await app.inject({
      method: "POST",
      url: "/v1/retrieval/search",
      payload: { query: "the weather in Shanghai" },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as Evidence;
    assert.deepEqual(body.hits, [], "a corpus with nothing to say must not answer with a document");
    assert.deepEqual(body.weak, []);
    assert.equal(body.no_match, true);
    assert.equal(body.evidence_sufficiency, "none");
  } finally {
    await app.close();
    store.close();
  }
});

test("a sub-floor match is weak evidence, not a hit", async () => {
  const store = seeded();
  const app = buildServer({ store });
  try {
    const res = await app.inject({
      method: "POST",
      url: "/v1/retrieval/search",
      // The corpus does mention `arsenic`, but demanding a near-perfect score
      // forces the match below the floor: it must come back as weak.
      payload: { query: "arsenic", minScore: 0.99 },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as Evidence;
    assert.deepEqual(body.hits, []);
    assert.ok(body.weak.length >= 1, "the sub-floor match is kept as weak evidence");
    assert.equal(body.no_match, true);
    assert.equal(body.evidence_sufficiency, "weak");
  } finally {
    await app.close();
    store.close();
  }
});

test("an empty corpus answers none and is not a 5xx", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const res = await app.inject({
      method: "POST",
      url: "/v1/retrieval/search",
      payload: { query: "arsenic biosensor" },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as Evidence;
    assert.deepEqual(body.hits, []);
    assert.deepEqual(body.weak, []);
    assert.equal(body.no_match, true);
    assert.equal(body.evidence_sufficiency, "none");
  } finally {
    await app.close();
    store.close();
  }
});

test("a matching query is sufficient and names the document", async () => {
  const store = seeded();
  const app = buildServer({ store });
  try {
    const res = await app.inject({
      method: "POST",
      url: "/v1/retrieval/search",
      payload: { query: "arsenic biosensor" },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as Evidence;
    assert.equal(body.no_match, false);
    assert.equal(body.evidence_sufficiency, "sufficient");
    assert.ok(body.hits.length >= 1);
    assert.ok(body.hits.every((hit) => hit.score >= 0 && hit.score <= 1));
  } finally {
    await app.close();
    store.close();
  }
});

test("minScore outside [0, 1] is a refusal, not a silently clamped floor", async () => {
  const store = seeded();
  const app = buildServer({ store });
  try {
    // JSON cannot carry NaN; a string or a boolean is the shape a loose
    // parser would coerce, so those are refused too rather than coerced.
    for (const minScore of [2, -1, "0.5", true]) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/retrieval/search",
        payload: { query: "arsenic", minScore },
      });
      assert.equal(res.statusCode, 400);
      const body = res.json() as { error: { code: string } };
      assert.equal(body.error.code, "INVALID_MIN_SCORE");
    }
  } finally {
    await app.close();
    store.close();
  }
});

test("a missing or empty query is INVALID_QUERY", async () => {
  const store = seeded();
  const app = buildServer({ store });
  try {
    for (const payload of [{}, { query: "" }, { query: "   " }, { query: 42 }]) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/retrieval/search",
        payload,
      });
      assert.equal(res.statusCode, 400);
      const body = res.json() as { error: { code: string } };
      assert.equal(body.error.code, "INVALID_QUERY");
    }
  } finally {
    await app.close();
    store.close();
  }
});
