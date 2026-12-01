import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  applyContradictions,
  assertValid,
  blocksBrief,
  validateClaim,
  validateLedger,
} from "../src/index.js";
import type { Claim } from "../src/index.js";

function fixture(path: string): unknown {
  return JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`../../../data/fixtures/${path}`, import.meta.url)),
      "utf8",
    ),
  ) as unknown;
}

function claim(overrides: Partial<Claim> = {}): Claim {
  return {
    id: "clm_test0001",
    text: "t",
    status: "unknown",
    confidence: 0.2,
    confidence_basis: "C",
    sources: [],
    ...overrides,
  };
}

test("a verified claim without a source span is rejected", () => {
  const issues = validateClaim(claim({ status: "verified" }));
  assert.ok(issues.some((i) => i.code === "UNSUPPORTED_VERIFIED"));
});

test("a verified claim with a span is accepted", () => {
  const issues = validateClaim(
    claim({
      status: "verified",
      confidence_basis: "A",
      sources: [
        {
          kind: "paper",
          url: "https://example.org",
          span: "the limit of detection was 10 ng/mL",
          accessed_at: "2026-11-25T00:00:00Z",
        },
      ],
    }),
  );
  assert.deepEqual(issues, []);
});

test("a grade-C claim cannot be verified", () => {
  const issues = validateClaim(
    claim({
      status: "verified",
      confidence_basis: "C",
      sources: [
        {
          kind: "registry",
          url: "https://example.org",
          span: "sequence only",
          accessed_at: "2026-11-25T00:00:00Z",
        },
      ],
    }),
  );
  assert.ok(issues.some((i) => i.code === "C_CANNOT_BE_VERIFIED"));
});

test("a numeric claim needs a unit", () => {
  const issues = validateClaim(claim({ value: 10 }));
  assert.ok(issues.some((i) => i.code === "NUMERIC_WITHOUT_UNIT"));
});

test("unsupported claims block a brief", () => {
  assert.equal(blocksBrief(claim({ status: "unsupported" })), true);
  assert.equal(blocksBrief(claim({ status: "unknown" })), false);
  assert.equal(validateLedger([claim({ status: "unsupported" })]).length, 0);
});

const CONTRADICTION = {
  kind: "paper" as const,
  url: "https://example.org/contradiction",
  span: "the chassis does not grow at 45 degrees in arsenic soil",
  accessed_at: "2026-11-25T00:00:00Z",
};

test("a contradicted claim blocks a brief", () => {
  assert.equal(
    blocksBrief(
      claim({ status: "contradicted", contradictions: [CONTRADICTION] }),
    ),
    true,
  );
});

test("contradiction cannot launder an unsupported claim", () => {
  const unsupported = claim({ status: "unsupported" });
  assert.equal(blocksBrief(unsupported), true);
  const relabelled = applyContradictions(unsupported, [CONTRADICTION]);
  assert.equal(relabelled.status, "contradicted");
  assert.equal(blocksBrief(relabelled), true);
});

// The schema is the rule; `validateClaim` is the diagnostic. They must agree on
// every case, or a claim can be refused at the store with no code to key on.
test("every schema refusal maps to the claim code it names", () => {
  const withSpan = {
    kind: "paper" as const,
    url: "https://example.org/paper",
    span: "the limit of detection was 10 ng/mL",
    accessed_at: "2026-12-01T00:00:00Z",
  };
  const cases: Array<[string, unknown, string]> = [
    [
      "verified with a null span",
      fixture("claim/invalid-verified-null-span.json"),
      "UNSUPPORTED_VERIFIED",
    ],
    [
      "verified with a blank span",
      fixture("claim/invalid-verified-blank-span.json"),
      "UNSUPPORTED_VERIFIED",
    ],
    [
      "verified on a grade-C basis",
      claim({ status: "verified", confidence_basis: "C", sources: [withSpan] }),
      "C_CANNOT_BE_VERIFIED",
    ],
    [
      "contradicted with no contradicting source",
      claim({ status: "contradicted" }),
      "CONTRADICTION_WITHOUT_SOURCE",
    ],
    [
      "numeric with no unit",
      (fixture("migration/163-legacy-claims.json") as unknown[])[2],
      "NUMERIC_WITHOUT_UNIT",
    ],
    [
      "confidence above one",
      claim({ confidence: 1.5 }),
      "CONFIDENCE_OUT_OF_RANGE",
    ],
  ];

  for (const [label, value, code] of cases) {
    assert.throws(
      () => assertValid("claim", value),
      /failed schema validation/,
      `${label}: the schema must refuse it`,
    );
    const issues = validateClaim(value as Claim);
    assert.ok(
      issues.some((issue) => issue.code === code),
      `${label}: validateClaim must report ${code}, got ${JSON.stringify(issues.map((i) => i.code))}`,
    );
  }
});
