import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { publicExposureProblem } from "../src/index.js";

const root = new URL("../../../", import.meta.url);
const rootDir = fileURLToPath(root);
const read = (path: string): string => readFileSync(new URL(path, root), "utf8");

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
  const serverEntry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    LATENT_HOST: "0.0.0.0",
    LATENT_PORT: "0",
    LATENT_DB_PATH: ":memory:",
    LATENT_LOG_LEVEL: "error",
  };
  delete baseEnv.LATENT_AUTH_TOKEN;
  delete baseEnv.LATENT_AUTH_TOKEN_FILE;
  delete baseEnv.LATENT_ALLOWED_HOSTS;
  delete baseEnv.LATENT_AUTH;

  const run = (env: NodeJS.ProcessEnv) =>
    spawnSync(process.execPath, ["--import", "tsx", serverEntry], {
      cwd: rootDir,
      env,
      encoding: "utf8",
      timeout: 30_000,
    });

  // A token is unset, so the bind is public even though auth is explicitly off.
  const noToken = run({ ...baseEnv, LATENT_AUTH: "off" });
  assert.equal(noToken.signal, null);
  assert.notEqual(noToken.status, 0);
  assert.match(noToken.stderr, /LATENT_AUTH_TOKEN/);

  // A strong token is present but the Host allowlist is not.
  const noHosts = run({
    ...baseEnv,
    LATENT_AUTH_TOKEN: randomBytes(32).toString("base64url"),
  });
  assert.equal(noHosts.signal, null);
  assert.notEqual(noHosts.status, 0);
  assert.match(noHosts.stderr, /LATENT_ALLOWED_HOSTS/);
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
