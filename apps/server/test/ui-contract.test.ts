import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";
import { outcomeActions } from "../public/lib/outcomes.js";

/**
 * #203 AC5: the idea card shows its status and offers only the outcomes that
 * are legal from it. The visibility rule is asked directly, not matched against
 * the page source; the asset assertions only pin the wiring a browser needs.
 */

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, "../public/index.html"), "utf8");
const script = readFileSync(join(here, "../public/app.js"), "utf8");

test("a killed idea offers nothing, and a parked idea offers only revive", () => {
  assert.deepEqual(outcomeActions("killed"), { park: false, kill: false, revive: false });
  assert.deepEqual(outcomeActions("parked"), { park: false, kill: false, revive: true });
  for (const status of ["developed", "incubating", "verifying", "viable"]) {
    assert.deepEqual(outcomeActions(status), { park: true, kill: true, revive: false }, status);
  }
});

test("each outcome button has an aria-label and a stable id", () => {
  for (const [id, label] of [
    ["park-idea", "Park this idea"],
    ["kill-idea", "Kill this idea"],
    ["revive-idea", "Revive this idea"],
  ]) {
    const button = new RegExp(`<button[^>]*id="${id}"[^>]*aria-label="${label}"`);
    assert.match(html, button);
  }
  assert.match(html, /id="idea-status"/);
});

test("the card applies the rule and posts to the park, kill and revive routes as a human", () => {
  assert.match(script, /import \{ outcomeActions \} from "\.\/lib\/outcomes\.js"/);
  assert.match(script, /park\.hidden = !actions\.park/);
  assert.match(script, /revive\.hidden = !actions\.revive/);
  assert.match(script, /const UI_PRINCIPAL = \{ id: "ui", kind: "human" \}/);
  assert.match(script, /await api\(`\/v1\/ideas\/\$\{id\}\/\$\{kind\}`, \{/);
});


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
