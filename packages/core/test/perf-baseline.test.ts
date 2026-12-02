import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

/**
 * The baseline is only reproducible if its inputs are. A seed the script cannot
 * parse used to reach `JSON.stringify` as `null` while the corpus was generated
 * from `NaN >>> 0 === 0`, so two runs of the "same" seed produced different
 * fixtures (#155 review).
 */
test("pnpm bench:baseline refuses a seed it cannot parse", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-bench-seed-"));
  try {
    const json = join(dir, "baseline.json");
    const run = spawnSync(
      process.execPath,
      ["--import", "tsx", resolve("scripts/bench/perf-baseline.ts"), "--samples", "1", "--json", json],
      {
        env: { ...process.env, LATENT_BENCH_SEED: "abc", LATENT_BENCH_OFFLINE: "1" },
        encoding: "utf8",
      },
    );
    assert.equal(
      run.status,
      1,
      `an unparseable seed was accepted: ${run.stdout}${run.stderr}`,
    );
    assert.match(run.stderr, /LATENT_BENCH_SEED/);
    assert.equal(
      existsSync(json),
      false,
      "a rejected seed still wrote a baseline file",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
