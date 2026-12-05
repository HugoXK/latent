import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA_VERSION, Store } from "../src/index.js";
import {
  assertValid,
  createConstraintState,
  SchemaValidationError,
} from "@latent/core";
import type {
  Brief,
  Claim,
  ConstraintState,
  Fragment,
  Gate,
  Idea,
} from "@latent/core";

function fixture(path: string): unknown {
  return JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`../../../data/fixtures/${path}`, import.meta.url)),
      "utf8",
    ),
  ) as unknown;
}

const fragment: Fragment = {
  id: "frg_test0001",
  captured_at: "2026-11-25T00:00:00Z",
  kind: "text",
  content: "a fragment",
  privacy: "private",
  schema_version: "1.0.0",
};

const idea: Idea = {
  id: "idea_test0001",
  version: 1,
  title: "t",
  one_liner: "o",
  status: "developed",
  hypotheses: [
    {
      id: "hyp_1",
      variant: "conservative",
      statement: "s",
      confidence: 0.4,
      confidence_basis: "C",
    },
  ],
  assumptions: [],
  claims: ["clm_test0001"],
  schema_version: "1.0.0",
};

const claim: Claim = {
  id: "clm_test0001",
  text: "t",
  status: "unknown",
  confidence: 0.2,
  confidence_basis: "C",
  sources: [],
  schema_version: "1.0.0",
};

const gate: Gate = {
  id: "gate_test0001",
  idea_id: idea.id,
  name: "readout",
  status: "unknown",
  criteria: "c",
  falsifier: "f",
  controls: [],
  evidence: [],
  fallback: "change_readout",
  hard: true,
  decided_by: "rule",
  schema_version: "1.0.0",
};

test("store round-trips fragments, ideas, claims and gates", () => {
  const store = new Store(":memory:");
  try {
    store.putFragment(fragment);
    assert.deepEqual(store.getFragment(fragment.id), fragment);

    store.putIdea(idea);
    store.putClaims(idea.id, [claim]);
    store.putGates(idea.id, [gate]);
    const constraint = createConstraintState("igem", []);
    store.putConstraintState(idea.id, constraint);

    assert.deepEqual(store.getIdea(idea.id), idea);
    assert.deepEqual(store.listClaims(idea.id), [claim]);
    assert.deepEqual(store.listGates(idea.id), [gate]);
    assert.deepEqual(store.listIdeas("developed"), [idea]);
    assert.equal(store.getGate(gate.id)?.name, "readout");
    assert.deepEqual(store.getConstraintState(idea.id), constraint);
  } finally {
    store.close();
  }
});

test("the store rejects an invalid write for every primitive", () => {
  const store = new Store(":memory:");
  try {
    assert.throws(
      () => store.putFragment(fixture("fragment/invalid.json") as Fragment),
      SchemaValidationError,
    );
    assert.throws(
      () => store.putIdea(fixture("idea/invalid.json") as Idea),
      SchemaValidationError,
    );
    assert.throws(
      () =>
        store.putClaims("idea_fixture0001", [
          fixture("claim/invalid.json") as Claim,
        ]),
      SchemaValidationError,
    );
    assert.throws(
      () =>
        store.putGates("idea_fixture0001", [
          fixture("gate/invalid.json") as Gate,
        ]),
      SchemaValidationError,
    );
    assert.throws(
      () => store.putBrief(fixture("brief/invalid.json") as Brief),
      SchemaValidationError,
    );
    assert.throws(
      () =>
        store.putConstraintState(
          "idea_fixture0001",
          fixture("constraint-state/invalid.json") as ConstraintState,
        ),
      SchemaValidationError,
    );
  } finally {
    store.close();
  }
});

test("putBriefWithVersion rolls the current row back when the version write fails", () => {
  // The compile path must not be able to leave `briefs` written and
  // `brief_versions` empty: `getBriefByIdea` reads the latest version, so that
  // state reads as an absent brief. A trigger on the version insert is the crash
  // window, reproduced without killing the process.
  const dir = mkdtempSync(join(tmpdir(), "latent-brief-atomic-"));
  const dbPath = join(dir, "brief.sqlite");
  try {
    const store = new Store(dbPath);
    try {
      const brief = fixture("brief/valid.json") as Brief;
      const db = new DatabaseSync(dbPath);
      try {
        db.exec(
          `CREATE TRIGGER test_refuse_brief_version BEFORE INSERT ON brief_versions
           BEGIN SELECT RAISE(ABORT, 'test crash'); END;`,
        );
      } finally {
        db.close();
      }

      assert.throws(() => store.putBriefWithVersion(brief), /test crash/);
      assert.equal(
        store.getBrief(brief.id),
        null,
        "the current row rolled back with the refused version",
      );
      assert.deepEqual(store.getBriefVersions(brief.idea_id), []);
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("events are append-only and queryable", () => {
  const store = new Store(":memory:");
  try {
    store.appendEvent("fragment.captured", fragment.id, { kind: "text" });
    store.appendEvent("idea.developed", idea.id, { gates: 1 });
    assert.equal(store.listEvents().length, 2);
    assert.equal(store.listEvents(fragment.id).length, 1);
  } finally {
    store.close();
  }
});

// A tightened rule is forward-only: the rows already in a store are read back
// unchanged, and writing the same shape again is refused. No backfill.
test("the store refuses an illegal new claim or gate and writes nothing", () => {
  const store = new Store(":memory:");
  try {
    const clean: Claim = { ...claim, id: "clm_test0002" };
    store.putClaims(idea.id, [clean]);

    assert.throws(
      () =>
        store.putClaims(idea.id, [
          fixture("claim/invalid-verified-null-span.json") as Claim,
        ]),
      SchemaValidationError,
    );
    assert.deepEqual(store.listClaims(idea.id), [clean], "no partial write");

    assert.throws(
      () =>
        store.putGates(idea.id, [
          fixture("gate/invalid-hard-gate-pass-model.json") as Gate,
        ]),
      SchemaValidationError,
    );
    assert.equal(store.getGate("gate_fixhard01"), null, "no partial write");
  } finally {
    store.close();
  }
});

test("migration 10 -> 11 adds the history tables to a version-10 database", () => {
  // A real v10 file has no `brief_versions`/`spec_versions`; the reopen is the
  // migration path. Build the current schema, rewind it to 10, then open it with
  // the shipped code and prove the two tables exist and the history append works.
  const dir = mkdtempSync(join(tmpdir(), "latent-migrate-11-"));
  const dbPath = join(dir, "v10.sqlite");
  try {
    new Store(dbPath).close();
    const v10 = new DatabaseSync(dbPath);
    try {
      v10.exec("DROP TABLE brief_versions;");
      v10.exec("DROP TABLE spec_versions;");
      v10.exec("PRAGMA user_version = 10;");
    } finally {
      v10.close();
    }

    const upgraded = new Store(dbPath);
    try {
      // Not the literal 11: a later migration (#201's suggestions) moves the
      // shipped version on, and this test is about the history tables, not about
      // which version happens to be last.
      assert.equal(upgraded.schemaVersion(), SCHEMA_VERSION);
      const brief = fixture("brief/valid.json") as Brief;
      assert.equal(upgraded.putBriefWithVersion(brief), 1);
      assert.equal(upgraded.getBriefByIdea(brief.idea_id)?.id, brief.id);
      assert.deepEqual(
        upgraded.getBriefVersions(brief.idea_id).map((entry) => entry.version),
        [1],
      );
    } finally {
      upgraded.close();
    }

    const check = new DatabaseSync(dbPath);
    try {
      const tables = check
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('brief_versions', 'spec_versions') ORDER BY name",
        )
        .all() as { name: string }[];
      assert.deepEqual(
        tables.map((table) => table.name),
        ["brief_versions", "spec_versions"],
      );
    } finally {
      check.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy rows still load and the same shapes are refused on write", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-legacy-"));
  const dbPath = join(dir, "legacy.sqlite");
  try {
    new Store(dbPath).close();
    const rows = fixture("migration/163-legacy-claims.json") as Claim[];
    assert.equal(rows.length, 3);

    // `putClaims` cannot be used to seed these: it validates. Insert the rows
    // the way a pre-change binary would have written them.
    const db = new DatabaseSync(dbPath);
    try {
      const insert = db.prepare(
        "INSERT INTO claims (id, idea_id, status, data) VALUES (?, ?, ?, ?)",
      );
      for (const row of rows) {
        insert.run(row.id, "idea_fixture0001", row.status, JSON.stringify(row));
      }
    } finally {
      db.close();
    }

    const store = new Store(dbPath);
    try {
      assert.deepEqual(store.listClaims("idea_fixture0001"), rows);
      for (const row of rows) {
        assert.throws(
          () => assertValid("claim", row),
          SchemaValidationError,
          `${row.id} is read-old, refuse-new: it must not validate`,
        );
      }
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
