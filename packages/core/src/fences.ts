/**
 * Unwrap a single Markdown fenced code block from a model reply.
 *
 * Models are asked for bare JSON, but they still wrap it in a fence often
 * enough that every consumer of a model reply has to deal with it. Both fence
 * characters CommonMark allows are accepted — a run of three or more backticks
 * or three or more tildes — optionally followed by an info string (`json`,
 * `JSON`, …), and closed by a run of the **same** character at least as long as
 * the opening run, holding nothing but spaces after it (the rule ADR `0025`
 * pinned for the review gate, `#140`). An opener may be indented up to three
 * spaces; four spaces or a tab make it an indented code block, not a fence.
 *
 * The direction is fail-closed. Text that does not start with a well-formed
 * opener is returned trimmed and otherwise unchanged, and so is an opener whose
 * closing run never arrives, whose closer uses another character, or that is
 * followed by prose. Leaving the fence markers in place makes `JSON.parse`
 * fail, so a truncated reply is reported as unparseable instead of being
 * silently half-unwrapped. Nothing is extracted "best effort" from the middle.
 *
 * A reply is untrusted model output, so the reading is a bounded line scan and
 * not a regular expression: every character is looked at a constant number of
 * times, and no pattern has two quantifiers competing for the same characters.
 * An adversarial reply (```` ``` ```` followed by a long run of tabs) must not be
 * able to make the verifier work superlinearly; this was `#269`'s ReDoS finding.
 *
 * This is a fence unwrapper, not a Markdown parser: the body is not rendered
 * and the surrounding document is not interpreted.
 */
export function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  if (trimmed === "") return trimmed;

  // `#273`: a lone CR is a line ending to CommonMark, and the normalisation
  // below reads it as one, so a fence that was a single line to its author
  // reaches the scan as two or three lines. When the CR sat just before the
  // closer, the scan then accepted a fake opener whose info string had eaten
  // the first half of the body and returned `,"b":2}` — a silent half body,
  // worse than failing closed. So a one-line backtick fence is read from the
  // trimmed text *before* normalisation: there a lone CR is body whitespace
  // wherever it falls. A one-line tilde fence stays unread (ADR `0030`), and
  // text with a real LF line break still goes to the scan and fails closed.
  if (trimmed[0] === "`" && !trimmed.includes("\n")) {
    const oneLine = singleLineBody(trimmed);
    if (oneLine !== null) return oneLine;
  }

  // A reply from a Windows client or a proxy carries CRLF line endings, and base
  // `c4005b042` read those: `trim()` plus a `\s*` strip ate the CR. Normalising
  // before the scan keeps a legal reply legal instead of reporting it unparseable.
  const normalized = normalizeLineEndings(text);
  const lines = normalized.split("\n");
  let start = 0;
  while (start < lines.length && (lines[start] ?? "").trim() === "") start += 1;
  const opener = openerRun(lines[start] ?? "");
  if (opener !== null) {
    for (let index = start + 1; index < lines.length; index += 1) {
      if (!isCloseLine(lines[index] ?? "", opener.character, opener.length)) continue;
      const trailing = lines.slice(index + 1).join("\n");
      if (trailing.trim() !== "") return trimmed;
      return lines.slice(start + 1, index).join("\n").trim();
    }
    return trimmed;
  }

  // A single-line fence (```` ```json{"a":1}``` ````) never became a block in
  // CommonMark, but the two-sided strip this helper replaces read it, so keep
  // reading it. Multi-line text stops here and fails closed.
  if (normalized.includes("\n")) return trimmed;
  const body = singleLineBody(trimmed);
  return body === null ? trimmed : body;
}

interface FenceRun {
  character: "`" | "~";
  length: number;
}

/**
 * The opening run of a fenced block, or `null` when the line is not one.
 *
 * The grammar is `/^ {0,3}(`{3,}|~{3,})[ \t]*([^ \t`~]*)[ \t]*$/`, read as a
 * scan: up to three spaces, a run of three or more backticks or tildes, then an
 * optional info string of characters that are not spaces, tabs, backticks or
 * tildes, with nothing but spaces and tabs after it.
 */
function openerRun(line: string): FenceRun | null {
  let index = 0;
  while (index < 3 && line[index] === " ") index += 1;
  const character = line[index];
  if (character !== "`" && character !== "~") return null;
  const runStart = index;
  while (line[index] === character) index += 1;
  const length = index - runStart;
  if (length < 3) return null;
  while (isSpaceOrTab(line[index])) index += 1;
  while (
    index < line.length &&
    !isSpaceOrTab(line[index]) &&
    line[index] !== "`" &&
    line[index] !== "~"
  ) {
    index += 1;
  }
  while (isSpaceOrTab(line[index])) index += 1;
  if (index < line.length) return null;
  return { character, length };
}

/**
 * Whether `line` closes a fence opened by `runLength` of `character`: up to
 * three spaces, a run of the same character at least as long as the opener, and
 * nothing but spaces and tabs after it.
 */
function isCloseLine(line: string, character: "`" | "~", runLength: number): boolean {
  let index = 0;
  while (index < 3 && line[index] === " ") index += 1;
  const runStart = index;
  while (line[index] === character) index += 1;
  if (index - runStart < runLength) return false;
  while (isSpaceOrTab(line[index])) index += 1;
  return index === line.length;
}

/**
 * The body of a one-line fence, or `null` when the text is not one.
 *
 * The grammar is
 * ``/^ {0,3}(`{3,}|~{3,})[ \t]*(?:[A-Za-z0-9_.+-]+)?([\s\S]*?)[ \t]*\1[ \t]*$/``
 * on text with no newline, where the `trim()` in the caller has already removed
 * the indentation that pattern allows. It is a scan like `openerRun`: the
 * closing run is the same character at the end of the text, exactly as long as
 * the opening run, and the body is what is left between the two.
 */
function singleLineBody(text: string): string | null {
  const character = text[0];
  if (character !== "`" && character !== "~") return null;
  const length = text.length;

  let openLength = 0;
  while (openLength < length && text[openLength] === character) openLength += 1;
  if (openLength < 3) return null;

  let closeLength = 0;
  while (closeLength < length && text[length - 1 - closeLength] === character) {
    closeLength += 1;
  }

  // The closing run sits at the very end and may not overlap the opening run,
  // so the marker is the longest run that leaves room for a body.
  const marker = Math.min(openLength, closeLength, Math.floor(length / 2));
  if (marker < 3) return null;
  if (marker < openLength) {
    // The opening run was longer than that: the rest of the run is body text,
    // which is how the two-sided strip read it.
    return text.slice(marker, length - marker).trim();
  }

  // Marker == opening run, so the opening run's own separator and info string
  // come before the body.
  let index = marker;
  while (isSpaceOrTab(text[index])) index += 1;
  while (index < length && isInfoCharacter(text[index])) index += 1;
  if (index > length - marker) return null;
  return text.slice(index, length - marker).trim();
}

function isSpaceOrTab(character: string | undefined): boolean {
  return character === " " || character === "\t";
}

/**
 * `text` with every line ending read as `\n`: `\r\n` and a lone `\r` both
 * become one `\n`. CRLF is legal model output (a Windows client or a proxy in
 * front of the model), and the base helper read it, so the scan normalises the
 * endings before classifying lines. What the caller parses is unchanged in
 * value: a raw CR inside JSON is whitespace, so `JSON.parse` sees the same body.
 */
function normalizeLineEndings(text: string): string {
  if (!text.includes("\r")) return text;
  const parts: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== "\r") continue;
    parts.push(text.slice(start, index), "\n");
    if (text[index + 1] === "\n") index += 1;
    start = index + 1;
  }
  parts.push(text.slice(start));
  return parts.join("");
}

function isInfoCharacter(character: string | undefined): boolean {
  if (character === undefined) return false;
  const code = character.charCodeAt(0);
  return (
    code === 0x2b /* + */ ||
    code === 0x2d /* - */ ||
    code === 0x2e /* . */ ||
    code === 0x5f /* _ */ ||
    (code >= 0x30 && code <= 0x39) /* 0-9 */ ||
    (code >= 0x41 && code <= 0x5a) /* A-Z */ ||
    (code >= 0x61 && code <= 0x7a) /* a-z */
  );
}
