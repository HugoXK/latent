const STOPWORDS = new Set([
  "the",
  "and",
  "was",
  "were",
  "with",
  "from",
  "that",
  "this",
  "for",
  "are",
  "has",
  "have",
  "but",
  "its",
  "into",
  "than",
  "then",
  "over",
  "under",
  "between",
  "within",
  "can",
  "may",
  "will",
  "would",
  "could",
  "should",
  "our",
  "their",
  "there",
  "these",
  "those",
  "which",
  "what",
  "when",
  "where",
  "who",
  "how",
  "why",
  "all",
  "any",
  "each",
  "more",
  "most",
  "some",
  "such",
  "only",
  "also",
  "been",
  "being",
  "does",
  "did",
  "doing",
  "about",
  "above",
  "after",
  "again",
  "against",
  "because",
  "before",
  "below",
  "during",
  "once",
  "here",
  "just",
  "very",
  "using",
  "used",
  "use",
  "via",
]);

/**
 * A unit binds to the number before it: `5 mg` becomes one token, so a query
 * for `5 mg` cannot reach a document that only says `10 mg` through `mg`.
 */
const UNITS = new Set([
  "mg",
  "g",
  "kg",
  "µg",
  "ug",
  "ng",
  "pg",
  "ml",
  "l",
  "µl",
  "ul",
  "dl",
  "cl",
  "mm",
  "cm",
  "m",
  "km",
  "nm",
  "µm",
  "um",
  "pm",
  "mol",
  "mmol",
  "µmol",
  "umol",
  "nmol",
  "bp",
  "kb",
  "kda",
  "da",
  "min",
  "s",
  "ms",
  "h",
  "rpm",
  "v",
  "mv",
  "kv",
  "ma",
  "w",
  "kw",
  "hz",
  "khz",
  "mhz",
  "°c",
]);

/**
 * `Intl.Segmenter` (Node 22, full ICU) splits CJK runs into dictionary words.
 * When the runtime lacks it, a bigram fallback keeps a CJK run searchable.
 */
const segmenter =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("en", { granularity: "word" })
    : null;

function words(text: string): string[] {
  if (segmenter) {
    const result: string[] = [];
    for (const entry of segmenter.segment(text)) {
      if (entry.isWordLike) result.push(entry.segment);
    }
    return result;
  }
  const result: string[] = [];
  for (const run of text.match(/[\p{Script=Han}]+|[\p{L}\p{N}]+/gu) ?? []) {
    if (/^[\p{Script=Han}]+$/u.test(run) && run.length > 1) {
      for (let index = 0; index < run.length - 1; index += 1) {
        result.push(run.slice(index, index + 2));
      }
    } else {
      result.push(run);
    }
  }
  return result;
}

export function tokenize(text: string): string[] {
  const parts = words(text.toLowerCase());
  const tokens: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] ?? "";
    const next = parts[index + 1];
    if (/^\d+(?:\.\d+)?$/.test(part) && next !== undefined && UNITS.has(next)) {
      tokens.push(`${part}${next}`);
      index += 1;
      continue;
    }
    tokens.push(part);
  }
  return tokens.filter((token) => token.length >= 2 && !STOPWORDS.has(token));
}
