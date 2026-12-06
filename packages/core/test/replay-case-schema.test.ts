import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateReplayCase } from "../src/replay.js";

/**
 * `#192` AC2 wants `url` and `source_grade` on every real case, and
 * `data/schemas/replay-case.schema.json` rejects unknown metadata keys. The two
 * optional fields are added here, with the fixture that exercises them, before
 * any of the sixteen cases is written — otherwise the sixteen would each have to
 * drop the provenance the card is asking for.
 */

const root = fileURLToPath(new URL("../../../", import.meta.url));
const sample = JSON.parse(
  readFileSync(join(root, "data/replay/fixtures/valid/igem-illustrative-001.json"), "utf8"),
) as { metadata: Record<string, unknown> };

function realCase(metadata: Record<string, unknown>) {
  return { ...sample, metadata: { ...sample.metadata, illustrative: false, ...metadata } };
}

test("a real case records where it came from and how strong the source is", () => {
  const issues = validateReplayCase(
    realCase({ url: "https://parts.igem.org/Part:BBa_K1234001", source_grade: "registry" }),
  );
  assert.deepEqual(issues, []);
});

test("a source grade outside the three known kinds is refused", () => {
  const issues = validateReplayCase(
    realCase({ url: "https://parts.igem.org/Part:BBa_K1234001", source_grade: "vibes" }),
  );
  assert.ok(
    issues.some((issue) => issue.path.includes("source_grade")),
    `no issue named source_grade: ${JSON.stringify(issues)}`,
  );
});

test("a url that is not a url is refused", () => {
  const issues = validateReplayCase(
    realCase({ url: "not a url", source_grade: "registry" }),
  );
  assert.ok(
    issues.some((issue) => issue.path.includes("url")),
    `no issue named url: ${JSON.stringify(issues)}`,
  );
});

test("the two fields are optional, so the four illustrative cases stay valid", () => {
  assert.deepEqual(validateReplayCase(sample), []);
});
