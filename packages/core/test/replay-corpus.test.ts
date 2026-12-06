import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateReplayCase } from "../src/replay.js";

/**
 * `#192` AC2: the suite is twenty cases, sixteen of them real public iGEM work.
 * The card is explicit that no project may be invented, so the assertion here is
 * about provenance rather than shape alone: every non-illustrative case names a
 * page on an allowed host, and two cases cannot share one.
 */

const root = fileURLToPath(new URL("../../../", import.meta.url));
const casesDir = join(root, "data/replay/fixtures/valid");

/** Hosts this repository accepts as a public iGEM record (`#192` AC2). */
const ALLOWED_HOSTS = new Set(["igem.org", "parts.igem.org", "registry.igem.org"]);

interface CorpusCase {
  metadata: {
    id: string;
    illustrative: boolean;
    owner?: string;
    license?: string | null;
    temporal_cutoff?: string;
    url?: string;
    source_grade?: string;
  };
}

function loadCorpus(): CorpusCase[] {
  return readdirSync(casesDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(casesDir, name), "utf8")) as CorpusCase);
}

// Skipped, not deleted: the requirement is real and `#192` AC2 still owes it, but
// the registry answers an AWS WAF challenge to every scripted request
// (`405`, `<title>Human Verification</title>`), so no case can be written with a
// `url` anybody could check. Enabled in the PR that lands the sixteen cases.
const BLOCKED = "blocked on #192 sourcing: parts.igem.org serves a WAF challenge";

test("the suite holds twenty cases", { skip: BLOCKED }, () => {
  const corpus = loadCorpus();
  assert.equal(corpus.length, 20, `the suite holds ${corpus.length} cases`);
  assert.equal(
    corpus.filter((entry) => entry.metadata.illustrative).length,
    4,
    "the four illustrative cases stay, so a reader can tell demo from evidence",
  );
});

test("every real case names a public page on an allowed host, and no two share one", { skip: BLOCKED }, () => {
  const real = loadCorpus().filter((entry) => !entry.metadata.illustrative);
  const seen = new Map<string, string>();
  for (const entry of real) {
    const { id, url, source_grade, owner, license, temporal_cutoff } = entry.metadata;
    assert.ok(url, `${id} names the page it was reconstructed from`);
    const host = new URL(url as string).hostname.replace(/^www\./, "");
    assert.ok(
      ALLOWED_HOSTS.has(host),
      `${id} points at ${host}, which is not an allowed iGEM host`,
    );
    assert.ok(source_grade, `${id} records how strong its source is`);
    assert.ok(owner, `${id} names an owner`);
    assert.ok(license !== undefined, `${id} records a licence, even when null`);
    assert.ok(temporal_cutoff, `${id} pins a temporal cutoff`);
    const previous = seen.get(url as string);
    assert.equal(previous, undefined, `${id} and ${previous ?? "—"} cite one page`);
    seen.set(url as string, id);
  }
});

test("every case passes the validator the replay CLI uses", { skip: BLOCKED }, () => {
  for (const entry of loadCorpus()) {
    assert.deepEqual(validateReplayCase(entry), [], `${entry.metadata.id} is valid`);
  }
});
