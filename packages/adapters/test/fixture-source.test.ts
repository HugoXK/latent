import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import {
  FixtureSourceAdapter,
  SourceAdapterConfigError,
  loadFixtureSourceAdapter,
} from "../src/index.js";
import type { FixtureSourceDocument } from "../src/index.js";
import { hashContent } from "@latent/core";

const DOCUMENTS: FixtureSourceDocument[] = [
  {
    query: "readout host matrix",
    candidate: {
      id: "fixture-1",
      url: "https://example.org/fixture-1",
      title: "Fixture one",
      kind: "paper",
      published_at: "2020-01-01",
    },
    content: "The readout, host and matrix are recorded in the fixture.",
    license: "CC-BY-4.0",
    retrieved_at: "2024-01-01T00:00:00.000Z",
  },
  {
    query: "unrelated topic",
    candidate: {
      id: "fixture-2",
      url: "https://example.org/fixture-2",
      title: "Fixture two",
      kind: "web",
      published_at: null,
    },
    content: "Nothing in common.",
  },
];

test("search matches a fixture only when every query word is present", async () => {
  const adapter = new FixtureSourceAdapter(DOCUMENTS);
  assert.deepEqual(
    (await adapter.search("readout host matrix")).map((item) => item.id),
    ["fixture-1"],
  );
  assert.deepEqual(await adapter.search("readout only"), []);
});

test("fetch returns the exact content, hash and licence", async () => {
  const adapter = new FixtureSourceAdapter(DOCUMENTS);
  const [candidate] = await adapter.search("readout host matrix");
  assert.ok(candidate);
  const fetched = await adapter.fetch(candidate, {
    now: "2025-05-05T00:00:00.000Z",
  });
  assert.equal(fetched.content, DOCUMENTS[0]!.content);
  assert.equal(fetched.license, "CC-BY-4.0");
  assert.equal(fetched.retrieved_at, "2025-05-05T00:00:00.000Z");
  assert.equal(fetched.content_hash, hashContent(fetched.content));
});

test("fetching a candidate the adapter never returned is an error", async () => {
  const adapter = new FixtureSourceAdapter(DOCUMENTS);
  await assert.rejects(
    adapter.fetch({
      id: "not-there",
      url: "https://example.org/missing",
      title: "Missing",
      kind: "web",
      published_at: null,
    }),
    /no content for candidate/,
  );
});

test("an incomplete fixture is refused with a config error", () => {
  assert.throws(
    () =>
      new FixtureSourceAdapter([
        { query: "x", content: "y" } as unknown as FixtureSourceDocument,
      ]),
    SourceAdapterConfigError,
  );
});

test("the committed iGEM fixture loads and answers its query", async () => {
  const dir = fileURLToPath(new URL("../../../data/sources/fixtures", import.meta.url));
  const adapter = loadFixtureSourceAdapter(dir);
  const results = await adapter.search("readout host sample matrix");
  assert.equal(results.length, 1);
  const fetched = await adapter.fetch(results[0]!);
  assert.match(fetched.content, /readout/);
  assert.equal(fetched.license, "CC-BY-4.0");
});
