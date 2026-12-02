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
  createApplication,
  compileSpec,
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
import { reconstructorFromEnv } from "@latent/adapters";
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
]);

/**
 * Stable failure codes: the string a script keys on, where the exit number only
 * says which family it belongs to. `EXIT_BY_CODE` is the single mapping from one
 * to the other — `docs/api.md` lists the same table, and a code that is not in
 * it cannot be produced.
 */
type CliCode =
  | "USAGE"
  | "UNKNOWN_FLAG"
  | "UNKNOWN_COMMAND"
  | "INVALID_JSON"
  | "INVALID_ANSWER"
  | "INVALID_REPLAY_CASE"
  | "BIOSAFETY_BLOCKED"
  | "FRAGMENT_IN_USE"
  | "NOT_FOUND"
  | "GATE_BLOCKED"
  | "CONSTRAINT_BLOCKED"
  | "SPEC_BLOCKED"
  | "BRIEF_BLOCKED";

const EXIT_BY_CODE: Record<CliCode, number> = {
  USAGE: 1,
  UNKNOWN_FLAG: 1,
  UNKNOWN_COMMAND: 1,
  INVALID_JSON: 1,
  INVALID_ANSWER: 1,
  INVALID_REPLAY_CASE: 1,
  BIOSAFETY_BLOCKED: 1,
  FRAGMENT_IN_USE: 1,
  NOT_FOUND: 2,
  GATE_BLOCKED: 3,
  CONSTRAINT_BLOCKED: 3,
  SPEC_BLOCKED: 3,
  BRIEF_BLOCKED: 3,
};

// `--json` and `--help` are accepted before the command as well as after it.
const GLOBAL_FLAGS: readonly string[] = ["json", "help"];

/**
 * The flags each command declares, keyed by the name the success envelope
 * reports. A command missing from this table declares no flags beyond the
 * globals, so a typo (`--dry-runn`, `--bsl` on `capture`) is a refusal instead
 * of a flag that is silently swallowed.
 */
const COMMAND_FLAGS: Record<string, readonly string[]> = {
  capture: [],
  develop: ["bsl"],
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

const GROUPED_COMMANDS = new Set(["memory", "eval", "ledger", "audit"]);

interface Parsed {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

// Set once the command line is parsed, so the top-level handler can name the
// command in the failure envelope even when dispatch never ran.
let commandName = "";
let jsonOutput = false;

class CliError extends Error {
  readonly code: CliCode;
  readonly details: unknown;
  constructor(message: string, code: CliCode = "USAGE", details?: unknown) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.details = details;
  }
}

function parseArgs(args: string[]): Parsed {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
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
        throw new CliError('empty flag name\nrun "latent help"', "UNKNOWN_FLAG");
      }
      if (at !== -1) {
        const value = body.slice(at + 1);
        if (!BOOLEAN_FLAGS.has(key)) {
          flags[key] = value;
          continue;
        }
        if (value !== "true" && value !== "false") {
          throw new CliError(
            `--${key} takes true or false, got "${value}"`,
            "USAGE",
          );
        }
        flags[key] = value === "true";
        continue;
      }
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
        continue;
      }
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("--") && next !== "-h") {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
      continue;
    }
    if (arg.startsWith("-") && arg !== "-") {
      throw new CliError(`unknown option: ${arg}\nrun "latent help"`, "UNKNOWN_FLAG");
    }
    positionals.push(arg);
  }
  return { positionals, flags };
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

/**
 * The one success shape: `{ok:true, command, data}`. Commands that emit a
 * document (`brief`, `spec`, `ledger export`, `eval replay --format md`) print
 * that document instead, because a Markdown brief wrapped in an envelope is not
 * a document any more.
 */
function emit(data: unknown): void {
  print({ ok: true, command: commandName, data });
}

function commandLabel(command: string, positionals: string[]): string {
  if (!GROUPED_COMMANDS.has(command)) return command;
  const sub = positionals[0];
  return sub === undefined ? command : `${command} ${sub}`;
}

/**
 * Rejects any flag the command does not declare. Without it a typo like
 * `--dyr-run` would be silently dropped, and a command that deletes for real
 * would act while the operator believed otherwise.
 */
function validateFlags(
  label: string,
  flags: Record<string, string | boolean>,
): void {
  const base = label.split(" ")[0] ?? label;
  const declared = COMMAND_FLAGS[label] ?? COMMAND_FLAGS[base] ?? [];
  for (const key of Object.keys(flags)) {
    if (GLOBAL_FLAGS.includes(key)) continue;
    if (!declared.includes(key)) {
      throw new CliError(`unknown flag: --${key}\nrun "latent help"`, "UNKNOWN_FLAG");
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
  if (!id) throw new CliError("missing idea id");
  const idea = store.getIdea(id);
  if (!idea) throw new CliError(`idea not found: ${id}`, "NOT_FOUND");
  return idea;
}

function nodeTypeFromId(id: string): MemoryNodeType {
  if (id.startsWith("frg_")) return "fragment";
  if (id.startsWith("idea_")) return "idea";
  if (id.startsWith("clm_")) return "claim";
  if (id.startsWith("gate_")) return "gate";
  if (id.startsWith("outcome_")) return "outcome";
  throw new CliError(`cannot infer a node type from id: ${id}`);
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
      throw new CliError("text answer must not be empty");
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
      throw new CliError("multi answer needs at least one value");
    }
    return Array.from(new Set(values));
  }
  const raw = raws.join(" ").trim();
  if (raw === "") throw new CliError("answer must not be empty");
  return parseOptionValue(question, raw);
}

const HELP = `latent — capture a fragment, develop it, decide the gates, compile a brief

Usage:
  latent capture <text>                       capture a text fragment
  latent develop <fragment-id>                reconstruct into hypotheses + gates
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

Exit codes:
  0 success | 1 usage, unknown flag/command, invalid JSON or answer
  2 not found | 3 blocked (biosafety, gate, constraint, spec, brief)

Status: pass | fail | unknown | waive

Environment:
  LATENT_DB_PATH   SQLite path (default: data/runtime/latent.sqlite)
  LATENT_AUDIT_RETENTION_DAYS  audit-event window in days (default: 90)
`;

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2));
  const [command, ...positionals] = parsed.positionals;
  const { flags } = parsed;
  jsonOutput = flags.json === true;

  // Validate before the help return: `latent --nope` used to print the banner
  // and exit 0, so a typo looked like a successful run (`#186`). With no command
  // there is nothing that declares a flag but the global ones.
  validateFlags(
    !command || command === "help" ? "" : commandLabel(command, positionals),
    flags,
  );

  if (!command || command === "help" || flags.help === true) {
    console.log(HELP);
    return 0;
  }

  commandName = commandLabel(command, positionals);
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
        if (!content) throw new CliError("usage: latent capture <text>");
        const fragment = app.capture(content, { source: "cli" });
        emit({ id: fragment.id, status: "captured" });
        return 0;
      }

      case "develop": {
        const fragmentId = positionals[0];
        if (!fragmentId) throw new CliError("usage: latent develop <fragment-id>");
        let teamBsl: number | undefined;
        if (flags.bsl !== undefined) {
          teamBsl = Number(flags.bsl);
          if (!Number.isInteger(teamBsl) || teamBsl < 1 || teamBsl > 4) {
            throw new CliError("--bsl must be an integer from 1 to 4");
          }
        }
        const result = await app.develop(fragmentId, { teamBsl });
        const first = app.nextQuestion(result.idea.id).question;
        emit({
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
        if (!ideaId) throw new CliError("missing idea id");
        const refute = flags.refute === true;
        const all = flags.all === true;
        const target = positionals[1];

        if (!all && !target) {
          throw new CliError("usage: latent confirm <idea-id> <assumption-id> | --all");
        }

        const updated: Idea = all
          ? app.decideAssumptions(ideaId, { refute, all: true })
          : app.decideAssumption(ideaId, target as string, { refute });
        if (all) {
          console.error(
            "warning: every assumption was confirmed by a human without new evidence; this is recorded in the audit log.",
          );
        }
        emit({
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
        if (!ideaId) throw new CliError("missing idea id");
        const all = flags.all === true;
        const gateId = all ? null : positionals[1];
        const rawStatus = positionals[all ? 1 : 2] ?? "";
        const reason = typeof flags.reason === "string" ? flags.reason : null;

        if (!all && !gateId) {
          throw new CliError("usage: latent decide <idea-id> <gate-id> <status>");
        }

        const updated = all
          ? app.decideGates(ideaId, rawStatus, { reason })
          : [app.decideGate(ideaId, gateId as string, rawStatus, { reason })];
        emit({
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
        emit({
          idea_id: view.idea_id,
          ready: view.ready,
          blocking: view.blocking,
          question: view.question,
        });
        return 0;
      }

      case "answer": {
        const ideaId = positionals[0];
        if (!ideaId) throw new CliError("missing idea id");
        const variable = positionals[1];
        const raws = positionals.slice(2);
        if (!variable || raws.length === 0) {
          throw new CliError(
            "usage: latent answer <idea-id> <variable> <value>",
          );
        }
        const question = findQuestion(igem.questions, variable);
        const value = parseAnswerValues(question, raws);
        const view = app.answerConstraint(ideaId, variable, value, 1);
        emit({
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
        emit({
          idea_id: view.idea_id,
          state: view.state,
          blocking: view.blocking,
          next_question: view.question,
        });
        return 0;
      }

      case "brief": {
        const ideaId = positionals[0];
        if (!ideaId) throw new CliError("missing idea id");
        const brief = await app.compileBrief(ideaId);

        // `--format` names a document, and the document is printed as one.
        // `--json` without a format asks for the envelope; the default stays
        // Markdown, so a wrapped brief cannot be mistaken for a blank one.
        const format = typeof flags.format === "string" ? flags.format : undefined;
        if (format !== undefined && !["md", "json", "html"].includes(format)) {
          throw new CliError(
            `--format must be one of md, json, html, got "${format}"`,
          );
        }
        if (format === "json") {
          print(brief);
        } else if (format === "html") {
          console.log(exportBriefHtml(brief));
        } else if (format === undefined && jsonOutput) {
          emit(brief);
        } else {
          console.log(renderBriefMarkdown(brief));
        }
        return 0;
      }

      case "eval": {
        const sub = positionals[0];
        const file = positionals[1];
        if ((sub !== "validate" && sub !== "replay") || !file) {
          throw new CliError("usage: latent eval <validate|replay> <file>");
        }
        let raw: string;
        try {
          raw = readFileSync(resolve(file), "utf8");
        } catch {
          throw new CliError(`replay case not found: ${file}`, "NOT_FOUND");
        }
        let value: unknown;
        try {
          value = JSON.parse(raw) as unknown;
        } catch {
          throw new CliError(`replay case is not valid JSON: ${file}`);
        }
        const issues = validateReplayCase(value);
        if (issues.length > 0) {
          throw new CliError(
            `replay case is invalid:\n${issues.map((issue) => `  - ${issue}`).join("\n")}`,
            "INVALID_REPLAY_CASE",
            { issues },
          );
        }
        const replay = value as ReplayCase;
        if (sub === "validate") {
          emit({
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
          emit(result);
        }
        return 0;
      }

      case "spec": {
        const idea = requireIdea(store, positionals[0]);
        const claims = store.listClaims(idea.id);
        const gates = store.listGates(idea.id);
        const spec = compileSpec({ idea, claims, gates });
        const format = typeof flags.format === "string" ? flags.format : undefined;
        if (format !== undefined && !["md", "json"].includes(format)) {
          throw new CliError(`--format must be one of md, json, got "${format}"`);
        }
        if (format === "json") {
          print(spec);
        } else if (format === undefined && jsonOutput) {
          emit(spec);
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
          );
        }
        const idea = requireIdea(store, ideaId);
        const claims = store.listClaims(idea.id);
        const format = typeof flags.format === "string" ? flags.format : undefined;
        if (format !== undefined && !["jsonl", "md"].includes(format)) {
          throw new CliError(
            `--format must be one of jsonl, md, got "${format}"`,
          );
        }
        if (format === "md") {
          console.log(renderLedgerMarkdown(claims));
        } else if (format === "jsonl" || !jsonOutput) {
          // JSONL stays the default document; `--json` asks for the envelope.
          for (const claim of claims) console.log(JSON.stringify(claim));
        } else {
          emit({ claims });
        }
        return 0;
      }

      case "show": {
        const id = positionals[0];
        if (!id) throw new CliError("usage: latent show <id>");
        if (id.startsWith("frg_")) {
          const fragment = store.getFragment(id);
          if (!fragment) throw new CliError(`fragment not found: ${id}`, "NOT_FOUND");
          emit(fragment);
          return 0;
        }
        if (id.startsWith("brf_")) {
          const brief = store.getBrief(id);
          if (!brief) throw new CliError(`brief not found: ${id}`, "NOT_FOUND");
          emit(brief);
          return 0;
        }
        const idea = requireIdea(store, id);
        emit({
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
          if (!query) throw new CliError("usage: latent memory search <query>");
          const hits = store.searchMemory(
            query,
            ownerFlag === undefined ? {} : { ownerId: ownerFlag },
          );
          emit({ owner_id: ownerId, hits });
          return 0;
        }
        if (sub === "connect") {
          const fromId = positionals[1];
          const toId = positionals[2];
          if (!fromId || !toId) {
            throw new CliError(
              "usage: latent memory connect <from-id> <to-id> [--depth N]",
            );
          }
          const rawDepth = typeof flags.depth === "string" ? Number(flags.depth) : 3;
          const depth = Number.isFinite(rawDepth) ? rawDepth : 3;
          emit(
            store.connectionExplanation(
              { type: nodeTypeFromId(fromId), id: fromId },
              { type: nodeTypeFromId(toId), id: toId },
              { ownerId, maxDepth: depth },
            ),
          );
          return 0;
        }
        if (sub === "export") {
          emit(store.exportMemory({ ownerId }));
          return 0;
        }
        if (sub === "delete") {
          const fragmentId = positionals[1];
          if (!fragmentId) {
            throw new CliError("usage: latent memory delete <fragment-id> [--mark]");
          }
          const result = store.deleteFragment(fragmentId, {
            ownerId,
            policy: flags.mark === true ? "mark" : "block",
          });
          if (!result.deleted) {
            // A refusal is a failure: it belongs on stderr with the pieces a
            // caller needs, not on stdout shaped like a result it can parse.
            throw new CliError(
              result.reason === "in_use"
                ? `fragment is still referenced: ${fragmentId}`
                : `fragment not found: ${fragmentId}`,
              result.reason === "in_use" ? "FRAGMENT_IN_USE" : "NOT_FOUND",
              { reason: result.reason, orphanedIdeas: result.orphanedIdeas },
            );
          }
          emit(result);
          return 0;
        }
        throw new CliError("usage: latent memory <search|connect|export|delete>");
      }

      case "audit": {
        const sub = positionals[0];
        // The window is read in one place (the store package) so the CLI cannot
        // disagree with itself about what "90 days" means.
        const { windowDays, configured } = auditRetentionDays(process.env);
        if (sub === "retention") {
          const usage = "usage: latent audit retention [--json]";
          if (positionals.length > 1) {
            throw new CliError(`${usage}\nunexpected argument: ${positionals[1]}`);
          }
          // JSON is the only shape; `--json` is accepted so a caller can say what
          // it wants, not because there is a human table to switch away from.
          emit(store.auditRetention({ windowDays, configured }));
          return 0;
        }
        if (sub === "purge") {
          const usage =
            "usage: latent audit purge [--dry-run] [--yes] [--include-evidence] [--json]";
          if (positionals.length > 1) {
            throw new CliError(`${usage}\nunexpected argument: ${positionals[1]}`);
          }
          const dryRun = flags["dry-run"] === true;
          // A purge cannot be undone, so the confirmation is a flag and not a
          // prompt: an operator scripting the deletion has to say `--yes` out
          // loud, and `--dry-run` is the way to look first.
          if (!dryRun && flags.yes !== true) {
            throw new CliError(
              `refusing to purge audit events without --yes\n` +
                `run "latent audit purge --dry-run" first, then repeat with --yes\n${usage}`,
            );
          }
          emit(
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
        );
      }

      default:
        throw new CliError(`unknown command: ${command}\n\n${HELP}`, "UNKNOWN_COMMAND");
    }
  } finally {
    store.close();
  }
}

/**
 * One place that turns a thrown error into the failure contract: a stable code,
 * a message, and the details a caller needs. The exit number is read back from
 * `EXIT_BY_CODE`, so a command cannot invent one.
 */
interface Failure {
  code: CliCode;
  message: string;
  details?: unknown;
  /** What the human line after the code says, when it is not the message. */
  plain?: string;
}

function failureOf(error: unknown): Failure {
  if (error instanceof CliError) {
    return { code: error.code, message: error.message, details: error.details };
  }
  if (error instanceof BriefValidationError) {
    return {
      code: "BRIEF_BLOCKED",
      message: "brief blocked",
      details: { issues: error.issues },
    };
  }
  if (error instanceof SpecValidationError) {
    return {
      code: "SPEC_BLOCKED",
      message: "spec blocked",
      details: { issues: error.issues },
    };
  }
  if (error instanceof ConstraintError) {
    return {
      code: "CONSTRAINT_BLOCKED",
      message: "blocking constraints",
      details: { variables: error.variables },
    };
  }
  if (error instanceof ConstraintAnswerError) {
    return { code: "INVALID_ANSWER", message: error.message };
  }
  if (error instanceof BiosafetyError) {
    // The category is the machine answer; the message never echoes the term.
    return {
      code: "BIOSAFETY_BLOCKED",
      message: error.message,
      details: { category: error.verdict.category, bsl: error.verdict.bsl },
      plain: error.verdict.category,
    };
  }
  if (error instanceof TransitionError) {
    return { code: "GATE_BLOCKED", message: `${error.code}: ${error.message}` };
  }
  if (error instanceof GateError) {
    return { code: "GATE_BLOCKED", message: `${error.code}: ${error.message}` };
  }
  if (error instanceof ApplicationNotFoundError) {
    return { code: "NOT_FOUND", message: error.message };
  }
  if (error instanceof ApplicationValidationError) {
    return { code: "USAGE", message: error.message };
  }
  return {
    code: "USAGE",
    message: error instanceof Error ? error.message : String(error),
  };
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    const failure = failureOf(error);
    if (jsonOutput) {
      const envelope = {
        ok: false,
        command: commandName,
        error: {
          code: failure.code,
          message: failure.message,
          ...(failure.details === undefined ? {} : { details: failure.details }),
        },
      };
      console.error(JSON.stringify(envelope, null, 2));
    } else {
      console.error(`${failure.code}: ${failure.plain ?? failure.message}`);
      const details = failure.details as
        | { issues?: string[]; variables?: string[] }
        | undefined;
      for (const line of details?.issues ?? details?.variables ?? []) {
        console.error(`  - ${line}`);
      }
    }
    process.exit(EXIT_BY_CODE[failure.code]);
  });
