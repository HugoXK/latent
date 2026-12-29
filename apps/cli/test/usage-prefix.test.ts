import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dbPath = join(tmpdir(), `latent-usage-${process.pid}-${Date.now()}.sqlite`);

function run(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: {
      ...process.env,
      LATENT_DB_PATH: dbPath,
      LATENT_RECONSTRUCTOR: "template",
    },
    encoding: "utf8",
  });
}

/**
 * #340: an undersupplied invocation prints its code once. The printer adds
 * `${code}: `, so a message literal that opens with `usage: ` renders the word
 * twice. The table pins one message per command; the assertion is on the whole
 * first line, so a reworded literal fails here rather than drifting silently.
 */
const cases: Array<{ args: string[]; line: string }> = [
  { args: ["capture"], line: "USAGE: latent capture <text>" },
  { args: ["develop"], line: "USAGE: latent develop <fragment-id>" },
  {
    args: ["confirm", "idea_x"],
    line: "USAGE: latent confirm <idea-id> <assumption-id> | --all",
  },
  {
    args: ["decide", "idea_x"],
    line: "USAGE: latent decide <idea-id> <gate-id> <status>",
  },
  {
    args: ["answer", "idea_x"],
    line: "USAGE: latent answer <idea-id> <variable> <value>",
  },
  {
    args: ["eval"],
    line:
      "USAGE: latent eval <validate|replay> <file> | latent eval replay --cases <dir> [--out <path>] [--format md|json] | latent eval report --suite <dir> [--format json|md] | latent eval collisions --labels <file> [--cases <dir>] [--format md|json] | latent eval calibration [--format json|md] | latent eval reconstruction [--days <n>] [--json] | latent eval resurfacing [--json] | latent eval panel export --suite <dir> --out <dir> [--seed <n>] [--run-id <id>] | latent eval panel score --run <run.json> --scores <sheet.jsonl> [--format md|json]",
  },
  {
    args: ["eval", "panel"],
    line:
      "USAGE: latent eval panel export --suite <dir> --out <dir> [--seed <n>] [--run-id <id>] | latent eval panel score --run <run.json> --scores <sheet.jsonl> [--format md|json]",
  },
  { args: ["interview"], line: "USAGE: latent interview <idea-id>" },
  {
    args: ["novelty"],
    line:
      "USAGE: latent novelty check <candidate.json> [--prior <file>] [--blast <tabular>] [--format md|json]",
  },
  {
    args: ["ledger", "export"],
    line: "USAGE: latent ledger export <idea-id> [--format jsonl|md]",
  },
  { args: ["show"], line: "USAGE: latent show <id>" },
  { args: ["memory"], line: "USAGE: latent memory <search|connect|import|export|delete>" },
  {
    args: ["memory", "search"],
    line: "USAGE: latent memory search <query>",
  },
  {
    args: ["memory", "connect"],
    line: "USAGE: latent memory connect <from-id> <to-id> [--depth N]",
  },
  {
    args: ["memory", "import"],
    line: "USAGE: latent memory import <file> [--owner <id>]",
  },
  {
    args: ["memory", "delete"],
    line: "USAGE: latent memory delete <fragment-id> [--mark]",
  },
  { args: ["audit", "retention", "extra"], line: "USAGE: latent audit retention [--json]" },
  {
    args: ["audit", "purge", "extra"],
    line: "USAGE: latent audit purge [--dry-run] [--yes] [--include-evidence] [--json]",
  },
  {
    args: ["audit"],
    line:
      "USAGE: latent audit retention [--json] | latent audit purge [--dry-run] [--yes] [--include-evidence] [--json]",
  },
  { args: ["search"], line: "USAGE: latent search <query>" },
];

for (const { args, line } of cases) {
  test(`\`latent ${args.join(" ")}\` names its usage once`, () => {
    const result = run(args);
    assert.equal(result.status, 1);
    const first = result.stderr.split("\n")[0];
    assert.equal(first, line);
    assert.equal(result.stdout, "");
  });
}

test("a message that never carried the prefix keeps its words", () => {
  const result = run(["answer"]);
  assert.equal(result.status, 1);
  assert.equal(result.stderr.split("\n")[0], "USAGE: missing idea id");
});

test("the --json envelope carries the message once, without the code", () => {
  const result = run(["capture", "--json"]);
  assert.equal(result.status, 1);
  const envelope = JSON.parse(result.stderr) as {
    ok: boolean;
    error: { code: string; message: string };
  };
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, "USAGE");
  assert.equal(envelope.error.message, "latent capture <text>");
});

/**
 * #340: the table pins the commands that exist today. A new message literal that
 * opens with `usage: ` would still render the word twice and pass every row, so
 * the source itself is guarded: the renderer is the only place the prefix
 * belongs, and `PREVIEW_USAGE` is the single deliberate continuation line.
 */
test("the cli source keeps one deliberate `usage: ` literal", () => {
  const source = readFileSync(cli, "utf8");
  const hits = source
    .split("\n")
    .map((line, index) => ({ number: index + 1, line: line.trim() }))
    .filter(({ line }) => line.includes("usage: "))
    .map(({ number, line }) => `${number}: ${line}`);
  assert.equal(
    hits.length,
    1,
    `expected exactly one literal \`usage: \` in the cli, found ${JSON.stringify(hits)}`,
  );
  assert.match(hits[0] ?? "", /latent develop <fragment-id> --preview/);
});
