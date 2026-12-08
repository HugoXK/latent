/**
 * The invariant ledger — one row per rule that must hold at every entry point
 * (core functions, the store, the HTTP API, the CLI).
 *
 * The ledger is the single source of truth. `packages/core/test/invariants.test.ts`
 * makes it executable:
 *
 * - every `enforcement` pair is grep-verified by a needle that must occur exactly
 *   once in the file it names, so a deleted guard or a second enforcement point
 *   turns the suite red while a guard that merely moved does not;
 * - every `enforced` row needs one public-surface rejection test per entry it
 *   names, and a missing one is reported as `missing test <id>@<entry>`;
 * - every `pending` row names the open issue that closes it and carries a feature
 *   test pinning today's bypass, so the day the fix lands the pin turns red and
 *   the row must be promoted to `enforced` with rejection tests;
 * - `docs/invariants.md` is this table verbatim (`scripts/render-invariants.ts`).
 *
 * Only tests and docs live here: this file must never import a guard it asserts
 * on, or the ledger would pass by construction.
 */

export type Entry = "core" | "store" | "server" | "cli";

/**
 * Every entry point the harness knows about. A new surface (a UI, a worker) must
 * be added here *and* covered by at least one row, or the suite is red.
 */
export const ENTRIES: readonly Entry[] = ["core", "store", "server", "cli"];

export interface Enforcement {
  /** Path of the file holding the guard that refuses the bypass. Never `path:line`. */
  guard: string;
  /** A fragment that must occur exactly once in that file (the pin). */
  guardNeedle: string;
  /** Path of the file holding a production call site that reaches the guard. */
  caller: string;
  /** A fragment that must occur exactly once in that file (the pin). */
  callerNeedle: string;
}

export type Status = "enforced" | `pending:#${number}`;

export interface Invariant {
  id: string;
  statement: string;
  enforcement: Enforcement;
  status: Status;
  entries: readonly Entry[];
}

/**
 * The five P0 invariants the card names, plus the schema boundary they all rest
 * on. The pin is the needle, not a line number: the needle must occur exactly
 * once in the file the row names, so a guard that moves stays green while one
 * that is deleted or duplicated turns red. A line number is derived only when a
 * failure message needs one, and never stored — four bumps inside one pull
 * request (#385) were four edits that satisfied a counter and read no guard.
 */
export const INVARIANTS: readonly Invariant[] = [
  {
    id: "hard-gate-human",
    statement:
      "A hard gate is passed or waived only by a human; a model decision is refused with HUMAN_REQUIRED, neither the API nor the CLI can name a non-human decider, and a waiver carries a reason and the id of the human approval that authorised it.",
    enforcement: {
      guard: "packages/core/src/gates.ts",
      guardNeedle:
        'const needsHuman = status === "waived" || (isHard && status === "pass");',
      caller: "packages/core/src/application.ts",
      callerNeedle: "const decided = applyGateDecision(",
    },
    status: "enforced",
    entries: ["core", "server", "cli"],
  },
  {
    id: "verified-span",
    statement:
      "A claim the verifier cannot support, including a `verified` claim with no source span, is demoted to `unsupported` and blocks the brief and the spec.",
    enforcement: {
      guard: "packages/core/src/verifier.ts",
      guardNeedle: "!result.supported",
      caller: "packages/core/src/application.ts",
      callerNeedle: "verifyEvidence(store.listClaims",
    },
    status: "enforced",
    entries: ["core", "server", "cli"],
  },
  {
    id: "schema-shape",
    statement:
      "Every primitive is validated against the canonical JSON Schema before it is accepted or stored; an invalid shape is refused, never persisted.",
    enforcement: {
      guard: "packages/core/src/schema.ts",
      guardNeedle: "export function assertValid",
      caller: "packages/store/src/index.ts",
      callerNeedle: 'assertValid("idea", idea)',
    },
    status: "enforced",
    entries: ["core", "store", "server", "cli"],
  },
  {
    id: "promotion",
    statement:
      "Only a gate-backed promote() may move an idea to `viable`; a failed or unknown hard gate blocks promotion.",
    enforcement: {
      guard: "packages/core/src/gates.ts",
      guardNeedle: "gatesPromote",
      // `promote()` is the caller: the edge stayed in the table, the *check*
      // moved into the function, so the pin names the refusal rather than the
      // adjacency the transition table already had (#158, ADR 0084).
      caller: "packages/core/src/state.ts",
      callerNeedle: "!gatesPromote(gates)",
    },
    // #158 (W1-01) makes promote() the only gate-backed path to viable.
    status: "enforced",
    entries: ["core", "store", "server", "cli"],
  },
  {
    id: "contradiction",
    statement:
      "A claim contradicted by a source blocks the brief and the spec, and the refusal names the contradiction instead of downgrading it to a risk note.",
    enforcement: {
      // The guard is the line that decides *which* claims are contradicted, not
      // `blocksBrief` above it: gutting `contradictedClaims` to `return []`
      // keeps `blocksBrief` intact and would keep this pin green if it pointed
      // there (Reviewer 1's counterexample on `#308`). `:62` dies with the
      // behaviour, and the caller shows the refusal is still named.
      guard: "packages/core/src/ledger.ts",
      guardNeedle: 'c.status === "contradicted"',
      caller: "packages/core/src/compiler.ts",
      callerNeedle: "contradictedClaims(input.claims)",
    },
    // #161 (W1-04) widened `blocksBrief` and landed in 2f424378; the spec
    // reaches the same judgement at `packages/core/src/spec.ts:100`, and the
    // core driver asserts both surfaces.
    status: "enforced",
    entries: ["core", "server", "cli"],
  },
  {
    id: "owner-scope",
    statement:
      "Every memory read, search and delete is scoped to one owner; omitting the owner must not cross tenants.",
    enforcement: {
      // `requireOwner` is the one gate every scoped method passes through; the
      // rejection drivers below prove each entry actually reaches it, because a
      // single needle cannot see a method that stopped asking.
      guard: "packages/store/src/index.ts",
      guardNeedle: '(ownerId ?? "").trim()',
      // The caller resolves exactly one principal per process and passes its
      // owner on every call, instead of falling back to an unowned default.
      caller: "apps/cli/src/index.ts",
      callerNeedle: "const PRINCIPAL = resolvePrincipal(process.env);",
    },
    // #165 (W2-02) landed as `0061-store-owner-scoping.md`.
    status: "enforced",
    entries: ["store", "server", "cli"],
  },
];

/** The ids the W0-04 card requires; a rename here is a spec change. */
export const REQUIRED_IDS: readonly string[] = [
  "hard-gate-human",
  "verified-span",
  "promotion",
  "contradiction",
  "owner-scope",
];

/** A stored `path:line` ref: the number is what this card removes. */
export const STORED_LINE = /:[1-9][0-9]*$/;

/** The path a ref names. A trailing `:line` is refused, never parsed. */
export function parseRef(ref: string): string {
  if (STORED_LINE.test(ref)) {
    throw new Error(`a ref names a path, not a line: ${ref}`);
  }
  const path = ref.trim();
  if (path === "") throw new Error("a ref names a path, not nothing");
  return path;
}

/** Where a needle occurs: its count and the 1-based lines, derived on demand. */
function occurrencesOf(content: string, needle: string): number[] {
  const lines: number[] = [];
  let index = content.indexOf(needle);
  while (index !== -1) {
    lines.push(content.slice(0, index).split("\n").length);
    index = content.indexOf(needle, index + Math.max(needle.length, 1));
  }
  return lines;
}

export function isPending(invariant: Invariant): boolean {
  return invariant.status !== "enforced";
}

export function pendingIssue(invariant: Invariant): number | null {
  const match = /^pending:#([0-9]+)$/.exec(invariant.status);
  return match ? Number(match[1]) : null;
}

/** `id@entry`, the key a rejection test registers under. */
export function rejectionKey(id: string, entry: Entry): string {
  return `${id}@${entry}`;
}

/** The rejection tests an `enforced` row demands. */
export function requiredRejectionKeys(invariants: readonly Invariant[]): string[] {
  return invariants
    .filter((invariant) => !isPending(invariant))
    .flatMap((invariant) =>
      invariant.entries.map((entry) => rejectionKey(invariant.id, entry)),
    );
}

/**
 * `missing test <id>@<entry>` for every enforced row and entry with no test, and
 * `missing test <id>@pending` for a pending row with no feature test. Flipping a
 * row from pending to enforced therefore cannot pass without the rejection tests.
 */
export function missingTests(
  invariants: readonly Invariant[],
  covered: Iterable<string>,
): string[] {
  const have = new Set(covered);
  const missing: string[] = [];
  for (const invariant of invariants) {
    if (isPending(invariant)) {
      if (!have.has(rejectionKey(invariant.id, "pending" as Entry))) {
        missing.push(`missing test ${rejectionKey(invariant.id, "pending" as Entry)}`);
      }
      continue;
    }
    for (const entry of invariant.entries) {
      const key = rejectionKey(invariant.id, entry);
      if (!have.has(key)) missing.push(`missing test ${key}`);
    }
  }
  return missing;
}

/** An entry nobody covers is a new surface without a test: `uncovered entry <e>`. */
export function uncoveredEntries(
  invariants: readonly Invariant[],
  entries: readonly string[] = ENTRIES,
): string[] {
  const named = new Set<string>(invariants.flatMap((invariant) => [...invariant.entries]));
  return entries.filter((entry) => !named.has(entry)).map((entry) => `uncovered entry ${entry}`);
}

/** Structural problems with the ledger itself (shape, ids, statuses, entries). */
export function ledgerProblems(invariants: readonly Invariant[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const invariant of invariants) {
    if (seen.has(invariant.id)) problems.push(`duplicate id ${invariant.id}`);
    seen.add(invariant.id);
    if (invariant.statement.trim() === "") {
      problems.push(`empty statement ${invariant.id}`);
    }
    if (invariant.entries.length === 0) {
      problems.push(`no entry ${invariant.id}`);
    }
    for (const entry of invariant.entries) {
      if (!ENTRIES.includes(entry)) {
        problems.push(`unknown entry ${entry} in ${invariant.id}`);
      }
    }
    if (invariant.status !== "enforced" && pendingIssue(invariant) === null) {
      problems.push(`bad status ${String(invariant.status)} in ${invariant.id}`);
    }
    if (isPending(invariant) && invariant.entries.length === 0) {
      problems.push(`pending row without a bypass entry ${invariant.id}`);
    }
    for (const [role, ref, needle] of [
      ["guard", invariant.enforcement.guard, invariant.enforcement.guardNeedle],
      ["caller", invariant.enforcement.caller, invariant.enforcement.callerNeedle],
    ] as const) {
      if (STORED_LINE.test(ref)) {
        problems.push(
          `${invariant.id}: ${role} ${ref} carries a line number; the needle is the pin`,
        );
      } else if (ref.trim() === "") {
        problems.push(`${invariant.id}: ${role} names no file`);
      }
      if (needle.trim() === "") {
        problems.push(`${invariant.id}: ${role} names no needle`);
      }
    }
  }
  for (const id of REQUIRED_IDS) {
    if (!seen.has(id)) problems.push(`missing required invariant ${id}`);
  }
  return problems;
}

/**
 * Check that an enforcement pair's needle occurs exactly once in the file it
 * names. The needle is the pin: a guard that moves is still the same guard, while
 * a deleted guard (0 occurrences) or a second enforcement point (>1) is red. A
 * 1-based line is derived here for the message only — nothing stores it.
 */
export function enforcementProblem(
  invariant: Invariant,
  readFile: (path: string) => string,
): string | null {
  const checks: Array<[string, string, string]> = [
    ["guard", invariant.enforcement.guard, invariant.enforcement.guardNeedle],
    ["caller", invariant.enforcement.caller, invariant.enforcement.callerNeedle],
  ];
  for (const [role, ref, needle] of checks) {
    const path = parseRef(ref);
    if (needle.trim() === "") {
      return `${invariant.id}: ${role} ${path} has no needle; the needle is the pin`;
    }
    let content: string;
    try {
      content = readFile(path);
    } catch {
      return `${invariant.id}: ${role} ${path} is not a readable file`;
    }
    const lines = occurrencesOf(content, needle);
    if (lines.length === 0) {
      return `${invariant.id}: ${role} ${path} does not contain ${JSON.stringify(needle)} (0 occurrences)`;
    }
    if (lines.length > 1) {
      return `${invariant.id}: ${role} ${path} contains ${JSON.stringify(needle)} ${lines.length} times (lines ${lines.join(", ")}); the pin must name one occurrence`;
    }
  }
  return null;
}

/** Escape a table cell: the ledger is rendered into markdown without surprises. */
function cell(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\n/g, " ");
}

/** The generated document. `docs/invariants.md` must equal this byte for byte. */
export function renderInvariantsDoc(invariants: readonly Invariant[] = INVARIANTS): string {
  const rows = invariants.map(
    (invariant) =>
      `| \`${invariant.id}\` | \`${invariant.status}\` | ${invariant.entries.join(", ")} | \`${invariant.enforcement.guard}\` | \`${invariant.enforcement.caller}\` | ${cell(invariant.statement)} |`,
  );
  return [
    "# Invariants",
    "",
    "<!-- Generated by `scripts/render-invariants.ts` from",
    "     `packages/core/test/support/invariants.ts`. Do not edit by hand. -->",
    "",
    "Every rule below must hold at every entry point. `enforced` rows have a",
    "public-surface rejection test per entry (`packages/core/test/invariants.test.ts`);",
    "`pending` rows pin today's bypass with a feature test and name the open issue",
    "that closes them. The guard and caller columns are grep-verified against the",
    "source by the needle they name; a needle that occurs zero or more than once in",
    "its file fails.",
    "",
    "| id | status | entries | guard | caller | statement |",
    "|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}
