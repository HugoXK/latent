import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA_VERSION, Store } from "../src/index.js";

/**
 * `#689`: a Store must honour its 5 s busy timeout from its first statement.
 * The observed failure was the concurrent-append test (`brief-versions.test.ts`)
 * throwing `database is locked` inside `new Store` before the timeout pragma
 * ran. An exclusive lock in rollback-journal mode makes that wait deterministic.
 */
const HOLD_EXCLUSIVE = `
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.argv[1]);
db.exec("BEGIN EXCLUSIVE");
process.stdout.write("locked\\n");
setTimeout(() => {
  db.exec("ROLLBACK");
  db.close();
}, 1200);
`;

test("opening a store waits for another connection's exclusive lock", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-store-open-"));
  const path = join(dir, "store.sqlite");
  let holder: ReturnType<typeof spawn> | undefined;
  try {
    // A valid, already-migrated database in rollback-journal mode: an exclusive
    // lock blocks readers there, while the store's own WAL mode would let a
    // reader proceed alongside a writer.
    const seeded = new Store(path);
    seeded.close();
    const direct = new DatabaseSync(path);
    direct.exec("PRAGMA journal_mode = DELETE");
    direct.close();

    const child = spawn(process.execPath, ["--input-type=module", "-e", HOLD_EXCLUSIVE, path], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    holder = child;
    await new Promise<void>((resolve, reject) => {
      let seen = "";
      child.stdout!.setEncoding("utf8");
      child.stdout!.on("data", (chunk: string) => {
        seen += chunk;
        if (seen.includes("locked")) resolve();
      });
      child.once("exit", (code) => {
        if (!seen.includes("locked")) {
          reject(new Error(`holder exited ${code} before taking the lock`));
        }
      });
    });

    const store = new Store(path);
    try {
      assert.equal(store.schemaVersion(), SCHEMA_VERSION);
    } finally {
      store.close();
    }
  } finally {
    holder?.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
