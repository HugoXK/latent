import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `#770`: `latent export <idea-id> --out <dir>` writes a portable directory.
 * The file and stdout forms are the existing contract and must keep their exact
 * behaviour; a target is a directory only when it already is one or is written
 * with a trailing slash.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const workspace = mkdtempSync(join(tmpdir(), "latent-export-dir-"));
const db = join(workspace, "latent.sqlite");
after(() => rmSync(workspace, { recursive: true, force: true }));

const SCHEMA = "latent.export.v1";
const PAYLOAD_ORDER = ["idea.json", "claims.json", "gates.json", "brief.md", "spec.json"];

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface Bundle {
  idea: { id: string; one_liner: string; [key: string]: unknown };
  claims: unknown[];
  gates: unknown[];
  brief: unknown | null;
  brief_error: string | null;
  spec: unknown | null;
  spec_error: string | null;
}

interface ManifestFile {
  name: string;
  sha256: string;
  bytes: number;
}

interface Manifest {
  schema: string;
  idea_id: string;
  exported_at: string;
  files: ManifestFile[];
  brief_error: string | null;
  spec_error: string | null;
}

function run(args: string[]): Ran {
  const result = spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: {
      ...process.env,
      LATENT_DB_PATH: db,
      LATENT_RECONSTRUCTOR: "template",
    },
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function ok<T>(ran: Ran, command: string): T {
  assert.equal(ran.status, 0, ran.stderr);
  const envelope = JSON.parse(ran.stdout) as {
    ok: boolean;
    command: string;
    data: T;
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.command, command);
  return envelope.data;
}

function refusal(ran: Ran): { code: string; message: string } {
  assert.equal(ran.status, 1, `expected exit 1: ${ran.stderr}`);
  assert.equal(ran.stdout, "", "a refusal writes nothing to stdout");
  const envelope = JSON.parse(ran.stderr) as {
    ok: boolean;
    command: string;
    error: { code: string; message: string };
  };
  assert.equal(envelope.ok, false);
  assert.equal(envelope.command, "export");
  return envelope.error;
}

function sha256(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function parseManifest(dir: string): Manifest {
  return JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Manifest;
}

function assertFilesHashed(dir: string, manifest: Manifest): void {
  for (const entry of manifest.files) {
    const bytes = readFileSync(join(dir, entry.name));
    assert.equal(bytes.length, entry.bytes, `${entry.name} byte count`);
    assert.equal(sha256(bytes), entry.sha256, `${entry.name} sha256`);
  }
}

/** A brief carries its compile time; two renders otherwise differ only there. */
function normalizedMarkdown(value: string): string {
  return value
    .replace(
      /compiled \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g,
      "compiled <time>",
    )
    .trimEnd();
}

let ideaId: string;
let blockedIdeaId: string;
let compilable: Bundle;
let blocked: Bundle;

before(() => {
  const seed = (text: string): string => {
    const fragment = ok<{ id: string }>(run(["capture", text, "--json"]), "capture");
    return ok<{ id: string }>(run(["develop", fragment.id, "--json"]), "develop").id;
  };

  ideaId = seed("soil biosensor for heavy metals");
  for (const [variable, value] of [
    ["lab.bsl", "1"],
    ["lab.readers", "plate_reader"],
    ["time.summer_weeks", "6"],
    ["success.metric", "detection_limit"],
  ] as const) {
    const answered = run(["answer", ideaId, variable, value]);
    assert.equal(answered.status, 0, answered.stderr);
  }
  const multi = run([
    "answer",
    ideaId,
    "lab.equipment",
    "plate_reader",
    "hplc",
  ]);
  assert.equal(multi.status, 0, multi.stderr);
  const text = run(["answer", ideaId, "candidate.a", "soil biosensor for arsenic"]);
  assert.equal(text.status, 0, text.stderr);
  const confirmed = run(["confirm", ideaId, "--all"]);
  assert.equal(confirmed.status, 0, confirmed.stderr);
  const decided = run(["decide", ideaId, "--all", "pass", "--reason", "test"]);
  assert.equal(decided.status, 0, decided.stderr);

  blockedIdeaId = seed("an idea whose brief is still blocked");

  compilable = ok<Bundle>(run(["export", ideaId, "--json"]), "export");
  assert.notEqual(compilable.brief, null, "the seed idea compiles a brief");
  assert.notEqual(compilable.spec, null, "the seed idea compiles a spec");
  assert.equal(compilable.brief_error, null);
  assert.equal(compilable.spec_error, null);

  blocked = ok<Bundle>(run(["export", blockedIdeaId, "--json"]), "export");
  assert.equal(blocked.brief, null, "the blocked seed has no brief");
  assert.equal(typeof blocked.brief_error, "string");
});

test("help names the directory form and every file it writes", () => {
  const help = run(["help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^\s+latent export <idea-id> .*\[--out <dir>\]/m);
  for (const name of ["manifest.json", "idea.json", "claims.json", "gates.json"]) {
    assert.ok(help.stdout.includes(name), `help names ${name}`);
  }
  assert.match(help.stdout, /brief\.md/);
  assert.match(help.stdout, /spec\.json/);
});

test("an empty directory receives the package with hashes that match its bytes", () => {
  const out = join(workspace, "package");
  mkdirSync(out);
  const ran = run(["export", ideaId, "--out", out]);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stdout, "", "human mode keeps stdout clean");
  assert.equal(ran.stderr, `wrote ${out}\n`);

  const manifest = parseManifest(out);
  assert.equal(manifest.schema, SCHEMA);
  assert.equal(manifest.idea_id, ideaId);
  assert.match(
    manifest.exported_at,
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
  );
  assert.equal(manifest.brief_error, null);
  assert.equal(manifest.spec_error, null);
  assert.deepEqual(
    manifest.files.map((entry) => entry.name),
    PAYLOAD_ORDER,
    "the manifest lists payload files in a stable order",
  );
  assert.equal(
    manifest.files.some((entry) => entry.name === "manifest.json"),
    false,
    "the manifest cannot contain its own final hash",
  );
  assertFilesHashed(out, manifest);

  assert.deepEqual(JSON.parse(readFileSync(join(out, "idea.json"), "utf8")), compilable.idea);
  assert.deepEqual(JSON.parse(readFileSync(join(out, "claims.json"), "utf8")), compilable.claims);
  assert.deepEqual(JSON.parse(readFileSync(join(out, "gates.json"), "utf8")), compilable.gates);

  const spec = JSON.parse(readFileSync(join(out, "spec.json"), "utf8")) as {
    idea_id: string;
    tests: unknown[];
  };
  assert.equal(spec.idea_id, ideaId);
  assert.ok(Array.isArray(spec.tests) && spec.tests.length > 0);

  const briefMarkdown = readFileSync(join(out, "brief.md"), "utf8");
  assert.match(briefMarkdown, /^# /);
  assert.ok(briefMarkdown.includes(`> idea ${ideaId}`));
  assert.match(briefMarkdown, /## Evidence/);

  assert.deepEqual(
    readdirSync(out).sort(),
    ["brief.md", "claims.json", "gates.json", "idea.json", "manifest.json", "spec.json"],
  );
});

test("--json directory mode reports the summary the manifest carries", () => {
  const out = join(workspace, "package-json");
  mkdirSync(out);
  const ran = run(["export", ideaId, "--out", out, "--json"]);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stderr, "", "the JSON form does not print the human confirmation");

  const envelope = JSON.parse(ran.stdout) as {
    ok: boolean;
    command: string;
    data: { out: string; files: ManifestFile[] };
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.command, "export");
  assert.equal(envelope.data.out, out);
  assert.deepEqual(envelope.data.files, parseManifest(out).files);
});

test("a non-empty directory is refused before anything is written", () => {
  const out = join(workspace, "occupied");
  mkdirSync(out);
  writeFileSync(join(out, "keep.txt"), "keep me");
  writeFileSync(join(out, ".keep"), "hidden");

  const ran = run(["export", ideaId, "--out", out]);
  const error = refusal(ran);
  assert.equal(error.code, "OUT_DIR_NOT_EMPTY");
  assert.deepEqual(readdirSync(out).sort(), [".keep", "keep.txt"]);
  assert.equal(readFileSync(join(out, "keep.txt"), "utf8"), "keep me");
  assert.equal(readFileSync(join(out, ".keep"), "utf8"), "hidden");
});

test("a missing trailing-slash directory is refused and not created", () => {
  const parent = join(workspace, "missing-parent");
  mkdirSync(parent);
  const target = `${join(parent, "portable")}/`;
  assert.equal(existsSync(join(parent, "portable")), false);

  const ran = run(["export", ideaId, "--out", target]);
  const error = refusal(ran);
  assert.equal(error.code, "OUT_DIR_MISSING");
  assert.equal(existsSync(join(parent, "portable")), false);
  assert.deepEqual(readdirSync(parent), []);
});

test("an uncompilable brief writes a package with brief_error and no brief.md", () => {
  const out = join(workspace, "blocked-package");
  mkdirSync(out);
  const ran = run(["export", blockedIdeaId, "--out", out]);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stdout, "");
  assert.equal(ran.stderr, `wrote ${out}\n`);

  const manifest = parseManifest(out);
  assert.equal(manifest.idea_id, blockedIdeaId);
  assert.equal(manifest.brief_error, blocked.brief_error);
  assert.equal(manifest.spec_error, blocked.spec_error);
  assert.equal(existsSync(join(out, "brief.md")), false);

  const expected = ["idea.json", "claims.json", "gates.json"];
  if (blocked.spec !== null) expected.push("spec.json");
  assert.deepEqual(manifest.files.map((entry) => entry.name), expected);
  assert.equal(existsSync(join(out, "spec.json")), blocked.spec !== null);
  assert.deepEqual(
    readdirSync(out).sort(),
    [...expected, "manifest.json"].sort(),
  );
  assert.deepEqual(JSON.parse(readFileSync(join(out, "idea.json"), "utf8")), blocked.idea);
  assert.deepEqual(JSON.parse(readFileSync(join(out, "claims.json"), "utf8")), blocked.claims);
  assert.deepEqual(JSON.parse(readFileSync(join(out, "gates.json"), "utf8")), blocked.gates);
  assertFilesHashed(out, manifest);

  const legacy = run(["export", blockedIdeaId, "--format", "md"]);
  assert.equal(legacy.status, 2);
  assert.equal(legacy.stdout, "");
  assert.equal(
    (JSON.parse(legacy.stderr) as { error: { code: string } }).error.code,
    "NO_BRIEF",
  );
});

test("the legacy file and document exports keep their behaviour", () => {
  const stdout = run(["export", ideaId]);
  assert.equal(stdout.status, 0, stdout.stderr);
  assert.equal(stdout.stderr, "");
  assert.match(stdout.stdout, /^# /);

  const markdown = run(["export", ideaId, "--format", "md"]);
  assert.equal(markdown.status, 0, markdown.stderr);
  assert.equal(
    normalizedMarkdown(markdown.stdout),
    normalizedMarkdown(stdout.stdout),
  );

  const jsonDocument = JSON.parse(
    (() => {
      const ran = run(["export", ideaId, "--format", "json"]);
      assert.equal(ran.status, 0, ran.stderr);
      return ran.stdout;
    })(),
  ) as Bundle;
  assert.equal(typeof jsonDocument.idea.one_liner, "string");
  assert.equal(jsonDocument.brief_error, null);
  assert.equal(jsonDocument.spec_error, null);

  const html = run(["export", ideaId, "--format", "html"]);
  assert.equal(html.status, 0, html.stderr);
  assert.match(html.stdout, /<!doctype html>/);

  const envelopeRun = run(["export", ideaId, "--json"]);
  assert.equal(envelopeRun.status, 0, envelopeRun.stderr);
  const envelope = JSON.parse(envelopeRun.stdout) as {
    ok: boolean;
    command: string;
    data: Bundle;
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.command, "export");
  assert.equal(envelope.data.brief_error, null);
  assert.equal(envelope.data.spec_error, null);

  const file = join(workspace, "legacy.md");
  const written = run(["export", ideaId, "-o", file]);
  assert.equal(written.status, 0, written.stderr);
  assert.equal(written.stdout, "");
  assert.equal(written.stderr, `wrote ${file}\n`);
  assert.equal(
    normalizedMarkdown(readFileSync(file, "utf8")),
    normalizedMarkdown(stdout.stdout),
  );

  // An existing regular file is a file target, not an empty directory target.
  writeFileSync(file, "old contents");
  const overwritten = run(["export", ideaId, "--format", "json", "--out", file]);
  assert.equal(overwritten.status, 0, overwritten.stderr);
  assert.equal(overwritten.stdout, "");
  assert.equal(overwritten.stderr, `wrote ${file}\n`);
  const parsed = JSON.parse(readFileSync(file, "utf8")) as Bundle;
  assert.equal(parsed.brief_error, null);
  assert.equal(parsed.spec_error, null);

  // A non-slash path that does not exist keeps the old file-target behaviour.
  const fresh = join(workspace, "fresh-markdown.md");
  const freshWritten = run(["export", ideaId, "--format", "md", "--out", fresh]);
  assert.equal(freshWritten.status, 0, freshWritten.stderr);
  assert.equal(freshWritten.stderr, `wrote ${fresh}\n`);
  assert.equal(
    normalizedMarkdown(readFileSync(fresh, "utf8")),
    normalizedMarkdown(stdout.stdout),
  );
});
