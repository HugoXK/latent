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
  const app = buildServer({ auth: "off", store: new Store(":memory:") });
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
  const app = buildServer({ auth: "off", store: new Store(":memory:") });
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

test("UI: the console exposes the four packs, Interview and Plan", async () => {
  const app = buildServer({ store: new Store(":memory:") });
  try {
    const page = await app.inject({ method: "GET", url: "/ui" });
    assert.equal(page.statusCode, 200);
    for (const id of ["igem", "research", "startup", "grant"]) {
      assert.match(page.body, new RegExp(`<option value="${id}"`), id);
    }
    assert.match(page.body, /data-tab="interview"/);
    assert.match(page.body, /data-tab="plan"/);
    assert.match(page.body, /id="pack-line"/);

    const script = await app.inject({ method: "GET", url: "/assets/app.js" });
    assert.equal(script.statusCode, 200);
    assert.match(script.body, /\/v1\/verticals/);
    assert.match(script.body, /\/v1\/ideas\/\$\{id\}\/plan/);
    assert.match(script.body, /\/v1\/verticals\/igem\/components/);
  } finally {
    app.close();
  }
});

test("UI: the two list reads answer as GET through the same service", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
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

// #389 N3: this used to assert the *source text* of `app.js` (`kind === "boolean"`
// and friends), which a dead branch behind an early `return` still satisfied. The
// question renderer now lives behind the render seam, and
// `render.test.ts` drives each kind's control with a fake document — that test is
// the one that fails when a branch stops being reachable.
