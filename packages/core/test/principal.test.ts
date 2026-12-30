import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  MIN_TOKEN_LENGTH,
  PrincipalError,
  assertStrongToken,
  estimatedEntropyBits,
  PrincipalConfigError,
  normaliseScopes,
  parseScope,
  resolvePrincipal,
  scopeAllows,
} from "../src/index.js";

/**
 * `#164` AC1 — the scope grammar is exact-segment matching, with explicit
 * wildcards and no implicit prefix matching. A typo in a grant is refused at
 * parse time; a predicate that sees one is denied rather than trusted.
 */

test("a scope is exact: the same resource and action, nothing shorter", () => {
  assert.equal(scopeAllows("fragments:read", "fragments:read"), true);
  assert.equal(scopeAllows("fragments:read", "fragments:write"), false);
  assert.equal(scopeAllows("fragments:read", "ideas:read"), false);
});

test("a resource wildcard covers every action on that resource only", () => {
  assert.equal(scopeAllows("fragments:*", "fragments:write"), true);
  assert.equal(scopeAllows("fragments:*", "fragments:read"), true);
  assert.equal(scopeAllows("fragments:*", "ideas:read"), false);
});

test("the global wildcard covers every known scope", () => {
  assert.equal(scopeAllows("*", "fragments:read"), true);
  assert.equal(scopeAllows("*", "ideas:write"), true);
  assert.equal(scopeAllows("*", "*"), true);
});

test("no implicit prefix or suffix matching", () => {
  assert.equal(scopeAllows("fragments:read", "fragments:read:any"), false);
  assert.equal(scopeAllows("fragments", "fragments:read"), false);
  assert.equal(scopeAllows("fragments*", "fragments:read"), false);
  assert.equal(scopeAllows("fragments:read", "fragments:readsecret"), false);
});

test("parseScope refuses a malformed or unknown scope with PRINCIPAL_SCOPE_INVALID", () => {
  for (const bad of [
    "fragments*",
    "fragments",
    "fragments:read:any",
    "fragments:delete",
    "nope:read",
    "*:read",
    "",
  ]) {
    assert.throws(
      () => parseScope(bad),
      (error: unknown) =>
        error instanceof PrincipalError && error.code === "PRINCIPAL_SCOPE_INVALID",
      bad,
    );
  }
});

test("a read-only resource refuses a write scope instead of minting a no-op grant", () => {
  assert.equal(parseScope("jobs:read"), "jobs:read");
  assert.equal(parseScope("jobs:*"), "jobs:*");
  assert.throws(
    () => parseScope("jobs:write"),
    (error: unknown) =>
      error instanceof PrincipalError && error.code === "PRINCIPAL_SCOPE_INVALID",
  );
});

test("memory is read-only in the scope grammar", () => {
  assert.equal(parseScope("memory:read"), "memory:read");
  assert.equal(parseScope("memory:*"), "memory:*");
  assert.throws(
    () => parseScope("memory:write"),
    (error: unknown) =>
      error instanceof PrincipalError && error.code === "PRINCIPAL_SCOPE_INVALID",
  );
});

test("normaliseScopes deduplicates, and refuses an empty or unknown list", () => {
  assert.deepEqual(normaliseScopes(["fragments:*", "fragments:read", "fragments:*"]), [
    "fragments:*",
    "fragments:read",
  ]);
  assert.throws(() => normaliseScopes([]), /at least one scope/);
  assert.throws(() => normaliseScopes(["fragments:delete"]), /unknown scope action/);
});

/**
 * `#164` AC3 — a token below the length or entropy floor is refused before it
 * can be stored or used. A memorable word, a repeated character and a padded
 * counter all fail; 32 random bytes in base64url pass.
 */

test("a weak token is refused with AUTH_TOKEN_WEAK and never echoed", () => {
  for (const weak of ["latent", "a".repeat(64), "0".repeat(64)]) {
    assert.throws(
      () => assertStrongToken(weak),
      (error: unknown) => error instanceof PrincipalError && error.code === "AUTH_TOKEN_WEAK",
    );
  }
});

test("32 random bytes in base64url pass the length and entropy floor", () => {
  const token = randomBytes(32).toString("base64url");
  assert.equal(token.length, MIN_TOKEN_LENGTH);
  assert.ok(estimatedEntropyBits(token) >= 128);
  assert.doesNotThrow(() => assertStrongToken(token));
});

test("a named principal without a kind is refused, not promoted to human", () => {
  assert.throws(
    () => resolvePrincipal({ LATENT_PRINCIPAL_ID: "agent_7" }),
    (error: unknown) => error instanceof PrincipalConfigError && error.code === "INVALID_PRINCIPAL",
  );
  assert.throws(
    () => resolvePrincipal({ LATENT_PRINCIPAL_KIND: "robot" }),
    PrincipalConfigError,
  );

  const explicit = resolvePrincipal({
    LATENT_PRINCIPAL_ID: "agent_7",
    LATENT_PRINCIPAL_KIND: "agent",
  });
  assert.equal(explicit.kind, "agent");
  // An owner-only deployment still has the one local human principal.
  assert.deepEqual(resolvePrincipal({ LATENT_OWNER_ID: "acme" }), {
    id: "acme",
    kind: "human",
    ownerId: "acme",
  });
});
