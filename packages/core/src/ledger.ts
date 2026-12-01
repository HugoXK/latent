import { schemaErrors } from "./schema.js";
import type { Claim } from "./types.js";

export interface ClaimIssue {
  claimId: string;
  code: string;
  message: string;
}

/**
 * The claim rules live in `data/schemas/claim.schema.json` (AGENTS rule 3); this
 * table projects a failing `allOf` branch back onto the code the compiler and
 * the brief validators already key on. A schema error with no row here does not
 * become a `ClaimIssue` — the id pattern is enforced at the store, not reported
 * as a ledger issue, which is today's behaviour and keeps the code sets stable.
 */
const CLAIM_RULE_CODES: ReadonlyArray<readonly [string, string]> = [
  ["#/allOf/0/", "UNSUPPORTED_VERIFIED"],
  ["#/allOf/1/", "C_CANNOT_BE_VERIFIED"],
  ["#/allOf/2/", "CONTRADICTION_WITHOUT_SOURCE"],
  ["#/allOf/3/", "NUMERIC_WITHOUT_UNIT"],
  ["#/properties/confidence/", "CONFIDENCE_OUT_OF_RANGE"],
];

const CLAIM_RULE_MESSAGES: Readonly<Record<string, string>> = {
  UNSUPPORTED_VERIFIED: "A verified claim needs a source span, not just a URL.",
  C_CANNOT_BE_VERIFIED:
    "A grade-C component must be re-characterised before it can be verified.",
  CONTRADICTION_WITHOUT_SOURCE:
    "A contradicted claim needs at least one contradicting source.",
  NUMERIC_WITHOUT_UNIT: "A numeric claim needs a unit.",
  CONFIDENCE_OUT_OF_RANGE: "Confidence must be between 0 and 1.",
};

export function validateClaim(claim: Claim): ClaimIssue[] {
  const issues: ClaimIssue[] = [];
  for (const error of schemaErrors("claim", claim)) {
    const rule = CLAIM_RULE_CODES.find(([prefix]) =>
      error.schemaPath.startsWith(prefix),
    );
    if (!rule) continue;
    const code = rule[1];
    if (issues.some((issue) => issue.code === code)) continue;
    issues.push({
      claimId: claim.id,
      code,
      message: CLAIM_RULE_MESSAGES[code] ?? error.message ?? "invalid claim",
    });
  }
  return issues;
}

export function validateLedger(claims: Claim[]): ClaimIssue[] {
  return claims.flatMap(validateClaim);
}

export function blocksBrief(claim: Claim): boolean {
  return claim.status === "unsupported" || claim.status === "contradicted";
}

export function contradictedClaims(claims: Claim[]): Claim[] {
  return claims.filter((c) => c.status === "contradicted");
}
