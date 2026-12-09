import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_TOKEN_PATH, resolveAuthFromEnv } from "../src/auth.js";

/**
 * `#567` — the default `root` made the containment guard vacuous.
 *
 * `#539` compares the generated token's path against `root`; when `root` was
 * omitted the guard compared the path against `cwd`, so it could never fire and
 * an embedder that forgot `root` held protection that did not exist. The
 * decision is to refuse the write outright (`AUTH_ROOT_REQUIRED`) rather than
 * document a guard that cannot fire.
 *
 * The configured-token read and an existing default-path token stay readable:
 * the rule guards a write, and an established deployment must not lose its
 * credential at startup.
 */

const strong = randomBytes(32).toString("base64url");

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string }).code;
}

test("#567 generate without root refuses before creating anything", () => {
  const cwd = mkdtempSync(join(tmpdir(), "latent-auth-noroot-"));
  try {
    assert.throws(
      () => resolveAuthFromEnv({}, { cwd, generate: true }),
      (error: unknown) =>
        error instanceof Error && codeOf(error) === "AUTH_ROOT_REQUIRED",
      "a default path with no root has no containment boundary and must not be written",
    );
    assert.equal(existsSync(join(cwd, "data")), false, "the refusal precedes mkdir");
    assert.equal(existsSync(join(cwd, DEFAULT_TOKEN_PATH)), false, "no token file may appear");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("#567 an empty or whitespace root is not a boundary", () => {
  const cwd = mkdtempSync(join(tmpdir(), "latent-auth-emptyroot-"));
  try {
    for (const root of ["", "   "]) {
      assert.throws(
        () => resolveAuthFromEnv({}, { cwd, root, generate: true }),
        (error: unknown) =>
          error instanceof Error && codeOf(error) === "AUTH_ROOT_REQUIRED",
        `root ${JSON.stringify(root)} must not fall back to cwd`,
      );
    }
    assert.equal(existsSync(join(cwd, "data")), false, "nothing may be created");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("#567 a root that does not contain cwd still refuses the write", () => {
  const cwd = mkdtempSync(join(tmpdir(), "latent-auth-outside-"));
  const root = mkdtempSync(join(tmpdir(), "latent-auth-root-"));
  try {
    assert.throws(
      () => resolveAuthFromEnv({}, { cwd, root, generate: true }),
      (error: unknown) =>
        error instanceof Error &&
        codeOf(error) === "AUTH_TOKEN_FILE_OUTSIDE_ROOT",
    );
    assert.equal(existsSync(join(cwd, DEFAULT_TOKEN_PATH)), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

// The guard is on the write, not on a start: a token already at the default
// path is read even when `cwd` sits outside the configured root.
test("#567 an existing token outside root is read, not refused", () => {
  const cwd = mkdtempSync(join(tmpdir(), "latent-auth-preexisting-"));
  const root = mkdtempSync(join(tmpdir(), "latent-auth-root2-"));
  try {
    const path = join(cwd, DEFAULT_TOKEN_PATH);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${strong}\n`, { mode: 0o600 });
    const resolved = resolveAuthFromEnv({}, { cwd, root, generate: true });
    assert.equal(resolved.mode, "token");
    if (resolved.mode === "token") {
      assert.equal(resolved.token, strong);
      assert.equal(resolved.source, "generated");
      assert.equal(resolved.path, path);
    }
    assert.equal(readFileSync(path, "utf8"), `${strong}\n`, "the token is read, not rewritten");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});
