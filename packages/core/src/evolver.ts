import type { Candidate, Dataset, Evaluation } from "./ports.js";

// Frozen by AGENTS.md rule 5 and ADR 0005: a candidate touching any of these
// files, or a path below one, is refused before evaluation.
const FROZEN_PATHS = [
  "packages/core/src/ledger.ts",
  "packages/core/src/verifier.ts",
  "packages/core/src/verifier-quantities.ts",
  "packages/core/src/existence.ts",
  "packages/core/src/gates.ts",
  "packages/core/src/state.ts",
  "packages/core/src/claim-sources.ts",
] as const;

/** Collapse `.`/`..` and Windows separators; null means absolute/root-escaping (rejected). */
function normalizeRepoPath(path: string): string | null {
  const posix = path.replaceAll("\\", "/");
  if (posix.startsWith("/") || /^[A-Za-z]:\//.test(posix)) return null;
  const segments = posix.split("/");
  const normalized: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (normalized.length === 0) return null;
      normalized.pop();
      continue;
    }
    normalized.push(segment);
  }
  return normalized.join("/");
}

function isFrozenPath(path: string): boolean {
  const normalized = normalizeRepoPath(path);
  if (normalized === null) return true;
  return FROZEN_PATHS.some(
    (frozen) => normalized === frozen || normalized.startsWith(`${frozen}/`),
  );
}

/** The pure guard, returning the offending paths as the candidate wrote them. */
export function frozenPathViolations(paths: readonly string[]): string[] {
  return paths.filter(isFrozenPath);
}

/** A candidate touched a frozen path; evaluation must not have started. */
export class FrozenPathError extends Error {
  readonly code = "FROZEN_PATH";

  constructor(readonly violations: readonly string[]) {
    super(`FROZEN_PATH: candidate touches frozen path(s): ${violations.join(", ")}`);
    this.name = "FrozenPathError";
  }
}

/** The enforcement point: the evaluator runs only after the guard passes. */
export async function evaluateWithFrozenGuard(
  candidate: Candidate,
  holdout: Dataset,
  evaluate: (candidate: Candidate, holdout: Dataset) => Promise<Evaluation>,
): Promise<Evaluation> {
  const violations = frozenPathViolations(candidate.files.map((file) => file.path));
  if (violations.length > 0) throw new FrozenPathError(violations);
  return evaluate(candidate, holdout);
}
