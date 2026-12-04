import test from "node:test";
import assert from "node:assert/strict";
import { renderCollisionMarkdown } from "../src/index.js";
import type { CollisionReport } from "../src/index.js";

/** Pipes that are column separators: every raw pipe not escaped by a backslash. */
function separators(line: string): number {
  let count = 0;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "|" && line[i - 1] !== "\\") count += 1;
  }
  return count;
}

function reportWith(note: string, priorLabel = "Arsenic sensor"): CollisionReport {
  return {
    candidate: {
      mechanism: "arsenic-responsive repressor",
      interface: "whole-cell fluorescence",
      host: "Bacillus subtilis",
      readout: "colorimetric",
    },
    hits: [
      {
        kind: "mechanism",
        prior_id: "pa_arsenic",
        prior_label: priorLabel,
        severity: "high",
        note,
        matched: true,
        blocks: true,
        matched_axes: ["mechanism"],
        evidence: { prior_id: "pa_arsenic", snapshot_hash: "abc123" },
      },
    ],
    mechanism_collisions: 1,
    interface_whitespace: 1,
    sequence_collisions: 0,
    verdict: "blocked",
    novelty_argument: "One known mechanism overlaps this candidate.",
  };
}

test("a pipe in a novelty cell stays inside its cell", () => {
  const markdown = renderCollisionMarkdown(
    reportWith("hits | in the note, and | again"),
  );
  const rows = markdown.split("\n").filter((line) => line.startsWith("|"));
  assert.equal(rows.length, 3, `expected header, separator and one data row: ${JSON.stringify(rows)}`);
  const dataRow = rows[2]!;
  assert.equal(separators(dataRow), 5, `data row must keep 4 cells: ${dataRow}`);
  assert.match(dataRow, /\\\|/);
});

test("a newline in a novelty cell does not start a new line", () => {
  const markdown = renderCollisionMarkdown(
    reportWith("first line\nsecond line"),
  );
  assert.ok(
    !markdown.includes("\nsecond line"),
    "the note's newline leaked into the table",
  );
  const rows = markdown.split("\n").filter((line) => line.startsWith("|"));
  assert.equal(rows.length, 3);
  assert.equal(separators(rows[2]!), 5);
});

test("a pipe in a prior label stays inside its cell", () => {
  const markdown = renderCollisionMarkdown(
    reportWith("plain note", "Arsenic | sensor"),
  );
  const rows = markdown.split("\n").filter((line) => line.startsWith("|"));
  assert.equal(rows.length, 3, `expected header, separator and one data row: ${JSON.stringify(rows)}`);
  const dataRow = rows[2]!;
  assert.equal(separators(dataRow), 5, `data row must keep 4 cells: ${dataRow}`);
  assert.ok(
    dataRow.includes("Arsenic \\| sensor"),
    `prior label must keep its own escaped pipe: ${dataRow}`,
  );
});

test("a newline in a prior label does not start a new line", () => {
  const markdown = renderCollisionMarkdown(
    reportWith("plain note", "Arsenic\nsensor"),
  );
  assert.ok(
    !markdown.includes("\nsensor"),
    "the prior label's newline leaked into the table",
  );
  const rows = markdown.split("\n").filter((line) => line.startsWith("|"));
  assert.equal(rows.length, 3);
  assert.equal(separators(rows[2]!), 5);
});

test("an escaped pipe supplied by a caller is not double-escaped into a separator", () => {
  const markdown = renderCollisionMarkdown(reportWith("literal \\| pipe"));
  const rows = markdown.split("\n").filter((line) => line.startsWith("|"));
  assert.equal(separators(rows[2]!), 5);
  assert.ok(markdown.includes("\\\\\\|"), "backslash must be escaped before the pipe");
});
