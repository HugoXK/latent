import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dir = mkdtempSync(join(tmpdir(), "latent-novelty-cli-"));

function write(name: string, value: unknown): string {
  const path = join(dir, name);
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
  return path;
}

function run(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: { ...process.env, LATENT_DB_PATH: ":memory:" },
    encoding: "utf8",
  });
}

const candidate = {
  mechanism: "arsenic-responsive repressor",
  interface: "whole-cell fluorescence",
  host: "Bacillus subtilis",
  readout: "colorimetric",
  sequence: " acgt acgt\nacgt ",
};

const BLAST = [
  "q\tBBa_B0034\t99.5\t500\t500\t500\t0.0\t1000\tArsenic riboswitch",
  "q\tBBa_E0040\t70.0\t350\t500\t500\t1e-10\t400\tGFP",
  "",
].join("\n");

test("a candidate and a BLAST fixture produce a sequence collision", () => {
  const result = run([
    "novelty",
    "check",
    write("candidate.json", candidate),
    "--blast",
    write("blast.tsv", BLAST),
  ]);
  assert.equal(result.status, 0, result.stderr);
  const envelope = JSON.parse(result.stdout) as {
    ok: boolean;
    command: string;
    data: {
      verdict: string;
      sequence_collisions: number;
      hits: Array<{
        prior_id: string;
        blocks: boolean;
        evidence: { snapshot_hash?: string };
        unverified?: boolean;
      }>;
    };
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.command, "novelty check");
  assert.equal(envelope.data.sequence_collisions, 1);
  assert.equal(envelope.data.verdict, "blocked");
  assert.equal(envelope.data.hits[0]?.prior_id, "BBa_B0034");
  assert.equal(envelope.data.hits[0]?.blocks, true);
  // The BLAST line names the subject and nothing else, so the hit must not
  // borrow the candidate's own hash as the prior's evidence (review finding 1).
  assert.equal(envelope.data.hits[0]?.evidence.snapshot_hash, undefined);
  assert.equal(envelope.data.hits[0]?.unverified, true);
});

test("a prior that omits a core axis is accepted and skipped, not refused", () => {
  const priors = write("incomplete.json", [
    {
      id: "pa_partial",
      label: "A prior that never stated its host",
      mechanism: "arsenic-responsive repressor",
      interface: "whole-cell fluorescence",
      readout: "colorimetric",
    },
  ]);
  const result = run([
    "--json",
    "novelty",
    "check",
    write("complete.json", candidate),
    "--prior",
    priors,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const envelope = JSON.parse(result.stdout) as {
    data: { verdict: string; hits: Array<{ blocks: boolean; note: string }> };
  };
  // The mechanism collides, but `host` is unknown, so no block can be claimed.
  assert.equal(envelope.data.verdict, "interface");
  assert.equal(envelope.data.hits.length, 1);
  assert.equal(envelope.data.hits[0]?.blocks, false);
});

test("a prior with a non-string tuple field is still refused", () => {
  const priors = write("bad-prior.json", [
    { id: "pa_bad", label: "Bad", host: 42 },
  ]);
  const result = run([
    "--json",
    "novelty",
    "check",
    write("ok2.json", candidate),
    "--prior",
    priors,
  ]);
  assert.equal(result.status, 1);
  assert.equal(
    (JSON.parse(result.stderr) as { error: { code: string } }).error.code,
    "INVALID_PRIOR",
  );
});

test("--format md renders the escaped collision table", () => {
  const priors = write("priors.json", [
    {
      id: "pa_1",
      label: "Arsenic | sensor",
      mechanism: "arsenic-responsive repressor",
      interface: "whole-cell fluorescence",
      host: "Bacillus subtilis",
      readout: "colorimetric",
      substrate: "arsenite",
      url: "https://example.test/pa_1",
    },
  ]);
  const full = write("full.json", { ...candidate, substrate: "arsenite" });
  const result = run([
    "novelty",
    "check",
    full,
    "--prior",
    priors,
    "--format",
    "md",
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /## Novelty and collisions/);
  assert.match(result.stdout, /Arsenic \\\| sensor/);
  assert.match(result.stdout, /Verdict: \*\*blocked\*\*/);
});

test("an incomplete candidate is refused with a code, not a guess", () => {
  const path = write("missing.json", {
    mechanism: "x",
    interface: "y",
    readout: "z",
  });
  const result = run(["--json", "novelty", "check", path]);
  assert.equal(result.status, 1);
  const failure = JSON.parse(result.stderr) as {
    ok: boolean;
    error: { code: string; message: string; details?: { issues?: string[] } };
  };
  assert.equal(failure.ok, false);
  assert.equal(failure.error.code, "INVALID_CANDIDATE");
  assert.ok(failure.error.details?.issues?.some((issue) => issue.includes("host")));
});

test("a duplicate prior id is refused, not thrown as an internal fault", () => {
  const priors = write("dup.json", [
    {
      id: "pa_1",
      label: "One",
      mechanism: "a",
      interface: "b",
      host: "c",
      readout: "d",
    },
    {
      id: "pa_1",
      label: "Two",
      mechanism: "a",
      interface: "b",
      host: "c",
      readout: "d",
    },
  ]);
  const result = run(["--json", "novelty", "check", write("ok.json", candidate), "--prior", priors]);
  assert.equal(result.status, 1);
  const failure = JSON.parse(result.stderr) as {
    error: { code: string; details?: { issues?: string[] } };
  };
  assert.equal(failure.error.code, "INVALID_PRIOR");
  assert.ok(failure.error.details?.issues?.some((issue) => issue.includes("duplicate")));
});

test("a missing file and bad JSON keep their existing codes", () => {
  const missing = run(["--json", "novelty", "check", join(dir, "nope.json")]);
  assert.equal(missing.status, 2);
  assert.equal(
    (JSON.parse(missing.stderr) as { error: { code: string } }).error.code,
    "NOT_FOUND",
  );

  const bad = run(["--json", "novelty", "check", write("bad.json", "{not json")]);
  assert.equal(bad.status, 1);
  assert.equal(
    (JSON.parse(bad.stderr) as { error: { code: string } }).error.code,
    "INVALID_JSON",
  );
});
