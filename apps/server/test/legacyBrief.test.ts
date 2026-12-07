import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Store } from "@latent/store";
import type { Claim } from "@latent/core";

import { buildServer } from "../src/index.js";
import {
  insertLegacyClaim,
  seedDecidedIdea,
} from "../../../packages/core/test/support/entries.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

test("a legacy row the schema refuses answers 422, never 500", async () => {
  // The store is allowed to hold a row written before ADR 0037 (`listClaims`
  // does not validate). Compiling a brief writes the claims back, so the
  // boundary closes there: a typed 422 with the ledger code, and nothing saved.
  // A 500 here would mean the schema error escaped `putClaims` unhandled.
  const dir = mkdtempSync(join(tmpdir(), "latent-legacy-brief-"));
  const dbPath = join(dir, "latent.sqlite");
  const seededStore = new Store(dbPath);
  let store: Store | null = null;
  let app: ReturnType<typeof buildServer> | null = null;
  try {
    const seeded = await seedDecidedIdea(seededStore);
    seededStore.close();
    const rows = JSON.parse(
      readFileSync(join(ROOT, "data/fixtures/migration/163-legacy-claims.json"), "utf8"),
    ) as Claim[];
    const legacy = rows[2] as Claim; // `inferred`, numeric, `unit: null`
    insertLegacyClaim(dbPath, seeded.ideaId, legacy);

    store = new Store(dbPath);
    app = buildServer({ auth: "off", store });
    const refused = await app.inject({
      method: "POST",
      url: `/v1/ideas/${seeded.ideaId}/brief`,
    });
    assert.equal(refused.statusCode, 422, refused.body);
    const body = refused.json() as {
      error?: { code?: string; details?: string[] };
    };
    assert.equal(body.error?.code, "BRIEF_VALIDATION_FAILED");
    assert.match(
      (body.error?.details ?? []).join("; "),
      /NUMERIC_WITHOUT_UNIT/,
      "the refusal names the ledger rule, not a schema path",
    );
    assert.equal(
      store.getBriefByIdea(seeded.ideaId, "local"),
      null,
      "a refused brief writes nothing",
    );
  } finally {
    await app?.close();
    store?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
