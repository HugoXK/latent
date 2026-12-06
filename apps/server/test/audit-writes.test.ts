import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// #360: the console caches an idea's audit trail until a write lands.
// `render.test.ts` A2 proves the cache honours `invalidate()`; this guard proves
// every console write actually reaches it. That half regressed in `compileBrief`,
// which posted the brief, repainted the Brief tab and left the trail showing the
// rows from before the compile. The page is plain ESM with no bundler, so the
// source text is the contract and no DOM is needed.
const SOURCE = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const WRITE = /\bapi\(\s*[`"]([^`"]+)[`"][\s\S]{0,300}?method:\s*"(POST|PUT|PATCH|DELETE)"/g;

// A write that makes a different idea the selected key cannot serve the previous
// idea's trail, so it needs no invalidation. Exemptions are exact paths, never a
// pattern, so a new write cannot inherit one by accident.
const NEW_KEY_PATHS = ["/v1/ideas", "/v1/fragments"];

const HEADS = /^(?:async\s+)?(?:function\s+\w+|\$\([^\n]*?\)\.addEventListener)\(/gm;

function handlerAt(index: number) {
  const starts = [...SOURCE.matchAll(HEADS)]
    .map((head) => head.index!)
    .filter((start) => start <= index);
  assert.ok(starts.length > 0, "a write outside any handler could never repaint the trail");
  const start = starts[starts.length - 1]!;
  let depth = 0;
  for (let i = SOURCE.indexOf("{", start); i < SOURCE.length; i += 1) {
    if (SOURCE[i] === "{") depth += 1;
    else if (SOURCE[i] === "}" && --depth === 0) return { start, end: i + 1 };
  }
  return assert.fail("unbalanced handler");
}

test("A3: every console write reaches the audit cache's invalidation", () => {
  const writes = [...SOURCE.matchAll(WRITE)].map((match) => ({
    path: match[1]!,
    verb: match[2]!,
    at: match.index!,
    line: SOURCE.slice(0, match.index!).split("\n").length,
  }));
  assert.ok(writes.length >= 6, `scan found ${writes.length} write sites; it no longer sees app.js`);
  for (const path of NEW_KEY_PATHS) {
    assert.ok(writes.some((write) => write.path === path), `the ${path} exemption is stale`);
  }

  // `refresh()` reads the idea again; it is an accepted answer only while it
  // invalidates, which the next test pins.
  const reached = (after: string) => /auditCache\.invalidate\(\)/.test(after) || /await refresh\(\)/.test(after);
  const unreached = writes
    .filter((write) => !NEW_KEY_PATHS.includes(write.path))
    .filter((write) => !reached(SOURCE.slice(write.at, handlerAt(write.at).end)))
    .map((write) => `app.js:${write.line} ${write.verb} ${write.path} never invalidates the audit cache`);
  assert.deepEqual(unreached, []);
});

test("A3: refresh() is the invalidation point the write paths lean on", () => {
  const at = SOURCE.indexOf("async function refresh(");
  assert.ok(at > 0, "refresh() is gone; the guard above has nothing to lean on");
  const body = SOURCE.slice(at, handlerAt(at).end);
  assert.match(body, /auditCache\.invalidate\(\)/, "refresh() no longer invalidates the cached trail");
});
