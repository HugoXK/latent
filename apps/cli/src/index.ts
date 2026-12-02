#!/usr/bin/env node
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  ApplicationNotFoundError,
  ApplicationValidationError,
  BiosafetyError,
  BriefValidationError,
  ConstraintAnswerError,
  ConstraintError,
  SpecValidationError,
  GateError,
  TransitionError,
  screenBiosafety,
  createApplication,
  compileSpec,
  createConstraintState,
  exportBriefHtml,
  findQuestion,
  questionKind,
  renderBriefMarkdown,
  renderReplayMarkdown,
  renderSpecMarkdown,
  runReplayCase,
  validateReplayCase,
} from "@latent/core";
import type {
  Claim,
  Idea,
  MemoryNodeType,
  QuestionDefinition,
  ReplayCase,
} from "@latent/core";
import {
  ModelReconstructor,
  PROMPT_FIELDS,
  reconstructorFromEnv,
} from "@latent/adapters";
import { Store, auditRetentionDays } from "@latent/store";
import { igem } from "@latent/vertical-igem";

// "verify" is still accepted so existing invocations parse; `brief` verifies the
// evidence unconditionally, so the flag no longer changes the result.
const BOOLEAN_FLAGS = new Set([
  "all",
  "json",
  "refute",
  "help",
  "mark",
  "verify",
  "dry-run",
  "yes",
  "include-evidence",
  "preview",
]);

/** Flags a command may repeat; the parser collects them instead of overwriting.
 * `--exclude` is the only one: `develop --preview --exclude a --exclude b` must
 * carry both fields, and a map would keep only the last. */
const REPEATABLE_FLAGS = new Set(["exclude"]);

// `--json` and `--help` are accepted before the command as well as after it.
const GLOBAL_FLAGS: readonly string[] = ["json", "help"];

/**
 * The flags each command declares, keyed by the name the command line reports.
 * A command missing from this table declares no flags beyond the globals, so a
 * typo (`--dry-runn`, `--bsl` on `capture`) is a refusal instead of a flag that
 * is silently swallowed.
 */
const COMMAND_FLAGS: Record<string, readonly string[]> = {
  capture: [],
  develop: ["bsl", "preview", "exclude"],
  confirm: ["all", "refute"],
  decide: ["all", "reason"],
  ask: [],
  answer: [],
  constraints: [],
  brief: ["format", "verify"],
  spec: ["format"],
  ledger: [],
  "ledger export": ["format"],
  show: [],
  eval: [],
  "eval validate": [],
  "eval replay": ["format"],
  memory: [],
  "memory search": ["owner"],
  "memory connect": ["owner", "depth"],
  "memory export": ["owner"],
  "memory delete": ["owner", "mark"],
  audit: [],
  "audit retention": [],
  "audit purge": ["dry-run", "yes", "include-evidence"],
  help: [],
};

// A command whose second word is a subcommand: `memory search` and `memory`
// share one dispatch case, so the flag table needs both names.
const GROUPED_COMMANDS = new Set(["memory", "eval", "ledger", "audit"]);

interface Parsed {
  positionals: string[];
  flags: Record<string, string | boolean>;
  /** Repeated flags, in command-line order (`--exclude a --exclude b`). */
  repeated: Record<string, string[]>;
}

// Set once the command line is parsed, so the top-level error handler can emit
// the same machine-readable shape the API returns for a biosafety refusal.
let jsonOutput = false;

function parseArgs(args: string[]): Parsed {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const repeated: Record<string, string[]> = {};
  let literal = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (literal) {
      // After `--` nothing is a flag: `capture -- --json` stores the two dashes.
      positionals.push(arg);
      continue;
    }
    if (arg === "--") {
      literal = true;
      continue;
    }
    if (arg === "-h") {
      flags.help = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const at = body.indexOf("=");
      const key = at === -1 ? body : body.slice(0, at);
      if (key === "") {
        throw new CliError('empty flag name\nrun "latent help"', 1);
      }
      if (at !== -1) {
        const value = body.slice(at + 1);
        if (REPEATABLE_FLAGS.has(key)) {
          (repeated[key] ??= []).push(value);
          continue;
        }
        if (!BOOLEAN_FLAGS.has(key)) {
          flags[key] = value;
          continue;
        }
        if (value !== "true" && value !== "false") {
          throw new CliError(`--${key} takes true or false, got "${value}"`, 1);
        }
        flags[key] = value === "true";
        continue;
      }
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
        continue;
      }
      const next = args[i + 1];
      if (REPEATABLE_FLAGS.has(key)) {
        if (next === undefined || next.startsWith("--") || next === "-h") {
          throw new CliError(`--${key} needs a value`, 1);
        }
        (repeated[key] ??= []).push(next);
        i += 1;
        continue;
      }
      if (next !== undefined && !next.startsWith("--") && next !== "-h") {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
      continue;
    }
    if (arg.startsWith("-") && arg !== "-") {
      throw new CliError(`unknown option: ${arg}\nrun "latent help"`, 1);
    }
    positionals.push(arg);
  }
  return { positionals, flags, repeated };
}

class CliError extends Error {
  readonly code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.name = "CliError";
    this.code = code;
  }
}

function openStore(): Store {
  const dbPath = process.env.LATENT_DB_PATH ?? "data/runtime/latent.sqlite";
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(resolve(dbPath)), { recursive: true });
  }
  return new Store(dbPath);
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function commandLabel(command: string, positionals: string[]): string {
  if (!GROUPED_COMMANDS.has(command)) return command;
  const sub = positionals[0];
  return sub === undefined ? command : `${command} ${sub}`;
}

/**
 * Rejects any flag the command does not declare. `parseArgs` accepts every `--x`
 * (and swallows the next token as its value), so without this a typo like
 * `--dyr-run` would be silently dropped, and a command that deletes for real
 * would act while the operator believed otherwise.
 */
function parseTeamBsl(flags: Record<string, string | boolean>): number | undefined {
  if (flags.bsl === undefined) return undefined;
  const teamBsl = Number(flags.bsl);
  if (!Number.isInteger(teamBsl) || teamBsl < 1 || teamBsl > 4) {
    throw new CliError("--bsl must be an integer from 1 to 4", 1);
  }
  return teamBsl;
}

function validateFlags(
  label: string,
  flags: Record<string, string | boolean>,
  repeated: Record<string, string[]>,
): void {
  const base = label.split(" ")[0] ?? label;
  const declared = COMMAND_FLAGS[label] ?? COMMAND_FLAGS[base] ?? [];
  for (const key of Object.keys(flags)) {
    if (GLOBAL_FLAGS.includes(key)) continue;
    if (!declared.includes(key)) {
      throw new CliError(`unknown flag: --${key}\nrun "latent help"`, 1);
    }
  }
  // A repeated flag is still a flag: `latent capture --exclude id` must be a
  // refusal, not a value nobody reads.
  for (const key of Object.keys(repeated)) {
    if (!declared.includes(key)) {
      throw new CliError(`unknown flag: --${key}\nrun "latent help"`, 1);
    }
  }
}

function escapeTableCell(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");
}

function renderLedgerMarkdown(claims: Claim[]): string {
  const rows = claims.map(
    (claim) =>
      `| ${claim.id} | ${claim.status} | ${claim.confidence.toFixed(2)} | ${escapeTableCell(claim.text)} |`,
  );
  return [
    "| Claim | Status | Confidence | Text |",
    "|---|---|---|---|",
    ...rows,
  ].join("\n");
}

function requireIdea(store: Store, id: string | undefined): Idea {
  if (!id) throw new CliError("missing idea id", 1);
  const idea = store.getIdea(id);
  if (!idea) throw new CliError(`idea not found: ${id}`, 2);
  return idea;
}

function nodeTypeFromId(id: string): MemoryNodeType {
  if (id.startsWith("frg_")) return "fragment";
  if (id.startsWith("idea_")) return "idea";
  if (id.startsWith("clm_")) return "claim";
  if (id.startsWith("gate_")) return "gate";
  if (id.startsWith("outcome_")) return "outcome";
  throw new CliError(`cannot infer a node type from id: ${id}`, 1);
}

function parseOptionValue(
  question: QuestionDefinition | null,
  raw: string,
): unknown {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (question) {
    const byValue = question.options.find((o) => String(o.value) === trimmed);
    if (byValue) return byValue.value;
    const byLabel = question.options.find(
      (o) => o.label.toLowerCase() === trimmed.toLowerCase(),
    );
    if (byLabel) return byLabel.value;
  }
  const numeric = Number(trimmed);
  if (trimmed !== "" && !Number.isNaN(numeric)) return numeric;
  return trimmed;
}

function parseAnswerValues(
  question: QuestionDefinition | null,
  raws: string[],
): unknown {
  const kind = question ? questionKind(question) : "single";
  if (kind === "text") {
    const value = raws.join(" ").trim();
    if (value === "") {
      throw new CliError("text answer must not be empty", 1);
    }
    return value;
  }
  if (kind === "multi") {
    const values = raws
      .flatMap((raw) => raw.split(","))
      .map((raw) => raw.trim())
      .filter((raw) => raw !== "")
      .map((raw) => parseOptionValue(question, raw));
    if (values.length === 0) {
      throw new CliError("multi answer needs at least one value", 1);
    }
    return Array.from(new Set(values));
  }
  const raw = raws.join(" ").trim();
  if (raw === "") throw new CliError("answer must not be empty", 1);
  return parseOptionValue(question, raw);
}

const PREVIEW_USAGE =
  "usage: latent develop <fragment-id> --preview [--exclude <field>]... [--bsl <1-4>]";

const HELP = `latent — capture a fragment, develop it, decide the gates, compile a brief

Usage:
  latent capture <text>                       capture a text fragment
  latent develop <fragment-id>                reconstruct into hypotheses + gates
  latent develop <fragment-id> --preview      show the exact bytes a send would carry
  latent ask <idea-id>                        the next highest-information question
  latent answer <idea-id> <var> <value>       answer one constraint (human)
  latent constraints <idea-id>                show the constraint state
  latent confirm <idea-id> <assumption-id>    confirm one assumption (human)
  latent confirm <idea-id> --all [--refute]   confirm/refute every assumption (human)
  latent decide <idea-id> --all <status>      decide every gate (human)
  latent decide <idea-id> <gate-id> <status>  decide one gate (human)
  latent brief <idea-id> [--format md|json|html]  compile a brief (verifies evidence; fails if blocked)
  latent spec <idea-id> [--format md|json]            compile an implementation spec
  latent ledger export <idea-id> [--format jsonl|md]   export the claim ledger
  latent eval validate <file>                 validate a replay case
  latent eval replay <file> [--format md]     run the replay harness
  latent memory search <query>                search fragments and ideas
  latent memory connect <from-id> <to-id>     explain why two nodes are connected
  latent memory export [--owner <id>]         export the owner's memory graph
  latent memory delete <fragment-id> [--mark] delete a fragment (blocks if referenced)
  latent audit retention [--json]             report the audit-event retention window (JSON output)
  latent audit purge [--dry-run] [--yes] [--include-evidence] [--json]
                                              delete events past the window and their outbox rows
  latent show <id>                            show a fragment, idea or brief
  latent help                                 this text

Global flags (accepted before or after the command):
  --json            print one JSON envelope on stdout; a refusal is an envelope on stderr
  -h, --help        print this text and exit 0
  --                stop flag parsing; everything after it is positional

Status: pass | fail | unknown | waive

Environment:
  LATENT_DB_PATH   SQLite path (default: data/runtime/latent.sqlite)
  LATENT_AUDIT_RETENTION_DAYS  audit-event window in days (default: 90)
`;

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2));
  const [command, ...positionals] = parsed.positionals;
  const { flags, repeated } = parsed;
  jsonOutput = flags.json === true;

  // Validate before the help return: `latent --nope` used to print the banner
  // and exit 0, so a typo looked like a successful run (`#186`). With no command
  // there is nothing that declares a flag but the global ones.
  validateFlags(
    !command || command === "help" ? "" : commandLabel(command, positionals),
    flags,
    repeated,
  );

  if (!command || command === "help" || flags.help === true) {
    console.log(HELP);
    return 0;
  }

  const store = openStore();
  // One object is the meter, the event sink and the budget guard: the same
  // rows the spend cap reads are the rows the operator can query later.
  const reconstructor = reconstructorFromEnv(process.env, {
    meter: store,
    events: store,
    budget: store,
  });
  const app = createApplication({ store, reconstructor, vertical: igem });

  try {
    switch (command) {
      case "capture": {
        const content = positionals.join(" ").trim();
        if (!content) throw new CliError("usage: latent capture <text>", 1);
        const fragment = app.capture(content, { source: "cli" });
        print({ id: fragment.id, status: "captured" });
        return 0;
      }

      case "develop": {
        const fragmentId = positionals[0];
        if (!fragmentId) throw new CliError("usage: latent develop <fragment-id>", 1);
        if (flags.preview === true) {
          const excludes = repeated.exclude ?? [];
          const known = new Set<string>(PROMPT_FIELDS);
          for (const name of excludes) {
            if (!known.has(name)) {
              throw new CliError(
                `unknown --exclude field: ${name}\nexpected one of ${PROMPT_FIELDS.join(", ")}`,
                1,
              );
            }
          }
          const fragment = store.getFragment(fragmentId);
          if (!fragment) throw new CliError(`fragment not found: ${fragmentId}`, 1);
          // The preview shows the exact bytes a send would carry, so it must pass
          // the same admission decision the send does, through the same core
          // seam. Skipping the write must not skip the screen: a refused
          // fragment never reaches a provider, and its text must not come back
          // out of `--preview` (#318). `--bsl` means the same thing on both
          // paths, or the two can drift apart in opposite directions.
          const previewAt = new Date().toISOString();
          const previewConstraints = createConstraintState(igem.id, igem.questions, previewAt);
          screenBiosafety(fragment, previewConstraints, parseTeamBsl(flags));
          if (!(reconstructor instanceof ModelReconstructor)) {
            throw new CliError(
              "--preview needs a model provider: LATENT_RECONSTRUCTOR=template has no request bytes to show",
              1,
            );
          }
          print(
            reconstructor.preview(
              {
                fragment,
                verticalId: igem.id,
                constraints: previewConstraints,
                now: previewAt,
              },
              { exclude: excludes },
            ),
          );
          return 0;
        }
        // `--exclude` is a preview flag. Dropping it here would let a caller
        // believe the fragment was excluded while the send still carried every
        // field, so say so instead of quietly ignoring it (#282 review).
        if ((repeated.exclude ?? []).length > 0) {
          throw new CliError(`--exclude only applies to --preview\n${PREVIEW_USAGE}`, 1);
        }
        const teamBsl = parseTeamBsl(flags);
        const result = await app.develop(fragmentId, { teamBsl });
        const first = app.nextQuestion(result.idea.id).question;
        print({
          id: result.idea.id,
          status: result.idea.status,
          hypotheses: result.idea.hypotheses.map((h) => ({
            id: h.id,
            variant: h.variant,
          })),
          assumptions: result.idea.assumptions.map((a) => ({
            id: a.id,
            risk: a.risk,
            status: a.status,
          })),
          questions: result.idea.open_questions?.map((q) => q.question) ?? [],
          blocking: result.constraint.blocking_unknowns,
          first_question: first,
          gates: result.gates.map((g) => ({ id: g.id, name: g.name, status: g.status })),
        });
        return 0;
      }

      case "confirm": {
        const ideaId = positionals[0];
        if (!ideaId) throw new CliError("missing idea id", 1);
        const refute = flags.refute === true;
        const all = flags.all === true;
        const target = positionals[1];

        if (!all && !target) {
          throw new CliError("usage: latent confirm <idea-id> <assumption-id> | --all", 1);
        }

        const updated: Idea = all
          ? app.decideAssumptions(ideaId, { refute, all: true })
          : app.decideAssumption(ideaId, target as string, { refute });
        if (all) {
          console.error(
            "warning: every assumption was confirmed by a human without new evidence; this is recorded in the audit log.",
          );
        }
        print({
          id: updated.id,
          assumptions: updated.assumptions.map((a) => ({
            id: a.id,
            status: a.status,
          })),
        });
        return 0;
      }

      case "decide": {
        const ideaId = positionals[0];
        if (!ideaId) throw new CliError("missing idea id", 1);
        const all = flags.all === true;
        const gateId = all ? null : positionals[1];
        const rawStatus = positionals[all ? 1 : 2] ?? "";
        const reason = typeof flags.reason === "string" ? flags.reason : null;

        if (!all && !gateId) {
          throw new CliError("usage: latent decide <idea-id> <gate-id> <status>", 1);
        }

        const updated = all
          ? app.decideGates(ideaId, rawStatus, { reason })
          : [app.decideGate(ideaId, gateId as string, rawStatus, { reason })];
        print({
          id: ideaId,
          gates: updated.map((g) => ({
            id: g.id,
            name: g.name,
            status: g.status,
            decided_by: g.decided_by,
          })),
        });
        return 0;
      }

      case "ask": {
        const view = app.nextQuestion(positionals[0] ?? "");
        print({
          idea_id: view.idea_id,
          ready: view.ready,
          blocking: view.blocking,
          question: view.question,
        });
        return 0;
      }

      case "answer": {
        const ideaId = positionals[0];
        if (!ideaId) throw new CliError("missing idea id", 1);
        const variable = positionals[1];
        const raws = positionals.slice(2);
        if (!variable || raws.length === 0) {
          throw new CliError(
            "usage: latent answer <idea-id> <variable> <value>",
            1,
          );
        }
        const question = findQuestion(igem.questions, variable);
        const value = parseAnswerValues(question, raws);
        const view = app.answerConstraint(ideaId, variable, value, 1);
        print({
          idea_id: view.idea_id,
          variable: view.variable,
          value: view.value,
          blocking: view.blocking,
          next_question: view.question,
        });
        return 0;
      }

      case "constraints": {
        const view = app.nextQuestion(positionals[0] ?? "");
        print({
          idea_id: view.idea_id,
          state: view.state,
          blocking: view.blocking,
          next_question: view.question,
        });
        return 0;
      }

      case "brief": {
        const ideaId = positionals[0];
        if (!ideaId) throw new CliError("missing idea id", 1);
        const brief = await app.compileBrief(ideaId);

        if (flags.format === "json") {
          print(brief);
        } else if (flags.format === "html") {
          console.log(exportBriefHtml(brief));
        } else {
          console.log(renderBriefMarkdown(brief));
        }
        return 0;
      }

      case "eval": {
        const sub = positionals[0];
        const file = positionals[1];
        if ((sub !== "validate" && sub !== "replay") || !file) {
          throw new CliError("usage: latent eval <validate|replay> <file>", 1);
        }
        let raw: string;
        try {
          raw = readFileSync(resolve(file), "utf8");
        } catch {
          throw new CliError(`replay case not found: ${file}`, 2);
        }
        let value: unknown;
        try {
          value = JSON.parse(raw) as unknown;
        } catch {
          throw new CliError(`replay case is not valid JSON: ${file}`, 1);
        }
        const issues = validateReplayCase(value);
        if (issues.length > 0) {
          print({ ok: false, issues });
          return 1;
        }
        const replay = value as ReplayCase;
        if (sub === "validate") {
          print({
            ok: true,
            id: replay.metadata.id,
            illustrative: replay.metadata.illustrative,
            temporal_cutoff: replay.metadata.temporal_cutoff,
          });
          return 0;
        }
        const result = await runReplayCase({
          case: replay,
          vertical: igem,
          reconstructor,
        });
        if (flags.format === "md") {
          console.log(renderReplayMarkdown(result));
        } else {
          print(result);
        }
        return 0;
      }

      case "spec": {
        const idea = requireIdea(store, positionals[0]);
        const claims = store.listClaims(idea.id);
        const gates = store.listGates(idea.id);
        const spec = compileSpec({ idea, claims, gates });
        if (flags.format === "json") {
          print(spec);
        } else {
          console.log(renderSpecMarkdown(spec));
        }
        return 0;
      }

      case "ledger": {
        const sub = positionals[0];
        const ideaId = positionals[1];
        if (sub !== "export" || !ideaId) {
          throw new CliError(
            "usage: latent ledger export <idea-id> [--format jsonl|md]",
            1,
          );
        }
        const idea = requireIdea(store, ideaId);
        const claims = store.listClaims(idea.id);
        if (flags.format === "md") {
          console.log(renderLedgerMarkdown(claims));
        } else {
          for (const claim of claims) console.log(JSON.stringify(claim));
        }
        return 0;
      }

      case "show": {
        const id = positionals[0];
        if (!id) throw new CliError("usage: latent show <id>", 1);
        if (id.startsWith("frg_")) {
          const fragment = store.getFragment(id);
          if (!fragment) throw new CliError(`fragment not found: ${id}`, 2);
          print(fragment);
          return 0;
        }
        if (id.startsWith("brf_")) {
          const brief = store.getBrief(id);
          if (!brief) throw new CliError(`brief not found: ${id}`, 2);
          print(brief);
          return 0;
        }
        const idea = requireIdea(store, id);
        print({
          idea,
          claims: store.listClaims(idea.id),
          gates: store.listGates(idea.id),
          brief: store.getBriefByIdea(idea.id),
        });
        return 0;
      }

      case "memory": {
        const sub = positionals[0];
        // `--owner` is opt-in: without it memory search keeps the library's
        // unscoped local mode, so a fresh fragment with no edge is still found.
        const ownerFlag =
          typeof flags.owner === "string" ? flags.owner : undefined;
        const ownerId = ownerFlag ?? "local";
        if (sub === "search") {
          const query = positionals.slice(1).join(" ").trim();
          if (!query) throw new CliError("usage: latent memory search <query>", 1);
          const hits = store.searchMemory(
            query,
            ownerFlag === undefined ? {} : { ownerId: ownerFlag },
          );
          print({ owner_id: ownerId, hits });
          return 0;
        }
        if (sub === "connect") {
          const fromId = positionals[1];
          const toId = positionals[2];
          if (!fromId || !toId) {
            throw new CliError(
              "usage: latent memory connect <from-id> <to-id> [--depth N]",
              1,
            );
          }
          const rawDepth = typeof flags.depth === "string" ? Number(flags.depth) : 3;
          const depth = Number.isFinite(rawDepth) ? rawDepth : 3;
          print(
            store.connectionExplanation(
              { type: nodeTypeFromId(fromId), id: fromId },
              { type: nodeTypeFromId(toId), id: toId },
              { ownerId, maxDepth: depth },
            ),
          );
          return 0;
        }
        if (sub === "export") {
          print(store.exportMemory({ ownerId }));
          return 0;
        }
        if (sub === "delete") {
          const fragmentId = positionals[1];
          if (!fragmentId) {
            throw new CliError("usage: latent memory delete <fragment-id> [--mark]", 1);
          }
          const result = store.deleteFragment(fragmentId, {
            ownerId,
            policy: flags.mark === true ? "mark" : "block",
          });
          print(result);
          return result.deleted ? 0 : 1;
        }
        throw new CliError("usage: latent memory <search|connect|export|delete>", 1);
      }

      case "audit": {
        const sub = positionals[0];
        // The window is read in one place (the store package) so the CLI cannot
        // disagree with itself about what "90 days" means.
        const { windowDays, configured } = auditRetentionDays(process.env);
        if (sub === "retention") {
          const usage = "usage: latent audit retention [--json]";
          if (positionals.length > 1) {
            throw new CliError(`${usage}\nunexpected argument: ${positionals[1]}`, 1);
          }
          // JSON is the only shape; `--json` is accepted so a caller can say what
          // it wants, not because there is a human table to switch away from.
          print(store.auditRetention({ windowDays, configured }));
          return 0;
        }
        if (sub === "purge") {
          const usage =
            "usage: latent audit purge [--dry-run] [--yes] [--include-evidence] [--json]";
          if (positionals.length > 1) {
            throw new CliError(`${usage}\nunexpected argument: ${positionals[1]}`, 1);
          }
          const dryRun = flags["dry-run"] === true;
          // A purge cannot be undone, so the confirmation is a flag and not a
          // prompt: an operator scripting the deletion has to say `--yes` out
          // loud, and `--dry-run` is the way to look first.
          if (!dryRun && flags.yes !== true) {
            throw new CliError(
              `refusing to purge audit events without --yes\n` +
                `run "latent audit purge --dry-run" first, then repeat with --yes\n${usage}`,
              1,
            );
          }
          print(
            store.purgeAuditEvents({
              windowDays,
              dryRun,
              includeEvidence: flags["include-evidence"] === true,
            }),
          );
          return 0;
        }
        throw new CliError(
          "usage: latent audit retention [--json] | latent audit purge [--dry-run] [--yes] [--include-evidence] [--json]",
          1,
        );
      }

      default:
        throw new CliError(`unknown command: ${command}\n\n${HELP}`, 1);
    }
  } finally {
    store.close();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    if (error instanceof BriefValidationError) {
      console.error("brief blocked:");
      for (const issue of error.issues) console.error(`  - ${issue}`);
      process.exit(3);
    }
    if (error instanceof SpecValidationError) {
      console.error("spec blocked:");
      for (const issue of error.issues) console.error(`  - ${issue}`);
      process.exit(3);
    }
    if (error instanceof ConstraintError) {
      console.error("blocking constraints:");
      for (const variable of error.variables) console.error(`  - ${variable}`);
      process.exit(3);
    }
    if (error instanceof ConstraintAnswerError) {
      console.error(error.message);
      process.exit(1);
    }
    if (error instanceof TransitionError) {
      console.error(`${error.code}: ${error.message}`);
      process.exit(3);
    }
    if (error instanceof GateError) {
      console.error(`${error.code}: ${error.message}`);
      process.exit(3);
    }
    if (error instanceof BiosafetyError) {
      // Exit 1 is the shipped contract; the code is what a script keys on.
      // The matched term and the fragment text never reach stderr.
      if (jsonOutput) {
        console.error(
          JSON.stringify({
            error: {
              code: error.code,
              message: error.message,
              details: {
                category: error.verdict.category,
                bsl: error.verdict.bsl,
              },
            },
          }),
        );
      } else {
        console.error(`${error.code}: ${error.verdict.category}`);
      }
      process.exit(1);
    }
    if (error instanceof ApplicationNotFoundError) {
      console.error(error.message);
      process.exit(2);
    }
    if (error instanceof ApplicationValidationError) {
      console.error(error.message);
      process.exit(1);
    }
    if (error instanceof CliError) {
      console.error(error.message);
      process.exit(error.code);
    }
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
