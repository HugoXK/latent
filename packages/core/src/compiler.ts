import { newId } from "./ids.js";
import { assertDiversity, hypothesisVariants } from "./diversity.js";
import { blockingGates } from "./gates.js";
import { contradictedClaims, validateLedger } from "./ledger.js";
import { SnapshotNotFoundError } from "./snapshots.js";
import type { ContentSnapshot } from "./snapshots.js";
import type {
  Brief,
  BriefCollision,
  BriefCollisionCheck,
  BriefExtraSection,
  BriefRisk,
  BriefValidator,
  BriefValidatorName,
  Claim,
  Gate,
  Idea,
} from "./types.js";

export class BriefValidationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`Brief validation failed: ${issues.join("; ")}`);
    this.name = "BriefValidationError";
    this.issues = issues;
  }
}

export interface CompileInput {
  idea: Idea;
  claims: Claim[];
  gates: Gate[];
  unknowns?: string[];
  /**
   * Pack-aware next steps (for example the unanswered interview prompts).
   * They come before the reconstructor's open questions, because a prompt a
   * person can answer now is more useful than a generic one.
   */
  nextSteps?: string[];
  now?: string;
  /**
   * Resolve a verified claim's snapshot from durable storage (#762); without
   * one a direct caller keeps the previous compile behaviour.
   */
  resolveSnapshot?: (hash: string) => ContentSnapshot | null;
  /**
   * Optional results from vertical-specific checks. When a check is not
   * supplied it is recorded as `skipped`, never as `pass`.
   */
  validators?: Partial<Record<BriefValidatorName, BriefValidator>>;
  collisions?: BriefCollision[];
  sections?: BriefExtraSection[];
  extraRisks?: BriefRisk[];
  /** Overrides `LATENT_DIVERSITY_FLOOR`; tests pin it, callers rarely do. */
  diversityFloor?: number;
}

export function compileBrief(input: CompileInput): Brief {
  const issues: string[] = [];
  const ledgerIssues = validateLedger(input.claims);

  issues.push(...ledgerIssues.map((i) => `${i.code}: ${i.message}`));

  const unsupportedClaims = input.claims.filter(
    (claim) => claim.status === "unsupported",
  );
  if (unsupportedClaims.length > 0) {
    issues.push(
      `UNSUPPORTED_CLAIMS: ${unsupportedClaims.map((c) => c.id).join(", ")}`,
    );
  }
  const contradicted = contradictedClaims(input.claims);
  if (contradicted.length > 0) {
    issues.push(
      `CONTRADICTED_CLAIMS: ${contradicted.map((c) => c.id).join(", ")}`,
    );
  }

  const blockedGates = blockingGates(input.gates);
  if (blockedGates.length > 0) {
    issues.push(`BLOCKING_GATES: ${blockedGates.map((g) => g.id).join(", ")}`);
  }

  const blockingAssumptions = input.idea.assumptions.filter(
    (a) => a.risk === "high" && a.status === "unconfirmed",
  );
  if (blockingAssumptions.length > 0) {
    issues.push(
      `BLOCKING_ASSUMPTIONS: ${blockingAssumptions.map((a) => a.id).join(", ")}`,
    );
  }

  if (issues.length > 0) {
    throw new BriefValidationError(issues);
  }

  // Diversity is a set-level near-duplicate gate, not a hint (#195). Three
  // near-copies of one statement are one variant with three labels, so the
  // brief is not produced at all: throwing here keeps a caller from storing one.
  const diversity = assertDiversity(
    hypothesisVariants(input.idea.hypotheses),
    input.diversityFloor,
  );

  // #762: resolve verified snapshot citations; resolver errors pass through.
  if (input.resolveSnapshot) {
    for (const claim of input.claims.filter((c) => c.status === "verified")) {
      for (const source of claim.sources) {
        const hash = source.snapshot_hash;
        if (hash && !input.resolveSnapshot(hash)) {
          throw new SnapshotNotFoundError(claim.id, hash);
        }
      }
    }
  }

  const evidence = input.claims
    .filter((c) => c.status === "verified" || c.status === "inferred")
    .map((c) => c.id);

  const risks: BriefRisk[] = [];
  for (const gate of input.gates) {
    if (gate.status === "fail" || gate.status === "unknown") {
      risks.push({
        risk: `${gate.name} is ${gate.status}`,
        trigger: gate.falsifier,
        fallback: gate.fallback,
      });
    }
  }
  risks.push(...(input.extraRisks ?? []));

  const unknowns = [
    ...(input.unknowns ?? []),
    ...input.claims
      .filter((c) => c.status === "unknown")
      .map((c) => c.text),
    ...(input.idea.open_questions ?? [])
      .filter((q) => q.answered !== true)
      .map((q) => q.question),
  ].filter((item, index, all) => all.indexOf(item) === index);
  if (unknowns.length === 0) {
    unknowns.push(
      "No explicit gaps recorded; this is suspicious and must be reviewed.",
    );
  }

  const nextSteps = [
    ...(input.nextSteps ?? []),
    ...(input.idea.open_questions ?? [])
      .filter((q) => q.answered !== true)
      .map((q) => q.question),
  ]
    .filter((item, index, all) => all.indexOf(item) === index)
    .slice(0, 3);
  if (nextSteps.length === 0) {
    nextSteps.push("Confirm the next blocking assumption.");
  }

  const now = input.now ?? new Date().toISOString();

  const citationCodes = new Set([
    "UNSUPPORTED_VERIFIED",
    "C_CANNOT_BE_VERIFIED",
    "CONTRADICTION_WITHOUT_SOURCE",
  ]);
  const numericCodes = new Set([
    "NUMERIC_WITHOUT_UNIT",
    "CONFIDENCE_OUT_OF_RANGE",
  ]);
  const citationIssues = ledgerIssues.filter((i) => citationCodes.has(i.code));
  const numericIssues = ledgerIssues.filter((i) => numericCodes.has(i.code));
  // An empty ledger has no citation issue because it has no citation. Calling
  // that `pass` is the false green the product promises never to show: nothing
  // was checked, so the validator is `skipped` with a reason.
  const checkedClaims = input.claims.length > 0;

  const validators: BriefValidator[] = [
    {
      name: "citation",
      status: checkedClaims
        ? citationIssues.length === 0
          ? "pass"
          : "fail"
        : "skipped",
      detail: !checkedClaims
        ? "no claims in the ledger; nothing was checked"
        : citationIssues.length === 0
          ? null
          : `${citationIssues.length} citation issue(s)`,
    },
    {
      name: "numeric",
      status: checkedClaims
        ? numericIssues.length === 0
          ? "pass"
          : "fail"
        : "skipped",
      detail: !checkedClaims
        ? "no claims in the ledger; nothing was checked"
        : numericIssues.length === 0
          ? null
          : `${numericIssues.length} numeric issue(s)`,
    },
    input.validators?.existence ?? {
      name: "existence",
      status: "skipped",
      detail: "not implemented in v0.2",
    },
    input.validators?.vertical_rules ?? {
      name: "vertical_rules",
      status: "skipped",
      detail: "not implemented in v0.2",
    },
  ];

  const collisionCheck: BriefCollisionCheck =
    input.collisions === undefined
      ? {
          status: "not_checked",
          note: "The novelty check did not run; this is not a clean result.",
        }
      : {
          status: "checked",
          note: "The novelty check ran over the supplied prior-art list; confirm the list is complete.",
        };

  return {
    id: newId("brf"),
    idea_id: input.idea.id,
    idea_version: input.idea.version,
    format: "markdown",
    one_liner: input.idea.one_liner,
    problem: { text: input.idea.one_liner, claim_ids: evidence },
    approach: {
      text: input.idea.hypotheses
        .map((h) => `- [${h.variant}] ${h.statement}`)
        .join("\n"),
      claim_ids: evidence,
    },
    evidence,
    risks,
    collisions: input.collisions ?? [],
    collision_check: collisionCheck,
    sections: input.sections ?? [],
    next_steps: nextSteps,
    unknowns,
    compiled_at: now,
    validators,
    diversity,
    schema_version: "1.0.0",
  };
}

/**
 * Escape a value for one Markdown table cell. A cell cannot contain a raw pipe
 * or a line break: escape the backslash first so a caller-supplied `\|` stays one
 * escaped pipe, then collapse CR/LF so the row cannot spill into the next line.
 * Exported so every table renderer shares one implementation.
 */
export function escapeMarkdownCell(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/\r\n?|\n/g, " ");
}

export function renderBriefMarkdown(brief: Brief): string {
  const collisionCheck = brief.collision_check ?? {
    status: "not_checked" as const,
    note: "The novelty check did not run; this is not a clean result.",
  };

  const risks =
    brief.risks.length > 0
      ? brief.risks
          .map((r) => `| ${escapeMarkdownCell(r.risk)} | ${escapeMarkdownCell(r.trigger)} | ${escapeMarkdownCell(r.fallback)} |`)
          .join("\n")
      : "| — | — | — |";

  const evidence =
    brief.evidence.length > 0
      ? brief.evidence.map((id) => `- ${id}`).join("\n")
      : "- none yet";

  return [
    `# ${brief.one_liner}`,
    "",
    `> idea ${brief.idea_id} · v${brief.idea_version} · compiled ${brief.compiled_at ?? "unknown"}`,
    "",
    "## Problem",
    "",
    brief.problem.text,
    "",
    "## Approach",
    "",
    brief.approach.text,
    "",
    ...(brief.sections ?? []).flatMap((section) => [
      `## ${section.title}`,
      "",
      section.text,
      "",
    ]),
    "## Evidence",
    "",
    evidence,
    "",
    "## Risks",
    "",
    "| Risk | Trigger | Fallback |",
    "|---|---|---|",
    risks,
    "",
    "## Novelty and collisions",
    "",
    `Status: **${collisionCheck.status}** — ${collisionCheck.note}`,
    "",
    ...(brief.collisions && brief.collisions.length > 0
      ? [
          "| Kind | Prior | Severity | Note | Claims | Source |",
          "|---|---|---|---|---|---|",
          ...brief.collisions.map(
            (collision) =>
              `| ${escapeMarkdownCell(collision.kind)} | ${escapeMarkdownCell(collision.prior_label)} | ${escapeMarkdownCell(collision.severity)} | ${escapeMarkdownCell(collision.note)} | ${escapeMarkdownCell((collision.claim_ids ?? []).join(", ") || "—")} | ${escapeMarkdownCell(collision.source_url ?? "—")} |`,
          ),
          "",
        ]
      : []),
    "## Next steps",
    "",
    brief.next_steps.map((s, i) => `${i + 1}. ${s}`).join("\n"),
    "",
    "## Still unknown",
    "",
    brief.unknowns.map((u) => `- ${u}`).join("\n"),
    "",
    `Validators: ${brief.validators.map((v) => `${v.name}=${v.status}`).join(", ")}`,
    "",
  ].join("\n");
}
