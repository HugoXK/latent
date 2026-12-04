import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * The UI surface that `#289` added must survive every rewrite of
 * `apps/server/src/index.ts`. The aliases, the asset types and the two list
 * reads are a contract with `apps/server/public/` and with the OpenAPI
 * document, so they are pinned here as data rather than as the order of route
 * registrations in the file.
 */
const ALIASES = ["/", "/index.html", "/ui", "/ui/", "/ui/index.html"];

const ASSETS: Array<{ path: string; type: RegExp }> = [
  { path: "/assets/app.js", type: /javascript/ },
  { path: "/assets/style.css", type: /text\/css/ },
  { path: "/assets/favicon.svg", type: /image\/svg\+xml/ },
];

test("UI: the document aliases answer with the CSP header", async () => {
  const app = buildServer({ store: new Store(":memory:") });
  try {
    for (const path of ALIASES) {
      const res = await app.inject({ method: "GET", url: path });
      assert.equal(res.statusCode, 200, path);
      assert.match(String(res.headers["content-type"]), /text\/html/, path);
      assert.match(
        String(res.headers["content-security-policy"]),
        /default-src 'self'/,
        path,
      );
      assert.match(res.body, /\/assets\/app\.js/, path);
    }
  } finally {
    app.close();
  }
});

test("UI: every served asset keeps its content type and an unknown one is a 404", async () => {
  const app = buildServer({ store: new Store(":memory:") });
  try {
    for (const asset of ASSETS) {
      const res = await app.inject({ method: "GET", url: asset.path });
      assert.equal(res.statusCode, 200, asset.path);
      assert.match(String(res.headers["content-type"]), asset.type, asset.path);
    }
    const missing = await app.inject({ method: "GET", url: "/assets/nope.js" });
    assert.equal(missing.statusCode, 404);
    assert.equal(
      (missing.json() as { statusCode: number }).statusCode,
      404,
    );
  } finally {
    app.close();
  }
});

test("UI: the two list reads answer as GET through the same service", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const capture = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "soil biosensor for arsenic" },
    });
    assert.equal(capture.statusCode, 201);
    const fragment = capture.json() as { id: string };
    const develop = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: fragment.id, vertical: "igem" },
    });
    assert.equal(develop.statusCode, 201);

    const fragments = await app.inject({ method: "GET", url: "/v1/fragments?limit=5" });
    assert.equal(fragments.statusCode, 200);
    const fragmentBody = fragments.json() as {
      items: Array<{ id: string }>;
      next_cursor: string | null;
    };
    assert.deepEqual(
      fragmentBody.items.map((f) => f.id),
      [fragment.id],
    );
    assert.equal(fragmentBody.next_cursor, null);

    const ideas = await app.inject({ method: "GET", url: "/v1/ideas?limit=5" });
    assert.equal(ideas.statusCode, 200);
    const ideaBody = ideas.json() as {
      items: Array<{ status: string }>;
      next_cursor: string | null;
    };
    assert.equal(ideaBody.items.length, 1);
    assert.equal(ideaBody.items[0]?.status, "developed");
    assert.equal(ideaBody.next_cursor, null);

    const limited = await app.inject({ method: "GET", url: "/v1/fragments?limit=1" });
    assert.equal((limited.json() as { items: unknown[] }).items.length, 1);
  } finally {
    app.close();
  }
});

test("UI: the question renderer has a control for every kind core can ask", async () => {
  const app = buildServer({ store: new Store(":memory:") });
  try {
    const res = await app.inject({ method: "GET", url: "/assets/app.js" });
    assert.equal(res.statusCode, 200);
    const source = res.body;
    // #189 added `boolean` and `number` to `QuestionKind`. A kind without a
    // branch falls through to the single-select renderer, which shows an empty
    // option list and no way to answer, so the branches are pinned as text.
    for (const marker of [
      'kind === "text"',
      'kind === "boolean"',
      'kind === "number"',
      'kind === "multi"',
    ]) {
      assert.ok(source.includes(marker), marker);
    }
    // The number control mirrors the server bounds instead of accepting a value
    // the API will refuse after the round trip.
    assert.match(source, /type: "number"/);
    assert.match(source, /input\.min = String\(question\.min\)/);
    assert.match(source, /input\.max = String\(question\.max\)/);
    // A boolean is posted as a JSON boolean, not as the string "true".
    assert.match(source, /value: true/);
    assert.match(source, /value: false/);
  } finally {
    app.close();
  }
});
