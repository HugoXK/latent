import test from "node:test";
import assert from "node:assert/strict";
import { buildServer, VERTICAL_PACKS } from "../src/index.js";
import { Store } from "@latent/store";
import {
  createTranslator,
  localizeGate,
  localizePack,
  localizeQuestion,
  messageKeys,
  PACK_ZH,
} from "../public/lib/i18n.js";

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
  { path: "/assets/boot.js", type: /javascript/ },
  { path: "/assets/lib/i18n.js", type: /javascript/ },
  { path: "/assets/lib/render.js", type: /javascript/ },
];

/* Keys whose Chinese copy is deliberately identical to English: percentile names and formats. Everything else must change, so an untranslated
   sentence cannot hide behind the silent English fallback. */
const SAME_IN_BOTH = new Set([
  "plan.p50",
  "plan.p90",
  "brief.markdown",
  "brief.json",
  "question.blocking",
]);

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
    assert.deepEqual(missing.json(), {
      error: {
        code: "ROUTE_NOT_FOUND",
        message: "no route for GET /assets/nope.js",
      },
    });
  } finally {
    app.close();
  }
});

test("UI: the console exposes the four packs, Interview and Plan", async () => {
  const app = buildServer({ auth: "off", store: new Store(":memory:") });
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

test("UI: boot, language and theme are part of the served shell", async () => {
  const app = buildServer({ auth: "off", store: new Store(":memory:") });
  try {
    const page = await app.inject({ method: "GET", url: "/ui" });
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /<script src="\/assets\/boot\.js"><\/script>/);
    assert.match(page.body, /data-theme="system"/);
    assert.match(page.body, /data-locale="en"/);
    assert.match(page.body, /data-lang="zh"/);
    assert.match(page.body, /data-lang="en"/);
    assert.match(page.body, /data-theme-choice="light"/);
    assert.match(page.body, /data-theme-choice="dark"/);
    // CSP is `script-src 'self'`; an inline boot script would be blocked.
    assert.doesNotMatch(page.body, /<script(?![^>]*\bsrc=)[^>]*>/);

    const boot = await app.inject({ method: "GET", url: "/assets/boot.js" });
    assert.equal(boot.statusCode, 200);
    assert.match(boot.body, /latent\.lang/);
    assert.match(boot.body, /latent\.theme/);
    assert.match(boot.body, /dataset\.theme/);
    assert.match(boot.body, /dataset\.locale/);
    assert.match(boot.body, /root\.lang/);
  } finally {
    app.close();
  }
});

test("UI: every literal translation key exists in English and Chinese", async () => {
  const app = buildServer({ auth: "off", store: new Store(":memory:") });
  try {
    const page = await app.inject({ method: "GET", url: "/ui" });
    const script = await app.inject({ method: "GET", url: "/assets/app.js" });
    const render = await app.inject({ method: "GET", url: "/assets/lib/render.js" });
    const keys = new Set<string>();
    for (const source of [page.body, script.body, render.body]) {
      for (const match of source.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) {
        keys.add(match[1]!);
      }
      for (const match of source.matchAll(/\b(?:t|tr)\("([^"]+)"/g)) {
        keys.add(match[1]!);
      }
    }
    assert.ok(keys.size > 100, `expected the shell's copy, saw ${keys.size} keys`);

    const en = new Set(messageKeys("en"));
    const zh = new Set(messageKeys("zh"));
    const translateEn = createTranslator("en");
    const translateZh = createTranslator("zh");
    for (const key of keys) {
      assert.ok(en.has(key), `${key} is missing from the English dictionary`);
      assert.ok(zh.has(key), `${key} is missing from the Chinese dictionary`);
      if (!SAME_IN_BOTH.has(key)) {
        assert.notEqual(
          translateZh(key),
          translateEn(key),
          `${key} still renders English copy in Chinese`,
        );
      }
    }
  } finally {
    app.close();
  }
});

test("UI: every shipped pack has a complete Chinese overlay", async () => {
  const app = buildServer({ auth: "off", store: new Store(":memory:") });
  try {
    for (const pack of VERTICAL_PACKS) {
      const localized = localizePack(pack, "zh");
      assert.notEqual(localized.name, pack.name, `${pack.id} name is still English`);

      for (const question of pack.questions) {
        const translated = localizeQuestion(pack.id, question, "zh");
        assert.notEqual(
          translated.prompt,
          question.prompt,
          `${pack.id}/${question.variable} prompt is still English`,
        );
        for (const option of question.options ?? []) {
          const label = PACK_ZH[pack.id]?.questions?.[question.variable]?.options?.[
            String(option.value)
          ];
          assert.ok(
            label,
            `${pack.id}/${question.variable} option ${option.value} has no Chinese label`,
          );
        }
      }

      for (const gate of pack.gates) {
        const translated = localizeGate(pack.id, gate, "zh");
        assert.notEqual(
          translated.name,
          gate.name,
          `${pack.id}/${gate.name} gate is still English`,
        );
        assert.notEqual(
          translated.criteria,
          gate.criteria,
          `${pack.id}/${gate.name} criteria is still English`,
        );
        assert.notEqual(
          translated.falsifier,
          gate.falsifier,
          `${pack.id}/${gate.name} falsifier is still English`,
        );
      }
    }
  } finally {
    app.close();
  }
});

// #389 N3: this used to assert the *source text* of `app.js` (`kind === "boolean"`
// and friends), which a dead branch behind an early `return` still satisfied. The
// question renderer now lives behind the render seam, and
// `render.test.ts` drives each kind's control with a fake document — that test is
// the one that fails when a branch stops being reachable.

// `#665`: the shell must have a place for the engine notice and a badge on the
// exposures block, and the page must actually call the runtime route and the
// claim source/verify routes. The render tests prove the form's behaviour; this
// test keeps the wiring from being deleted while the renderers stay green.
test("UI: the shell carries the engine notice and the evidence-entry wiring", async () => {
  const app = buildServer({ auth: "off", store: new Store(":memory:") });
  try {
    const page = await app.inject({ method: "GET", url: "/ui" });
    assert.match(page.body, /id="engine-note"/);
    assert.match(page.body, /id="engine-badge"/);
    assert.match(page.body, /id="exposures"/);

    const script = await app.inject({ method: "GET", url: "/assets/app.js" });
    assert.match(script.body, /\/v1\/runtime/);
    assert.match(script.body, /\/sources/);
    assert.match(script.body, /\/verify/);
    assert.match(script.body, /engine\.template/);
  } finally {
    app.close();
  }
});

test("UI: examples supply editable idea text in the selected language", () => {
  const en = createTranslator("en");
  const zh = createTranslator("zh");
  for (const id of ["research", "startup", "grant", "igem"]) {
    const key = `example.${id}`;
    assert.match(zh(key), /[\u4e00-\u9fff]/);
    assert.ok(en(key).length > 30);
    assert.notEqual(en(key), zh(key));
  }
});
