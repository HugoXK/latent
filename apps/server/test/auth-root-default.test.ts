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
 * The guard gates the default path only: a configured `LATENT_AUTH_TOKEN_FILE`
 * is read without a root, `generate: false` keeps the read path, and
 * `LATENT_AUTH=off` needs no boundary. With generation enabled, the default
 * path is read only when a root is stated -- it is the path this function
 * writes, and `#629` records that rule in ADR 0100.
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
      assert.equal(resolved.source, "default-file");
      assert.equal(resolved.path, path);
    }
    assert.equal(readFileSync(path, "utf8"), `${strong}\n`, "the token is read, not rewritten");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

// `#629` AC3: the six call shapes the ADR talks about, each with an example.
// The rows above cover `no root / empty dir`, `empty root` and
// `existing token + root`; the rows below pin the remaining four so a future
// move of the guard cannot change a read shape without failing here.
test("#629 an existing default-path token without a root refuses before the read", () => {
  const cwd = mkdtempSync(join(tmpdir(), "latent-auth-existing-noroot-"));
  try {
    const path = join(cwd, DEFAULT_TOKEN_PATH);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${strong}\n`, { mode: 0o600 });
    assert.throws(
      () => resolveAuthFromEnv({}, { cwd, generate: true }),
      (error: unknown) =>
        error instanceof Error && codeOf(error) === "AUTH_ROOT_REQUIRED",
      "generation enabled plus no root still has no boundary to read inside",
    );
    assert.equal(
      readFileSync(path, "utf8"),
      `${strong}\n`,
      "the refusal is a read, not a rewrite",
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("#629 generate: false reads an existing default-path token without a root", () => {
  const cwd = mkdtempSync(join(tmpdir(), "latent-auth-generateoff-"));
  try {
    const path = join(cwd, DEFAULT_TOKEN_PATH);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${strong}\n`, { mode: 0o600 });
    const resolved = resolveAuthFromEnv({}, { cwd, generate: false });
    assert.equal(resolved.mode, "token");
    if (resolved.mode === "token") {
      assert.equal(resolved.token, strong);
      assert.equal(resolved.source, "default-file");
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("#629 generate: false with nothing configured refuses as unconfigured", () => {
  const cwd = mkdtempSync(join(tmpdir(), "latent-auth-unconfigured-"));
  try {
    assert.throws(
      () => resolveAuthFromEnv({}, { cwd, generate: false }),
      (error: unknown) =>
        error instanceof Error && codeOf(error) === "AUTH_NOT_CONFIGURED",
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("#629 a configured token file is read without a root", () => {
  const cwd = mkdtempSync(join(tmpdir(), "latent-auth-tokenfile-"));
  const secrets = mkdtempSync(join(tmpdir(), "latent-auth-secret-"));
  try {
    const path = join(secrets, "auth-token");
    writeFileSync(path, `${strong}\n`, { mode: 0o600 });
    const resolved = resolveAuthFromEnv(
      { LATENT_AUTH_TOKEN_FILE: path },
      { cwd, generate: true },
    );
    assert.equal(resolved.mode, "token");
    if (resolved.mode === "token") {
      assert.equal(resolved.token, strong);
      assert.equal(resolved.source, "file");
      assert.equal(resolved.path, path);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(secrets, { recursive: true, force: true });
  }
});

test("#629 LATENT_AUTH=off needs no root", () => {
  const cwd = mkdtempSync(join(tmpdir(), "latent-auth-off-"));
  try {
    assert.deepEqual(resolveAuthFromEnv({ LATENT_AUTH: "off" }, { cwd }), {
      mode: "off",
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

// `#648`: a default-path token has two provenances. One this process writes is
// `"generated"`; one already on disk that it only reads is `"default-file"`.
test("#648 an empty default path reports generated when this call writes it", () => {
  const cwd = mkdtempSync(join(tmpdir(), "latent-auth-generated-"));
  try {
    const path = join(cwd, DEFAULT_TOKEN_PATH);
    assert.equal(existsSync(path), false, "nothing may be at the default path before the call");
    const resolved = resolveAuthFromEnv({}, { cwd, root: cwd, generate: true });
    assert.equal(resolved.mode, "token");
    if (resolved.mode === "token") {
      assert.equal(resolved.source, "generated");
      assert.equal(resolved.token, readFileSync(path, "utf8").trim());
      assert.equal(resolved.path, path);
    }
    assert.equal(existsSync(path), true, "this call created the token file");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
