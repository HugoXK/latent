import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

test("UI: static document, assets and a real 404", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const index = await app.inject({ method: "GET", url: "/" });
    assert.equal(index.statusCode, 200);
    assert.match(String(index.headers["content-type"]), /text\/html/);
    assert.match(index.body, /latent/);
    assert.match(index.body, /\/assets\/app\.js/);
    assert.match(String(index.headers["content-security-policy"]), /default-src 'self'/);

    for (const path of ["/ui", "/ui/"]) {
      const alias = await app.inject({ method: "GET", url: path });
      assert.equal(alias.statusCode, 200);
      assert.match(alias.body, /Contact sheet/);
    }

    const js = await app.inject({ method: "GET", url: "/assets/app.js" });
    assert.equal(js.statusCode, 200);
    assert.match(String(js.headers["content-type"]), /javascript/);

    // The renderers are a module the page imports; without this route the console
    // white-screens, so the asset is part of the acceptance surface.
    const render = await app.inject({ method: "GET", url: "/assets/lib/render.js" });
    assert.equal(render.statusCode, 200);
    assert.match(String(render.headers["content-type"]), /javascript/);
    assert.match(render.body, /createRenderers/);
    assert.match(render.body, /briefStaleness/);

    // `app.js` imports the outcome rule as its own module, so that path is part of
    // the same acceptance surface: a 404 here white-screens the console too.
    const outcomes = await app.inject({ method: "GET", url: "/assets/lib/outcomes.js" });
    assert.equal(outcomes.statusCode, 200);
    assert.match(String(outcomes.headers["content-type"]), /javascript/);
    assert.match(outcomes.body, /outcomeActions/);
    assert.match(index.body, /id="ledger-counts"/);
    assert.match(index.body, /id="readiness"/);

    // `style-src 'self'` blocks a style attribute, so the console must not set
    // one. The confidence bar keys its width on `data-fill` instead.
    assert.doesNotMatch(js.body, /\bstyle\s*:/);
    assert.match(js.body, /dataset:\s*\{\s*fill:/);

    const css = await app.inject({ method: "GET", url: "/assets/style.css" });
    assert.equal(css.statusCode, 200);
    assert.match(String(css.headers["content-type"]), /text\/css/);

    const icon = await app.inject({ method: "GET", url: "/assets/favicon.svg" });
    assert.equal(icon.statusCode, 200);
    assert.match(String(icon.headers["content-type"]), /image\/svg\+xml/);

    const missing = await app.inject({ method: "GET", url: "/assets/nope.js" });
    assert.equal(missing.statusCode, 404);
  } finally {
    app.close();
  }
});

test("UI: fragments and ideas are listable for the contact sheet", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const first = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "soil biosensor for heavy metals" },
    });
    assert.equal(first.statusCode, 201);
    const second = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "a low-cost air quality network" },
    });
    assert.equal(second.statusCode, 201);

    const fragments = await app.inject({ method: "GET", url: "/v1/fragments?limit=10" });
    assert.equal(fragments.statusCode, 200);
    const fragmentBody = fragments.json() as {
      items: Array<{ id: string; content: string }>;
      next_cursor: string | null;
    };
    assert.equal(fragmentBody.items.length, 2);
    assert.equal(fragmentBody.next_cursor, null);

    const firstId = fragmentBody.items[0]?.id;
    assert.ok(firstId);
    const idea = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: firstId, vertical: "igem", bsl: 1 },
    });
    assert.equal(idea.statusCode, 201);

    const ideas = await app.inject({ method: "GET", url: "/v1/ideas?limit=10" });
    assert.equal(ideas.statusCode, 200);
    const ideaBody = ideas.json() as {
      items: Array<{ id: string; title: string; status: string }>;
      next_cursor: string | null;
    };
    assert.equal(ideaBody.items.length, 1);
    assert.equal(ideaBody.next_cursor, null);

    const filtered = await app.inject({
      method: "GET",
      url: "/v1/ideas?status=briefed",
    });
    assert.deepEqual((filtered.json() as { items: unknown[] }).items, []);

    const limited = await app.inject({ method: "GET", url: "/v1/fragments?limit=1" });
    assert.equal((limited.json() as { items: unknown[] }).items.length, 1);
  } finally {
    app.close();
  }
});
