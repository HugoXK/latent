import { escapeMarkdownCell } from "./compiler.js";
import type { Brief, BriefCollision, BriefRisk } from "./types.js";

export function exportBriefJson(brief: Brief): string {
  return JSON.stringify(brief, null, 2);
}

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

export function exportBriefHtml(brief: Brief): string {
  const sections = (brief.sections ?? [])
    .map(
      (section) =>
        `<section><h2>${escapeHtml(section.title)}</h2><pre>${escapeHtml(section.text)}</pre></section>`,
    )
    .join("\n");
  const evidence = brief.evidence
    .map((id) => `<li>${escapeHtml(id)}</li>`)
    .join("");
  const risks = brief.risks
    .map(
      (risk) =>
        `<tr><td>${escapeHtml(risk.risk)}</td><td>${escapeHtml(risk.trigger)}</td><td>${escapeHtml(risk.fallback)}</td></tr>`,
    )
    .join("");
  const collisionCheck = brief.collision_check ?? {
    status: "not_checked" as const,
    note: "The novelty check did not run; this is not a clean result.",
  };
  const collisions = (brief.collisions ?? [])
    .map(
      (collision) =>
        `<tr><td>${escapeHtml(collision.kind)}</td><td>${escapeHtml(collision.prior_label)}</td><td>${escapeHtml(collision.severity)}</td><td>${escapeHtml(collision.note)}</td><td>${escapeHtml((collision.claim_ids ?? []).join(", ") || "—")}</td><td>${escapeHtml(collision.source_url ?? "—")}</td></tr>`,
    )
    .join("");
  const nextSteps = brief.next_steps
    .map((step) => `<li>${escapeHtml(step)}</li>`)
    .join("");
  const unknowns = brief.unknowns
    .map((unknown) => `<li>${escapeHtml(unknown)}</li>`)
    .join("");

  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="utf-8">',
    `  <title>${escapeHtml(brief.one_liner)}</title>`,
    "</head>",
    "<body>",
    "<article>",
    `  <h1>${escapeHtml(brief.one_liner)}</h1>`,
    `  <p>idea ${escapeHtml(brief.idea_id)} · v${brief.idea_version}</p>`,
    `  <h2>Problem</h2><pre>${escapeHtml(brief.problem.text)}</pre>`,
    `  <h2>Approach</h2><pre>${escapeHtml(brief.approach.text)}</pre>`,
    sections,
    `  <h2>Evidence</h2><ul>${evidence}</ul>`,
    `  <h2>Risks</h2><table><thead><tr><th>Risk</th><th>Trigger</th><th>Fallback</th></tr></thead><tbody>${risks}</tbody></table>`,
    `  <h2>Novelty and collisions</h2><p>Status: <strong>${escapeHtml(collisionCheck.status)}</strong> — ${escapeHtml(collisionCheck.note)}</p>`,
    ...(collisions
      ? [
          `  <table><thead><tr><th>Kind</th><th>Prior</th><th>Severity</th><th>Note</th><th>Claims</th><th>Source</th></tr></thead><tbody>${collisions}</tbody></table>`,
        ]
      : []),
    `  <h2>Next steps</h2><ol>${nextSteps}</ol>`,
    `  <h2>Still unknown</h2><ul>${unknowns}</ul>`,
    "</article>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

export interface BriefRiskChange {
  risk: string;
  previous: Pick<BriefRisk, "trigger" | "fallback">;
  next: Pick<BriefRisk, "trigger" | "fallback">;
}

export interface BriefDiff {
  added_evidence: string[];
  removed_evidence: string[];
  added_unknowns: string[];
  removed_unknowns: string[];
  added_collisions: string[];
  removed_collisions: string[];
  added_risks: string[];
  removed_risks: string[];
  changed_risks: BriefRiskChange[];
  one_liner_changed: boolean;
}

function collisionKey(collision: BriefCollision): string {
  return `${collision.kind}:${collision.prior_id}`;
}

/**
 * Diff two briefs. Risks are keyed by their `risk` text, which the compiler
 * treats as unique: when a brief carries the same text twice, only the last
 * occurrence is kept, so a change to an earlier duplicate is not reported.
 * Values are compared as stored; a caller passes validated briefs.
 */
export function diffBriefs(previous: Brief, next: Brief): BriefDiff {
  const previousEvidence = new Set(previous.evidence);
  const nextEvidence = new Set(next.evidence);
  const previousUnknowns = new Set(previous.unknowns);
  const nextUnknowns = new Set(next.unknowns);
  const previousCollisions = new Set(
    (previous.collisions ?? []).map(collisionKey),
  );
  const nextCollisions = new Set((next.collisions ?? []).map(collisionKey));
  const previousRisks = new Map(
    (previous.risks ?? []).map((risk) => [risk.risk, risk]),
  );
  const nextRisks = new Map((next.risks ?? []).map((risk) => [risk.risk, risk]));

  const changedRisks: BriefRiskChange[] = [];
  for (const [key, after] of nextRisks) {
    const before = previousRisks.get(key);
    if (!before) continue;
    if (before.trigger === after.trigger && before.fallback === after.fallback) {
      continue;
    }
    changedRisks.push({
      risk: key,
      previous: { trigger: before.trigger, fallback: before.fallback },
      next: { trigger: after.trigger, fallback: after.fallback },
    });
  }

  return {
    added_evidence: [...nextEvidence].filter((id) => !previousEvidence.has(id)),
    removed_evidence: [...previousEvidence].filter((id) => !nextEvidence.has(id)),
    added_unknowns: [...nextUnknowns].filter((value) => !previousUnknowns.has(value)),
    removed_unknowns: [...previousUnknowns].filter((value) => !nextUnknowns.has(value)),
    added_collisions: [...nextCollisions].filter((key) => !previousCollisions.has(key)),
    removed_collisions: [...previousCollisions].filter((key) => !nextCollisions.has(key)),
    added_risks: [...nextRisks.keys()].filter((key) => !previousRisks.has(key)),
    removed_risks: [...previousRisks.keys()].filter((key) => !nextRisks.has(key)),
    changed_risks: changedRisks,
    one_liner_changed: previous.one_liner !== next.one_liner,
  };
}

/** One entry of `BriefVersionDiff.claims`: a named part of the brief and its text. */
export interface BriefVersionDiff {
  claims: { added: string[]; removed: string[]; changed: string[] };
  evidence: { added: string[]; removed: string[] };
  unknowns: { added: string[]; removed: string[] };
  collisions: { added: string[]; removed: string[]; severity_changed: string[] };
  risks: { added: string[]; removed: string[]; changed: string[] };
}

/**
 * `#191` AC2: the diff between two stored versions of a brief.
 *
 * `diffBriefs` above compares the *collections* (evidence ids, unknown strings,
 * collision keys, risk text), so a collision whose severity dropped from `high` to
 * `medium` is invisible, and so is a rewritten `approach`. This one is keyed the
 * same way for the collections and adds the two things a reader of a version diff
 * asks for: `collisions.severity_changed` and the prose parts under `claims`
 * (`one_liner`, `problem`, `approach`, each `next_steps` index, each extra
 * section title), where `changed` means present in both with different text.
 */
export function diffBriefVersions(previous: Brief, next: Brief): BriefVersionDiff {
  const before = briefParts(previous);
  const after = briefParts(next);
  const changed: string[] = [];
  for (const [key, text] of after) {
    const earlier = before.get(key);
    if (earlier !== undefined && earlier !== text) changed.push(key);
  }

  const previousCollisions = new Map(
    (previous.collisions ?? []).map((collision) => [collisionKey(collision), collision]),
  );
  const nextCollisions = new Map(
    (next.collisions ?? []).map((collision) => [collisionKey(collision), collision]),
  );
  const severityChanged = [...nextCollisions]
    .filter(([key, collision]) => {
      const earlier = previousCollisions.get(key);
      return earlier !== undefined && earlier.severity !== collision.severity;
    })
    .map(([key]) => key);

  const previousRisks = new Map((previous.risks ?? []).map((risk) => [risk.risk, risk]));
  const nextRisks = new Map((next.risks ?? []).map((risk) => [risk.risk, risk]));
  const changedRisks = [...nextRisks.keys()].filter((key) => {
    const earlier = previousRisks.get(key);
    const later = nextRisks.get(key);
    if (earlier === undefined || later === undefined) return false;
    return earlier.trigger !== later.trigger || earlier.fallback !== later.fallback;
  });

  return {
    claims: {
      added: [...after.keys()].filter((key) => !before.has(key)).sort(),
      removed: [...before.keys()].filter((key) => !after.has(key)).sort(),
      changed: changed.sort(),
    },
    evidence: {
      added: [...new Set(next.evidence)].filter((id) => !previous.evidence.includes(id)),
      removed: [...new Set(previous.evidence)].filter((id) => !next.evidence.includes(id)),
    },
    unknowns: {
      added: [...new Set(next.unknowns)].filter((value) => !previous.unknowns.includes(value)),
      removed: [...new Set(previous.unknowns)].filter((value) => !next.unknowns.includes(value)),
    },
    collisions: {
      added: [...nextCollisions.keys()].filter((key) => !previousCollisions.has(key)).sort(),
      removed: [...previousCollisions.keys()].filter((key) => !nextCollisions.has(key)).sort(),
      severity_changed: severityChanged.sort(),
    },
    risks: {
      added: [...nextRisks.keys()].filter((key) => !previousRisks.has(key)).sort(),
      removed: [...previousRisks.keys()].filter((key) => !nextRisks.has(key)).sort(),
      changed: changedRisks.sort(),
    },
  };
}

/** The named prose parts of a brief, in a stable order. */
function briefParts(brief: Brief): Map<string, string> {
  const parts = new Map<string, string>();
  parts.set("one_liner", brief.one_liner);
  parts.set("problem", brief.problem.text);
  parts.set("approach", brief.approach.text);
  brief.next_steps.forEach((step, index) => parts.set(`next_step.${index}`, step));
  for (const section of brief.sections ?? []) {
    parts.set(`section.${section.title}`, section.text);
  }
  return parts;
}

export function renderBriefDiffMarkdown(diff: BriefDiff): string {
  const items = (lines: string[]): string =>
    lines.length > 0 ? lines.join("\n") : "- none";
  const list = (values: string[]): string =>
    items(values.map((value) => `- ${escapeMarkdownCell(value)}`));
  // The changed-risk line owns its own bullet; `items()` only joins lines, so
  // it never adds a second one.
  const riskChange = (change: BriefRiskChange): string =>
    `- ${escapeMarkdownCell(change.risk)}: trigger "${escapeMarkdownCell(change.previous.trigger)}" → "${escapeMarkdownCell(change.next.trigger)}"; fallback "${escapeMarkdownCell(change.previous.fallback)}" → "${escapeMarkdownCell(change.next.fallback)}"`;
  return [
    "# Brief diff",
    "",
    `One-liner changed: ${diff.one_liner_changed}`,
    "",
    "## Evidence added",
    "",
    list(diff.added_evidence),
    "",
    "## Evidence removed",
    "",
    list(diff.removed_evidence),
    "",
    "## Unknowns added",
    "",
    list(diff.added_unknowns),
    "",
    "## Unknowns removed",
    "",
    list(diff.removed_unknowns),
    "",
    "## Collisions added",
    "",
    list(diff.added_collisions),
    "",
    "## Collisions removed",
    "",
    list(diff.removed_collisions),
    "",
    "## Risks added",
    "",
    list(diff.added_risks),
    "",
    "## Risks removed",
    "",
    list(diff.removed_risks),
    "",
    "## Risks changed",
    "",
    items(diff.changed_risks.map(riskChange)),
    "",
  ].join("\n");
}
