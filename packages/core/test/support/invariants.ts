/**
 * The invariant ledger â€?one row per rule that must hold at every entry point
 * (core functions, the store, the HTTP API, the CLI).
 *
 * The ledger is the single source of truth. `packages/core/test/invariants.test.ts`
 * makes it executable:
 *
 * - every `enforcement` pair is grepped out of the tree at the line it names, so a
 *   moved or deleted guard turns the suite red instead of silently drifting;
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
  /** `path:line` of the guard that refuses the bypass. */
  guard: string;
  /** A fragment that must be present on the guard line (the grep). */
  guardNeedle: string;
  /** `path:line` of a production call site that reaches the guard. */
  caller: string;
  /** A fragment that must be present on the caller line (the grep). */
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
 * on. Line numbers are pinned deliberately: the greppability test fails when the
 * source moves, which is the reminder to re-read the guard, not to bump numbers.
 */
export const INVARIANTS: readonly Invariant[] = [
  {
    id: "hard-gate-human",
    statement:
      "A hard gate is passed or waived only by a human; a model decision is refused with HUMAN_REQUIRED, and neither the API nor the CLI can name a non-human decider.",
    enforcement: {
      guard: "packages/core/src/gates.ts:22",
      guardNeedle: 'by !== "human"',
      caller: "packages/core/src/application.ts:548",
      callerNeedle: "applyGateDecision(",
    },
    status: "enforced",
    entries: ["core", "server", "cli"],
  },
  {
    id: "verified-span",
    statement:
      "A claim the verifier cannot support, including a `verified` claim with no source span, is demoted to `unsupported` and blocks the brief and the spec.",
    enforcement: {
      guard: "packages/core/src/verifier.ts:501",
      guardNeedle: "!result.supported",
      caller: "packages/core/src/application.ts:611",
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
      guard: "packages/core/src/schema.ts:93",
      guardNeedle: "export function assertValid",
      caller: "packages/store/src/index.ts:288",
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
      guard: "packages/core/src/gates.ts:58",
      guardNeedle: "gatesPromote",
      caller: "packages/core/src/state.ts:7",
      callerNeedle: 'verifying: ["viable"',
    },
    // #158 (W1-01) makes promote() the only gate-backed path to viable.
    status: "pending:#158",
    entries: ["core", "store"],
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
      guard: "packages/core/src/ledger.ts:62",
      guardNeedle: '"contradicted"',
      caller: "packages/core/src/compiler.ts:57",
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
      guard: "packages/store/src/index.ts:585",
      guardNeedle: "options.ownerId !== undefined",
      caller: "apps/cli/src/index.ts:1245",
      callerNeedle: "ownerFlag === undefined ? {}",
    },
    // #165 (W2-02) makes owner scoping mandatory on every read and write.
    status: "pending:#165",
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

export interface SourceLine {
  path: string;
  line: number;
}

/** Parse a `path:line` reference. */
export function parseRef(ref: string): SourceLine {
  const match = /^(?<path>[^:]+):(?<line>[1-9][0-9]*)$/.exec(ref);
  if (!match?.groups) throw new Error(`not a path:line reference: ${ref}`);
  return { path: match.groups.path as string, line: Number(match.groups.line) };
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
  }
  for (const id of REQUIRED_IDS) {
    if (!seen.has(id)) problems.push(`missing required invariant ${id}`);
  }
  return problems;
}

/**
 * Read the line an enforcement pair names and check the needle is on it. The
 * message names the invariant and the exact line so a moved guard is actionable.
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
    const { path, line } = parseRef(ref);
    let content: string;
    try {
      content = readFile(path);
    } catch {
      return `${invariant.id}: ${role} ${ref} is not a readable file`;
    }
    const lines = content.split("\n");
    if (line > lines.length) {
      return `${invariant.id}: ${role} ${ref} is past the end of the file`;
    }
    const text = lines[line - 1] ?? "";
    if (!text.includes(needle)) {
      return `${invariant.id}: ${role} ${ref} does not contain ${JSON.stringify(needle)} (line is ${JSON.stringify(text.trim())})`;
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
    "source at the line they name.",
    "",
    "| id | status | entries | guard | caller | statement |",
    "|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}
