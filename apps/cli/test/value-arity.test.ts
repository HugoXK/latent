// Red-first test for value-flag arity: a flag documented as `--flag <value>`
// that arrives with no value must be a USAGE refusal, not a silent default.
//
// Today `parseArgs` assigns `true` when a non-boolean flag has no next token
// (apps/cli/src/index.ts:215-232) and every consumer then tests
// `typeof flags.x === "string"`, so the flag is treated as absent: `--owner`
// exports owner "local", `--format` picks the default, `--depth` means 3,
// `--reason` means null. `--bsl` is worse: `Number(true)` is 1, inside the
// documented 1..4 range, so it passes validation as BSL-1.
// `--depth=abc` / `--depth=2.5` hit Number() -> NaN, and :866-868 replaces the
// NaN with 3, so a nonsense depth widens the search instead of refusing it.
//
// The control is `--exclude`, which already refuses ("needs a value"): the
// parser has the concept, this is an omission, not a design choice.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(dbPath: string, args: string[]): Ran {
  const result = spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: {
      ...process.env,
      LATENT_DB_PATH: dbPath,
      LATENT_RECONSTRUCTOR: "template",
    },
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

// The failure envelope goes to stderr (`console.error`), the success envelope to
// stdout; a helper that checks only one of them reports `code=undefined` for a
// refusal that did happen.
function envelope(ran: Ran): Record<string, unknown> {
  for (const stream of [ran.stdout, ran.stderr]) {
    try {
      return JSON.parse(stream) as Record<string, unknown>;
    } catch {
      // try the next stream
    }
  }
  return {};
}

function code(ran: Ran): string | undefined {
  const parsed = envelope(ran);
  const error = parsed.error as { code?: string } | undefined;
  return error?.code;
}

function message(ran: Ran): string {
  const parsed = envelope(ran);
  const error = parsed.error as { message?: string } | undefined;
  return error?.message ?? ran.stderr.trim();
}

function context(label: string, ran: Ran): string {
  return `${label}: rc=${String(ran.status)} code=${String(code(ran))} stdout=${ran.stdout.trim().slice(0, 200)} stderr=${ran.stderr.trim().slice(0, 200)}`;
}

function withDb(body: (dbPath: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "latent-value-arity-"));
  const dbPath = join(dir, "latent.sqlite");
  try {
    body(dbPath);
  } finally {
    for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      rmSync(path, { force: true });
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

interface Seed {
  fragment: string;
  idea: string;
  sibling: string;
}

function seed(dbPath: string): Seed {
  const captured = run(dbPath, ["capture", "土壤菌群传感器", "--json"]);
  const fragment = (envelope(captured).data as { id?: string } | undefined)?.id;
  assert.equal(typeof fragment, "string", context("capture", captured));
  const first = run(dbPath, ["develop", fragment as string, "--json"]);
  const idea = (envelope(first).data as { id?: string } | undefined)?.id;
  assert.equal(typeof idea, "string", context("develop", first));
  const second = run(dbPath, ["develop", fragment as string, "--json"]);
  const sibling = (envelope(second).data as { id?: string } | undefined)?.id;
  assert.equal(typeof sibling, "string", context("develop #2", second));
  return { fragment: fragment as string, idea: idea as string, sibling: sibling as string };
}

test("the entry point this test drives exists", () => {
  // A harness test that silently skips is worse than a failing one: refuse to
  // pass when the tree is not a checkout of this CLI.
  assert.equal(
    existsSync(cli),
    true,
    `precondition: run this from a checkout root; ${cli} is missing`,
  );
});

test("--depth accepts 1 and 2 (the values it must keep working)", () => {
  withDb((dbPath) => {
    const { idea, sibling } = seed(dbPath);
    const one = run(dbPath, ["memory", "connect", idea, sibling, "--depth", "1", "--json"]);
    assert.equal(one.status, 0, context("--depth 1", one));
    const oneData = envelope(one).data as { found?: boolean };
    assert.equal(oneData.found, false, "one hop cannot reach a sibling two edges away");

    const two = run(dbPath, ["memory", "connect", idea, sibling, "--depth", "2", "--json"]);
    assert.equal(two.status, 0, context("--depth 2", two));
    const twoData = envelope(two).data as { found?: boolean };
    assert.equal(twoData.found, true, "two hops reach the sibling");
  });
});

test("--depth with a non-integer value is a USAGE refusal", () => {
  withDb((dbPath) => {
    const { idea, sibling } = seed(dbPath);
    for (const value of ["abc", "2.5", ""]) {
      const ran = run(dbPath, ["memory", "connect", idea, sibling, `--depth=${value}`, "--json"]);
      assert.notEqual(ran.status, null, `the CLI did not start (missing tsx?): ${ran.stderr.trim()}`);
      assert.equal(ran.status, 1, `--depth=${value} must refuse, got a silent 3 (default): ${context("depth", ran)}`);
      assert.equal(code(ran), "USAGE", `--depth=${value} must be USAGE: ${context("depth", ran)}`);
    }
  });
});

test("--depth with no value is a USAGE refusal", () => {
  withDb((dbPath) => {
    const { idea, sibling } = seed(dbPath);
    const ran = run(dbPath, ["memory", "connect", idea, sibling, "--depth", "--json"]);
    assert.notEqual(ran.status, null, `the CLI did not start (missing tsx?): ${ran.stderr.trim()}`);
    assert.equal(ran.status, 1, `bare --depth must refuse: ${context("bare depth", ran)}`);
    assert.equal(code(ran), "USAGE", `bare --depth must be USAGE: ${context("bare depth", ran)}`);
    assert.match(message(ran), /needs a value/, context("bare depth", ran));
  });
});

test("--owner with no value is a USAGE refusal", () => {
  withDb((dbPath) => {
    seed(dbPath);
    const ran = run(dbPath, ["memory", "export", "--owner", "--json"]);
    assert.notEqual(ran.status, null, `the CLI did not start (missing tsx?): ${ran.stderr.trim()}`);
    assert.equal(ran.status, 1, `bare --owner must refuse instead of exporting "local": ${context("bare owner", ran)}`);
    assert.equal(code(ran), "USAGE", `bare --owner must be USAGE: ${context("bare owner", ran)}`);
  });
});

test("--format with no value is a USAGE refusal", () => {
  withDb((dbPath) => {
    const { idea } = seed(dbPath);
    const ran = run(dbPath, ["ledger", "export", idea, "--format", "--json"]);
    assert.notEqual(ran.status, null, `the CLI did not start (missing tsx?): ${ran.stderr.trim()}`);
    assert.equal(ran.status, 1, `bare --format must refuse instead of picking the default: ${context("bare format", ran)}`);
    assert.equal(code(ran), "USAGE", `bare --format must be USAGE: ${context("bare format", ran)}`);
  });
});

test("--bsl with no value is a USAGE refusal, not the number 1", () => {
  withDb((dbPath) => {
    const captured = run(dbPath, ["capture", "BSL 无值", "--json"]);
    const fragment = (envelope(captured).data as { id?: string } | undefined)?.id;
    assert.equal(typeof fragment, "string", context("capture", captured));
    const ran = run(dbPath, ["develop", fragment as string, "--bsl", "--json"]);
    assert.notEqual(ran.status, null, `the CLI did not start (missing tsx?): ${ran.stderr.trim()}`);
    assert.equal(ran.status, 1, `bare --bsl must refuse; Number(true) is 1 and passes the 1..4 check: ${context("bare bsl", ran)}`);
    assert.equal(code(ran), "USAGE", `bare --bsl must be USAGE: ${context("bare bsl", ran)}`);
  });
});

test("control: --exclude already refuses an absent value", () => {
  withDb((dbPath) => {
    seed(dbPath);
    const ran = run(dbPath, ["develop", "frg_does_not_matter", "--exclude", "--json"]);
    assert.notEqual(ran.status, null, `the CLI did not start (missing tsx?): ${ran.stderr.trim()}`);
    assert.equal(ran.status, 1, `--exclude keeps its refusal: ${context("exclude", ran)}`);
    assert.equal(code(ran), "USAGE", `--exclude keeps USAGE: ${context("exclude", ran)}`);
    assert.match(message(ran), /needs a value/, context("exclude", ran));
  });
});

// Added with the fix, beyond Test's artifact: the same rule must hold for the
// flag Test's file does not exercise (`--reason`), for the bounded depths that
// used to be silently clamped (`0`, `-1`), and for `--min-score`, the value flag
// `latent search` brought to `main` after the card was written.
test("--reason with no value is a USAGE refusal", () => {
  withDb((dbPath) => {
    const { idea } = seed(dbPath);
    const ran = run(dbPath, ["decide", idea, "accepted", "--reason", "--json"]);
    assert.notEqual(ran.status, null, `the CLI did not start (missing tsx?): ${ran.stderr.trim()}`);
    assert.equal(ran.status, 1, `bare --reason must refuse instead of deciding with reason null: ${context("bare reason", ran)}`);
    assert.equal(code(ran), "USAGE", `bare --reason must be USAGE: ${context("bare reason", ran)}`);
    assert.match(message(ran), /needs a value/, context("bare reason", ran));
  });
});

test("--depth=0 and --depth=-1 are USAGE refusals, not a clamped hop", () => {
  withDb((dbPath) => {
    const { idea, sibling } = seed(dbPath);
    for (const value of ["0", "-1"]) {
      const ran = run(dbPath, ["memory", "connect", idea, sibling, `--depth=${value}`, "--json"]);
      assert.notEqual(ran.status, null, `the CLI did not start (missing tsx?): ${ran.stderr.trim()}`);
      assert.equal(ran.status, 1, `--depth=${value} must refuse; memory.ts clamps to [1,5] after trunc, so today it searches one hop: ${context("depth", ran)}`);
      assert.equal(code(ran), "USAGE", `--depth=${value} must be USAGE: ${context("depth", ran)}`);
    }
  });
});

test("--min-score with no value is a USAGE refusal", () => {
  withDb((dbPath) => {
    seed(dbPath);
    const ran = run(dbPath, ["search", "anything", "--min-score", "--json"]);
    assert.notEqual(ran.status, null, `the CLI did not start (missing tsx?): ${ran.stderr.trim()}`);
    assert.equal(ran.status, 1, `bare --min-score must refuse instead of becoming 1: ${context("bare min-score", ran)}`);
    assert.equal(code(ran), "USAGE", `bare --min-score must be USAGE: ${context("bare min-score", ran)}`);
    assert.match(message(ran), /needs a value/, context("bare min-score", ran));
  });
});
