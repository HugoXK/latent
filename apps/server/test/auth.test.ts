import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/index.js";
import {
  DEFAULT_TOKEN_PATH,
  FAILED_AUTH_LIMIT,
  ROUTE_SCOPES,
  resolveAuthFromEnv,
} from "../src/auth.js";
import type { AuthOption } from "../src/auth.js";
import { Store } from "@latent/store";
import type { Principal } from "@latent/core";

/**
 * `#164` AC3–AC7 — the bearer boundary and its refusal paths.
 */

const AT = "2026-12-07T02:00:00.000Z";

function token(): string {
  return randomBytes(32).toString("base64url");
}

function bearer(value: string): { authorization: string } {
  return { authorization: `Bearer ${value}` };
}

function server(
  auth: AuthOption,
  store = new Store(":memory:"),
): { app: FastifyInstance; store: Store } {
  return {
    app: buildServer({ store, auth, host: "127.0.0.1", port: 4311 }),
    store,
  };
}

test("token resolution follows env, then file, then the generated 0600 default", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-auth-"));
  try {
    const strong = token();
    const direct = resolveAuthFromEnv(
      { LATENT_AUTH_TOKEN: strong, LATENT_AUTH_TOKEN_FILE: join(dir, "missing") },
      { cwd: dir },
    );
    assert.equal(direct.mode, "token");
    if (direct.mode === "token") {
      assert.equal(direct.token, strong);
      assert.equal(direct.source, "env");
    }

    // A secret manager's trailing newline is not part of the credential: the
    // direct value is trimmed exactly like the file below, or the token the
    // process uses is one no HTTP client can send.
    const withNewline = resolveAuthFromEnv(
      { LATENT_AUTH_TOKEN: `${strong}\n` },
      { cwd: dir },
    );
    if (withNewline.mode === "token") {
      assert.equal(withNewline.token, strong);
    } else {
      assert.fail("the env token was not read");
    }

    const file = join(dir, "file-token");
    writeFileSync(file, `${strong}\n`);
    const fromFile = resolveAuthFromEnv({ LATENT_AUTH_TOKEN_FILE: file }, { cwd: dir });
    if (fromFile.mode === "token") {
      assert.equal(fromFile.token, strong);
      assert.equal(fromFile.source, "file");
    } else {
      assert.fail("the token file was not read");
    }

    const generated = resolveAuthFromEnv({}, { cwd: dir, root: dir });
    const path = join(dir, DEFAULT_TOKEN_PATH);
    const onDisk = readFileSync(path, "utf8").trim();
    assert.equal(onDisk.length, 43);
    // Windows reports the synthesized `0666` for a file created with `0600`;
    // the POSIX mode is only meaningful on the platforms CI runs besides it.
    if (process.platform !== "win32") {
      assert.equal(statSync(path).mode & 0o777, 0o600);
    }
    if (generated.mode === "token") {
      assert.equal(generated.token, onDisk);
      assert.equal(generated.source, "generated");
    } else {
      assert.fail("the default token was not generated");
    }

    assert.deepEqual(resolveAuthFromEnv({ LATENT_AUTH: "off" }, { cwd: dir }), { mode: "off" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a weak token fails startup with AUTH_TOKEN_WEAK", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-auth-weak-"));
  try {
    for (const weak of ["latent", "a".repeat(64), "0".repeat(64)]) {
      assert.throws(
        () => resolveAuthFromEnv({ LATENT_AUTH_TOKEN: weak }, { cwd: dir }),
        (error: unknown) => (error as { code?: string }).code === "AUTH_TOKEN_WEAK",
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unauthenticated /v1 call is a 401 challenge; probes and static stay public", async () => {
  const bootstrapToken = token();
  const { app, store } = server({ token: bootstrapToken });
  try {
    const refused = await app.inject({ method: "GET", url: "/v1/fragments" });
    assert.equal(refused.statusCode, 401);
    assert.match(String(refused.headers["www-authenticate"]), /^Bearer realm="latent"/);
    assert.deepEqual(refused.json(), {
      error: { code: "AUTH_REQUIRED", message: "a valid bearer token is required" },
    });

    const allowed = await app.inject({
      method: "GET",
      url: "/v1/fragments",
      headers: bearer(bootstrapToken),
    });
    assert.equal(allowed.statusCode, 200);

    for (const url of ["/healthz", "/readyz", "/"]) {
      assert.equal((await app.inject({ method: "GET", url })).statusCode, 200, url);
    }
  } finally {
    await app.close();
    store.close();
  }
});

test("a read scope cannot write, a wildcard can, and an unknown route stays 404", async () => {
  const store = new Store(":memory:");
  const agentToken = token();
  const agent: Principal = {
    id: "prn_agent0001",
    kind: "agent",
    ownerId: "local",
    scopes: ["fragments:read"],
    createdAt: AT,
  };
  store.putPrincipal(agent);
  store.putToken({ principalId: agent.id, token: agentToken, at: AT });
  const bootstrap = token();
  const { app } = server({ token: bootstrap }, store);
  try {
    const read = await app.inject({
      method: "GET",
      url: "/v1/fragments",
      headers: bearer(agentToken),
    });
    assert.equal(read.statusCode, 200);

    const write = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      headers: bearer(agentToken),
      payload: { content: "a fragment" },
    });
    assert.equal(write.statusCode, 403);
    assert.equal((write.json() as { error: { code: string } }).error.code, "SCOPE_DENIED");

    const wildcard = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      headers: bearer(bootstrap),
      payload: { content: "a fragment" },
    });
    assert.equal(wildcard.statusCode, 201);

    const absent = await app.inject({
      method: "GET",
      url: "/v1/not-a-route",
      headers: bearer(agentToken),
    });
    assert.equal(absent.statusCode, 404, "an unknown path must not become a 403");
  } finally {
    await app.close();
    store.close();
  }
});

/** Fill a Fastify route pattern with ids that match no row. */
function concrete(route: string): string {
  return route
    .replace(":id", "idea_missing")
    .replace(":assumptionId", "asm_missing")
    .replace(":gateId", "gat_missing");
}

test("HEAD answers like GET on every scoped read route, and never carries a body", async () => {
  const store = new Store(":memory:");
  const bootstrap = token();
  const readOnly = token();
  const otherScope = token();
  store.putPrincipal({
    id: "prn_reader",
    kind: "agent",
    ownerId: "local",
    scopes: ["fragments:read"],
    createdAt: AT,
  });
  store.putPrincipal({
    id: "prn_other",
    kind: "agent",
    ownerId: "local",
    scopes: ["ideas:read"],
    createdAt: AT,
  });
  store.putToken({ principalId: "prn_reader", token: readOnly, at: AT });
  store.putToken({ principalId: "prn_other", token: otherScope, at: AT });
  const { app } = server({ token: bootstrap }, store);
  try {
    // Fastify auto-registers a HEAD beside every GET, so every read route is
    // exercised at its own path, including the ones without a row to return.
    const readRoutes = Object.keys(ROUTE_SCOPES)
      .filter((key) => key.startsWith("GET "))
      .map((key) => key.slice("GET ".length));
    for (const route of readRoutes) {
      const url = concrete(route);
      const get = await app.inject({ method: "GET", url, headers: bearer(bootstrap) });
      const head = await app.inject({ method: "HEAD", url, headers: bearer(bootstrap) });
      assert.equal(head.statusCode, get.statusCode, `${route}: HEAD must answer like GET`);
      assert.equal(head.body, "", `${route}: HEAD must not carry a body`);
    }

    // The regression this pins: a read token was 403 on HEAD because only the
    // exact `GET` method had a scope entry.
    const allowed = await app.inject({
      method: "HEAD",
      url: "/v1/fragments",
      headers: bearer(readOnly),
    });
    assert.equal(allowed.statusCode, 200);
    assert.equal(allowed.body, "");

    // A token without the read scope is refused on both methods, identically.
    const deniedGet = await app.inject({
      method: "GET",
      url: "/v1/fragments",
      headers: bearer(otherScope),
    });
    const deniedHead = await app.inject({
      method: "HEAD",
      url: "/v1/fragments",
      headers: bearer(otherScope),
    });
    assert.equal(deniedGet.statusCode, 403);
    assert.equal(deniedHead.statusCode, 403);
    assert.equal(deniedHead.body, "");

    // And no token is a 401 on both.
    assert.equal((await app.inject({ method: "GET", url: "/v1/fragments" })).statusCode, 401);
    const anonymous = await app.inject({ method: "HEAD", url: "/v1/fragments" });
    assert.equal(anonymous.statusCode, 401);
    assert.equal(anonymous.body, "");
  } finally {
    await app.close();
    store.close();
  }
});

test("an owner can list and revoke one token by id; the other keeps working", async () => {
  const store = new Store(":memory:");
  const leaked = token();
  const kept = token();
  store.putPrincipal({
    id: "prn_owner",
    kind: "service",
    ownerId: "alice",
    scopes: ["fragments:read"],
    createdAt: AT,
  });
  const leakedRow = store.putToken({ principalId: "prn_owner", token: leaked, at: AT });
  const keptRow = store.putToken({
    principalId: "prn_owner",
    token: kept,
    at: "2026-12-07T03:00:00.000Z",
  });
  const { app } = server({ token: token() }, store);
  try {
    assert.equal(
      (await app.inject({ method: "GET", url: "/v1/fragments", headers: bearer(leaked) }))
        .statusCode,
      200,
    );
    assert.equal(
      (await app.inject({ method: "GET", url: "/v1/fragments", headers: bearer(kept) }))
        .statusCode,
      200,
    );

    // The owner enumerates without ever holding the secrets, then retires the
    // leaked row by the id the listing gave them.
    const listed = store.listTokens("alice");
    assert.deepEqual(
      listed.map((row) => row.id),
      [leakedRow.id, keptRow.id],
    );
    assert.equal(JSON.stringify(listed).includes(leaked), false);
    assert.equal(store.revokeTokenById(leakedRow.id, AT), true);

    const refused = await app.inject({
      method: "GET",
      url: "/v1/fragments",
      headers: bearer(leaked),
    });
    assert.equal(refused.statusCode, 401);
    assert.equal(
      (refused.json() as { error: { code: string } }).error.code,
      "AUTH_REQUIRED",
    );
    assert.equal(
      (await app.inject({ method: "GET", url: "/v1/fragments", headers: bearer(kept) }))
        .statusCode,
      200,
      "revoking one token must not revoke its sibling",
    );
  } finally {
    await app.close();
    store.close();
  }
});

test("a known-prefix wrong secret and an unknown token get byte-identical 401s", async () => {
  const known = token();
  const { app, store } = server({ token: known });
  try {
    const unknown = await app.inject({
      method: "GET",
      url: "/v1/fragments",
      headers: bearer(token()),
    });
    const wrong = await app.inject({
      method: "GET",
      url: "/v1/fragments",
      headers: bearer(`${known.slice(0, 12)}${randomBytes(20).toString("base64url")}`),
    });
    assert.equal(unknown.statusCode, 401);
    assert.equal(wrong.statusCode, 401);
    assert.equal(unknown.body, wrong.body);
  } finally {
    await app.close();
    store.close();
  }
});

test("the 121st failed authentication is a 429 that clears with the window", async () => {
  let now = Date.parse(AT);
  const { app, store } = server({ token: token(), now: () => now });
  try {
    for (let attempt = 0; attempt < FAILED_AUTH_LIMIT; attempt += 1) {
      const res = await app.inject({
        method: "GET",
        url: "/v1/fragments",
        headers: bearer(token()),
      });
      assert.equal(res.statusCode, 401, `attempt ${String(attempt + 1)}`);
    }
    const limited = await app.inject({
      method: "GET",
      url: "/v1/fragments",
      headers: bearer(token()),
    });
    assert.equal(limited.statusCode, 429);
    assert.equal((limited.json() as { error: { code: string } }).error.code, "RATE_LIMITED");
    assert.ok(Number(limited.headers["retry-after"]) >= 1);

    now += 60_000;
    const after = await app.inject({
      method: "GET",
      url: "/v1/fragments",
      headers: bearer(token()),
    });
    assert.equal(after.statusCode, 401, "the window resets rather than latching shut");
  } finally {
    await app.close();
    store.close();
  }
});

test("a server cannot be built anonymously; the opt-out is one audited event", async () => {
  const refusedStore = new Store(":memory:");
  try {
    assert.throws(
      () => buildServer({ store: refusedStore }),
      (error: unknown) => (error as { code?: string }).code === "AUTH_NOT_CONFIGURED",
    );
  } finally {
    refusedStore.close();
  }

  const offStore = new Store(":memory:");
  const offApp = buildServer({ store: offStore, auth: "off", host: "127.0.0.1", port: 4311 });
  try {
    const events = offStore.listEvents("local", "auth");
    assert.equal(events.length, 1);
    assert.equal(events[0]?.type, "auth.disabled");
    assert.deepEqual(events[0]?.data, { mode: "local-optout", host: "127.0.0.1", port: 4311 });
    assert.equal((await offApp.inject({ method: "GET", url: "/v1/fragments" })).statusCode, 200);
  } finally {
    await offApp.close();
    offStore.close();
  }

  const tokenStore = new Store(":memory:");
  const tokenApp = buildServer({ store: tokenStore, auth: { token: token() } });
  try {
    assert.equal(tokenStore.listEvents("local", "auth").length, 0, "token mode is not an opt-out");
  } finally {
    await tokenApp.close();
    tokenStore.close();
  }
});
