/**
 * The executable invariant ledger.
 *
 * The ledger (`test/support/invariants.ts`) is the single source of truth; this
 * file does four things with it:
 *
 * 1. greps every guard/caller pair out of the tree, so a moved or deleted guard
 *    is a failure rather than a stale line number;
 * 2. runs the public-surface rejection test for every `enforced` row at every
 *    entry it names, and reports a gap as `missing test <id>@<entry>`;
 * 3. runs the feature test that pins each `pending` row's bypass, so the day the
 *    fix lands the pin turns red and the row must be promoted with tests;
 * 4. fuzzes every entry from one seed, with a reproducible digest list.
 *
 * A failure from a driver names its layer: `layer=<entry> invariant=<id>`.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  ENTRIES,
  INVARIANTS,
  REQUIRED_IDS,
  enforcementProblem,
  ledgerProblems,
  missingTests,
  renderInvariantsDoc,
  uncoveredEntries,
} from "./support/invariants.js";
import type { Entry, Invariant } from "./support/invariants.js";
import {
  FEATURE_TESTS,
  REJECTIONS,
  coveredKeys,
  fuzzEntry,
  ROOT,
} from "./support/entries.js";
import {
  CASES_PER_ENTRY,
  FUZZ_KINDS,
  OVERSIZED_BYTES,
  digestList,
  fuzzCases,
  fuzzSeed,
} from "./support/fuzz.js";

const DOC = "docs/invariants.md";
const SEED = fuzzSeed();

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

test("the ledger is structurally sound", () => {
  assert.deepEqual(ledgerProblems(INVARIANTS), []);
  assert.deepEqual(
    INVARIANTS.map((invariant) => invariant.id).sort(),
    [...REQUIRED_IDS, "schema-shape"].sort(),
    "the five card invariants plus the schema boundary",
  );
});

test("every enforcement needle occurs exactly once in the file it names", () => {
  const problems = INVARIANTS.map((invariant) =>
    enforcementProblem(invariant, (path) => {
      try {
        return readFileSync(`${ROOT}${path}`, "utf8");
      } catch {
        throw new Error(`cannot read ${path}`);
      }
    }),
  ).filter((problem): problem is string => problem !== null);
  // The needle is the pin: a guard that moves stays green, while a deleted guard
  // (0 occurrences) or a second enforcement point (>1) is red. No line is stored,
  // so `#385`'s four bumps cannot go stale again.
  assert.deepEqual(problems, []);
});

test("the needle, not the line, decides whether an enforcement pair holds", () => {
  const base = INVARIANTS[0];
  assert.ok(base, "the ledger is not empty");
  const files: Record<string, string> = {
    "one.ts": "const before = 1;\nconst guard = needle;\n",
    "moved.ts": "one\ntwo\nthree\nconst guard = needle;\n",
    "gone.ts": "const other = 1;\n",
    "twice.ts": "const guard = needle;\nconst guard = needle;\n",
  };
  const read = (path: string): string => {
    const content = files[path];
    if (content === undefined) throw new Error(`no such file ${path}`);
    return content;
  };
  const pair = (guard: string, guardNeedle: string): Invariant => ({
    ...base,
    enforcement: {
      guard,
      guardNeedle,
      caller: "one.ts",
      callerNeedle: "const before",
    },
  });
  const needle = "const guard = needle;";

  // The same guard at line 2 and at line 4 both pass: nothing stores the line.
  assert.equal(enforcementProblem(pair("one.ts", needle), read), null);
  assert.equal(enforcementProblem(pair("moved.ts", needle), read), null);

  // A deleted guard is red, and the message counts what it looked for.
  assert.equal(
    enforcementProblem(pair("gone.ts", needle), read),
    `${base.id}: guard gone.ts does not contain ${JSON.stringify(needle)} (0 occurrences)`,
  );

  // Two occurrences are red, with both lines derived for the message.
  assert.equal(
    enforcementProblem(pair("twice.ts", needle), read),
    `${base.id}: guard twice.ts contains ${JSON.stringify(needle)} 2 times (lines 1, 2); the pin must name one occurrence`,
  );

  // An unreadable file and an empty needle are distinct failures.
  assert.equal(
    enforcementProblem(pair("missing.ts", needle), read),
    `${base.id}: guard missing.ts is not a readable file`,
  );
  assert.equal(
    enforcementProblem(pair("one.ts", "  "), read),
    `${base.id}: guard one.ts has no needle; the needle is the pin`,
  );
});

test("a stored line number or a hollow ref is a ledger problem", () => {
  const base = INVARIANTS[0];
  assert.ok(base, "the ledger is not empty");
  const withPair = (guard: string, guardNeedle: string): readonly Invariant[] =>
    INVARIANTS.map((invariant) =>
      invariant.id === base.id
        ? {
            ...invariant,
            enforcement: { ...invariant.enforcement, guard, guardNeedle },
          }
        : invariant,
    );
  const problemsOf = (guard: string, guardNeedle: string): string =>
    ledgerProblems(withPair(guard, guardNeedle)).join("\n");

  assert.match(
    problemsOf("packages/core/src/gates.ts:22", "needle"),
    /carries a line number; the needle is the pin/,
  );
  assert.match(problemsOf("packages/core/src/gates.ts", "  "), /names no needle/);
  assert.match(problemsOf("  ", "needle"), /names no file/);
  // The same row without those defects is clean, so the problems are the ref's.
  assert.deepEqual(ledgerProblems(withPair("packages/core/src/gates.ts", "needle")), []);
});

test("every entry point is covered by at least one row", () => {
  assert.deepEqual(uncoveredEntries(INVARIANTS), []);
  // Adding a surface without a row (and without tests) is red, not silent.
  assert.deepEqual(uncoveredEntries(INVARIANTS, [...ENTRIES, "ui"]), [
    "uncovered entry ui",
  ]);
});

test("a missing rejection test is reported as `missing test <id>@<entry>`", () => {
  const ledger: readonly Invariant[] = [
    {
      id: "hard-gate-human",
      statement: "synthetic",
      enforcement: {
        guard: "packages/core/src/gates.ts",
        guardNeedle: 'by !== "human"',
        caller: "packages/core/src/application.ts",
        callerNeedle: "applyGateDecision(",
      },
      status: "enforced",
      entries: ["core", "store"],
    },
    {
      id: "promotion",
      statement: "synthetic",
      enforcement: {
        guard: "packages/core/src/gates.ts",
        guardNeedle: "gatesPromote",
        caller: "packages/core/src/state.ts",
        callerNeedle: 'verifying: ["viable"',
      },
      status: "pending:#158",
      entries: ["store"],
    },
  ];
  assert.deepEqual(missingTests(ledger, []), [
    "missing test hard-gate-human@core",
    "missing test hard-gate-human@store",
    "missing test promotion@pending",
  ]);
  assert.deepEqual(
    missingTests(ledger, [
      "hard-gate-human@core",
      "hard-gate-human@store",
      "promotion@pending",
    ]),
    [],
  );
});

test("the registry itself has no gap", () => {
  assert.deepEqual(missingTests(INVARIANTS, coveredKeys()), []);
  // The proof uses a synthetic row. After `#158` no shipped row is pending, and a
  // proof that needs one would go moot the day the last pin is promoted — which
  // is what this suite exists to do. The synthetic row has no rejection driver,
  // so flipping it to `enforced` must name every entry it claims.
  const base = INVARIANTS[0];
  assert.ok(base, "the ledger is not empty");
  const entries: readonly Entry[] = ["core", "store", "server", "cli"];
  const pendingRow: Invariant = {
    ...base,
    id: "synthetic-proof",
    status: "pending:#158",
    entries,
  };
  assert.deepEqual(missingTests([...INVARIANTS, pendingRow], coveredKeys()), [
    "missing test synthetic-proof@pending",
  ]);
  const enforcedRow: Invariant = { ...pendingRow, status: "enforced" };
  assert.deepEqual(
    missingTests([...INVARIANTS, enforcedRow], coveredKeys()),
    entries.map((entry) => `missing test synthetic-proof@${entry}`),
  );
});

test("every enforced row rejects at every entry it names", async (t) => {
  for (const invariant of INVARIANTS) {
    if (invariant.status !== "enforced") continue;
    for (const entry of invariant.entries) {
      await t.test(`${invariant.id}@${entry}`, async () => {
        const driver = REJECTIONS[invariant.id]?.[entry];
        assert.ok(driver, `missing test ${invariant.id}@${entry}`);
        try {
          await driver();
        } catch (error) {
          throw new Error(
            `layer=${entry} invariant=${invariant.id}: ${messageOf(error)}`,
            { cause: error },
          );
        }
      });
    }
  }
});

test("every pending row pins today's bypass", async (t) => {
  for (const invariant of INVARIANTS) {
    if (invariant.status === "enforced") continue;
    await t.test(`${invariant.id}@pending`, async () => {
      const pin = FEATURE_TESTS[invariant.id];
      assert.ok(pin, `missing test ${invariant.id}@pending`);
      try {
        await pin();
      } catch (error) {
        throw new Error(
          `layer=pending invariant=${invariant.id}: the bypass is gone — promote the row to enforced and add its rejection tests (${messageOf(error)})`,
          { cause: error },
        );
      }
    });
  }
});

test("docs/invariants.md is the ledger, line for line", () => {
  const expected = renderInvariantsDoc(INVARIANTS);
  const actual = readFileSync(`${ROOT}${DOC}`, "utf8");
  assert.equal(
    actual,
    expected,
    `${DOC} is generated: run \`node --import tsx scripts/render-invariants.ts\``,
  );
});

test("a statement is escaped before it reaches the table cell", () => {
  const base = INVARIANTS[0];
  assert.ok(base, "the ledger is not empty");
  const rendered = renderInvariantsDoc([
    { ...base, id: "escaped", statement: "a|b\\c\nd" },
  ]);
  const row = rendered.split("\n").find((line) => line.startsWith("| `escaped`"));
  assert.ok(row, "the injected row was rendered");
  assert.ok(
    row.endsWith("| a\\|b\\\\c d |"),
    `backslash, pipe and newline must be escaped for the cell, got ${JSON.stringify(row)}`,
  );
});

test("the fuzz seed is reproducible and covers the required shapes", () => {
  const first = digestList(SEED, "core");
  const second = digestList(SEED, "core");
  assert.deepEqual(first, second, "the same seed must produce the same digests");
  assert.equal(first.length, CASES_PER_ENTRY);
  assert.equal(new Set(first).size, CASES_PER_ENTRY);
  assert.notDeepEqual(digestList(SEED + 1, "core"), first);
  for (const entry of ENTRIES) {
    assert.equal(digestList(SEED, entry).length, CASES_PER_ENTRY);
  }
  const kinds = new Set(fuzzCases(SEED, "core").map((item) => item.kind));
  for (const kind of FUZZ_KINDS) assert.ok(kinds.has(kind), `missing ${kind}`);
  const oversized = fuzzCases(SEED, "core").find((item) => item.kind === "oversized");
  assert.ok(oversized);
  assert.equal(String(oversized.text).length, OVERSIZED_BYTES);
  assert.throws(() => fuzzSeed({ LATENT_FUZZ_SEED: "abc" }), /non-negative integer/);
  assert.equal(fuzzSeed({ LATENT_FUZZ_SEED: "7" }), 7);
  assert.equal(fuzzSeed({}), 1, "the default seed is 1");
});

test(`every entry survives ${CASES_PER_ENTRY} seeded cases`, async (t) => {
  for (const entry of ENTRIES) {
    await t.test(`${entry} (seed ${SEED})`, async () => {
      try {
        await fuzzEntry(entry as Entry, SEED);
      } catch (error) {
        throw new Error(
          `layer=${entry}: ${messageOf(error)}`,
          { cause: error },
        );
      }
    });
  }
});
