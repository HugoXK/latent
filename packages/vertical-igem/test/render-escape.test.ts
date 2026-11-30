import test from "node:test";
import assert from "node:assert/strict";
import {
  componentTable,
  renderComponentTableMarkdown,
} from "../src/index.js";
import type { ComponentInput } from "../src/index.js";

/** Pipes that are column separators: every raw pipe not escaped by a backslash. */
function separators(line: string): number {
  let count = 0;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "|" && line[i - 1] !== "\\") count += 1;
  }
  return count;
}

function tableWith(overrides: Partial<ComponentInput>) {
  return componentTable([
    {
      id: "BBa_B0034",
      name: "Strong RBS",
      source: "Registry",
      grade: "A",
      ...overrides,
    },
  ]);
}

test("a pipe in a component cell stays inside its cell", () => {
  const markdown = renderComponentTableMarkdown(
    tableWith({ name: "RBS | strong", source: "Registry | iGEM" }),
  );
  const rows = markdown.split("\n").filter((line) => line.startsWith("|"));
  assert.equal(
    rows.length,
    3,
    `expected header, separator and one data row: ${JSON.stringify(rows)}`,
  );
  const dataRow = rows[2]!;
  assert.equal(separators(dataRow), 7, `data row must keep 6 cells: ${dataRow}`);
  assert.match(dataRow, /\\\|/);
});

test("a newline in a component cell does not start a new line", () => {
  const markdown = renderComponentTableMarkdown(
    tableWith({ name: "RBS\nwith a line break" }),
  );
  assert.ok(
    !markdown.includes("\nwith a line break"),
    "the component name's newline leaked into the table",
  );
  const rows = markdown.split("\n").filter((line) => line.startsWith("|"));
  assert.equal(rows.length, 3);
  assert.equal(separators(rows[2]!), 7);
});

test("an escaped pipe supplied by a caller is not double-escaped into a separator", () => {
  const markdown = renderComponentTableMarkdown(
    tableWith({ name: "literal \\| pipe" }),
  );
  const rows = markdown.split("\n").filter((line) => line.startsWith("|"));
  assert.equal(separators(rows[2]!), 7);
  assert.ok(markdown.includes("\\\\\\|"), "backslash must be escaped before the pipe");
});
