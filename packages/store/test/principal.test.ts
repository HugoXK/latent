import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA_VERSION, Store } from "../src/index.js";
import type { Fragment, Principal } from "@latent/core";

/**
 * `#164` AC2 and AC8 — the verifier is the only stored form of a token, and the
 * identity migration upgrades the previous schema without losing a row.
 */

const AT = "2026-12-07T02:00:00.000Z";

const fragment: Fragment = {
  id: "frg_principal0001",
  captured_at: AT,
  kind: "text",
  content: "a fragment that predates the identity migration",
  privacy: "private",
  schema_version: "1.0.0",
};

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    id: "prn_test0001",
    kind: "agent",
    ownerId: "local",
    scopes: ["fragments:read"],
    createdAt: AT,
    ...overrides,
  };
}

function strongToken(): string {
  return randomBytes(32).toString("base64url");
}

test("a token is stored as a salted verifier, never as plaintext", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-principal-"));
  const path = join(dir, "identity.sqlite");
  const token = strongToken();
  try {
    const store = new Store(path);
    store.putPrincipal(principal());
    const issued = store.putToken({ principalId: "prn_test0001", token, at: AT });
    assert.equal(issued.prefix, token.slice(0, 12));
    store.close();

    // Read the file with a fresh handle, not through the Store: a plaintext
    // column is a fact about the bytes, whatever the API promises.
    const raw = new DatabaseSync(path);
    const rows = raw.prepare("SELECT * FROM api_tokens").all() as Array<
      Record<string, unknown>
    >;
    raw.close();
    assert.equal(rows.length, 1);
    const row = rows[0] ?? {};
    assert.equal(JSON.stringify(rows).includes(token), false, "the plaintext token is in the DB");
    assert.match(String(row.hash), /^[0-9a-f]{64}$/);
    assert.ok(String(row.salt).length > 0);
    assert.equal(row.principal_id, "prn_test0001");

    const reopened = new Store(path);
    try {
      assert.equal(reopened.findToken(token)?.principal.id, "prn_test0001");
      assert.equal(reopened.findToken(`${token}x`), null);
      reopened.markTokenUsed(issued.id, AT);
      assert.equal(reopened.findToken(token)?.token.lastUsedAt, AT);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rotation revokes the old token; revocation makes the new one unusable", () => {
  const store = new Store(":memory:");
  try {
    store.putPrincipal(principal());
    const oldToken = strongToken();
    const old = store.putToken({ principalId: "prn_test0001", token: oldToken, at: AT });
    const newToken = strongToken();
    const replacement = store.rotateToken({
      principalId: "prn_test0001",
      token: newToken,
      at: AT,
    });

    assert.equal(store.findToken(oldToken), null, "the rotated-out token still authenticates");
    assert.equal(store.findToken(newToken)?.token.id, replacement.id);
    assert.equal(old.id === replacement.id, false);
    assert.equal(store.revokeToken(replacement.id, AT), true);
    assert.equal(store.findToken(newToken), null);
    assert.equal(store.revokeToken(replacement.id, AT), false, "revocation is one-way and idempotent");
  } finally {
    store.close();
  }
});

test("a principal with an unknown scope or a weak token is refused at the store", () => {
  const store = new Store(":memory:");
  try {
    const bad = { ...principal(), scopes: ["fragments:delete"] } as unknown as Principal;
    assert.throws(
      () => store.putPrincipal(bad),
      /unknown scope action/,
    );
    store.putPrincipal(principal());
    assert.throws(
      () => store.putToken({ principalId: "prn_test0001", token: "a".repeat(64) }),
      /AUTH_TOKEN_WEAK|estimated bits of entropy/,
    );
    assert.throws(
      () => store.putToken({ principalId: "prn_missing", token: strongToken() }),
      /no principal/,
    );
  } finally {
    store.close();
  }
});

test("the identity migration upgrades the previous schema, keeps rows and is idempotent", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-principal-migration-"));
  const path = join(dir, "v13.sqlite");
  try {
    const seed = new Store(path);
    seed.putFragment(fragment);
    seed.appendEvent("fragment.captured", fragment.id, { before: "identity" }, AT);
    seed.close();

    // Rewind to the shape a build before this change leaves behind: the identity
    // tables do not exist and user_version is the previous migration's position.
    const previous = SCHEMA_VERSION - 1;
    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE api_tokens");
    raw.exec("DROP TABLE principals");
    raw.exec(`PRAGMA user_version = ${String(previous)}`);
    raw.close();

    const upgraded = new Store(path);
    try {
      assert.equal(upgraded.schemaVersion(), SCHEMA_VERSION);
      assert.equal(upgraded.getFragment(fragment.id)?.content, fragment.content);
      assert.equal(upgraded.listEvents(fragment.id).length, 1);
      // The new tables are usable, not only versioned.
      upgraded.putPrincipal(principal());
      const token = strongToken();
      upgraded.putToken({ principalId: "prn_test0001", token, at: AT });
      assert.equal(upgraded.findToken(token)?.principal.id, "prn_test0001");
    } finally {
      upgraded.close();
    }

    const second = new Store(path);
    try {
      assert.equal(second.schemaVersion(), SCHEMA_VERSION);
      assert.equal(second.listEvents(fragment.id).length, 1);
    } finally {
      second.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
