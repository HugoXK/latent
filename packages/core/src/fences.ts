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
 * This is a fence unwrapper, not a Markdown parser: the body is not rendered
 * and the surrounding document is not interpreted.
 */
export function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  if (trimmed === "") return trimmed;

  const lines = text.split("\n");
  let start = 0;
  while (start < lines.length && (lines[start] ?? "").trim() === "") start += 1;
  const opener = /^ {0,3}(`{3,}|~{3,})[ \t]*([^ \t`~]*)[ \t]*$/.exec(
    lines[start] ?? "",
  );
  if (opener) {
    const marker = opener[1] ?? "";
    const close = closeLine(marker);
    for (let index = start + 1; index < lines.length; index += 1) {
      if (!close.test(lines[index] ?? "")) continue;
      const trailing = lines.slice(index + 1).join("\n");
      if (trailing.trim() !== "") return trimmed;
      return lines.slice(start + 1, index).join("\n").trim();
    }
    return trimmed;
  }

  // A single-line fence (```` ```json{"a":1}``` ````) never became a block in
  // CommonMark, but the two-sided strip this helper replaces read it, so keep
  // reading it. Multi-line text stops here and fails closed.
  if (trimmed.includes("\n")) return trimmed;
  const inline = /^ {0,3}(`{3,}|~{3,})[ \t]*(?:[A-Za-z0-9_.+-]+)?([\s\S]*?)[ \t]*\1[ \t]*$/.exec(
    trimmed,
  );
  return inline ? (inline[2] ?? "").trim() : trimmed;
}

function closeLine(marker: string): RegExp {
  const character = marker[0] ?? "`";
  return new RegExp(`^ {0,3}${character}{${marker.length},}[ \\t]*$`);
}
