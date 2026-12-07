import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";
import { STORE_CORPUS_LIMIT } from "@latent/retrieval";

// #172 (B-first-step): the retrieval library can already tell "no evidence" from
// "weak evidence" (#336), but nothing exposes that answer. This route is the
// surface: one query in, `{hits, weak, no_match, evidence_sufficiency}` out —
// the same field names `packages/retrieval/src/index.ts:53-56` defines.

interface Evidence {
  hits: Array<{ id: string; score: number }>;
  weak: Array<{ id: string; score: number }>;
  no_match: boolean;
  evidence_sufficiency: "sufficient" | "weak" | "none";
  corpus_truncated: boolean;
}

function seeded(): Store {
  const store = new Store(":memory:");
  store.putFragment({
    id: "frg_arsenic001",
    captured_at: "2026-12-01T00:00:00.000Z",
    kind: "text",
    content: "a paper strip detects arsenic in drinking water",
    privacy: "private",
  }, "local");
  store.putFragment({
    id: "frg_lead0001",
    captured_at: "2026-12-01T00:00:00.000Z",
    kind: "text",
    content: "a whole-cell sensor reports lead in soil",
    privacy: "private",
  }, "local");
  return store;
}

test("zero-overlap query answers none, not an arbitrary document", async () => {
  const store = seeded();
  const app = buildServer({ auth: "off", store });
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
  const app = buildServer({ auth: "off", store });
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
  const app = buildServer({ auth: "off", store });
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
  const app = buildServer({ auth: "off", store });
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
  const app = buildServer({ auth: "off", store });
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
  const app = buildServer({ auth: "off", store });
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

// #356: the corpus is the newest 200 fragments. Before this card a 201st
// fragment vanished silently, so the answer said `none` about a store that
// held evidence. The flag is what makes that answer honest.
function fill(store: Store, count: number, arsenicIndex: number): void {
  for (let i = 0; i < count; i += 1) {
    store.putFragment({
      id: `frg_bulk${String(i).padStart(4, "0")}`,
      captured_at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
      kind: "text",
      content:
        i === arsenicIndex
          ? "a paper strip detects arsenic in drinking water"
          : `an unrelated note about lab notebooks number ${i}`,
      privacy: "private",
    }, "local");
  }
}

test("a corpus of 201 declares the cut and does not lose the answer quietly", async () => {
  const store = new Store(":memory:");
  // The arsenic fragment is the oldest, so it is the row the cap drops.
  fill(store, STORE_CORPUS_LIMIT + 1, 0);
  const app = buildServer({ auth: "off", store });
  try {
    const res = await app.inject({
      method: "POST",
      url: "/v1/retrieval/search",
      payload: { query: "arsenic" },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as Evidence;
    assert.deepEqual(body.hits, []);
    assert.equal(body.evidence_sufficiency, "none");
    assert.equal(
      body.corpus_truncated,
      true,
      "a none from a cut corpus must say the corpus was cut",
    );
  } finally {
    await app.close();
    store.close();
  }
});

test("a corpus of exactly 200 is complete and still finds the oldest", async () => {
  const store = new Store(":memory:");
  fill(store, STORE_CORPUS_LIMIT, 0);
  const app = buildServer({ auth: "off", store });
  try {
    const res = await app.inject({
      method: "POST",
      url: "/v1/retrieval/search",
      payload: { query: "arsenic" },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as Evidence;
    assert.equal(body.evidence_sufficiency, "sufficient");
    assert.ok(body.hits.length >= 1);
    assert.equal(body.corpus_truncated, false);
  } finally {
    await app.close();
    store.close();
  }
});

test("an empty answer is not frozen: a fragment captured later is found", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const empty = await app.inject({
      method: "POST",
      url: "/v1/retrieval/search",
      payload: { query: "arsenic" },
    });
    assert.equal(empty.statusCode, 200);
    assert.equal((empty.json() as Evidence).evidence_sufficiency, "none");

    store.putFragment({
      id: "frg_later001",
      captured_at: "2026-12-02T00:00:00.000Z",
      kind: "text",
      content: "a paper strip detects arsenic in drinking water",
      privacy: "private",
    }, "local");
    store.putFragment({
      id: "frg_later002",
      captured_at: "2026-12-02T00:00:01.000Z",
      kind: "text",
      content: "a whole-cell sensor reports lead in soil",
      privacy: "private",
    }, "local");

    const second = await app.inject({
      method: "POST",
      url: "/v1/retrieval/search",
      payload: { query: "arsenic" },
    });
    assert.equal(second.statusCode, 200);
    const body = second.json() as Evidence;
    assert.equal(
      body.evidence_sufficiency,
      "sufficient",
      "the null index was cached, so the route never saw the new fragment",
    );
    assert.ok(body.hits.length >= 1);
    assert.equal(body.corpus_truncated, false);
  } finally {
    await app.close();
    store.close();
  }
});

test("a 201st fragment that is the newest is still found, and the cut is declared", async () => {
  const store = new Store(":memory:");
  // The arsenic fragment is the newest, so the cap keeps it.
  fill(store, STORE_CORPUS_LIMIT + 1, STORE_CORPUS_LIMIT);
  const app = buildServer({ auth: "off", store });
  try {
    const res = await app.inject({
      method: "POST",
      url: "/v1/retrieval/search",
      payload: { query: "arsenic" },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as Evidence;
    assert.equal(
      body.evidence_sufficiency,
      "sufficient",
      "a cut corpus still answers about the 200 fragments it did read",
    );
    assert.ok(body.hits.length >= 1);
    assert.equal(body.hits[0]?.id, "fragment:frg_bulk0200");
    assert.equal(
      body.corpus_truncated,
      true,
      "the answer is about a cut corpus and must say so",
    );
  } finally {
    await app.close();
    store.close();
  }
});

test("a cached index is reused for a cut corpus, so the answer does not drift", async () => {
  const store = new Store(":memory:");
  fill(store, STORE_CORPUS_LIMIT + 1, STORE_CORPUS_LIMIT);
  const app = buildServer({ auth: "off", store });
  try {
    const first = await app.inject({
      method: "POST",
      url: "/v1/retrieval/search",
      payload: { query: "arsenic" },
    });
    assert.equal(first.statusCode, 200);
    const before = first.json() as Evidence;
    assert.equal(before.evidence_sufficiency, "sufficient");
    assert.equal(before.corpus_truncated, true);

    // A fragment captured after the first search is newer than every indexed
    // row, so it would be read by a fresh build. The cached index must not
    // change under the caller: the second answer is the same answer.
    store.putFragment({
      id: "frg_after0201",
      captured_at: "2026-12-03T00:00:00.000Z",
      kind: "text",
      content: "a paper strip detects arsenic in drinking water",
      privacy: "private",
    }, "local");

    const second = await app.inject({
      method: "POST",
      url: "/v1/retrieval/search",
      payload: { query: "arsenic" },
    });
    assert.equal(second.statusCode, 200);
    const after = second.json() as Evidence;
    assert.deepEqual(
      after.hits.map((hit) => hit.id),
      before.hits.map((hit) => hit.id),
      "the cached index was replaced under a caller who was told about the same corpus",
    );
    assert.equal(after.corpus_truncated, true);
  } finally {
    await app.close();
    store.close();
  }
});
