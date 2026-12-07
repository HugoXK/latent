import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_TOKEN_PATH, resolveAuthFromEnv } from "../src/auth.js";

/**
 * `#539` — `resolve()` normalises a path, it does not contain one. The
 * generated-token branch is the only branch that writes, so it is the only one
 * that refuses to write outside `root`; the configured read stays unguarded
 * because a token mounted at `/run/secrets/...` is a working deployment.
 */

const strong = randomBytes(32).toString("base64url");

test("#539 a generated token is refused outside root and creates nothing", () => {
  const outside = mkdtempSync(join(tmpdir(), "latent-auth-outside-"));
  const root = mkdtempSync(join(tmpdir(), "latent-auth-root-"));
  try {
    assert.throws(
      () => resolveAuthFromEnv({}, { cwd: outside, root }),
      (error: unknown) =>
        error instanceof Error && (error as { code?: string }).code === "AUTH_TOKEN_FILE_OUTSIDE_ROOT",
      "a cwd outside root must not be authorised to create a credential file",
    );
    assert.equal(existsSync(join(outside, DEFAULT_TOKEN_PATH)), false, "the refusal must precede mkdir");
    assert.equal(existsSync(join(outside, "data")), false, "no directory may be created either");
  } finally {
    rmSync(outside, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("#539 a configured token file outside root is still read", () => {
  const outside = mkdtempSync(join(tmpdir(), "latent-auth-mounted-"));
  const root = mkdtempSync(join(tmpdir(), "latent-auth-root2-"));
  try {
    const file = join(outside, "token");
    writeFileSync(file, `${strong}\n`);
    const resolved = resolveAuthFromEnv(
      { LATENT_AUTH_TOKEN_FILE: file },
      { cwd: root, root },
    );
    assert.equal(resolved.mode, "token");
    if (resolved.mode === "token") {
      assert.equal(resolved.token, strong);
      assert.equal(resolved.source, "file");
    }
    assert.equal(existsSync(join(root, DEFAULT_TOKEN_PATH)), false, "a read must not write");
  } finally {
    rmSync(outside, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("#539 the default root keeps the in-root generation working", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-auth-inroot-"));
  try {
    const resolved = resolveAuthFromEnv({}, { cwd: dir });
    const path = join(dir, DEFAULT_TOKEN_PATH);
    assert.equal(resolved.mode, "token");
    if (resolved.mode === "token") {
      assert.equal(resolved.source, "generated");
      assert.equal(resolved.token, readFileSync(path, "utf8").trim());
    }
    if (process.platform !== "win32") {
      assert.equal(statSync(path).mode & 0o777, 0o600);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#539 an existing in-root token file is returned unchanged", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-auth-exists-"));
  try {
    const path = join(dir, DEFAULT_TOKEN_PATH);
    mkdirSync(join(dir, "data", "runtime"), { recursive: true });
    writeFileSync(path, `${strong}\n`, { mode: 0o600 });
    const resolved = resolveAuthFromEnv({}, { cwd: dir });
    assert.equal(resolved.mode, "token");
    if (resolved.mode === "token") {
      assert.equal(resolved.token, strong);
      assert.equal(resolved.source, "generated");
      assert.equal(resolved.path, path);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
