import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hashContent } from "@latent/core";
import {
  IndexCorruptError,
  IndexUnavailableError,
  LocalRetrievalIndex,
  PersistentRetrievalIndex,
} from "../src/index.js";
import type { EmbeddingProvider, RetrievalDocument } from "../src/index.js";

/**
 * #171's red half. `PersistentRetrievalIndex` does not exist yet, so every case
 * below fails at the import; the shape of each assertion is the contract the
 * fix has to meet.
 */

/** Counts the calls the index makes, split by corpus and query (#171 AC1/AC5). */
class CountingEmbedding implements EmbeddingProvider {
  readonly name = "counting";
  documentCalls = 0;
  queryCalls = 0;

  async embed(texts: string[]): Promise<number[][]> {
    this.documentCalls += texts.length;
    return texts.map((text) => this.#vector(text));
  }

  async embedQuery(text: string): Promise<number[]> {
    this.queryCalls += 1;
    return this.#vector(text);
  }

  constructor(private readonly padding = 0) {}

  #vector(text: string): number[] {
    // Four stable buckets: enough for cosine to be meaningful, no dependency.
    const vector: number[] = [0, 0, 0, 0];
    for (const [index, character] of [...text].entries()) {
      const bucket = (character.charCodeAt(0) + index) % 4;
      vector[bucket] = (vector[bucket] ?? 0) + 1;
    }
    const norm = Math.hypot(...vector) || 1;
    return [
      ...vector.map((value) => value / norm),
      ...Array.from({ length: this.padding }, () => 0),
    ];
  }
}

function document(id: string, title: string, text: string): RetrievalDocument {
  return {
    id,
    title,
    text,
    url: `https://example.org/${id}`,
    metadata: { year: 2020 },
    snapshot_hash: hashContent(text),
  };
}

const ARSENIC = document(
  "doc_arsenic",
  "Arsenic whole-cell biosensor",
  "arsenic responsive repressor fluorescence soil field",
);
const PAPER = document(
  "doc_paper",
  "Colorimetric paper strip for arsenic",
  "colorimetric paper strip water sample naked eye",
);
const SOIL = document(
  "doc_soil",
  "Soil metagenome sequencing",
  "soil metagenome sequencing microbial community",
);

function withStore(run: (path: string) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "latent-retrieval-"));
    try {
      await run(join(dir, "retrieval.sqlite"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test(
  "reopening an index does not embed the corpus again",
  withStore(async (path) => {
    const embedding = new CountingEmbedding();
    const first = await PersistentRetrievalIndex.open({ path, embedding });
    await first.upsert([ARSENIC, PAPER, SOIL]);
    assert.equal(embedding.documentCalls, 3);
    const before = await first.search("arsenic biosensor", 5);
    assert.deepEqual(
      before.map((hit) => hit.id),
      ["doc_arsenic"],
    );
    first.close();

    const reopened = await PersistentRetrievalIndex.open({ path, embedding });
    try {
      assert.equal(embedding.documentCalls, 3, "open() must not embed documents");
      const after = await reopened.search("arsenic biosensor", 5);
      assert.deepEqual(
        after.map((hit) => hit.id),
        ["doc_arsenic"],
      );
      assert.equal(reopened.stats().documents, 3);
      assert.equal(reopened.stats().vectors, 3);
    } finally {
      reopened.close();
    }
  }),
);

test(
  "an upsert embeds only what changed",
  withStore(async (path) => {
    const embedding = new CountingEmbedding();
    const index = await PersistentRetrievalIndex.open({ path, embedding });
    try {
      await index.upsert([ARSENIC, PAPER]);
      assert.equal(embedding.documentCalls, 2);

      const fourth = document("doc_field", "Field deployable reader", "field reader battery sunlight");
      await index.upsert([fourth]);
      assert.equal(embedding.documentCalls, 3, "one new document, one embed");

      await index.upsert([fourth]);
      assert.equal(embedding.documentCalls, 3, "unchanged content embeds nothing");

      await index.upsert([{ ...fourth, text: "field reader battery sunlight rugged" }]);
      assert.equal(embedding.documentCalls, 4, "changed text embeds once");

      await index.delete(["doc_paper"]);
      const hits = await index.search("colorimetric paper strip", 5);
      assert.equal(
        hits.some((hit) => hit.id === "doc_paper"),
        false,
      );
      assert.equal(index.stats().documents, 2);
      assert.equal(index.stats().ftsRows, 2);
    } finally {
      index.close();
    }
  }),
);

test(
  "a dropped FTS table fails closed and rebuild recovers",
  withStore(async (path) => {
    const embedding = new CountingEmbedding();
    const index = await PersistentRetrievalIndex.open({ path, embedding });
    await index.upsert([ARSENIC, PAPER, SOIL]);
    index.close();

    const db = new DatabaseSync(path);
    db.exec("DROP TABLE retrieval_fts");
    db.close();

    await assert.rejects(
      PersistentRetrievalIndex.open({ path, embedding }),
      IndexCorruptError,
    );

    const rebuilt = await PersistentRetrievalIndex.open({ path, embedding, repair: "rebuild" });
    try {
      assert.equal(rebuilt.stats().formatVersion, 2);
      assert.equal(rebuilt.stats().vectors, rebuilt.stats().documents);
      const hits = await rebuilt.search("arsenic biosensor", 5);
      assert.deepEqual(
        hits.map((hit) => hit.id),
        ["doc_arsenic"],
      );
      assert.equal(embedding.documentCalls, 6, "rebuild embeds every document once");
    } finally {
      rebuilt.close();
    }
  }),
);

test(
  "a stale format version rebuilds on open",
  withStore(async (path) => {
    const embedding = new CountingEmbedding();
    const index = await PersistentRetrievalIndex.open({ path, embedding });
    await index.upsert([ARSENIC, PAPER]);
    index.close();

    const db = new DatabaseSync(path);
    db.prepare("UPDATE retrieval_meta SET value = '0' WHERE key = 'format_version'").run();
    db.close();

    const reopened = await PersistentRetrievalIndex.open({ path, embedding });
    try {
      assert.equal(reopened.stats().formatVersion, 2);
      assert.equal(embedding.documentCalls, 4, "two writes plus a rebuild of two");
    } finally {
      reopened.close();
    }
  }),
);

test(
  "an expected format this build cannot write fails closed",
  withStore(async (path) => {
    const embedding = new CountingEmbedding();
    const index = await PersistentRetrievalIndex.open({ path, embedding });
    await index.upsert([ARSENIC, PAPER]);
    index.close();

    // B2: accepting the mismatch and rebuilding into FORMAT_VERSION would leave
    // the same mismatch on the next open, so a caller would re-embed the whole
    // corpus on every start. The refusal is the fix.
    await assert.rejects(
      () => PersistentRetrievalIndex.open({ path, embedding, expectedSchemaVersion: 99 }),
      (error: unknown) =>
        error instanceof IndexUnavailableError && /writes format 2/.test(error.message),
    );
    assert.equal(embedding.documentCalls, 2, "the refusal must not embed anything");

    const reopened = await PersistentRetrievalIndex.open({
      path,
      embedding,
      expectedSchemaVersion: 2,
    });
    try {
      assert.equal(reopened.stats().documents, 2);
      assert.equal(embedding.documentCalls, 2, "a matching expectation stays free");
    } finally {
      reopened.close();
    }
  }),
);

test(
  "the persistent index answers the same ids as the in-memory one (#171 B1)",
  withStore(async (path) => {
    const embedding = new CountingEmbedding();
    // The two shapes that diverged: a number with its unit, and CJK text the
    // segmenter splits but FTS5's unicode61 does not.
    const mg = document("doc_mg", "arsenic in soil", "soil arsenic measured at 5 mg per kilogram");
    const zh = document("doc_zh", "砷生物传感器", "土壤砷污染检测 荧光报告基因");
    const index = await PersistentRetrievalIndex.open({ path, embedding });
    try {
      await index.upsert([mg, zh]);
      const parity = async (corpus: RetrievalDocument[], required: string[] = []) => {
        const memory = await LocalRetrievalIndex.build(corpus, { embedding });
        for (const query of ["5 mg", "砷生物传感器", "砷 土壤"]) {
          const expected = (await memory.search(query, { limit: 5, minScore: 0 }))
            .map((hit) => hit.id)
            .sort();
          const actual = (await index.search(query, { limit: 5, minScore: 0 }))
            .map((hit) => hit.id)
            .sort();
          assert.deepEqual(actual, expected, `query ${JSON.stringify(query)} must match in-memory`);
          if (required.includes(query)) {
            assert.ok(expected.length > 0, `the fixture must make ${JSON.stringify(query)} a hit`);
          }
        }
      };
      await parity([mg, zh], ["5 mg", "砷生物传感器", "砷 土壤"]);

      const changed = document("doc_mg", "arsenic in soil", "soil arsenic measured at 5 mg per kilogram, updated");
      await index.upsert([changed]);
      await index.delete(["doc_zh"]);
      await parity([changed]);
    } finally {
      index.close();
    }

    const reopened = await PersistentRetrievalIndex.open({ path, embedding });
    try {
      const hits = await reopened.search("5 mg", { limit: 5, minScore: 0 });
      assert.deepEqual(hits.map((hit) => hit.id), ["doc_mg"], "the tokens survive a reopen");
    } finally {
      reopened.close();
    }
  }),
);

test(
  "a vector whose dimension no longer matches is a typed refusal (#171 B3)",
  withStore(async (path) => {
    const four = new CountingEmbedding();
    const index = await PersistentRetrievalIndex.open({ path, embedding: four });
    await index.upsert([ARSENIC, PAPER]);
    index.close();

    const eight = new CountingEmbedding(4);
    const reopened = await PersistentRetrievalIndex.open({ path, embedding: eight });
    try {
      // The query path is where a changed provider first shows up. It refuses
      // with the fix, rather than a raw `cosine` error.
      await assert.rejects(
        () => reopened.search("arsenic", 2),
        (error: unknown) =>
          error instanceof IndexCorruptError && /call rebuild\(\)/.test(error.message),
      );
      await assert.rejects(
        () => reopened.upsert([SOIL]),
        (error: unknown) =>
          error instanceof IndexCorruptError && /dimension changed from 4 to 8/.test(error.message),
      );
    } finally {
      reopened.close();
    }
  }),
);

test(
  "a file with mixed vector widths is refused on open (#171 B3)",
  withStore(async (path) => {
    const embedding = new CountingEmbedding();
    const index = await PersistentRetrievalIndex.open({ path, embedding });
    await index.upsert([ARSENIC, PAPER]);
    index.close();

    const db = new DatabaseSync(path);
    db.prepare("UPDATE retrieval_vectors SET dimension = 8 WHERE id = ?").run(PAPER.id);
    db.close();

    await assert.rejects(
      () => PersistentRetrievalIndex.open({ path, embedding }),
      (error: unknown) => error instanceof IndexCorruptError && /disagree on dimension/.test(error.message),
    );
  }),
);

test(
  "a file that is not a database is an IndexCorruptError (#171 N1)",
  withStore(async (path) => {
    writeFileSync(path, "this is not a database");
    await assert.rejects(
      () => PersistentRetrievalIndex.open({ path, embedding: new CountingEmbedding() }),
      (error: unknown) => error instanceof IndexCorruptError,
    );
  }),
);

test(
  "searching never rebuilds the corpus",
  withStore(async (path) => {
    const embedding = new CountingEmbedding();
    const index = await PersistentRetrievalIndex.open({ path, embedding });
    try {
      await index.upsert([ARSENIC, PAPER, SOIL]);
      for (let attempt = 0; attempt < 50; attempt += 1) {
        await index.search("soil microbial community", 3);
      }
      assert.equal(embedding.documentCalls, 3);
      assert.equal(embedding.queryCalls, 50);
    } finally {
      index.close();
    }
  }),
);
