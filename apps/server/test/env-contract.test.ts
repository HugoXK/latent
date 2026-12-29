import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const ENV_FILE = join(ROOT, ".env.example");

/**
 * Variables the file is allowed to document without a reader yet. Each one
 * must be marked `reserved` on the line above, so a reader can tell "planned"
 * from "shipped". `LATENT_MASTER_KEY` is the only entry: #168 has not landed.
 */
const RESERVED = new Set(["LATENT_MASTER_KEY"]);

function documentedKeys(): { key: string; reserved: boolean }[] {
  const lines = readFileSync(ENV_FILE, "utf8").split("\n");
  const keys: { key: string; reserved: boolean }[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^([A-Z][A-Z0-9_]+)=/.exec(lines[i] ?? "");
    if (!match) continue;
    const key = match[1]!;
    let reserved = false;
    for (let j = i - 1; j >= 0 && !/^\s*$/.test(lines[j] ?? ""); j -= 1) {
      if (/\breserved\b/i.test(lines[j] ?? "")) {
        reserved = true;
        break;
      }
    }
    keys.push({ key, reserved });
  }
  return keys;
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist") continue;
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) sourceFiles(path, out);
    else if (path.endsWith(".ts") && !path.slice(ROOT.length).includes("/test/")) out.push(path);
  }
  return out;
}

const SOURCE = ["apps", "packages", "scripts"].flatMap((dir) =>
  sourceFiles(join(ROOT, dir)),
).map((path) => readFileSync(path, "utf8"));

test("every documented environment variable is read, or marked reserved", () => {
  const missing = documentedKeys()
    .filter(({ key, reserved }) => !reserved && !RESERVED.has(key))
    .filter(({ key }) => !SOURCE.some((text) => text.includes(key)))
    .map(({ key }) => key);
  assert.deepEqual(
    missing,
    [],
    `documented but unread: ${missing.join(", ")}; read it or remove it`,
  );
});

test("a reserved variable is still honest about what it does", () => {
  for (const { key, reserved } of documentedKeys()) {
    if (!reserved) continue;
    assert.ok(
      RESERVED.has(key),
      `${key} is marked reserved but has no reader and is not on the reserved list`,
    );
    assert.equal(
      SOURCE.some((text) => text.includes(key)),
      false,
      `${key} is read now; remove the reserved marker and wire it`,
    );
  }
});

test("the master key is documented as not implemented until #168 lands", () => {
  const text = readFileSync(ENV_FILE, "utf8");
  const index = text.indexOf("LATENT_MASTER_KEY=");
  assert.ok(index > 0, ".env.example documents the master key slot");
  const context = text.slice(Math.max(0, index - 300), index);
  assert.match(context, /reserved/i);
  assert.match(context, /#168/);
});
