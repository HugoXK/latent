import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
    const resolved = resolveAuthFromEnv({}, { cwd: dir, root: dir });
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
    const resolved = resolveAuthFromEnv({}, { cwd: dir, root: dir });
    assert.equal(resolved.mode, "token");
    if (resolved.mode === "token") {
      assert.equal(resolved.token, strong);
      assert.equal(resolved.source, "default-file");
      assert.equal(resolved.path, path);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The containment rule guards a *write*, not a start: a deployment whose `cwd`
// is outside `root` but which already has a token at the default path must keep
// running. Refusing there would be an outage in the situation the guard exists
// to protect, and the file is read with no side effect.
test("#539 an existing default-path token outside root is read, not refused", () => {
  const outside = mkdtempSync(join(tmpdir(), "latent-auth-preexisting-"));
  const root = mkdtempSync(join(tmpdir(), "latent-auth-root3-"));
  try {
    const path = join(outside, DEFAULT_TOKEN_PATH);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${strong}\n`, { mode: 0o600 });
    const resolved = resolveAuthFromEnv({}, { cwd: outside, root });
    assert.equal(resolved.mode, "token");
    if (resolved.mode === "token") {
      assert.equal(resolved.token, strong);
      assert.equal(resolved.source, "default-file");
      assert.equal(resolved.path, path);
    }
    // No `stat` before the read: a check-then-use pair on the same path is the
    // shape a file-system-race warning reports, and this case is about effects,
    // not timestamps. The generation branch writes with `wx`, so a rewrite would
    // have to replace the random bytes above -- the value assertion catches it.
    assert.equal(readFileSync(path, "utf8"), `${strong}\n`, "the token must be read, not rewritten");
    assert.deepEqual(readdirSync(dirname(path)), ["auth-token"], "a read must create nothing");
    assert.deepEqual(readdirSync(join(outside, "data")), ["runtime"], "a read must create nothing");
  } finally {
    rmSync(outside, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

// `root` reaches us from configuration, so a trailing separator is normal input,
// not a different directory. Comparing raw strings would refuse a path that is
// inside the root.
test("#539 a root with a trailing separator still contains the default path", () => {
  const root = mkdtempSync(join(tmpdir(), "latent-auth-slash-"));
  try {
    const cwd = join(root, "nested");
    const resolved = resolveAuthFromEnv({}, { cwd, root: `${root}/` });
    assert.equal(resolved.mode, "token");
    if (resolved.mode === "token") {
      assert.equal(resolved.path, join(cwd, DEFAULT_TOKEN_PATH));
      assert.equal(resolved.token, readFileSync(resolved.path, "utf8").trim());
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
