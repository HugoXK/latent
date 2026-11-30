import { escapeMarkdownCell } from "@latent/core";
import type { CollisionReport } from "./types.js";

export function renderCollisionMarkdown(report: CollisionReport): string {
  const rows =
    report.hits.length > 0
      ? report.hits
          .map(
            (hit) =>
              `| ${escapeMarkdownCell(hit.kind)} | ${escapeMarkdownCell(hit.prior_label)} | ${escapeMarkdownCell(hit.severity)} | ${escapeMarkdownCell(hit.note)} |`,
          )
          .join("\n")
      : "| — | — | — | — |";
  return [
    "## Novelty and collisions",
    "",
    `Verdict: **${report.verdict}**`,
    "",
    report.novelty_argument,
    "",
    "| Kind | Prior | Severity | Note |",
    "|---|---|---|---|",
    rows,
    "",
  ].join("\n");
}
