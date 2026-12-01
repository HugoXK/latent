import { normalizeQuantity } from "./units.js";
import type { Quantity } from "./units.js";

/**
 * The quantity gate between a claim and one source span.
 *
 * It is deliberately narrow: it decides only whether the numbers and units a
 * claim states are compatible with the span, and fails closed when they are not.
 * It is not an entailment model and it does not read prose.
 */

export type QuantityReasonCode =
  | "AGREE"
  | "NUMERIC_MISMATCH"
  | "UNIT_MISMATCH"
  | "UNIT_NOT_COMPARABLE"
  | "NUMERIC_MISSING_IN_SPAN";

export interface QuantityComparison {
  verdict: QuantityReasonCode;
  detail: string;
}

// A decimal, exponent or thousands-separated number, followed by a unit. The
// lookbehind keeps "x10" and "2026" from growing a spurious quantity.
const NUMBER =
  String.raw`[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][-+]?\d+)?`;
const UNIT =
  String.raw`(?:°\s*[CF]|%|[A-Za-zµμ][A-Za-zµμ0-9]*(?:\s*\/\s*[A-Za-zµμ][A-Za-zµμ0-9]*)?)`;
const QUANTITY_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(${NUMBER})\s*(${UNIT})`,
  "gu",
);

function unitText(unit: string): string {
  return unit
    .trim()
    .toLowerCase()
    .replace(/μ|µ/g, "u")
    .replace(/\s+/g, "");
}

function describe(quantity: Quantity): string {
  return `${quantity.value} ${quantity.unit}`;
}

/** Extract every `<number> <unit>` pair from a text, in order. */
export function extractQuantities(text: string): Quantity[] {
  const found: Quantity[] = [];
  for (const match of text.matchAll(QUANTITY_PATTERN)) {
    const raw = match[1] ?? "";
    const unit = match[2] ?? "";
    const value = Number(raw.replace(/,/g, ""));
    if (!Number.isFinite(value)) continue;
    found.push({ value, unit });
  }
  return found;
}

/**
 * Remove every `<number> <unit>` pair, so prose term overlap is judged on the
 * words alone. A number in the claim is checked by the quantity gate, not by the
 * token gate; leaving it in would let "10 ng/mL" dilute a two-word claim out of
 * the overlap check.
 */
export function stripQuantities(text: string): string {
  return text.replace(QUANTITY_PATTERN, " ");
}

/**
 * True when a text carries a digit the quantity extractor did not claim: a range
 * ("10–20 ng/mL" leaves the first endpoint bare), a factor ("10-fold"), or a bare
 * number. Such text fails closed; it must never reach the word gate, which drops
 * short tokens and would compare "10-fold" to "2-fold" as support.
 */
export function hasUnparsedNumerals(text: string): boolean {
  return /\d/.test(stripQuantities(text));
}

function sameValue(left: number, right: number): boolean {
  const scale = Math.max(1, Math.abs(left), Math.abs(right));
  return Math.abs(left - right) <= 1e-9 * scale;
}

interface Comparable {
  span: Quantity;
  base_value: number | null;
  base_unit: string | null;
}

function comparable(left: Quantity, right: Quantity): Comparable {
  const a = normalizeQuantity(left.value, left.unit);
  const b = normalizeQuantity(right.value, right.unit);
  if (a.ok && b.ok && a.normalized && b.normalized) {
    if (a.normalized.base_unit === b.normalized.base_unit) {
      return {
        span: right,
        base_value: b.normalized.base_value,
        base_unit: b.normalized.base_unit,
      };
    }
    return { span: right, base_value: null, base_unit: null };
  }
  return { span: right, base_value: null, base_unit: null };
}

/**
 * Compare the quantities a claim states with the quantities one span states.
 *
 * Fail closed: an unknown unit is compared only by its unit string, and a unit
 * that cannot be normalized to a shared base is not guessed at. The one
 * exception is exact equivalence across units, which `normalizeQuantity` already
 * answers (10 mg/L and 0.01 g/L are the same concentration).
 */
export function compareClaimToSpan(
  claimQuantities: Quantity[],
  spanQuantities: Quantity[],
): QuantityComparison {
  if (claimQuantities.length === 0) {
    return { verdict: "AGREE", detail: "the claim states no quantity" };
  }
  if (spanQuantities.length === 0) {
    return {
      verdict: "NUMERIC_MISSING_IN_SPAN",
      detail: `NUMERIC_MISSING_IN_SPAN: claim says ${describe(claimQuantities[0] as Quantity)}, span states no quantity`,
    };
  }

  for (const claimQuantity of claimQuantities) {
    const matches = spanQuantities.map((span) => comparable(claimQuantity, span));
    const normalized = matches.filter(
      (match) => match.base_value !== null && match.base_unit !== null,
    );
    if (normalized.length > 0) {
      const claimBase = normalizedBase(claimQuantity);
      const different = normalized.find(
        (match) => !sameValue(claimBase, match.base_value as number),
      );
      if (different) {
        const sameUnitText =
          unitText(claimQuantity.unit) === unitText(different.span.unit);
        return {
          verdict: sameUnitText ? "NUMERIC_MISMATCH" : "UNIT_MISMATCH",
          detail: `${sameUnitText ? "NUMERIC_MISMATCH" : "UNIT_MISMATCH"}: claim says ${describe(claimQuantity)}, span says ${describe(different.span)}`,
        };
      }
      continue;
    }

    const sameUnit = matches.find(
      (match) => unitText(match.span.unit) === unitText(claimQuantity.unit),
    );
    if (sameUnit) {
      if (sameValue(claimQuantity.value, sameUnit.span.value)) continue;
      return {
        verdict: "NUMERIC_MISMATCH",
        detail: `NUMERIC_MISMATCH: claim says ${describe(claimQuantity)}, span says ${describe(sameUnit.span)}`,
      };
    }
    return {
      verdict: "UNIT_NOT_COMPARABLE",
      detail: `UNIT_NOT_COMPARABLE: claim says ${describe(claimQuantity)}, span says no quantity in that unit`,
    };
  }

  return { verdict: "AGREE", detail: "the claim's quantities are supported" };
}

function normalizedBase(quantity: Quantity): number {
  const normalized = normalizeQuantity(quantity.value, quantity.unit);
  return normalized.normalized?.base_value ?? Number.NaN;
}
