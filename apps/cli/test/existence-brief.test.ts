import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "@latent/store";
import type { Claim } from "@latent/core";
import { seedDecidedIdea } from "../../../packages/core/test/support/entries.js";

/**
 * #782: `latent brief` reaches the same application wiring as the API. The
 * fixture is explicit; a normal brief keeps the compiler's skipped validator.
 */
const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dbPath = join(tmpdir(), `latent-existence-brief-${process.pid}-${Date.now()}.sqlite`);
const at = "2026-12-01T00:00:00Z";

type Brief = { validators: Array<{ name: string; status: string; detail: string | null }> };

function run(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: { ...process.env, LATENT_DB_PATH: dbPath },
    encoding: "utf8",
  });
}

function data<T>(stdout: string): T {
  return (JSON.parse(stdout) as { data: T }).data;
}

function cleanup(): void {
  for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (existsSync(path)) rmSync(path, { force: true });
  }
}

test("CLI brief applies an existence fixture and keeps the absent-provider default", async () => {
  try {
    const store = new Store(dbPath);
    const { ideaId } = await seedDecidedIdea(store);
    const claim: Claim = {
      id: "clm_cli00001", text: "The limit of detection is 10 ng/mL.",
      status: "verified", confidence: 0.8, confidence_basis: "A",
      sources: [
        { kind: "paper", url: "https://example.org/paper", span: "the limit of detection was 10 ng/mL", accessed_at: at },
      ],
      verified_at: at, verifier: "deterministic-span-v1",
    };
    store.putClaims(ideaId, [claim], "local");
    store.close();

    const plain = run(["brief", ideaId, "--json"]);
    assert.equal(plain.status, 0, plain.stderr);
    const plainBrief = data<Brief>(plain.stdout);
    assert.deepEqual(
      plainBrief.validators.find((validator) => validator.name === "existence"),
      { name: "existence", status: "skipped", detail: "not implemented in v0.2" },
    );

    const fixture = run(["brief", ideaId, "--json", "--existence-fixture", "offline"]);
    assert.equal(fixture.status, 0, fixture.stderr);
    const fixtureBrief = data<Brief>(fixture.stdout);
    assert.deepEqual(
      fixtureBrief.validators.find((validator) => validator.name === "existence"),
      {
        name: "existence",
        status: "fail",
        detail: "clm_cli00001: EXISTENCE_UNKNOWN (paper example.org)",
      },
    );
  } finally {
    cleanup();
  }
});
