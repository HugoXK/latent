#!/usr/bin/env node
/**
 * #204: a packaged `@latent/core` cannot read `data/schemas/` from a repository
 * it is no longer inside. Copy the canonical schemas next to the compiled
 * module so `dist/schemas/` is what the loader finds in an installed tarball.
 */
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

const repoRoot = new URL("..", import.meta.url).pathname;
const source = join(repoRoot, "data", "schemas");
const target = join(repoRoot, "packages", "core", "dist", "schemas");

mkdirSync(target, { recursive: true });
let copied = 0;
for (const entry of readdirSync(source)) {
  if (!entry.endsWith(".json")) continue;
  cpSync(join(source, entry), join(target, entry));
  copied += 1;
}
console.log(`copy-schemas: ${copied} schema files -> packages/core/dist/schemas`);
