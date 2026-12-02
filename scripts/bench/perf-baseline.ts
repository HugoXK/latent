/**
 * `pnpm bench:baseline` — a reproducible performance baseline for the idea loop.
 *
 * Everything here is deterministic except the clock: the corpus and the inputs are
 * generated from `LATENT_BENCH_SEED`, the reconstructor is the offline template
 * (no network, no provider key), and each stage is sampled `--samples` times. The
 * wall-clock numbers are reported, never asserted on: the budget decision lives in
 * `packages/core/test/perf-budget.test.ts`, which feeds an injected clock.
 *
 * usage: pnpm bench:baseline -- [--json <path>] [--samples <n>]
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";

import { reconstructorFromEnv } from "@latent/adapters";
import { ConstraintError, createApplication } from "@latent/core";
import { LocalRetrievalIndex } from "@latent/retrieval";
import type { RetrievalDocument } from "@latent/retrieval";
import { Store } from "@latent/store";
import { igem } from "@latent/vertical-igem";

const SAMPLES_DEFAULT = 5;
const CORPUS_SIZES = [10, 100, 1000] as const;

/** A tiny deterministic generator: the same seed gives the same corpus. */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function stats(samples: number[]): { samples: number; p50_ms: number; p95_ms: number } {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  return {
    samples: samples.length,
    p50_ms: Math.round(at(0.5) * 1000) / 1000,
    p95_ms: Math.round(at(0.95) * 1000) / 1000,
  };
}

function corpus(seed: number, size: number): RetrievalDocument[] {
  const random = lcg(seed);
  const topics = ["biosensor", "arsenic", "chassis", "reporter", "soil", "assay"];
  const documents: RetrievalDocument[] = [];
  for (let i = 0; i < size; i += 1) {
    const words = Array.from({ length: 40 }, () => topics[Math.floor(random() * topics.length)] ?? "assay");
    documents.push({
      id: `doc_${i}`,
      title: `entry ${i} ${topics[i % topics.length]}`,
      url: `https://example.invalid/${i}`,
      text: words.join(" "),
      metadata: { kind: "fixture" },
    });
  }
  return documents;
}

function bytesOf(documents: RetrievalDocument[]): number {
  return documents.reduce(
    (total, document) =>
      total + Buffer.byteLength(document.title) + Buffer.byteLength(document.text),
    0,
  );
}

async function main(): Promise<number> {
  const samples = Number(arg("--samples") ?? SAMPLES_DEFAULT);
  if (!Number.isInteger(samples) || samples < 1) {
    throw new Error("--samples must be a positive integer");
  }
  // A seed the script cannot parse must not become `seed: null` in the report:
  // the corpus is generated from `NaN >>> 0 === 0`, so two runs of the "same"
  // seed would produce different fixtures (#155 review).
  const rawSeed = process.env.LATENT_BENCH_SEED ?? "1";
  if (!/^\d+$/.test(rawSeed)) {
    throw new Error(
      `LATENT_BENCH_SEED must be a non-negative integer, got ${JSON.stringify(rawSeed)}`,
    );
  }
  const seed = Number(rawSeed);
  if (!Number.isSafeInteger(seed)) {
    throw new Error(
      `LATENT_BENCH_SEED is out of range: ${JSON.stringify(rawSeed)}`,
    );
  }
  // #155 AC3: the baseline claims to be derived offline, so an offline run must
  // refuse a reconstructor that would reach the network instead of silently
  // building one and timing whatever the socket does.
  const offlineFlag = (process.env.LATENT_BENCH_OFFLINE ?? "").trim();
  const offline = offlineFlag !== "" && offlineFlag !== "0" && offlineFlag !== "false";
  if (offline) {
    const chosen = (process.env.LATENT_RECONSTRUCTOR ?? "").trim();
    if (chosen !== "" && chosen !== "template" && chosen !== "replay") {
      throw new Error(
        `LATENT_BENCH_OFFLINE refuses LATENT_RECONSTRUCTOR=${chosen}: the benchmark must not make a model call`,
      );
    }
  }
  const jsonPath = arg("--json") ?? "data/runtime/perf/baseline.json";
  const dir = mkdtempSync(join(tmpdir(), "latent-bench-"));
  const store = new Store(join(dir, "bench.sqlite"));
  let modelCalls = 0;
  const template = reconstructorFromEnv(process.env, {
    meter: store,
    events: store,
    budget: store,
  });
  const reconstructor = {
    async reconstruct(input: Parameters<typeof template.reconstruct>[0]) {
      modelCalls += 1;
      return template.reconstruct(input);
    },
  };
  const app = createApplication({ store, reconstructor, vertical: igem });
  try {
    const capture: number[] = [];
    let fragmentId = "";
    for (let i = 0; i < samples; i += 1) {
      const start = performance.now();
      fragmentId = app.capture(`bench fragment ${i}`).id;
      capture.push(performance.now() - start);
    }
    const develop: number[] = [];
    let ideaId = "";
    for (let i = 0; i < samples; i += 1) {
      const fragment = app.capture(`bench develop ${i}`).id;
      const start = performance.now();
      const result = await app.develop(fragment);
      develop.push(performance.now() - start);
      ideaId = result.idea.id;
    }
    const brief: number[] = [];
    for (let i = 0; i < samples; i += 1) {
      const start = performance.now();
      try {
        await app.compileBrief(ideaId);
      } catch (error) {
        // A freshly developed idea is blocked on its gates; the stage still
        // measures what a person actually pays for a compile attempt. Catch
        // only that expected refusal: a store or type failure must fail the
        // run instead of being reported as a healthy 2ms stage (#155 review).
        if (!(error instanceof ConstraintError) || error.code !== "BLOCKING_CONSTRAINTS") {
          throw error;
        }
      }
      brief.push(performance.now() - start);
    }
    const retrieval: Record<string, { samples: number; p50_ms: number; p95_ms: number }> = {};
    let fixtureBytes = 0;
    for (const size of CORPUS_SIZES) {
      const documents = corpus(seed, size);
      fixtureBytes += bytesOf(documents);
      const index = await LocalRetrievalIndex.build(documents);
      const timings: number[] = [];
      for (let i = 0; i < samples; i += 1) {
        const start = performance.now();
        await index.searchDetailed({ text: "arsenic biosensor soil", limit: 10 });
        timings.push(performance.now() - start);
      }
      retrieval[String(size)] = stats(timings);
    }
    const payload = {
      generated_at: new Date().toISOString(),
      seed,
      samples,
      counts: {
        model_calls: modelCalls,
        prompt_tokens: 0,
        completion_tokens: 0,
        fixture_bytes: fixtureBytes,
      },
      stages: {
        capture: stats(capture),
        develop: stats(develop),
        brief: stats(brief),
        retrieval,
      },
      note: "Wall-clock numbers are informational; the budget decision is asserted with an injected clock in packages/core/test/perf-budget.test.ts.",
    };
    mkdirSync(dirname(jsonPath), { recursive: true });
    writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`);
    const rows: Array<[string, { p50_ms: number; p95_ms: number }]> = [
      ["capture", payload.stages.capture],
      ["develop", payload.stages.develop],
      ["brief (blocked attempt)", payload.stages.brief],
      ...Object.entries(retrieval).map(([size, value]) => [`retrieval/${size}`, value] as [string, { p50_ms: number; p95_ms: number }]),
    ];
    console.log("stage                     samples   p50_ms   p95_ms");
    for (const [name, value] of rows) {
      console.log(
        `${name.padEnd(24)} ${String(samples).padStart(7)} ${value.p50_ms.toFixed(3).padStart(8)} ${value.p95_ms.toFixed(3).padStart(8)}`,
      );
    }
    console.log(`counts: ${JSON.stringify(payload.counts)}`);
    console.log(`wrote ${jsonPath}`);
    return 0;
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
