import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { publicExposureProblem } from "../src/index.js";

const root = new URL("../../../", import.meta.url);
const rootDir = fileURLToPath(root);
const read = (path: string): string => readFileSync(new URL(path, root), "utf8");
const serverEntry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const tsxImport = import.meta.resolve("tsx");

/**
 * A public bind environment with no auth configured. `TSX_TSCONFIG_PATH` points
 * back at the repo so a spawn from a temporary cwd still resolves the workspace
 * packages (and can prove no token file was created there).
 */
function publicEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LATENT_HOST: "0.0.0.0",
    LATENT_PORT: "0",
    LATENT_DB_PATH: ":memory:",
    LATENT_LOG_LEVEL: "error",
    TSX_TSCONFIG_PATH: join(rootDir, "tsconfig.json"),
    ...extra,
  };
  if (!("LATENT_AUTH_TOKEN" in extra)) delete env.LATENT_AUTH_TOKEN;
  if (!("LATENT_AUTH_TOKEN_FILE" in extra)) delete env.LATENT_AUTH_TOKEN_FILE;
  if (!("LATENT_ALLOWED_HOSTS" in extra)) delete env.LATENT_ALLOWED_HOSTS;
  if (!("LATENT_AUTH" in extra)) delete env.LATENT_AUTH;
  return env;
}

const runServer = (env: NodeJS.ProcessEnv, cwd: string) =>
  spawnSync(process.execPath, ["--import", tsxImport, serverEntry], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });

test("a public bind refuses to start without both guards", () => {
  assert.equal(publicExposureProblem("127.0.0.1", "", ""), null);
  assert.equal(publicExposureProblem("::1", "", ""), null);
  assert.equal(publicExposureProblem("localhost", "", ""), null);

  const longToken = "a".repeat(32);
  assert.match(
    publicExposureProblem("0.0.0.0", "", "latent.hugoxk.online") ?? "",
    /LATENT_AUTH_TOKEN/,
  );
  assert.match(
    publicExposureProblem("0.0.0.0", "short", "latent.hugoxk.online") ?? "",
    /at least 16 characters/,
  );
  assert.match(
    publicExposureProblem("0.0.0.0", longToken, "") ?? "",
    /LATENT_ALLOWED_HOSTS/,
  );
  assert.equal(
    publicExposureProblem("0.0.0.0", longToken, "latent.hugoxk.online"),
    null,
  );
});

// #510: the check is only a guarantee if the process actually stops before
// `listen`. A misconfigured public bind must exit non-zero, not log a warning
// and serve anonymously.
test("a non-loopback bind exits non-zero when either guard is unset", () => {
  const runAtRoot = (env: NodeJS.ProcessEnv) => runServer(env, rootDir);

  // A token is unset, so the bind is public even though auth is explicitly off.
  const noToken = runAtRoot(publicEnv({ LATENT_AUTH: "off" }));
  assert.equal(noToken.signal, null);
  assert.notEqual(noToken.status, 0);
  assert.match(noToken.stderr, /LATENT_AUTH_TOKEN/);

  // A strong token is present but the Host allowlist is not.
  const noHosts = runAtRoot(
    publicEnv({ LATENT_AUTH_TOKEN: randomBytes(32).toString("base64url") }),
  );
  assert.equal(noHosts.signal, null);
  assert.notEqual(noHosts.status, 0);
  assert.match(noHosts.stderr, /LATENT_ALLOWED_HOSTS/);
});

// #510: the default resolution path used to generate `data/runtime/auth-token`
// before the guard read it, so a public bind with a Host allowlist and no
// operator token started instead of refusing. The generated token is not a
// configured principal, and the refusal must happen before anything is written.
test("a public bind with no configured token refuses before generating one", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-exposure-"));
  try {
    const result = runServer(
      publicEnv({ LATENT_ALLOWED_HOSTS: "latent.example.test" }),
      dir,
    );
    assert.equal(result.signal, null);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /LATENT_AUTH_TOKEN/);
    assert.equal(existsSync(join(dir, "data", "runtime", "auth-token")), false);
    assert.equal(existsSync(join(dir, "data")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a public bind with a configured token and host allowlist starts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-exposure-ok-"));
  const child = spawn(process.execPath, ["--import", tsxImport, serverEntry], {
    cwd: dir,
    env: publicEnv({
      LATENT_AUTH_TOKEN: randomBytes(32).toString("base64url"),
      LATENT_ALLOWED_HOSTS: "latent.example.test",
    }),
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`server did not start in 60s: ${stderr}`)),
        60_000,
      );
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
        if (stderr.includes("latent listening on")) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`server exited ${String(code)}: ${stderr}`));
      });
    });
    // The env token was used; the generated default was never written.
    assert.equal(existsSync(join(dir, "data", "runtime", "auth-token")), false);
  } finally {
    child.kill("SIGTERM");
    await exited;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the image runs the compiled server, not a smoke test", () => {
  const dockerfile = read("Dockerfile");
  assert.match(dockerfile, /CMD \["node", "--experimental-sqlite", "apps\/server\/dist\/index\.js"\]/);
  assert.match(dockerfile, /HEALTHCHECK[\s\S]*\/healthz/);
  assert.match(dockerfile, /VOLUME \["\/data"\]/);
  assert.match(dockerfile, /USER node/);
  // A public bind is the container default, so the guard is reachable.
  assert.match(dockerfile, /LATENT_HOST=0\.0\.0\.0/);
});

test("the example env documents the public guards and the encryption gap", () => {
  const env = read(".env.example");
  assert.match(env, /^LATENT_AUTH_TOKEN=/m);
  assert.match(env, /^LATENT_ALLOWED_HOSTS=/m);
  assert.match(env, /^LATENT_TRUST_PROXY=/m);
  assert.match(env, /Not implemented yet/);
});

test("the compose file keeps data on a volume and TLS in front", () => {
  const compose = read("deploy/docker-compose.yml");
  assert.match(compose, /latent-data:\/data/);
  assert.match(compose, /LATENT_TRUST_PROXY: "true"/);
  assert.match(compose, /LATENT_HOST: 0\.0\.0\.0/);
  assert.match(compose, /caddy:2/);
  assert.match(compose, /"443:443"/);

  const caddy = read("deploy/Caddyfile");
  assert.match(caddy, /reverse_proxy latent:4310/);
  assert.match(caddy, /Strict-Transport-Security/);
});
