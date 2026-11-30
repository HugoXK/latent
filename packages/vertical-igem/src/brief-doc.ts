/**
 * Structural checks for a compiled one-page brief (the Markdown artifact).
 *
 * The JSON side already validates the ledger; nothing read the `.md` brief. These
 * are pure functions over the Markdown text, so the rules are testable without a
 * file, a network call or a process. They do not rewrite the brief and they do
 * not know about the compiler: a violation is a line and a token, nothing else.
 *
 * The rules are the three latent#45 rules, and only those:
 *
 * 1. an unknowns section (one of the headings below) with at least one bullet;
 * 2. every non-table line that carries a digit also carries a unit token;
 * 3. a number that is an identifier, not a quantity, passes only through an
 *    entry keyed on the exact line text — never by skipping a line pattern.
 */

export const BRIEF_UNKNOWN_HEADINGS = [
  "## 还没搞清的",
  "## 仍然未知",
  "## Still unknown",
  "## Unknowns",
] as const;

/**
 * The unit allowlist from latent#45. Keep it verbatim: widening it is a change
 * to the rule, not to the checker.
 */
export const BRIEF_UNIT_TOKENS = [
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
] as const;

export type BriefViolationRule =
  | "unknowns-missing"
  | "unknowns-empty"
  | "number-without-unit";

export interface BriefIdentifier {
  /**
   * The exact text of the line this entry excuses. Exactness is the point: a
   * pattern would also excuse tomorrow's unrelated line.
   */
  line: string;
  /** Why this number is an identifier, not a quantity. Quoted in review. */
  reason: string;
}

export interface BriefViolation {
  rule: BriefViolationRule;
  /** 1-based line in the document; 0 when the section is missing entirely. */
  line: number;
  /** The token that failed: the number, or the heading that was expected. */
  token: string;
  /** `${source}:${line}: ...` — self-contained, so a reader can jump to it. */
  message: string;
}

export interface BriefDocOptions {
  /** Name used in violation messages; defaults to `brief.md`. */
  source?: string;
  identifiers?: readonly BriefIdentifier[];
}

/** Word units may be written either bare (`week`) or plural (`weeks`). */
const PLURAL_UNITS = new Set(["min", "h", "day", "week"]);
const WORD_UNIT = /^[A-Za-z]+$/;
const NUMBER = /\d[\d.,–‐-]*/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A unit token counts only as a token. `h` inside `hours` is not the unit `h`,
 * and `µg/L` is a symbol so it is matched literally. Without boundaries the
 * allowlist would pass almost any English sentence.
 */
const UNIT_MATCHERS: readonly { token: string; test: (line: string) => boolean }[] =
  BRIEF_UNIT_TOKENS.map((token) => {
    if (!WORD_UNIT.test(token)) {
      return { token, test: (line: string) => line.includes(token) };
    }
    const plural = PLURAL_UNITS.has(token) ? "s?" : "";
    const pattern = new RegExp(
      `(?<![A-Za-z0-9])${escapeRegExp(token)}${plural}(?![A-Za-z0-9])`,
    );
    return { token, test: (line: string) => pattern.test(line) };
  });

function normaliseHeading(line: string): string {
  return line.trim().replace(/\s+/g, " ").toLowerCase();
}

function isUnknownsHeading(line: string): boolean {
  const normalised = normaliseHeading(line);
  return BRIEF_UNKNOWN_HEADINGS.some(
    (heading) => normaliseHeading(heading) === normalised,
  );
}

function isTableLine(line: string): boolean {
  // The header row carries the unit (`| Weeks | Cost (USD) |`), so the body rows
  // are exempt; that is the rule as written, not a convenience.
  return line.trimStart().startsWith("|");
}

function firstUnitToken(line: string): string | undefined {
  return UNIT_MATCHERS.find((matcher) => matcher.test(line))?.token;
}

/**
 * Return every violation in document order. Empty means the brief is structurally
 * clean; it does not mean the facts in it are true.
 */
export function checkBriefDocument(
  markdown: string,
  options: BriefDocOptions = {},
): BriefViolation[] {
  const source = options.source ?? "brief.md";
  const identifiers = new Set((options.identifiers ?? []).map((entry) => entry.line));
  const lines = markdown.split(/\r?\n/);
  const violations: BriefViolation[] = [];

  const headingIndex = lines.findIndex(isUnknownsHeading);
  if (headingIndex === -1) {
    violations.push({
      rule: "unknowns-missing",
      line: 0,
      token: BRIEF_UNKNOWN_HEADINGS[0],
      message: `${source}:0: no unknowns section (expected one of ${BRIEF_UNKNOWN_HEADINGS.join(
        ", ",
      )} with at least one bullet)`,
    });
  } else {
    let bullets = 0;
    for (let index = headingIndex + 1; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      if (/^\s*#{1,6}\s/.test(line)) break;
      if (/^\s*[-*+]\s+\S/.test(line)) {
        bullets += 1;
        break;
      }
    }
    if (bullets === 0) {
      const heading = (lines[headingIndex] ?? "").trim();
      violations.push({
        rule: "unknowns-empty",
        line: headingIndex + 1,
        token: heading,
        message: `${source}:${headingIndex + 1}: unknowns section "${heading}" has no bullet, so it is silently empty`,
      });
    }
  }

  lines.forEach((line, index) => {
    if (!NUMBER.test(line)) return;
    if (isTableLine(line)) return;
    if (identifiers.has(line)) return;
    if (firstUnitToken(line) !== undefined) return;
    const number = NUMBER.exec(line)?.[0] ?? "";
    violations.push({
      rule: "number-without-unit",
      line: index + 1,
      token: number,
      message: `${source}:${index + 1}: number "${number}" has no unit token (expected one of ${BRIEF_UNIT_TOKENS.join(
        ", ",
      )})`,
    });
  });

  return violations.sort((left, right) => left.line - right.line);
}
