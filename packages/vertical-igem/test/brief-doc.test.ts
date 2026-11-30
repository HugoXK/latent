import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  BRIEF_UNIT_TOKENS,
  BRIEF_UNKNOWN_HEADINGS,
  checkBriefDocument,
  type BriefIdentifier,
  type BriefViolation,
} from "../src/index.js";

const EXAMPLE_URL = new URL(
  "../../../docs/examples/igem-brief.md",
  import.meta.url,
);
const EXAMPLE_SOURCE = "docs/examples/igem-brief.md";
const example = readFileSync(EXAMPLE_URL, "utf8");

/**
 * Rule 3 of latent#45: a number that is an identifier, not a quantity, is let
 * through only by an entry keyed on the exact line text. The worked example
 * needs exactly these two today; the default `checkBriefDocument` call is
 * deliberately strict so a missing entry is visible (see the test below).
 */
const IDENTIFIERS: BriefIdentifier[] = [
  {
    // docs/examples/igem-brief.md:34 — component counts (reuse / re-characterise
    // / build). The Components table's header carries the unit; this tally is a
    // count of components, not a measured quantity.
    line: "Reuse: 2 · Re-characterise: 1 · Build: 1",
    reason: "component counts, not quantities",
  },
  {
    // docs/examples/igem-brief.md:41 — the gate number. "pass" is a categorical
    // value; there is no unit to attach. The bullet marker is part of the exact
    // line text, so it is part of the key.
    line: "- Gate 4: **pass**.",
    reason: "gate identifier with a categorical value",
  },
];

function check(text: string): BriefViolation[] {
  return checkBriefDocument(text, {
    source: EXAMPLE_SOURCE,
    identifiers: IDENTIFIERS,
  });
}

test("the worked example is clean", () => {
  assert.deepEqual(check(example), []);
});

test("the example needs exactly the two identifier entries, and nothing else", () => {
  const strict = checkBriefDocument(example, { source: EXAMPLE_SOURCE });
  assert.deepEqual(
    strict.map((violation) => [violation.rule, violation.line]),
    [
      ["number-without-unit", 34],
      ["number-without-unit", 41],
    ],
  );
  for (const violation of strict) {
    assert.match(violation.message, new RegExp(`${EXAMPLE_SOURCE}:${violation.line}:`));
    assert.ok(violation.token.length > 0);
  }
});

test("red case: a number without a unit is reported at its line and token", () => {
  const broken = example.replace("**< 30 min**", "**< 30**");
  assert.notEqual(broken, example);
  assert.deepEqual(check(broken), [
    {
      rule: "number-without-unit",
      line: 10,
      token: "30",
      message:
        'docs/examples/igem-brief.md:10: number "30" has no unit token (expected one of µg/L, mg/L, ng/mL, CNY, USD, min, h, day, week, °C, %, µM, mM, ×, 倍, 样, 个, 年, pH)',
    },
  ]);
});

test("red case: removing the unknowns section is reported, not ignored", () => {
  const cut = example.slice(0, example.indexOf("## 还没搞清的"));
  assert.ok(cut.length < example.length);
  const [violation, ...rest] = check(cut);
  assert.deepEqual(rest, []);
  assert.equal(violation?.rule, "unknowns-missing");
  assert.equal(violation?.line, 0);
  assert.match(violation?.message ?? "", /还没搞清的/);
});

test("an unknowns heading with no bullet under it fails", () => {
  const violations = check(
    ["## Unknowns", "", "nothing yet, I promise", "", "## Next", "", "- go"].join("\n"),
  );
  assert.deepEqual(
    violations.map((violation) => [violation.rule, violation.line]),
    [["unknowns-empty", 1]],
  );
});

test("each accepted unknowns heading counts, with at least one bullet", () => {
  for (const heading of BRIEF_UNKNOWN_HEADINGS) {
    const violations = check(
      ["## Summary", "", "we ran 3 assays in 2 week", "", heading, "", "- one open question"].join(
        "\n",
      ),
    );
    assert.deepEqual(violations, [], `${heading} should satisfy the unknowns rule`);
  }
});

test("the illustrative label is not mistaken for an unknowns section", () => {
  const violations = check(
    [
      "# Example",
      "",
      "> Worked example. The numbers are illustrative and shaped like a real brief;",
      "> they are not a historical claim.",
      "",
      "## 一句话",
      "",
      "单样 **30 min**。",
    ].join("\n"),
  );
  assert.deepEqual(
    violations.map((violation) => violation.rule),
    ["unknowns-missing"],
  );
});

test("table rows are exempt because the header carries the unit", () => {
  const violations = check(
    [
      "## Components",
      "",
      "| Component | Weeks | Cost (USD) |",
      "|---|---|---|",
      "| repressor | 1 | 0 |",
      "| reporter | 6 | 400 |",
      "",
      "## Unknowns",
      "",
      "- whether the reporter folds at 25 °C",
    ].join("\n"),
  );
  assert.deepEqual(violations, []);
});

test("a unit token must be a token, not a substring of a word", () => {
  const withUnit = check(["## Unknowns", "", "- open", "", "we ran 10 h of it"].join("\n"));
  assert.deepEqual(withUnit, []);
  const withoutToken = check(
    ["## Unknowns", "", "- open", "", "we spent 10 hours on it"].join("\n"),
  );
  assert.deepEqual(
    withoutToken.map((violation) => violation.rule),
    ["number-without-unit"],
  );
});

test("plural week and day are the same unit", () => {
  const violations = check(
    ["## Unknowns", "", "- open", "", "the loop takes 6 weeks and 5 days"].join("\n"),
  );
  assert.deepEqual(violations, []);
});

test("the token allowlist is the card's list, in order", () => {
  assert.deepEqual([...BRIEF_UNIT_TOKENS], [
    "µg/L",
    "mg/L",
    "ng/mL",
    "CNY",
    "USD",
    "min",
    "h",
    "day",
    "week",
    "°C",
    "%",
    "µM",
    "mM",
    "×",
    "倍",
    "样",
    "个",
    "年",
    "pH",
  ]);
});
