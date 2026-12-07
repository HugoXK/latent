// `#164` review finding: a leaked token's owner can enumerate and revoke it
// without ever holding the secret or knowing a row id the API never exposes.
//
// Each case seeds the real store, then drives the real CLI against that SQLite
// file: the listing is checked for the owner-facing fields and for the absence
// of the plaintext token, and revocation is checked by id and by exit code.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "@latent/store";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const AT = "2026-12-07T02:00:00.000Z";
const LATER = "2026-12-07T03:00:00.000Z";

function token(): string {
  return randomBytes(32).toString("base64url");
}

function run(
  dbPath: string,
  args: string[],
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: {
      ...process.env,
      LATENT_DB_PATH: dbPath,
      LATENT_RECONSTRUCTOR: "template",
    },
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function envelope<T>(stdout: string): T {
  const parsed = JSON.parse(stdout) as { ok: boolean; data: T };
  assert.equal(parsed.ok, true, "a token command answers ok:true");
  return parsed.data;
}

interface Row {
  id: string;
  principalId: string;
  ownerId: string;
  kind: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

test("token list shows owner-facing rows and never prints the secret", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-cli-token-"));
  const dbPath = join(dir, "latent.sqlite");
  const aliceSecret = token();
  const bobSecret = token();
  try {
    const store = new Store(dbPath);
    let aliceId: string;
    let bobId: string;
    try {
      store.putPrincipal({
        id: "prn_alice",
        kind: "service",
        ownerId: "alice",
        scopes: ["fragments:read"],
        createdAt: AT,
      });
      store.putPrincipal({
        id: "prn_bob",
        kind: "agent",
        ownerId: "bob",
        scopes: ["fragments:read"],
        createdAt: AT,
      });
      aliceId = store.putToken({ principalId: "prn_alice", token: aliceSecret, at: AT }).id;
      bobId = store.putToken({ principalId: "prn_bob", token: bobSecret, at: LATER }).id;
    } finally {
      store.close();
    }

    const listed = run(dbPath, ["token", "list", "--json"]);
    assert.equal(listed.status, 0, listed.stderr);
    const data = envelope<{ owner_id: string | null; tokens: Row[] }>(listed.stdout);
    assert.equal(data.owner_id, null);
    assert.deepEqual(
      data.tokens.map((row) => row.id),
      [aliceId, bobId],
    );
    assert.deepEqual(
      data.tokens.map((row) => row.ownerId),
      ["alice", "bob"],
    );
    assert.deepEqual(
      data.tokens.map((row) => row.kind),
      ["service", "agent"],
    );
    assert.equal(data.tokens[0]?.createdAt, AT);
    assert.equal(data.tokens[0]?.lastUsedAt, null);
    assert.equal(data.tokens[0]?.revokedAt, null);
    for (const secret of [aliceSecret, bobSecret]) {
      assert.equal(listed.stdout.includes(secret), false, "token list printed the secret");
      assert.equal(listed.stderr.includes(secret), false, "token list leaked to stderr");
    }

    // `--owner` narrows the listing; it does not change the shape.
    const owned = run(dbPath, ["token", "list", "--owner", "alice", "--json"]);
    assert.equal(owned.status, 0, owned.stderr);
    assert.deepEqual(
      envelope<{ tokens: Row[] }>(owned.stdout).tokens.map((row) => row.id),
      [aliceId],
    );
    const nobody = run(dbPath, ["token", "list", "--owner", "nobody", "--json"]);
    assert.equal(nobody.status, 0, nobody.stderr);
    assert.deepEqual(envelope<{ tokens: Row[] }>(nobody.stdout).tokens, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("token revoke retires one id; an unknown id exits non-zero", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-cli-token-revoke-"));
  const dbPath = join(dir, "latent.sqlite");
  try {
    const store = new Store(dbPath);
    let issuedId: string;
    try {
      store.putPrincipal({
        id: "prn_alice",
        kind: "service",
        ownerId: "alice",
        scopes: ["fragments:read"],
        createdAt: AT,
      });
      issuedId = store.putToken({
        principalId: "prn_alice",
        token: token(),
        at: AT,
      }).id;
    } finally {
      store.close();
    }

    const revoked = run(dbPath, [
      "token",
      "revoke",
      issuedId,
      "--owner",
      "alice",
      "--json",
    ]);
    assert.equal(revoked.status, 0, revoked.stderr);
    const result = envelope<{ id: string; revoked: boolean; revoked_at: string | null }>(
      revoked.stdout,
    );
    assert.equal(result.id, issuedId);
    assert.equal(result.revoked, true);
    assert.equal(typeof result.revoked_at, "string");

    const after = run(dbPath, ["token", "list", "--owner", "alice", "--json"]);
    assert.equal(after.status, 0, after.stderr);
    assert.equal(
      envelope<{ tokens: Row[] }>(after.stdout).tokens[0]?.revokedAt,
      result.revoked_at,
    );

    // Already revoked is not a failure; an id no row has is.
    const again = run(dbPath, ["token", "revoke", issuedId, "--json"]);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(envelope<{ revoked: boolean }>(again.stdout).revoked, false);

    const unknown = run(dbPath, ["token", "revoke", "tok_missing", "--json"]);
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /NOT_FOUND/);

    // A different owner cannot retire the row by naming it.
    const wrongOwner = run(dbPath, ["token", "revoke", issuedId, "--owner", "bob", "--json"]);
    assert.equal(wrongOwner.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
