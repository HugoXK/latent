import type { CandidateMechanism } from "./types.js";

/**
 * Input validation for the CLI (#177): a candidate that does not state the four
 * core axes is refused by name instead of being compared as if the missing
 * fields were empty strings.
 */
const REQUIRED = ["mechanism", "interface", "host", "readout"] as const;
const OPTIONAL = ["substrate", "sequence_hash", "sequence"] as const;

export function validateCandidate(value: unknown): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return ["candidate must be a JSON object"];
  }
  const record = value as Record<string, unknown>;
  const issues: string[] = [];
  for (const field of REQUIRED) {
    const fieldValue = record[field];
    if (typeof fieldValue !== "string" || fieldValue.trim() === "") {
      issues.push(`${field} must be a non-empty string`);
    }
  }
  for (const field of OPTIONAL) {
    const fieldValue = record[field];
    if (fieldValue === undefined) continue;
    if (typeof fieldValue !== "string" || fieldValue.trim() === "") {
      issues.push(`${field} must be a non-empty string when present`);
    }
  }
  if (
    typeof record.sequence === "string" &&
    record.sequence.trim() !== "" &&
    !/^[A-Za-z\s]+$/.test(record.sequence)
  ) {
    issues.push("sequence must contain only letters and whitespace");
  }
  return issues;
}

export function candidateFrom(value: unknown): CandidateMechanism {
  return value as CandidateMechanism;
}

const PRIOR_REQUIRED = [
  "id",
  "label",
  "mechanism",
  "interface",
  "host",
  "readout",
] as const;

export function validatePriors(value: unknown): string[] {
  if (!Array.isArray(value)) return ["prior art must be a JSON array"];
  const issues: string[] = [];
  const seen = new Set<string>();
  value.forEach((entry, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      issues.push(`prior[${index}] must be an object`);
      return;
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.id === "string") {
      if (seen.has(record.id)) {
        issues.push(`prior[${index}].id is a duplicate: ${record.id}`);
      }
      seen.add(record.id);
    }
    for (const field of PRIOR_REQUIRED) {
      if (typeof record[field] !== "string" || record[field].trim() === "") {
        issues.push(`prior[${index}].${field} must be a non-empty string`);
      }
    }
    for (const field of ["substrate", "url", "sequence_hash", "snapshot_hash", "span"]) {
      const fieldValue = record[field];
      if (fieldValue === undefined) continue;
      if (typeof fieldValue !== "string" || fieldValue.trim() === "") {
        issues.push(`prior[${index}].${field} must be a non-empty string when present`);
      }
    }
  });
  return issues;
}
