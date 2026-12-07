import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { publicExposureProblem } from "../src/index.js";

const root = new URL("../../../", import.meta.url);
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
