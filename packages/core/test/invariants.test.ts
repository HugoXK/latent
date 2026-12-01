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

test("every enforcement pair greps at the line it names", () => {
  const problems = INVARIANTS.map((invariant) =>
    enforcementProblem(invariant, (path) => {
      try {
        return readFileSync(`${ROOT}${path}`, "utf8");
      } catch {
        throw new Error(`cannot read ${path}`);
      }
    }),
  ).filter((problem): problem is string => problem !== null);
  // A `path:line` is pinned on purpose: a guard that moves must be re-read, not
  // renumbered silently. The grep is what makes the ledger executable.
  assert.deepEqual(problems, []);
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
        guard: "packages/core/src/gates.ts:22",
        guardNeedle: 'by !== "human"',
        caller: "packages/core/src/application.ts:466",
        callerNeedle: "applyGateDecision(",
      },
      status: "enforced",
      entries: ["core", "store"],
    },
    {
      id: "promotion",
      statement: "synthetic",
      enforcement: {
        guard: "packages/core/src/gates.ts:58",
        guardNeedle: "gatesPromote",
        caller: "packages/core/src/state.ts:7",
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
  // Flipping a still-pending row to enforced without its rejection tests is
  // red: the pin only satisfies `@pending`, so the per-entry demands fire.
  const pendingRow = INVARIANTS.find((invariant) => invariant.status !== "enforced");
  assert.ok(pendingRow, "at least one row is still pending, or this proof is moot");
  const promoted = INVARIANTS.map((invariant) =>
    invariant.id === pendingRow.id
      ? { ...invariant, status: "enforced" as const }
      : invariant,
  );
  const gaps = missingTests(promoted, coveredKeys());
  assert.deepEqual(
    gaps,
    pendingRow.entries.map((entry) => `missing test ${pendingRow.id}@${entry}`),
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
