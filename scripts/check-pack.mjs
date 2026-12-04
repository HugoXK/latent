#!/usr/bin/env node
/**
 * #204 AC2/AC3: the tarball `pnpm pack` produces must be reproducible and must
 * carry everything an importer needs.
 *
 * Default mode unpacks the tarballs into a scratch `node_modules` and imports
 * them — no registry, so it runs anywhere. `--install` additionally performs a
 * real `npm install` of the whole `@latent/*` set; that step needs a registry
 * (the packed `dependencies` point at sibling versions that are not published),
 * so it is opt-in and reported as `Not run:` when the network is unavailable.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repoRoot = new URL("..", import.meta.url).pathname;
const scratch = mkdtempSync(join(tmpdir(), "latent-pack-"));
const failures = [];
const install = process.argv.includes("--install");

const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  }).trim();

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

function pack(pkg, dest) {
  const out = run("pnpm", ["--filter", pkg, "pack", "--pack-destination", dest], {
    env: { ...process.env, SOURCE_DATE_EPOCH: "1700000000" },
  });
  const name = out.split("\n").reverse().find((row) => row.endsWith(".tgz"));
  if (name === undefined) throw new Error(`pnpm pack printed no tarball for ${pkg}:\n${out}`);
  return name;
}

function checkPackage(pkg) {
  const dest = mkdtempSync(join(scratch, "pack-"));
  const first = pack(pkg, dest);
  const second = pack(pkg, dest);
  const [a, b] = [sha256(first), sha256(second)];
  if (a !== b) {
    failures.push(`${pkg}: two packs of the same tree differ (${a.slice(0, 12)} vs ${b.slice(0, 12)})`);
  } else {
    console.log(`ok ${pkg} pack reproducible ${a.slice(0, 12)}`);
  }
  return first;
}

function unpackInto(tarball, target) {
  mkdirSync(target, { recursive: true });
  execFileSync("tar", ["-xzf", tarball, "-C", target, "--strip-components=1"], { stdio: "pipe" });
}

// Third-party dependencies (ajv, …) are not in a scratch tree; link the copies
// the workspace already installed so the import check needs no registry. The
// `--install` mode below is the real thing.
function linkThirdParty(pkgDir, app) {
  const manifest = JSON.parse(readFileSync(join(repoRoot, pkgDir, "package.json"), "utf8"));
  for (const dep of Object.keys(manifest.dependencies ?? {})) {
    if (dep.startsWith("@latent/")) continue;
    const source = join(repoRoot, pkgDir, "node_modules", dep);
    try {
      execFileSync("ln", ["-s", source, join(app, "node_modules", dep)], { stdio: "pipe" });
    } catch {
      /* a dependency the package does not actually load at import time */
    }
  }
}

function importFromTree(tarballs, pkgDirs) {
  const app = mkdtempSync(join(scratch, "app-"));
  execFileSync("tar", ["-xzf", tarballs[0], "-C", scratch, "--to-stdout", "package/package.json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const tarball of tarballs) {
    const manifest = JSON.parse(
      execFileSync("tar", ["-xzf", tarball, "-C", scratch, "--to-stdout", "package/package.json"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
    const dir = join(app, "node_modules", ...manifest.name.split("/"));
    unpackInto(tarball, dir);
  }
  for (const pkgDir of pkgDirs) linkThirdParty(pkgDir, app);
  execFileSync(
    "node",
    [
      "--input-type=module",
      "-e",
      "const s = await import('@latent/store'); const c = await import('@latent/core');" +
        "s.Store && new s.Store(':memory:').close();" +
        "if (typeof c.compileBrief !== 'function') throw new Error('no compileBrief');" +
        "console.log('ok imported @latent/store and @latent/core from the packed tarballs');",
    ],
    { cwd: app, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" },
  );
  console.log("ok tarball contents import without a registry");
}

try {
  const core = checkPackage("@latent/core");
  const store = checkPackage("@latent/store");
  importFromTree([core, store], ["packages/core", "packages/store"]);

  if (install) {
    const app = mkdtempSync(join(scratch, "npm-"));
    const env = { ...process.env, npm_config_cache: join(scratch, "npm-cache") };
    run("npm", ["init", "-y"], { cwd: app, env });
    run("npm", ["install", "--no-audit", "--no-fund", core, store], { cwd: app, env });
    execFileSync("node", ["-e", "import('@latent/store').then((m) => new m.Store(':memory:'))"], {
      cwd: app,
      stdio: ["ignore", "pipe", "pipe"],
    });
    console.log("ok npm install of the packed set");
  } else {
    console.log("skip npm install (pass --install where a registry is reachable)");
  }
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`FAIL ${failure}`);
  process.exit(1);
}
console.log("pack smoke: passed");
