import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeExportDirectory } from "../src/index.js";

// #770: `latent export <idea-id> --out <dir>` writes a portable package. A
// target is a directory only when it exists as one or ends in `/`; file,
// document and envelope exports keep their exact behaviour.
const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const workspace = mkdtempSync(join(tmpdir(), "latent-export-dir-"));
const db = join(workspace, "latent.sqlite");
after(() => rmSync(workspace, { recursive: true, force: true }));

const SCHEMA = "latent.export.v1";
const ORDER = ["idea.json", "claims.json", "gates.json", "brief.md", "spec.json"];
type Ran = { status: number | null; stdout: string; stderr: string };
type FileEntry = { name: string; sha256: string; bytes: number };
type Manifest = { schema: string; idea_id: string; exported_at: string; files: FileEntry[]; brief_error: string | null; spec_error: string | null };
type Bundle = { idea: unknown; claims: unknown; gates: unknown; brief: unknown; brief_error: string | null; spec: unknown; spec_error: string | null };

function run(args: string[], dbPath = db): Ran {
  const result = spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root, env: { ...process.env, LATENT_DB_PATH: dbPath, LATENT_RECONSTRUCTOR: "template" }, encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function ok<T>(ran: Ran, command: string): T {
  assert.equal(ran.status, 0, ran.stderr);
  const envelope = JSON.parse(ran.stdout) as { ok: boolean; command: string; data: T };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.command, command);
  return envelope.data;
}

function text(args: string[]): string {
  const ran = run(args);
  assert.equal(ran.status, 0, ran.stderr);
  return ran.stdout;
}

function codeOf(ran: Ran, status: number): string {
  assert.equal(ran.status, status, ran.stderr);
  assert.equal(ran.stdout, "");
  return (JSON.parse(ran.stderr) as { error: { code: string } }).error.code;
}

function json<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

function seed(args: string[]): void {
  const ran = run(args);
  assert.equal(ran.status, 0, ran.stderr);
}

let ideaId: string, blockedId: string;
let compilable: Bundle, blocked: Bundle;

before(() => {
  const capture = (value: string): string => {
    const fragment = ok<{ id: string }>(run(["capture", value, "--json"]), "capture");
    return ok<{ id: string }>(run(["develop", fragment.id, "--json"]), "develop").id;
  };
  ideaId = capture("soil biosensor for heavy metals");
  for (const args of [
    ["answer", ideaId, "lab.bsl", "1"],
    ["answer", ideaId, "lab.readers", "plate_reader"],
    ["answer", ideaId, "time.summer_weeks", "6"],
    ["answer", ideaId, "success.metric", "detection_limit"],
    ["answer", ideaId, "lab.equipment", "plate_reader", "hplc"],
    ["answer", ideaId, "candidate.a", "soil biosensor for arsenic"],
    ["confirm", ideaId, "--all"],
    ["decide", ideaId, "--all", "pass", "--reason", "test"],
  ]) seed(args);
  blockedId = capture("an idea whose brief is still blocked");

  // A bundle export compiles and stores a brief version; export from
  // independent copies of the seeded database so both start from one state.
  const bundleDb = join(workspace, "bundle.sqlite");
  copyFileSync(db, bundleDb);
  compilable = ok<Bundle>(run(["export", ideaId, "--json"], bundleDb), "export");
  assert.notEqual(compilable.brief, null);
  assert.notEqual(compilable.spec, null);
  const blockedDb = join(workspace, "blocked-bundle.sqlite");
  copyFileSync(db, blockedDb);
  blocked = ok<Bundle>(run(["export", blockedId, "--json"], blockedDb), "export");
  assert.equal(blocked.brief, null);
  assert.equal(typeof blocked.brief_error, "string");
});

test("directory export writes a help-described hashed package", () => {
  const help = text(["help"]);
  assert.match(help, /latent export <idea-id> .*\[--out <dir>\]/);
  assert.ok(["manifest.json", "idea.json", "claims.json", "gates.json", "brief.md", "spec.json"].every((name) => help.includes(name)));

  const out = join(workspace, "package");
  mkdirSync(out);
  const packageDb = join(workspace, "package.sqlite");
  copyFileSync(db, packageDb);
  const ran = run(["export", ideaId, "--out", out], packageDb);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stdout, "");
  assert.equal(ran.stderr, `wrote ${out}\n`);

  const manifest = json<Manifest>(join(out, "manifest.json"));
  assert.equal(manifest.schema, SCHEMA);
  assert.equal(manifest.idea_id, ideaId);
  assert.ok(!Number.isNaN(Date.parse(manifest.exported_at)));
  assert.equal(manifest.brief_error, null);
  assert.equal(manifest.spec_error, null);
  assert.deepEqual(manifest.files.map((entry) => entry.name), ORDER);
  for (const entry of manifest.files) {
    const bytes = readFileSync(join(out, entry.name));
    assert.equal(entry.bytes, bytes.length, entry.name);
    assert.equal(entry.sha256, createHash("sha256").update(bytes).digest("hex"), entry.name);
  }
  assert.deepEqual(json(join(out, "idea.json")), compilable.idea);
  assert.deepEqual(json(join(out, "claims.json")), compilable.claims);
  assert.deepEqual(json(join(out, "gates.json")), compilable.gates);
  assert.match(readFileSync(join(out, "brief.md"), "utf8"), /^# /);
  assert.equal(json<{ idea_id: string }>(join(out, "spec.json")).idea_id, ideaId);
  assert.deepEqual(readdirSync(out).sort(), [...ORDER, "manifest.json"].sort());

  const jsonOut = join(workspace, "package-json");
  mkdirSync(jsonOut);
  const jsonDb = join(workspace, "package-json.sqlite");
  copyFileSync(db, jsonDb);
  const jsonRan = run(["export", ideaId, "--out", jsonOut, "--json"], jsonDb);
  assert.equal(jsonRan.stderr, "");
  const data = ok<{ out: string; files: FileEntry[] }>(jsonRan, "export");
  assert.equal(data.out, jsonOut);
  assert.deepEqual(data.files, json<Manifest>(join(jsonOut, "manifest.json")).files);
});

test("directory refusals leave the target untouched", () => {
  const occupied = join(workspace, "occupied");
  mkdirSync(occupied);
  writeFileSync(join(occupied, "keep.txt"), "keep");
  writeFileSync(join(occupied, ".keep"), "hidden");
  assert.equal(codeOf(run(["export", ideaId, "--out", occupied, "--json"]), 1), "OUT_DIR_NOT_EMPTY");
  assert.deepEqual(readdirSync(occupied).sort(), [".keep", "keep.txt"]);
  assert.equal(readFileSync(join(occupied, "keep.txt"), "utf8"), "keep");

  const parent = join(workspace, "missing-parent");
  mkdirSync(parent);
  const missing = `${join(parent, "portable")}/`;
  assert.equal(codeOf(run(["export", ideaId, "--out", missing, "--json"]), 1), "OUT_DIR_MISSING");
  assert.deepEqual(readdirSync(parent), []);
});

test("an uncompilable brief writes a package with brief_error and no brief.md", () => {
  const out = join(workspace, "blocked-package");
  mkdirSync(out);
  const packageDb = join(workspace, "blocked-package.sqlite");
  copyFileSync(db, packageDb);
  const ran = run(["export", blockedId, "--out", out], packageDb);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stdout, "");
  assert.equal(ran.stderr, `wrote ${out}\n`);
  const manifest = json<Manifest>(join(out, "manifest.json"));
  assert.equal(manifest.idea_id, blockedId);
  assert.equal(manifest.brief_error, blocked.brief_error);
  assert.equal(manifest.spec_error, blocked.spec_error);
  const expected = ["idea.json", "claims.json", "gates.json", ...(blocked.spec === null ? [] : ["spec.json"])];
  assert.deepEqual(manifest.files.map((entry) => entry.name), expected);
  assert.deepEqual(readdirSync(out).sort(), [...expected, "manifest.json"].sort());
  assert.equal(codeOf(run(["export", blockedId, "--format", "md", "--json"], packageDb), 2), "NO_BRIEF");
});

test("legacy file, document and envelope exports are unchanged", () => {
  assert.match(text(["export", ideaId]), /^# /);
  assert.match(text(["export", ideaId, "--format", "md"]), /^# /);
  assert.match(text(["export", ideaId, "--format", "html"]), /<!doctype html>/);
  const document = JSON.parse(text(["export", ideaId, "--format", "json"])) as Bundle;
  assert.equal(document.brief_error, null);
  assert.equal(document.spec_error, null);
  const envelope = JSON.parse(text(["export", ideaId, "--json"])) as { command: string; data: Bundle };
  assert.equal(envelope.command, "export");
  assert.notEqual(envelope.data.brief, null);

  const file = join(workspace, "legacy.md");
  const written = run(["export", ideaId, "-o", file]);
  assert.equal(written.status, 0, written.stderr);
  assert.equal(written.stdout, "");
  assert.equal(written.stderr, `wrote ${file}\n`);
  assert.match(readFileSync(file, "utf8"), /^# /);

  // An existing regular file is still a file target, not a directory target.
  writeFileSync(file, "old contents");
  const overwritten = run(["export", ideaId, "--format", "json", "--out", file]);
  assert.equal(overwritten.status, 0, overwritten.stderr);
  assert.equal(overwritten.stdout, "");
  assert.equal(overwritten.stderr, `wrote ${file}\n`);
  assert.equal((JSON.parse(readFileSync(file, "utf8")) as { idea: { id: string } }).idea.id, ideaId);
});

test("a failed directory export removes only the files it created (#792)", () => {
  const out = join(workspace, "failed-package");
  mkdirSync(out);
  const input = {
    idea: compilable.idea,
    claims: compilable.claims,
    gates: compilable.gates,
    brief: compilable.brief,
    briefError: null,
    spec: compilable.spec,
    specError: null,
  };
  const boom = new Error("simulated ENOSPC");
  let writes = 0;
  assert.throws(
    () =>
      writeExportDirectory(out, ideaId, input, (path, data) => {
        writeFileSync(path, data);
        writes += 1;
        if (writes === 2) throw boom;
      }),
    (error) => error === boom,
  );
  // The first payload file was created, and the failing write left the second;
  // both belong to this call, so both are removed and the target directory stays.
  assert.equal(existsSync(out), true);
  assert.deepEqual(readdirSync(out), []);

  // A second export into the same target succeeds, so no manual cleanup is needed.
  const retryDb = join(workspace, "failed-package.sqlite");
  copyFileSync(db, retryDb);
  const retry = run(["export", ideaId, "--out", out], retryDb);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(retry.stderr, `wrote ${out}\n`);
  assert.deepEqual(readdirSync(out).sort(), [...ORDER, "manifest.json"].sort());
});

test("a failed manifest write leaves no manifest and no payload files (#792)", () => {
  const out = join(workspace, "failed-manifest");
  mkdirSync(out);
  const input = {
    idea: compilable.idea,
    claims: compilable.claims,
    gates: compilable.gates,
    brief: compilable.brief,
    briefError: null,
    spec: compilable.spec,
    specError: null,
  };
  const boom = new Error("simulated EIO");
  assert.throws(
    () =>
      writeExportDirectory(out, ideaId, input, (path, data) => {
        writeFileSync(path, data);
        if (String(path).endsWith("manifest.json")) throw boom;
      }),
    (error) => error === boom,
  );
  assert.equal(existsSync(out), true);
  assert.deepEqual(readdirSync(out), []);
});
