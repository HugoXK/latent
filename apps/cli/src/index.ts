#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { pathToFileURL } from "node:url";
import { computeSlo } from "./slo.js";
import { createReplayCollisionDetector } from "./replay-collision.js";
import { basename, dirname, extname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  AdmissionError,
  ApplicationNotFoundError,
  ApplicationValidationError,
  BiosafetyError,
  assertAdmission,
  BriefValidationError,
  ClaimSourceError,
  SourceAcquisitionError,
  acquireSource,
  spanRefusalReason,
  ConstraintAnswerError,
  ConstraintError,
  DiversityError,
  SpecValidationError,
  GateError,
  SuggestionError,
  TransitionError,
  screenBiosafety,
  createApplication,
  reconstructionMetrics,
  resolvePrincipal,
  type ReconstructionMetrics,
  resurfacingDigestWindow,
  resurfacingEvalReport,
  compileSpec,
  createConstraintState,
  GATE_AGREEMENT_THRESHOLD,
  IdeaOutcomeError,
  exportBriefHtml,
  blockingGates,
  findQuestion,
  questionKind,
  renderBriefMarkdown,
  renderReplayMarkdown,
  renderSuiteSummaryMarkdown,
  renderSuiteCollisionMarkdown,
  buildPanelExport,
  parsePanelScoreLine,
  summarizePanel,
  renderPanelMarkdown,
  renderPanelCardsMarkdown,
  PanelScoreError,
  renderSpecMarkdown,
  createReplayGatePredictor,
  runReplayCase,
  summarizeReplaySuite,
  type SuiteGateSummary,
  type SuiteCollisionSummary,
  validateReplayCase,
  calibrationFromPairs,
  blocksBrief,
  rankResurfacing,
  FixtureExistenceProvider,
  TasteError,
  TasteModel,
  proposeRedTeam,
  renderRedTeamMarkdown,
  SuggestionBook,
} from "@latent/core";
import type {
  CalibrationReport,
  Claim,
  FragmentKind,
  Idea,
  MemoryNodeType,
  Suggestion,
  QuestionDefinition,
  ReplayCase,
  ReplayResult,
  PanelRunRecord,
  SourceAdapter,
  ResurfacingEvalReport,
} from "@latent/core";
import {
  MediaUnreadable,
  TranscriberUnavailable,
  ocrFromEnv,
  transcriberFromEnv,
} from "@latent/adapters";
import {
  CrossrefSourceAdapter,
  ModelReconstructor,
  PROMPT_FIELDS,
  loadFixtureSourceAdapter,
  reconstructorFromEnv,
} from "@latent/adapters";
import { MemoryImportError, RestoreDrillError, Store, auditRetentionDays, hasSealedEnvelopeShape, restoreDrill } from "@latent/store";
import { buildStoreIndex } from "@latent/retrieval";
import { igem } from "@latent/vertical-igem";
import { research } from "@latent/vertical-research";
import { startup } from "@latent/vertical-startup";
import { grant } from "@latent/vertical-grant";
import {
  NoveltyGraph,
  checkCollisionLabels,
  collisionMetrics,
  collisionReport,
  graphFromPriorArt,
  parseBlastTabular,
  renderCollisionMarkdown,
  validateCandidate,
  validatePriors,
} from "@latent/novelty";
import type {
  CandidateCollisionReport,
  CandidateMechanism,
  CollisionLabelCase,
  CollisionMetrics,
  LabelledCollisions,
  PriorArtEntry,
  SequenceHit,
} from "@latent/novelty";
import { interviewProgress, runInterview } from "./interview.js";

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
  // `#574`: `eval panel export --force` overwrites an existing run; it is a
  // switch, not a value, so a bare `--force` must set true.
  "force",
  "model",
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
  | "UNKNOWN_VERTICAL"
  | "INVALID_JSON"
  | "INVALID_ANSWER"
  | "INVALID_REPLAY_CASE"
  | "INVALID_LABELS"
  | "INVALID_PANEL_SCORE"
  | "INVALID_CANDIDATE"
  | "INVALID_PRIOR"
  | "NEEDS_TTY"
  | "INVALID_FREQUENCY"
  | "INVALID_STATUS"
  | "INVALID_DIGEST_WINDOW"
  | "RESURFACE_ALREADY_DECIDED"
  | "INTERNAL"
  | "BIOSAFETY_BLOCKED"
  | "HUMAN_REQUIRED"
  | "APPROVAL_REQUIRED"
  | "DIVERSITY_BLOCKED"
  | "FRAGMENT_IN_USE"
  | "NOT_FOUND"
  | "NO_BRIEF"
  | "OUT_DIR_MISSING"
  | "OUT_DIR_NOT_EMPTY"
  | "GATE_BLOCKED"
  | "CONSTRAINT_BLOCKED"
  | "SPEC_BLOCKED"
  | "BRIEF_BLOCKED"
  | "UNREACHABLE"
  | "TRANSCRIBER_UNAVAILABLE"
  | "MEDIA_UNREADABLE"
  | "ENC_KEY_MISSING"
  | "INVALID_PRIVACY"
  | "IDEA_INVALID_TRANSITION"
  | "HUMAN_REQUIRED"
  | "TASTE_UNKNOWN_SIGNAL"
  | "MODEL_UNAVAILABLE"
  | "SUGGESTION_INVALID_TRANSITION"
  | "SUGGESTION_NO_CHANGE"
  | "NOT_PROPOSAL_AUTHOR"
  | "BACKUP_NOT_FOUND"
  | "BACKUP_INTEGRITY_FAILED"
  | "BACKUP_SCHEMA_TOO_NEW"
  | "BACKUP_RESTORE_MISMATCH"
  | "ENC_KEY_MISMATCH"
  | "SOURCE_NOT_FOUND"
  | "SOURCE_AFTER_CUTOFF"
  | "SOURCE_HASH_MISMATCH"
  | "SOURCE_URL_MISSING"
  | "SOURCE_ADAPTER_FAILED"
  | "INVALID_MEMORY_EXPORT"
  | "MEMORY_IMPORT_OWNER_MISMATCH";

const EXIT_BY_CODE: Record<CliCode, number> = {
  USAGE: 1,
  UNKNOWN_FLAG: 1,
  UNKNOWN_COMMAND: 1,
  UNKNOWN_VERTICAL: 1,
  INVALID_JSON: 1,
  INVALID_ANSWER: 1,
  INVALID_REPLAY_CASE: 1,
  INVALID_LABELS: 1,
  INVALID_PANEL_SCORE: 1,
  INVALID_CANDIDATE: 1,
  INVALID_PRIOR: 1,
  NEEDS_TTY: 1,
  INVALID_FREQUENCY: 1,
  INVALID_STATUS: 1,
  INVALID_DIGEST_WINDOW: 1,
  RESURFACE_ALREADY_DECIDED: 1,
  INTERNAL: 1,
  BIOSAFETY_BLOCKED: 3,
  HUMAN_REQUIRED: 3,
  APPROVAL_REQUIRED: 3,
  DIVERSITY_BLOCKED: 3,
  FRAGMENT_IN_USE: 1,
  NOT_FOUND: 2,
  NO_BRIEF: 2,
  OUT_DIR_MISSING: 1,
  OUT_DIR_NOT_EMPTY: 1,
  GATE_BLOCKED: 3,
  CONSTRAINT_BLOCKED: 3,
  SPEC_BLOCKED: 3,
  UNREACHABLE: 1,
  BRIEF_BLOCKED: 3,
  TRANSCRIBER_UNAVAILABLE: 1,
  MEDIA_UNREADABLE: 1,
  ENC_KEY_MISSING: 1,
  INVALID_PRIVACY: 1,
  IDEA_INVALID_TRANSITION: 1,
  TASTE_UNKNOWN_SIGNAL: 1,
  MODEL_UNAVAILABLE: 1,
  SUGGESTION_INVALID_TRANSITION: 1,
  SUGGESTION_NO_CHANGE: 1,
  NOT_PROPOSAL_AUTHOR: 1,
  BACKUP_NOT_FOUND: 2,
  BACKUP_INTEGRITY_FAILED: 1,
  BACKUP_SCHEMA_TOO_NEW: 1,
  BACKUP_RESTORE_MISMATCH: 1,
  ENC_KEY_MISMATCH: 1,
  SOURCE_NOT_FOUND: 2,
  SOURCE_AFTER_CUTOFF: 1,
  SOURCE_HASH_MISMATCH: 1,
  SOURCE_URL_MISSING: 1,
  SOURCE_ADAPTER_FAILED: 1,
  INVALID_MEMORY_EXPORT: 1,
  MEMORY_IMPORT_OWNER_MISMATCH: 1,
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
  capture: ["kind", "media", "language", "privacy", "source"],
  develop: ["bsl", "preview", "exclude", "vertical"],
  confirm: ["all", "refute"],
  decide: ["all", "reason", "approval-id"],
  promote: ["mode", "reason"],
  ask: [],
  answer: [],
  constraints: [],
  brief: ["format", "verify", "to", "existence-fixture"],
  verify: [],
  spec: ["format"],
  ledger: [],
  followup: [],
  park: ["reason", "yes"],
  kill: ["reason", "yes"],
  incubate: ["yes"],
  revive: [],
  report: [],
  "report decisions": [],
  "followup add": ["due", "note"],
  "followup list": ["now"],
  "ledger export": ["format"],
  claim: [],
  "claim add-source": [
    "kind",
    "url",
    "span",
    "title",
    "content-file",
    "snapshot-hash",
    "accessed-at",
  ],
  "claim verify": [],
  source: [],
  "source fetch": ["adapter", "query", "cutoff", "limit", "fixtures", "mailto"],
  show: [],
  list: ["limit"],
  "job list": ["status", "limit"],
  status: [],
  export: ["format", "out"],
  search: ["min-score"],
  interview: [],
  eval: [],
  "eval validate": [],
  "eval replay": ["format", "cases", "out"],
  "eval collisions": ["labels", "cases", "format"],
  "eval calibration": ["format"],
  "eval report": ["format", "suite"],
  "eval panel": ["suite", "out", "seed", "run-id", "force", "run", "scores", "format"],
  "eval reconstruction": ["days"],
  "eval resurfacing": [],
  resurface: ["window"],
  novelty: [],
  redteam: ["model"],
  suggestions: [],
  "suggestions decide": [],
  variant: ["diff-size"],
  "novelty check": ["prior", "blast", "format"],
  ops: ["url", "dry-run"],
  "ops restore-drill": ["db", "backup"],
  memory: [],
  "memory search": ["owner"],
  "memory connect": ["owner", "depth"],
  "memory export": ["owner"],
  "memory import": ["owner"],
  "memory delete": ["owner", "mark"],
  audit: [],
  digest: [],
  taste: [],
  "audit retention": [],
  "audit purge": ["dry-run", "yes", "include-evidence"],
  token: [],
  "token list": ["owner"],
  "token revoke": ["owner"],
  help: [],
};

const JOB_STATUSES = [
  "queued",
  "running",
  "paused",
  "done",
  "failed",
  "cancelled",
] as const;

/**
 * Commands whose first positional is a subcommand only for a known word. The
 * rest of the grouped commands (`memory`, `eval`, …) always group, because
 * their first positional is never an id. `suggestions <idea-id>` and
 * `suggestions decide <id>` share a command, so grouping has to look at the
 * word; otherwise the idea id becomes part of the envelope's command name.
 */
const GROUPED_SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = {
  suggestions: ["decide"],
};

const GROUPED_COMMANDS = new Set([
  "claim",
  "source",
  "followup",
  "list",
  "job",
  "report",
  "memory",
  "eval",
  "ledger",
  "audit",
  "token",
  "taste",
  "novelty",
  "ops",
]);

/**
 * Flags a command may repeat; the parser collects them instead of overwriting.
 * `--exclude` is the only one: `develop --preview --exclude a --exclude b` must
 * carry both fields, and a map would keep only the last.
 */
const REPEATABLE_FLAGS = new Set(["exclude"]);

/**
 * Flags that take a value. A new value flag belongs here: outside this set the
 * parser would hand it the boolean `true`, and a consumer that tests
 * `typeof flags.x === "string"` would then silently keep its default instead of
 * seeing the value the caller forgot to pass. `min-score` joined on `main` with
 * `latent search` (#172); the card that pinned this fix named five flags because
 * it was written before that merge.
 */
const VALUE_FLAGS = new Set([
  "limit",
  "status",
  "owner",
  "format",
  // `brief undo --to <version>` (#191): a version number is a value, so a bare
  // `--to` without one is a usage error rather than a boolean.
  "to",
  // `#782`: a test-only existence fixture value (offline or JSON), never a normal brief switch.
  "existence-fixture",
  "reason",
  // `#158`: `latent promote --mode gates|waiver`; a bare `--mode` is a usage
  // error, not a boolean the command would read as its default.
  "mode",
  "depth",
  "bsl",
  "min-score",
  "cases",
  // `#193`: the collision baseline names a label file, not a switch.
  "labels",
  // `#192a`: a report names a directory, so `--suite` without one is a usage
  // error rather than a boolean the branch would read as `true`.
  "suite",
  "out",
  // `#574`: the panel kit names a run directory, a score sheet and a seed.
  "run",
  "scores",
  "seed",
  "run-id",
  "prior",
  "blast",
  "url",
  "kind",
  // `#194`: an eval window and an edit distance are numbers, not switches.
  "days",
  "diff-size",
  // `#166`: the approval record behind a gate waiver is an id, not a switch.
  "approval-id",
  "media",
  "language",
  "privacy",
  "source",
  "vertical",
  "due",
  "note",
  "now",
  // `#764`: an optional digest window (`YYYY-Www`) is a value, not a switch.
  "window",
  "span",
  "title",
  "content-file",
  "snapshot-hash",
  "accessed-at",
  // `#579`: the drill names two database paths, not switches.
  "db",
  "backup",
  // `#573`: the acquisition command names an adapter, a query and a bound.
  "adapter",
  "query",
  "cutoff",
  "limit",
  "fixtures",
  "mailto",
]);

interface Parsed {
  positionals: string[];
  flags: Record<string, string | boolean>;
  /** Repeated flags, in command-line order (`--exclude a --exclude b`). */
  repeated: Record<string, string[]>;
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

/**
 * `#194` AC3/AC4: the text report. A rate is printed with its denominator and the
 * sample note, because a percentage with neither is the claim this card replaces.
 */
function reconstructionReport(metrics: ReconstructionMetrics, days: number): string {
  const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;
  const lines = [
    `reconstruction over the last ${days} day(s):`,
    `  shown     ${metrics.shown}`,
    `  accepted  ${metrics.accepted}  (${pct(metrics.accept_rate)} of shown)`,
    `  kept      ${metrics.kept}  (${pct(metrics.keep_rate)} of shown)`,
    `  edited    ${metrics.edited}`,
    `  deleted   ${metrics.deleted}`,
    `  sample    ${metrics.sample_size}${metrics.low_sample ? " (low)" : ""}`,
  ];
  if (metrics.mean_edit_size !== null) {
    lines.push(`  mean edit ${metrics.mean_edit_size}`);
  }
  lines.push(`  note      ${metrics.bias_note}`);
  return lines.join("\n");
}

/**
 * `#712`: the per-user weekly-digest report. The sample is the number of unique
 * items shown in the window, printed next to every rate for the same reason the
 * reconstruction report does: a percentage without its denominator hides a
 * zero-accepted week.
 */
function resurfacingReport(report: ResurfacingEvalReport): string {
  const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;
  const lines = [
    `resurfacing for ${report.digest_window} (generated ${report.generated_at}):`,
    `  active users ${report.active_users}  shown ${report.shown}  accepted ${report.accepted}  ignored ${report.ignored}  (${pct(report.accept_rate)} of shown)`,
    `  sample       ${report.sample_size} shown item(s)`,
  ];
  if (report.users.length === 0) {
    lines.push("  no resurfacing events in this window");
  }
  for (const user of report.users) {
    lines.push(
      `  ${user.owner_id}: shown ${user.shown}, accepted ${user.accepted}, ignored ${user.ignored}, sample ${user.sample_size}, accept rate ${pct(user.accept_rate)}${user.active ? "" : " (inactive)"}`,
    );
  }
  return lines.join("\n");
}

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
    // `-o` is the one short flag a person types without thinking (`-o -`).
    // Aliased to the long name so the registry, validation and docs keep one
    // spelling of the flag.
    if (arg === "-o") {
      args[i] = "--out";
      i -= 1;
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
        if (REPEATABLE_FLAGS.has(key)) {
          (repeated[key] ??= []).push(value);
          continue;
        }
        if (VALUE_FLAGS.has(key) && value === "") {
          throw new CliError(`--${key} needs a value`, "USAGE");
        }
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
      if (REPEATABLE_FLAGS.has(key) || VALUE_FLAGS.has(key)) {
        if (next === undefined || next.startsWith("--") || next === "-h") {
          throw new CliError(`--${key} needs a value`, "USAGE");
        }
        if (REPEATABLE_FLAGS.has(key)) {
          (repeated[key] ??= []).push(next);
        } else {
          flags[key] = next;
        }
        i += 1;
        continue;
      }
      // A bare flag no set claims is refused here, not handed `true`: that is
      // how a value flag with a forgotten value reached a consumer as `1` or
      // `"local"`. Same code and message `validateFlags` uses for a flag the
      // command does not declare, so the envelope is unchanged.
      throw new CliError(`unknown flag: --${key}\nrun "latent help"`, "UNKNOWN_FLAG");
    }
    if (arg.startsWith("-") && arg !== "-") {
      throw new CliError(`unknown option: ${arg}\nrun "latent help"`, "UNKNOWN_FLAG");
    }
    positionals.push(arg);
  }
  return { positionals, flags, repeated };
}

// `#165`: the CLI is one process for one principal. Resolution happens once, at
// start, so a bad `LATENT_OWNER_ID` fails before any command reads the store.
const PRINCIPAL = resolvePrincipal(process.env);

function openStore(): Store {
  const dbPath = process.env.LATENT_DB_PATH ?? "data/runtime/latent.sqlite";
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(resolve(dbPath)), { recursive: true });
  }
  return new Store(dbPath);
}

/**
 * #187 AC6: park, kill and incubate change an idea for good, so they ask before
 * doing it. `--yes` is the scripted answer; with no TTY there is nobody to ask,
 * and pretending the change was confirmed is worse than refusing.
 */
async function confirmChange(
  flags: Record<string, string | boolean>,
  what: string,
): Promise<void> {
  if (flags.yes === true) return;
  if (process.stdin.isTTY !== true) {
    throw new CliError(
      `refusing to ${what} without confirmation; re-run with --yes`,
      "NEEDS_TTY",
    );
  }
  const rl = createInterface({
    input: process.stdin,
    output: flags.json === true ? process.stderr : process.stdout,
  });
  try {
    const answer = (await rl.question(`really ${what}? [y/N] `)).trim().toLowerCase();
    if (answer !== "y" && answer !== "yes") {
      throw new CliError(`${what} cancelled: no confirmation`);
    }
  } finally {
    rl.close();
  }
}

/**
 * One line for an error that has to travel in a document rather than on stderr.
 * The name or `code` goes first: `Blocking constraints are unanswered: …` alone
 * does not say which refusal it was, and `CONSTRAINT_BLOCKED` does.
 */
function describeError(error: unknown): string {
  const record = error as { code?: unknown; name?: unknown; message?: unknown };
  const label =
    typeof record.code === "string"
      ? record.code
      : typeof record.name === "string" && record.name !== "Error"
        ? record.name
        : null;
  const message =
    error instanceof Error && error.message
      ? error.message
      : String(error);
  return label === null ? message : `${label}: ${message}`;
}

const EXPORT_SCHEMA = "latent.export.v1";

interface ExportedFile {
  name: string;
  sha256: string;
  bytes: number;
}

/** `#792`: the directory writer seam; tests inject a failing write. */
export type ExportDirectoryWriter = (path: string, data: string | Buffer) => void;

/** `#770`: a target is a directory when it exists as one or ends in `/`. */
function isDirectoryTarget(target: string): boolean {
  return (
    target.endsWith("/") ||
    (existsSync(target) && statSync(target).isDirectory())
  );
}

/** The package only fills an empty existing directory; it never merges files. */
function assertEmptyExportDirectory(target: string): void {
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new CliError(
      `export directory does not exist: ${target}\ncreate it before exporting`,
      "OUT_DIR_MISSING",
    );
  }
  if (readdirSync(target).length > 0) {
    throw new CliError(
      `export directory is not empty: ${target}\nrefusing to merge or overwrite its contents`,
      "OUT_DIR_NOT_EMPTY",
    );
  }
}

/**
 * `#770`: write the directory package. The manifest lists every payload file
 * except itself — a file cannot carry its own final SHA-256 — and last, so the
 * manifest is the package's completion record.
 */
/** `#792`: a failed directory export removes only the files this call created. */
export function writeExportDirectory(
  target: string,
  ideaId: string,
  input: {
    idea: unknown;
    claims: unknown;
    gates: unknown;
    brief: unknown;
    briefError: string | null;
    spec: unknown;
    specError: string | null;
  },
  write: ExportDirectoryWriter = writeFileSync,
): ExportedFile[] {
  const entries: Array<{ name: string; content: string }> = [
    { name: "idea.json", content: JSON.stringify(input.idea, null, 2) },
    { name: "claims.json", content: JSON.stringify(input.claims, null, 2) },
    { name: "gates.json", content: JSON.stringify(input.gates, null, 2) },
  ];
  if (input.brief !== null) {
    entries.push({
      name: "brief.md",
      content: renderBriefMarkdown(
        input.brief as Parameters<typeof renderBriefMarkdown>[0],
      ),
    });
  }
  if (input.spec !== null) {
    entries.push({
      name: "spec.json",
      content: JSON.stringify(input.spec, null, 2),
    });
  }
  const created: string[] = [];
  const cleanup = (): void => {
    for (const path of created.reverse()) {
      try {
        rmSync(path, { force: true });
      } catch {
        // Best effort: the original write failure is what the caller sees.
      }
    }
  };
  try {
    const files: ExportedFile[] = [];
    for (const { name, content } of entries) {
      const bytes = Buffer.from(
        content.endsWith("\n") ? content : `${content}\n`,
        "utf8",
      );
      const path = join(target, name);
      created.push(path);
      write(path, bytes);
      files.push({
        name,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        bytes: bytes.length,
      });
    }
    const manifest = {
      schema: EXPORT_SCHEMA,
      idea_id: ideaId,
      exported_at: new Date().toISOString(),
      files,
      brief_error: input.briefError,
      spec_error: input.specError,
    };
    const manifestPath = join(target, "manifest.json");
    created.push(manifestPath);
    write(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    return files;
  } catch (error) {
    cleanup();
    throw error;
  }
}

/**
 * The suggestion state machine is in memory, so every CLI invocation rebuilds
 * it from the durable rows (#201, #447 finding 1). One helper for `redteam` and
 * `suggestions` keeps the rehydration and the audit sink identical.
 */
function openSuggestionBook(store: Store): SuggestionBook {
  return new SuggestionBook({
    initial: store.listSuggestions().map(({ edit_diff, ...row }) => ({
      ...row,
      status: row.status as Suggestion["status"],
      ...(edit_diff ? { edit_diff } : {}),
    })),
    appendEvent: (event) => {
      store.appendEvent(
        event.type,
        event.suggestion_id,
        PRINCIPAL.ownerId,
        {
          idea_id: event.idea_id,
          principal_id: event.principal_id,
          principal_kind: event.principal_kind,
          ...(event.edit_diff ? { edit_diff: event.edit_diff } : {}),
        },
        event.at,
      );
    },
  });
}

/** Persist a decided or proposed row; the book owns the transition, not this. */
function persistSuggestion(store: Store, suggestion: Suggestion): void {
  store.putSuggestion({
    id: suggestion.id,
    idea_id: suggestion.idea_id,
    kind: suggestion.kind,
    payload: suggestion.payload,
    status: suggestion.status,
    proposed_by: suggestion.proposed_by,
    decided_by: suggestion.decided_by,
    decided_at: suggestion.decided_at,
    edit_diff: suggestion.edit_diff ?? null,
    created_at: suggestion.created_at,
    updated_at: suggestion.updated_at,
  });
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
  const subcommands = GROUPED_SUBCOMMANDS[command];
  if (subcommands !== undefined) {
    const sub = positionals[0];
    return sub !== undefined && subcommands.includes(sub) ? `${command} ${sub}` : command;
  }
  if (!GROUPED_COMMANDS.has(command)) return command;
  const sub = positionals[0];
  return sub === undefined ? command : `${command} ${sub}`;
}

/**
 * Rejects any flag the command does not declare. Without it a typo like
 * `--dyr-run` would be silently dropped, and a command that deletes for real
 * would act while the operator believed otherwise.
 */
function parseTeamBsl(flags: Record<string, string | boolean>): number | undefined {
  if (flags.bsl === undefined) return undefined;
  const teamBsl = Number(flags.bsl);
  if (!Number.isInteger(teamBsl) || teamBsl < 1 || teamBsl > 4) {
    throw new CliError("--bsl must be an integer from 1 to 4");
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
      throw new CliError(`unknown flag: --${key}\nrun "latent help"`, "UNKNOWN_FLAG");
    }
  }
  // A repeated flag is still a flag: `latent capture --exclude id` must be a
  // refusal, not a value nobody reads.
  for (const key of Object.keys(repeated)) {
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
  const idea = store.getIdea(id, PRINCIPAL.ownerId);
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


/**
 * The markdown half of `latent eval calibration` (#196). It prints the counts
 * and the table a reliability diagram would show, and names the excluded rows
 * next to the number that used them — a reader must not have to subtract.
 */
function renderCalibrationMarkdown(report: CalibrationReport): string {
  const lines = [
    "# Calibration",
    "",
    `- observations: ${report.n}`,
    `- excluded, timestamp (backdated or unreadable): ${report.excluded_backdated}`,
    `- excluded, unlabelled (no usable label): ${report.excluded_unlabelled}`,
    `- brier: ${report.brier.toFixed(3)}`,
    "",
  ];
  if (report.bins.length === 0) {
    lines.push("No labelled observation: a bin with no outcome is not evidence.");
    return `${lines.join("\n")}\n`;
  }
  lines.push("| confidence | observed | n | 95% interval |", "|---|---|---|---|");
  for (const bin of report.bins) {
    const interval = `${bin.ci[0].toFixed(3)}–${bin.ci[1].toFixed(3)}`;
    lines.push(
      `| ${bin.confidence.toFixed(3)} | ${bin.observed.toFixed(3)} | ${bin.n} | ${interval}${bin.low_sample ? " (low sample)" : ""} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/**
 * The human half of `latent eval collisions` (#193). A rate without its checked
 * denominator is not a baseline, so both numbers share a line, and the
 * unchecked share is printed separately instead of being folded into a pass.
 */
function renderCollisionMetricsMarkdown(metrics: CollisionMetrics): string {
  const rate = (value: number | null): string =>
    value === null ? "not measured" : value.toFixed(3);
  const interval = (value: [number, number] | null): string =>
    value === null ? "no interval" : `95% ${value[0].toFixed(3)}–${value[1].toFixed(3)}`;
  const lines = [
    "# Collision metrics",
    "",
    `- labelled: ${metrics.labelled}`,
    `- checked: ${metrics.n}`,
    `- recall: ${rate(metrics.recall)} (${interval(metrics.ci.recall)})`,
    `- false-positive rate: ${rate(metrics.false_positive_rate)} (${interval(metrics.ci.fpr)})`,
    `- unchecked: ${(metrics.unchecked_share * 100).toFixed(1)}% of labelled pairs`,
    "",
  ];
  if (metrics.misclassified.length === 0) {
    lines.push("No misclassified pair: every checked label agrees with the engine.");
    return `${lines.join("\n")}\n`;
  }
  // A Blast field or an evidence URL can contain `|` or a newline; a raw
  // interpolation would split a real miss into extra cells or rows.
  const cell = (value: string): string =>
    value.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  lines.push(
    "| candidate | prior | expected | actual | kind | evidence |",
    "|---|---|---|---|---|---|",
  );
  for (const entry of metrics.misclassified) {
    lines.push(
      `| ${cell(entry.candidate)} | ${cell(entry.prior_id)} | ${cell(entry.expected)} | ${cell(entry.actual)} | ${cell(entry.kind)} | ${cell(entry.evidence)} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

interface ReplayMiss {
  case_id: string;
  axis: "candidate" | "claims" | "gate";
  expected: string;
  actual: string;
}

/**
 * The pass rule `runReplayCase()` ships (seed recovered, no claim that blocks
 * the brief, gate agreement at the threshold) turned into named misses. A miss
 * that is not named here is a pass, not an average that hides the reason.
 */
function replayMisses(result: ReplayResult): ReplayMiss[] {
  const misses: ReplayMiss[] = [];
  if (!result.candidate.seed_found) {
    misses.push({
      case_id: result.case_id,
      axis: "candidate",
      expected: "seed candidate recovered",
      actual: `best overlap ${result.candidate.best_overlap.toFixed(2)}, variant coverage ${result.candidate.variant_coverage.toFixed(2)}`,
    });
  }
  if (result.claims.unsupported > 0) {
    misses.push({
      case_id: result.case_id,
      axis: "claims",
      expected: "no unsupported claim",
      actual: `${result.claims.unsupported} unsupported of ${result.claims.total}`,
    });
  }
  if (
    result.gate.available &&
    (result.gate.agreement ?? 0) < GATE_AGREEMENT_THRESHOLD
  ) {
    misses.push({
      case_id: result.case_id,
      axis: "gate",
      expected: `agreement >= ${GATE_AGREEMENT_THRESHOLD}`,
      actual: `agreement ${(result.gate.agreement ?? 0).toFixed(2)} over ${result.gate.compared} gate(s)`,
    });
  }
  return misses;
}

function renderReplaySuiteMarkdown(report: {
  suite: string;
  cases: Array<ReplayResult & { misses: ReplayMiss[] }>;
  misses: ReplayMiss[];
  totals: { cases: number; passed: number; failed: number };
  gate: SuiteGateSummary;
  collision: SuiteCollisionSummary;
}): string {
  const gate =
    report.gate.available_cases === 0
      ? `unavailable (0 of ${report.totals.cases} case(s))`
      : `${((report.gate.mean_agreement ?? 0) * 100).toFixed(1)}% mean agreement over ${report.gate.compared} comparison(s)`;
  const lines = [
    `# Replay suite ${report.suite}`,
    "",
    `- cases: ${report.totals.cases}`,
    `- passed: ${report.totals.passed}`,
    `- failed: ${report.totals.failed}`,
    `- gate: ${gate}`,
    ...renderSuiteCollisionMarkdown(report.collision),
    "",
    "## Cases",
  ];
  for (const result of report.cases) {
    lines.push(
      `- ${result.case_id}: ${result.passed ? "pass" : "fail"} (${result.misses.length} miss(es))`,
    );
  }
  lines.push("", "## Misses");
  for (const miss of report.misses) {
    lines.push(
      `- ${miss.case_id} [${miss.axis}] expected ${miss.expected}; actual ${miss.actual}`,
    );
  }
  return lines.join("\n");
}

const PREVIEW_USAGE =
  "usage: latent develop <fragment-id> --preview [--exclude <field>]... [--bsl <1-4>]";

const HELP = `latent — capture a fragment, develop it, decide the gates, compile a brief

Usage:
  latent capture <text>                       capture a fragment
                                              [--kind text|voice|image|link|sketch]
                                              [--media <sha256>] [--language <tag>]
                                              [--privacy private|team|public] [--source <src>]
  latent develop <fragment-id>                reconstruct into hypotheses + gates
  latent develop <fragment-id> --vertical <id>  choose the pack (igem, research, startup, grant)
  latent develop <fragment-id> --preview      show the exact bytes a send would carry
  latent ask <idea-id>                        the next highest-information question
  latent interview <idea-id>                  ask unanswered questions until none remain (q pauses)
  latent answer <idea-id> <var> <value>       answer one constraint (human)
  latent constraints <idea-id>                show the constraint state
  latent confirm <idea-id> <assumption-id>    confirm one assumption (human)
  latent confirm <idea-id> --all [--refute]   confirm/refute every assumption (human)
  latent decide <idea-id> --all <status>      decide every gate (human)
  latent decide <idea-id> <gate-id> <status>  decide one gate (human)
                                              a waive also needs --reason and --approval-id
  latent promote <idea-id> [--mode gates|waiver] [--reason "..."]
                                              the only path to viable: refuses a
                                              blocking gate, and a waiver needs a person
  latent followup add <idea-id> --due <iso> --note <text>  record a follow-up (a bare date is UTC midnight)
  latent followup list [--now <iso>]           follow-ups that are due
  latent report decisions [--json]             how many ideas reached a decision
  latent park <idea-id> --reason "..." [--yes] park an idea (human); asks without --yes
  latent kill <idea-id> --reason "..." [--yes] kill an idea (human); terminal, asks without --yes
  latent revive <idea-id>                      bring a parked idea back (human)
  latent incubate <idea-id> [--yes]            schedule an incubation job (needs a runtime)
  latent brief <idea-id> [--format md|json|html]  compile a brief (verifies evidence; fails if blocked);
                                                  'brief undo <idea-id> [--to <version>]' appends a stored version
                                                  --existence-fixture offline|JSON  test-only external-object check
  latent spec <idea-id> [--format md|json]            compile an implementation spec
  latent ledger export <idea-id> [--format jsonl|md]   export the claim ledger
  latent claim add-source <idea-id> <claim-id> --kind <kind> --url <url> --span <text>
                                              attach a source span and judge it (the only path to verified)
  latent claim verify <idea-id> <claim-id>    re-judge a claim over the sources it holds
  latent source fetch <idea-id> <claim-id> --query <text> [--adapter fixture|crossref]
        [--cutoff YYYY-MM-DD] [--limit N] [--fixtures <dir>] [--mailto <email>]  fetch a source and attach its span
  latent eval validate <file>                 validate a replay case
  latent eval replay <file> [--format md|json]  run one replay case
  latent eval replay --cases <dir> [--out <path>] [--format md|json]  run a whole suite, write the aggregate report
  latent eval report --suite <dir> [--format json|md]  agreement with a 95% interval
  latent eval panel export --suite <dir> --out <dir> [--seed <n>]  de-identified expert cards + run record
  latent eval panel score --run <run.json> --scores <sheet.jsonl>  panel agreement, interval and disagreements
  latent eval collisions --labels <file> [--cases <dir>] [--format md|json]  collision recall/false positives
  latent eval calibration [--format json|md]   confidence vs outcomes from stored calibration pairs, first decision per prediction
  latent eval reconstruction [--days 7] [--json]   accept/keep rates over what was shown, with the sample disclosed
  latent eval resurfacing [--json]   weekly resurfacing per owner, with the sample disclosed
  latent resurface <accept|ignore> <idea-id> [--window YYYY-Www] [--json]   record a resurfacing decision
  latent variant <accept|edit|keep|delete> <idea-id> <variant> [--diff-size N]   one decision, one event
  latent novelty check <candidate.json> [--prior <file>] [--blast <tabular>] [--format md|json]
  latent memory search <query>                search fragments and ideas
  latent memory connect <from-id> <to-id>     explain why two nodes are connected
  latent memory export [--owner <id>]         export the owner's memory graph
  latent memory import <file> [--owner <id>]  import an exported memory graph
  latent memory delete <fragment-id> [--mark] delete a fragment (blocks if referenced)
  latent audit retention [--json]             report the audit-event retention window (JSON output)
  latent audit purge [--dry-run] [--yes] [--include-evidence] [--json]
                                              delete events past the window and their outbox rows
  latent token list [--owner <id>] [--json]   token rows: id, owner, kind and timestamps (never the secret)
  latent token revoke <id> [--owner <id>] [--json]  revoke one token by id; other tokens keep working
  latent ops slo [--url <base-url>]           SLO scrape; see also media-check and encrypt-media
  latent ops restore-drill --db <path> --backup <path> [--json]
                                              prove a backup restores under this key and schema
  latent search <query...> [--min-score 0..1] answer whether your corpus supports a query
  latent digest [--json]                      the ideas that need attention, most urgent first
  latent list [fragments|ideas] [--limit N]   list recent fragments or ideas, newest first
  latent job list [--status <status>] [--limit N]  local job queue, newest first (default limit 20)
  latent status <idea-id>                     one line: status, open assumptions, blocking gates, spend
  latent export <idea-id> [--format md|json|html] [-o file] [--out <dir>]
                                              write the brief/spec package; -o - is stdout
                                              --out <dir> (existing dir or trailing /) writes
                                              manifest.json, idea.json, claims.json, gates.json,
                                              and brief.md/spec.json when they compile
  latent verify <idea-id>                     re-check the ledger and count the claims
  latent redteam <idea-id> [--json]           propose adversarial risks, falsifiers and counterexamples
  latent suggestions <idea-id> [--json]       list the proposals for an idea
  latent suggestions decide <suggestion-id> <accepted|rejected|withdrawn>
                                              the human decision; a model may not accept or reject
  latent taste show [--json]                   learned preferences: feature, weight, sample count
                                              clear|enable|disable reset the window or switch learning off
  latent show <id>                            show a fragment, idea or brief
  latent help                                 this text

Global flags (accepted before or after the command):
  --json            print one JSON envelope on stdout; a refusal is an envelope on stderr
  -h, --help        print this text and exit 0
  --                stop flag parsing; everything after it is positional

Exit codes:
  0 success | 1 usage, unknown flag/command, invalid JSON or answer, an invalid
  candidate or prior file, a fragment still in use, a biosafety refusal, an
  unreachable metrics endpoint
  2 not found | 3 blocked (gate, constraint, spec, brief)

Status: pass | fail | unknown | waive

Environment:
  LATENT_DB_PATH   SQLite path (default: data/runtime/latent.sqlite)
  LATENT_AUDIT_RETENTION_DAYS  audit-event window in days (default: 90)
  LATENT_DIGEST_FREQUENCY  digest frequency: off | daily (default) | weekly
  LATENT_NOW       ISO 8601 timestamp that replaces the system clock (digest, eval resurfacing, resurface)
  LATENT_TASTE     off disables taste learning without touching the stored marker
`;

/**
 * `--json` as written on the command line, before any parse. A refusal from
 * `parseArgs` (an empty flag name, a bad boolean value) has no flags to read,
 * so this is the only way it can honour the envelope (`#324` B3). `--` ends the
 * search, so `latent capture -- --json` stays literal text.
 */
function jsonRequested(argv: readonly string[]): boolean {
  for (const arg of argv) {
    if (arg === "--") return false;
    if (arg === "--json" || arg === "--json=true") return true;
  }
  return false;
}

/**
 * The command an argv would reach if it parsed. A refusal raised *inside*
 * `parseArgs` (`--all=alice`, `--=x`, an empty flag name) leaves `main` with no
 * `positionals`, so without this guess the envelope would say `command: ""` for
 * a command the operator did type (`#324` B2). Only a bare token can be a
 * command; a token after `--` is text and is skipped like a flag's value.
 */
function commandNameFromArgv(argv: readonly string[]): string {
  const bare: string[] = [];
  let literal = false;
  for (const arg of argv) {
    if (!literal && arg === "--") {
      literal = true;
      continue;
    }
    if (!literal && arg.startsWith("-")) continue;
    bare.push(arg);
  }
  const [command, ...rest] = bare;
  if (command === undefined || command === "help") return "";
  return commandLabel(command, rest);
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  // Before parsing: a refusal raised inside `parseArgs` must still answer in the
  // shape `--json` promised, and by then the flags do not exist yet (`#324` B3).
  jsonOutput = jsonRequested(argv);
  // Same reason, for the command name: a parse-time refusal still names the
  // command it refused (`#324` B2). The authoritative value is set again below
  // from the parsed positionals.
  commandName = commandNameFromArgv(argv);
  const parsed = parseArgs(argv);
  const [command, ...positionals] = parsed.positionals;
  const { flags, repeated } = parsed;
  jsonOutput = flags.json === true;

  // Name the command before validation, so a usage refusal says which command
  // it refused instead of `command: ""` (`#324` B2).
  commandName = !command || command === "help"
    ? ""
    : commandLabel(command, positionals);

  // Validate before the help return: `latent --nope` used to print the banner
  // and exit 0, so a typo looked like a successful run (`#186`). With no command
  // there is nothing that declares a flag but the global ones.
  validateFlags(commandName, flags, repeated);

  if (!command || command === "help" || flags.help === true) {
    console.log(HELP);
    return 0;
  }

  const store = openStore();
  // One object is the meter, the event sink and the budget guard: the same
  // rows the spend cap reads are the rows the operator can query later.
  const reconstructor = reconstructorFromEnv(process.env, {
    meter: store,
    // The adapter sink predates owner scoping and names no owner; the process
    // principal owns the audit rows it writes.
    events: {
      appendEvent: (type, subject, data, at) =>
        store.appendEvent(type, subject, PRINCIPAL.ownerId, data, at),
    },
    budget: store,
  });
  // `#200`: one model instance serves both the decision hook and `latent
  // taste`, so `show` reads exactly the rows the hook left. The store adapter
  // is the store's own append path — there is no preferences table.
  const taste = new TasteModel({
    store: {
      appendEvent: (type, subject, owner, data, at) =>
        store.appendEvent(type, subject, owner, data, at),
      listEvents: (owner) => store.listEvents(owner),
      getIdea: (id, owner) => store.getIdea(id, owner),
    },
    ownerId: PRINCIPAL.ownerId,
    env: process.env,
  });
  const existence = existenceFixture(flags["existence-fixture"]);
  const app = createApplication({
    store,
    reconstructor,
    vertical: igem,
    verticals: [igem, research, startup, grant],
    principal: PRINCIPAL,
    taste, ...(existence ? { existence } : {}),
  });

  try {
    switch (command) {
      case "capture": {
        // #190: the five schema kinds are reachable from the CLI. A kind the
        // schema does not have is INVALID_KIND from the application layer, not a
        // silent text capture.
        const kind = typeof flags.kind === "string" ? flags.kind : undefined;
        const mediaArgument =
          typeof flags.media === "string" ? flags.media : undefined;
        let language =
          typeof flags.language === "string" ? flags.language : undefined;
        // #190 D1: an explicit privacy the schema does not have is a refusal.
        // Falling back to `private` would silently narrow or widen what the
        // operator asked for, and `public` is the one value that must never be
        // guessed.
        const requestedPrivacy =
          typeof flags.privacy === "string" ? flags.privacy : undefined;
        if (
          requestedPrivacy !== undefined &&
          requestedPrivacy !== "private" &&
          requestedPrivacy !== "team" &&
          requestedPrivacy !== "public"
        ) {
          throw new CliError(
            `error: INVALID_PRIVACY: ${JSON.stringify(requestedPrivacy)}; expected private, team or public`,
            "INVALID_PRIVACY",
          );
        }
        const privacy =
          requestedPrivacy === "team" || requestedPrivacy === "public"
            ? requestedPrivacy
            : undefined;
        let source = typeof flags.source === "string" ? flags.source : "cli";
        let content = positionals.join(" ").trim();
        let media: string | undefined;
        if (mediaArgument !== undefined) {
          // The flag takes a path: the fragment records the content-addressed
          // hash, never the operator's path (#190 A1). A transcription then
          // becomes the fragment's content and its provenance becomes `source`.
          if (!existsSync(mediaArgument)) {
            throw new CliError(
              `error: MEDIA_UNREADABLE: no such media file: ${mediaArgument}`,
              "MEDIA_UNREADABLE",
            );
          }
          media = createHash("sha256")
            .update(readFileSync(mediaArgument))
            .digest("hex");
          retainMedia(store, mediaArgument, media);
          if (kind === "voice" || kind === "image" || kind === "sketch") {
            const recovered =
              kind === "voice"
                ? await transcriberFromEnv().transcribe({ path: mediaArgument })
                : await ocrFromEnv().ocr({ path: mediaArgument });
            content = recovered.text;
            language = language ?? recovered.language ?? undefined;
            source = `transcript:${basename(process.env.LATENT_WHISPER_BIN ?? process.env.LATENT_TESSERACT_BIN ?? "unknown")}@${versionOfModel(recovered.model)}`;
          }
        }
        if (!content) throw new CliError("latent capture <text>");
        const admission = assertAdmission(content, {
          team_bsl: 2,
          principal: PRINCIPAL,
        });
        if (admission.overridden) {
          store.appendEvent("biosafety.override", "capture", PRINCIPAL.ownerId, {
            principal_id: admission.principal_id,
            principal_kind: admission.principal_kind,
            reason: "LATENT_BIOSAFETY=off",
            policy_version: admission.policy_version,
          });
        }
        const fragment = app.capture(content, {
          source,
          ...(kind === undefined ? {} : { kind: kind as FragmentKind }),
          ...(media === undefined ? {} : { media }),
          ...(language === undefined ? {} : { language }),
          ...(privacy === undefined ? {} : { privacy }),
        });
        emit({ id: fragment.id, status: "captured" });
        return 0;
      }

      case "develop": {
        const fragmentId = positionals[0];
        if (!fragmentId) throw new CliError("latent develop <fragment-id>");
        const packs = [igem, research, startup, grant];
        const packId =
          typeof flags.vertical === "string" ? flags.vertical : igem.id;
        const pack = packs.find((candidate) => candidate.id === packId);
        if (!pack) {
          throw new CliError(
            `unknown --vertical: ${packId}\nexpected one of ${packs.map((candidate) => candidate.id).join(", ")}`,
            "UNKNOWN_VERTICAL",
          );
        }
        if (flags.preview === true) {
          const excludes = repeated.exclude ?? [];
          const known = new Set<string>(PROMPT_FIELDS);
          for (const name of excludes) {
            if (!known.has(name)) {
              throw new CliError(
                `unknown --exclude field: ${name}\nexpected one of ${PROMPT_FIELDS.join(", ")}\n${PREVIEW_USAGE}`,
              );
            }
          }
          const fragment = store.getFragment(fragmentId, PRINCIPAL.ownerId);
          if (!fragment) throw new CliError(`fragment not found: ${fragmentId}`, "NOT_FOUND");
          // The preview shows the exact bytes a send would carry, so it must pass
          // the same admission decision the send does, through the same core
          // seam. Skipping the write must not skip the screen: a refused
          // fragment never reaches a provider, and its text must not come back
          // out of `--preview` (#318). `--bsl` means the same thing on both
          // paths, or the two can drift apart in opposite directions.
          const previewAt = new Date().toISOString();
          const previewConstraints = createConstraintState(
            pack.id,
            pack.questions,
            previewAt,
          );
          screenBiosafety(fragment, previewConstraints, parseTeamBsl(flags));
          if (!(reconstructor instanceof ModelReconstructor)) {
            throw new CliError(
              "--preview needs a model provider: LATENT_RECONSTRUCTOR=template has no request bytes to show",
            );
          }
          emit(
            reconstructor.preview(
              {
                fragment,
                verticalId: pack.id,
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
          throw new CliError(`--exclude only applies to --preview\n${PREVIEW_USAGE}`);
        }
        const teamBsl = parseTeamBsl(flags);
        const result = await app.develop(fragmentId, {
          teamBsl,
          vertical: pack.id,
        });
        const first = app.nextQuestion(result.idea.id).question;
        emit({
          id: result.idea.id,
          status: result.idea.status,
          vertical: result.idea.vertical,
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
          throw new CliError("latent confirm <idea-id> <assumption-id> | --all");
        }
        if (all && target !== undefined) {
          throw new CliError("--all cannot be combined with an assumption id");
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

      case "park":
      case "kill": {
        const ideaId = positionals[0];
        const usage = `latent ${command} <idea-id> --reason "..." [--yes]`;
        if (!ideaId) throw new CliError(usage);
        const reason = typeof flags.reason === "string" ? flags.reason.trim() : "";
        if (reason === "") {
          throw new CliError(`--reason is required: ${usage}`);
        }
        await confirmChange(flags, `${command} ${ideaId}`);
        const options = {
          reason,
          principal: { kind: "human" as const, id: "cli" },
        };
        const updated =
          command === "park" ? app.parkIdea(ideaId, options) : app.killIdea(ideaId, options);
        emit({ id: updated.id, status: updated.status });
        return 0;
      }

      case "incubate": {
        const ideaId = positionals[0];
        if (!ideaId) throw new CliError("latent incubate <idea-id> [--yes]");
        await confirmChange(flags, `incubate ${ideaId}`);
        const result = await app.startIncubation(ideaId);
        emit({ idea_id: ideaId, job_id: result.job_id, ref: result.ref });
        return 0;
      }

      case "revive": {
        const ideaId = positionals[0];
        if (!ideaId) throw new CliError("latent revive <idea-id>");
        const updated = app.reviveIdea(ideaId, {
          principal: { kind: "human", id: "cli" },
        });
        emit({ id: updated.id, status: updated.status });
        return 0;
      }

      case "report": {
        const sub = positionals[0];
        if (sub === "decisions") {
          const counts = store.ideaStatusCounts();
          const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
          const parked = counts.parked ?? 0;
          const killed = counts.killed ?? 0;
          const briefed = counts.briefed ?? 0;
          // Three decimals, as the card asks: 1/3 is 0.333, not 0.33.
          const decided_share =
            total === 0 ? 0 : Math.round(((parked + killed) / total) * 1000) / 1000;
          emit({ total, parked, killed, briefed, decided_share });
          return 0;
        }
        throw new CliError("latent report decisions [--json]");
      }

      case "followup": {
        const sub = positionals[0];
        if (sub === "add") {
          const ideaId = positionals[1];
          if (!ideaId) {
            throw new CliError("latent followup add <idea-id> --due <iso> --note <text>");
          }
          const due = typeof flags.due === "string" ? flags.due : null;
          if (due === null) {
            throw new CliError("--due is required: latent followup add <idea-id> --due <iso> --note <text>");
          }
          const dueAt = new Date(due);
          if (Number.isNaN(dueAt.getTime())) throw new CliError(`--due is not a date: ${due}`);
          const note = typeof flags.note === "string" ? flags.note : null;
          if (note === null || note.trim() === "") {
            throw new CliError("--note is required: latent followup add <idea-id> --due <iso> --note <text>");
          }
          requireIdea(store, ideaId);
          emit(
            store.recordFollowUp({
              ownerId: PRINCIPAL.ownerId,
              id: `fu_${randomUUID()}`,
              idea_id: ideaId,
              due_at: dueAt.toISOString(),
              note,
            }),
          );
          return 0;
        }
        if (sub === "list") {
          const raw = typeof flags.now === "string" ? flags.now : new Date().toISOString();
          const now = new Date(raw);
          if (Number.isNaN(now.getTime())) throw new CliError(`--now is not a date: ${raw}`);
          emit(store.dueFollowUps(PRINCIPAL.ownerId, now));
          return 0;
        }
        throw new CliError("latent followup list | latent followup add <idea-id> --due <iso> --note <text>");
      }

      case "decide": {
        const ideaId = positionals[0];
        if (!ideaId) throw new CliError("missing idea id");
        const all = flags.all === true;
        const gateId = all ? null : positionals[1];
        const rawStatus = positionals[all ? 1 : 2] ?? "";
        const reason = typeof flags.reason === "string" ? flags.reason : null;
        // `#166`: a waiver carries the id of the human approval that authorised
        // it. The CLI does not invent one; the same engine refusal the API
        // answers is what stops a waiver without it.
        const approvalId =
          typeof flags["approval-id"] === "string" ? flags["approval-id"] : null;
        const options = { reason, approval_id: approvalId };

        if (!all && !gateId) {
          throw new CliError("latent decide <idea-id> <gate-id> <status>");
        }

        const updated = all
          ? app.decideGates(ideaId, rawStatus, options)
          : [app.decideGate(ideaId, gateId as string, rawStatus, options)];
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

      case "interview": {
        const ideaId = positionals[0];
        // #340: the printer adds `USAGE: `, so this literal never does.
        if (!ideaId) throw new CliError("latent interview <idea-id>");
        // Nothing needs typing, so a finished interview is a success without a TTY.
        const done = app.nextQuestion(ideaId);
        if (!done.question) {
          if (flags.json) {
            emit({ idea_id: ideaId, ...interviewProgress(done) });
          } else {
            console.log("interview complete: 0 questions remaining");
          }
          return 0;
        }
        if (process.stdin.isTTY !== true) {
          throw new CliError(
            "interview needs a TTY; pass the answers with `latent answer`, or run it in a terminal",
            "NEEDS_TTY",
          );
        }
        const rl = createInterface({
          input: process.stdin,
          // #189 review B1: `question()` writes the prompt (and echoes input in
          // terminal mode) to this stream, so under `--json` it must be stderr —
          // otherwise stdout is prompts followed by the envelope and
          // `latent interview <id> --json | jq` cannot parse it.
          output: flags.json ? process.stderr : process.stdout,
        });
        const onSigint = () => {
          // Each answer is already persisted; closing the loop loses nothing.
          console.error("interview paused; answers so far are saved");
          rl.close();
          process.exit(0);
        };
        process.once("SIGINT", onSigint);
        try {
          // Under `--json` the progress lines go to stderr, so stdout carries
          // exactly one document: the closing envelope.
          const say = flags.json
            ? (line: string) => console.error(line)
            : (line: string) => console.log(line);
          // #389 N1: EOF is a third exit path. readline's `question()` never
          // settles when stdin closes (Ctrl-D, or a piped script that ends), so
          // the process used to drain silently: no pause line, and under
          // `--json` no envelope — the opposite of what `docs/api.md:388`
          // promises. EOF is the pause answer here, which is the same state the
          // loop already knows how to leave: it says so, and the envelope is
          // written below.
          let eof = false;
          rl.once("close", () => {
            eof = true;
          });
          const ask = (prompt: string) =>
            new Promise<string>((resolve) => {
              if (eof) {
                resolve("q");
                return;
              }
              let settled = false;
              const finish = (value: string) => {
                if (settled) return;
                settled = true;
                rl.off("close", onClose);
                resolve(value);
              };
              const onClose = () => finish("q");
              rl.once("close", onClose);
              // `readline/promises` settles this promise on an answer or a
              // rejection, never on EOF — the close listener above covers that.
              rl.question(prompt).then(
                (answer) => finish(answer),
                () => finish("q"),
              );
            });
          const code = await runInterview(ideaId, app, { ask, say });
          if (flags.json) {
            // #189 review B1: one source for both fields, so a finished run
            // cannot say `remaining > 0` while `complete` is true.
            emit({
              idea_id: ideaId,
              ...interviewProgress(app.nextQuestion(ideaId)),
            });
          }
          return code;
        } finally {
          process.off("SIGINT", onSigint);
          rl.close();
        }
      }

      case "ask": {
        const view = app.nextQuestion(positionals[0] ?? "");
        emit({
          idea_id: view.idea_id,
          ready: view.ready,
          blocking: view.blocking,
          question: view.question,
          priors: view.priors,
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
            "latent answer <idea-id> <variable> <value>",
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

      case "export": {
        // #187 AC4: the loop should end in a document someone else can read.
        const ideaId = positionals[0];
        if (!ideaId) {
          throw new CliError(
            "latent export <idea-id> [--format md|json|html] [-o file] [--out <dir>]",
          );
        }
        const format = typeof flags.format === "string" ? flags.format : undefined;
        if (format !== undefined && !["md", "json", "html"].includes(format)) {
          throw new CliError(
            `--format must be one of md, json, html, got "${format}"`,
          );
        }
        const target = typeof flags.out === "string" ? flags.out : "-";
        // `#770`: a target is a directory when it already is one or is written
        // with a trailing slash. Refuse before compiling or writing anything.
        const directory = isDirectoryTarget(target);
        if (directory) assertEmptyExportDirectory(target);

        // `compileBrief` is the one compiler: an export that compiled its own
        // document would be a second source of truth for the same brief.
        const view = app.getIdeaView(ideaId);
        let brief: unknown = null;
        let briefError: string | null = null;
        try {
          brief = await app.compileBrief(ideaId);
        } catch (error) {
          // A brief that cannot compile is a fact about this idea. JSON reports
          // it (`brief: null`, `brief_error`), because refusing would hide the
          // ledger and gates that are perfectly exportable.
          briefError = describeError(error);
        }

        if (!directory && format !== undefined && format !== "json" && brief === null) {
          // A document export needs a document. Refusing names the next step
          // instead of writing an empty file that looks like a real brief.
          throw new CliError(
            `no brief to export: ${briefError ?? "not compiled"}\nrun "latent brief ${ideaId}" once the blocking constraints are answered`,
            "NO_BRIEF",
          );
        }

        let spec: unknown = null;
        let specError: string | null = null;
        try {
          spec = compileSpec({
            idea: view.idea,
            claims: view.claims,
            gates: view.gates,
          });
        } catch (error) {
          specError = describeError(error);
        }

        const bundle = {
          idea: view.idea,
          claims: view.claims,
          gates: view.gates,
          brief,
          brief_error: briefError,
          spec,
          spec_error: specError,
        };
        // `#770`: a directory target is a portable package, not a single
        // document. `--format` is validated, but the package always carries the
        // brief and spec when they compile; a missing brief is recorded in the
        // manifest instead of being fatal.
        if (directory) {
          const files = writeExportDirectory(target, view.idea.id, {
            idea: view.idea,
            claims: view.claims,
            gates: view.gates,
            brief,
            briefError,
            spec,
            specError,
          });
          if (jsonOutput) {
            emit({ out: target, files });
          } else {
            console.error(`wrote ${target}`);
          }
          return 0;
        }
        // `--json` alone asks for the envelope (the JSON package inside it),
        // `--format json` prints that package as the document. Same rule as
        // `brief`, so a caller does not learn two behaviours for one flag.
        if (format === undefined && jsonOutput) {
          emit(bundle);
          return 0;
        }
        const document =
          format === "json"
            ? JSON.stringify(bundle, null, 2)
            : format === "html"
              ? exportBriefHtml(brief as Parameters<typeof exportBriefHtml>[0])
              : renderBriefMarkdown(brief as Parameters<typeof renderBriefMarkdown>[0]);

        if (target === "-") {
          console.log(document);
          return 0;
        }
        writeFileSync(target, document.endsWith("\n") ? document : `${document}\n`);
        // The confirmation goes to stderr so a caller that redirects stdout gets
        // the document and nothing else.
        console.error(`wrote ${target}`);
        return 0;
      }

      case "brief": {
        // `latent brief undo <idea-id> [--to <version>]` (#191 AC3). The subcommand
        // form is checked first because `undo` is a legal idea id otherwise, and a
        // silent compile when the user asked to undo is worse than a usage error.
        if (positionals[0] === "undo") {
          const target = positionals[1];
          if (!target) throw new CliError("latent brief undo <idea-id> [--to <version>]");
          const rawTo = flags.to;
          const to = rawTo === undefined ? undefined : Number(rawTo);
          if (
            to !== undefined &&
            (!Number.isInteger(to) || to < 1 || String(to) !== String(rawTo))
          ) {
            throw new CliError(`--to must be a positive integer, got "${String(rawTo)}"`);
          }
          const undone = app.undoBrief(target, to);
          if (jsonOutput) {
            emit(undone);
          } else {
            console.log(
              `brief ${target}: v${undone.from} -> v${undone.to} (appended as v${undone.version})`,
            );
          }
          return 0;
        }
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

      case "verify": {
        // #187 AC3: verification is a question about the ledger, not a reason to
        // compile a document. An unsupported or contradicted claim is exit 3,
        // the same refusal a brief would answer, so a script can gate on it.
        const ideaId = positionals[0];
        if (!ideaId) throw new CliError("latent verify <idea-id>");
        const result = await app.verifyIdea(ideaId);
        if (jsonOutput) {
          emit(result);
        } else {
          const { verified, inferred, unsupported, contradicted, unknown } =
            result.counts;
          console.log(
            `verify ${ideaId}: ${result.total} claim(s) — verified ${verified}, inferred ${inferred}, unsupported ${unsupported}, contradicted ${contradicted}, unknown ${unknown}`,
          );
          for (const item of result.changed) {
            console.error(`changed ${item.id}: ${item.from} -> ${item.to}`);
          }
        }
        return result.counts.unsupported > 0 || result.counts.contradicted > 0
          ? 3
          : 0;
      }

      case "eval": {
        const sub = positionals[0];
        const panelSub = sub === "panel" ? positionals[1] : undefined;
        const file = sub === "panel" ? undefined : positionals[1];
        const casesDir =
          typeof flags.cases === "string" ? flags.cases : undefined;
        const format = typeof flags.format === "string" ? flags.format : undefined;
        const suiteDir = typeof flags.suite === "string" ? flags.suite : undefined;
        // #340: the printer adds `USAGE: `, so the literal never does. The
        // suite form is named here so an undersupplied `--cases` prints the
        // whole contract once instead of a misleading single-file usage.
        const evalUsage =
          "latent eval <validate|replay> <file> | latent eval replay --cases <dir> [--out <path>] [--format md|json] | latent eval report --suite <dir> [--format json|md] | latent eval collisions --labels <file> [--cases <dir>] [--format md|json] | latent eval calibration [--format json|md] | latent eval reconstruction [--days <n>] [--json] | latent eval resurfacing [--json] | latent eval panel export --suite <dir> --out <dir> [--seed <n>] [--run-id <id>] | latent eval panel score --run <run.json> --scores <sheet.jsonl> [--format md|json]";
        const panelUsage =
          "latent eval panel export --suite <dir> --out <dir> [--seed <n>] [--run-id <id>] | latent eval panel score --run <run.json> --scores <sheet.jsonl> [--format md|json]";
        if (sub === "collisions") {
          // `latent eval collisions --labels <file> [--cases <dir>]` (#193 AC4).
          // The labels are ground truth and the engine's own report is the
          // prediction; a case the adapter never looked at stays unchecked.
          const labelsPath =
            typeof flags.labels === "string" ? flags.labels : undefined;
          const labelsUsage =
            "latent eval collisions --labels <file> [--cases <dir>] [--format md|json]";
          if (file !== undefined || suiteDir !== undefined || flags.out !== undefined) {
            throw new CliError(labelsUsage);
          }
          if (labelsPath === undefined) throw new CliError(labelsUsage);
          if (format !== undefined && !["md", "json"].includes(format)) {
            throw new CliError(`--format must be one of md, json, got "${format}"`);
          }

          let labelsRaw: string;
          try {
            labelsRaw = readFileSync(resolve(labelsPath), "utf8");
          } catch {
            throw new CliError(`labels file not found: ${labelsPath}`, "NOT_FOUND");
          }
          let labelsValue: unknown;
          try {
            labelsValue = JSON.parse(labelsRaw) as unknown;
          } catch {
            throw new CliError(
              `labels file is not valid JSON: ${labelsPath}`,
              "INVALID_JSON",
            );
          }
          if (
            typeof labelsValue !== "object" ||
            labelsValue === null ||
            Array.isArray(labelsValue) ||
            !Array.isArray((labelsValue as { labels?: unknown }).labels)
          ) {
            throw new CliError(
              `labels file is invalid: ${labelsPath}\n  - labels must be an array`,
              "INVALID_LABELS",
              { issues: ["labels must be an array"] },
            );
          }
          const document = labelsValue as LabelledCollisions;

          const casesDirPath =
            typeof flags.cases === "string"
              ? flags.cases
              : "data/replay/fixtures/valid";
          const casesPath = resolve(casesDirPath);
          let caseNames: string[];
          try {
            caseNames = readdirSync(casesPath)
              .filter((name) => name.endsWith(".json"))
              .sort();
          } catch {
            throw new CliError(
              `replay suite not found: ${casesDirPath}`,
              "NOT_FOUND",
            );
          }
          if (caseNames.length === 0) {
            throw new CliError(
              `replay suite has no cases: ${casesDirPath}`,
              "INVALID_REPLAY_CASE",
            );
          }

          const cases = new Map<string, CollisionLabelCase>();
          const replayById = new Map<string, ReplayCase>();
          for (const name of caseNames) {
            let raw: string;
            try {
              raw = readFileSync(join(casesPath, name), "utf8");
            } catch {
              throw new CliError(`replay case unreadable: ${name}`, "NOT_FOUND");
            }
            let value: unknown;
            try {
              value = JSON.parse(raw) as unknown;
            } catch {
              throw new CliError(
                `replay case is not valid JSON: ${name}`,
                "INVALID_JSON",
              );
            }
            const issues = validateReplayCase(value);
            if (issues.length > 0) {
              const id =
                typeof value === "object" &&
                value !== null &&
                typeof (value as { metadata?: { id?: unknown } }).metadata
                  ?.id === "string"
                  ? (value as { metadata: { id: string } }).metadata.id
                  : name;
              throw new CliError(
                `replay case is invalid: ${id}\n${issues
                  .map((issue) => `  - ${issue.code} at ${issue.path}: ${issue.message}`)
                  .join("\n")}`,
                "INVALID_REPLAY_CASE",
                { issues, case_id: id },
              );
            }
            const replay = value as ReplayCase;
            if (replayById.has(replay.metadata.id)) {
              throw new CliError(
                `replay case id ${replay.metadata.id} appears in more than one file (${name})`,
                "INVALID_REPLAY_CASE",
              );
            }
            cases.set(replay.metadata.id, {
              prior_ids: replay.prior_art.map((prior) => prior.id),
              candidates: replay.expected_candidates.map((candidate) => candidate.id),
            });
            replayById.set(replay.metadata.id, replay);
          }

          const labelIssues = checkCollisionLabels(document, cases);
          if (labelIssues.length > 0) {
            throw new CliError(
              `labels file is invalid: ${labelsPath}\n${labelIssues
                .map((issue) => `  - ${issue}`)
                .join("\n")}`,
              "INVALID_LABELS",
              { issues: labelIssues },
            );
          }

          const wanted = new Set(document.labels.map((entry) => entry.case));
          const reports: CandidateCollisionReport[] = [];
          const reported = new Set<string>();
          for (const [caseId, replay] of replayById) {
            if (!wanted.has(caseId)) continue;
            const graph = graphFromPriorArt(
              replay.prior_art.map((prior) => ({
                id: prior.id,
                label: prior.title,
                mechanism: prior.mechanism,
                interface: prior.interface,
                host: "",
                readout: "",
                url: prior.url,
              })),
            );
            for (const candidate of replay.expected_candidates) {
              if (reported.has(candidate.id)) {
                throw new CliError(
                  `labels file is invalid: candidate ${candidate.id} appears in more than one replay case`,
                  "INVALID_LABELS",
                  {
                    issues: [
                      `candidate ${candidate.id} appears in more than one replay case`,
                    ],
                  },
                );
              }
              reported.add(candidate.id);
              const report = collisionReport(candidate, graph);
              reports.push({ candidate: candidate.id, hits: report.hits });
            }
          }

          const metrics = collisionMetrics(document.labels, reports);
          if (flags.json) emit(metrics);
          else console.log(renderCollisionMetricsMarkdown(metrics));
          return 0;
        }

        if (sub === "reconstruction") {
          // `latent eval reconstruction [--days 7] [--json]` (#194). It reads the
          // event log, not a file: a hand-built file would be a second source of
          // truth for the same counts, and the window is a parameter of the read.
          if (file !== undefined || casesDir !== undefined) {
            throw new CliError("latent eval reconstruction [--days <n>] [--json]");
          }
          const rawDays = flags.days;
          // `Number` accepts `" 7 "`, `"7e0"` and `"0x7"`; a window is a count of
          // days, so only the canonical spelling is accepted and the refusal
          // message is true of everything it rejects.
          if (rawDays !== undefined && (typeof rawDays !== "string" || !/^[1-9]\d*$/.test(rawDays))) {
            throw new CliError(
              `--days must be a positive whole number, got "${String(rawDays)}"`,
            );
          }
          const days = rawDays === undefined ? 7 : Number(rawDays);
          const metrics = reconstructionMetrics(openStore().listEvents(PRINCIPAL.ownerId), {
            windowDays: days,
            now: new Date(),
          });
          if (flags.json) {
            emit(metrics);
          } else {
            console.log(reconstructionReport(metrics, days));
          }
          return 0;
        }
        if (sub === "resurfacing") {
          // `latent eval resurfacing [--json]` (#712). It reads the resurfacing
          // log and derives the UTC ISO week from `LATENT_NOW`, so the report
          // is reproducible and a zero-accepted week keeps its real sample.
          if (file !== undefined || casesDir !== undefined) {
            throw new CliError("latent eval resurfacing [--json]");
          }
          const nowRaw = process.env.LATENT_NOW;
          const now = nowRaw === undefined ? new Date() : new Date(nowRaw);
          if (Number.isNaN(now.getTime())) {
            throw new CliError(
              `LATENT_NOW must be an ISO 8601 timestamp: ${nowRaw}`,
            );
          }
          const report = resurfacingEvalReport(
            store.listEvents(PRINCIPAL.ownerId),
            { now },
          );
          if (flags.json) {
            emit(report);
          } else {
            console.log(resurfacingReport(report));
          }
          return 0;
        }
        if (sub === "calibration") {
          // `latent eval calibration [--format json|md]` (#196, #710). It reads
          // the durable calibration ledger, not a file: the pairs the
          // `Calibrator` recorded are already persisted, and a file argument
          // here would be a second, hand-built source of truth for the same
          // numbers. The port carries no answered variable, so the prediction
          // id is the calibration key.
          if (file !== undefined || casesDir !== undefined) {
            throw new CliError("latent eval calibration [--format json|md]");
          }
          if (format !== undefined && !["md", "json"].includes(format)) {
            throw new CliError(
              `--format must be one of md, json, got "${format}"`,
            );
          }
          const report = calibrationFromPairs(
            store.listCalibrationRecords(PRINCIPAL.ownerId),
          );
          if (format === "md") {
            process.stdout.write(renderCalibrationMarkdown(report));
          } else {
            print(report);
          }
          return 0;
        }
        if (sub === "report") {
          // `latent eval report --suite <dir> [--format json|md]` (#192a). It is
          // the same run as `eval replay --cases`, read as a rate with an
          // interval instead of a per-case list; neither refuses a case the
          // other accepts.
          if (casesDir !== undefined) {
            throw new CliError("latent eval report reads --suite <dir>, not --cases");
          }
          if (suiteDir === undefined) {
            throw new CliError("latent eval report --suite <dir> [--format json|md]");
          }
          if (file !== undefined) {
            throw new CliError("latent eval report takes a directory, not a case file");
          }
          if (format !== undefined && !["md", "json"].includes(format)) {
            throw new CliError(`--format must be one of md, json, got "${format}"`);
          }
          if (flags.out !== undefined) {
            throw new CliError("--out is not a report flag: the report is printed");
          }
        }
        // `--suite` on any other eval sub-command never reaches here: the flag
        // registry refuses it by name before the branch runs.
        if (
          sub !== "validate" &&
          sub !== "replay" &&
          sub !== "report" &&
          sub !== "collisions" &&
          sub !== "panel"
        ) {
          throw new CliError(evalUsage);
        }
        if (sub === "panel") {
          if (panelSub !== "export" && panelSub !== "score") {
            throw new CliError(panelUsage);
          }
          if (casesDir !== undefined || file !== undefined) {
            throw new CliError(panelUsage);
          }
          if (panelSub === "export") {
            if (format !== undefined || flags.run !== undefined || flags.scores !== undefined) {
              throw new CliError(
                "latent eval panel export --suite <dir> --out <dir> [--seed <n>] [--run-id <id>]",
              );
            }
          } else if (flags.suite !== undefined || flags.out !== undefined || flags.seed !== undefined || flags["run-id"] !== undefined) {
            throw new CliError(
              "latent eval panel score --run <run.json> --scores <sheet.jsonl> [--format md|json]",
            );
          }
        } else if (sub === "report") {
          // Validated above; the run happens after `readCase` is in scope.
        } else if (casesDir !== undefined) {
          if (sub !== "replay") throw new CliError(evalUsage);
          if (format !== undefined && !["md", "json"].includes(format)) {
            throw new CliError(
              `--format must be one of md, json, got "${format}"`,
            );
          }
        } else if (!file) {
          throw new CliError(evalUsage);
        } else if (flags.out !== undefined) {
          // `--out` names the suite report; accepting it for one case would
          // silently write nothing (review finding 5 at `79dd032`).
          throw new CliError("--out only applies to --cases <dir>");
        } else if (format !== undefined && !["md", "json"].includes(format)) {
          throw new CliError(`--format must be one of md, json, got "${format}"`);
        }
        const readCase = (path: string, label: string): ReplayCase => {
          let raw: string;
          try {
            raw = readFileSync(resolve(path), "utf8");
          } catch {
            throw new CliError(`replay case not found: ${label}`, "NOT_FOUND");
          }
          let value: unknown;
          try {
            value = JSON.parse(raw) as unknown;
          } catch {
            throw new CliError(
              `replay case is not valid JSON: ${label}`,
              "INVALID_JSON",
            );
          }
          const issues = validateReplayCase(value);
          if (issues.length > 0) {
            const id =
              typeof value === "object" &&
              value !== null &&
              typeof (value as { metadata?: { id?: unknown } }).metadata
                ?.id === "string"
                ? (value as { metadata: { id: string } }).metadata.id
                : label;
            // Name the case so a suite cannot fail without saying which file
            // was broken; a skip here would be the silent drop #16 forbids.
            throw new CliError(
              `replay case is invalid: ${id}\n${issues
                .map((issue) => `  - ${issue.code} at ${issue.path}: ${issue.message}`)
                .join("\n")}`,
              "INVALID_REPLAY_CASE",
              { issues, case_id: id },
            );
          }
          return value as ReplayCase;
        };

        // `#574`: the panel kit. Cards are built from validated replay cases,
        // and the score sheet is read through the same protocol the document
        // defines; neither branch runs a reconstruction or re-judges a case.
        if (sub === "panel") {
          if (panelSub === "export") {
            const outDir = typeof flags.out === "string" ? flags.out : undefined;
            const suite = typeof flags.suite === "string" ? flags.suite : undefined;
            if (outDir === undefined || suite === undefined) throw new CliError(panelUsage);
            const seedRaw = flags.seed;
            let seed: number;
            if (seedRaw === undefined) {
              seed = Math.floor(Date.now() / 1000) >>> 0;
            } else {
              const parsed = Number(seedRaw);
              if (!Number.isInteger(parsed) || parsed < 0 || parsed > 0xffff_ffff) {
                throw new CliError("--seed must be an unsigned 32-bit integer");
              }
              seed = parsed;
            }
            const runId =
              typeof flags["run-id"] === "string"
                ? flags["run-id"]
                : `panel-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${seed}`;
            if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(runId)) {
              throw new CliError(
                "--run-id must be 3-64 lowercase letters, digits or hyphens and start with a letter or digit",
              );
            }
            const dir = resolve(suite);
            let names: string[];
            try {
              names = readdirSync(dir)
                .filter((name) => name.endsWith(".json"))
                .sort();
            } catch {
              throw new CliError(`replay suite not found: ${suite}`, "NOT_FOUND");
            }
            if (names.length === 0) {
              throw new CliError(`replay suite has no cases: ${suite}`, "INVALID_REPLAY_CASE");
            }
            const cases = names.map((name) => readCase(join(dir, name), name));
            const exported = buildPanelExport(cases, {
              runId,
              seed,
              suite: dir,
              now: new Date().toISOString(),
            });
            if (exported.cards.length === 0) {
              throw new CliError(
                "no eligible panel cases: every case in the suite is illustrative",
                "INVALID_REPLAY_CASE",
              );
            }
            const out = resolve(outDir);
            const runPath = join(out, "run.json");
            mkdirSync(out, { recursive: true });
            // `wx` creates and fails if the file exists, so a concurrent export
            // cannot slip between the check and the write (CodeQL js/file-system-race).
            // `--force` is the explicit overwrite path and keeps `w`.
            try {
              writeFileSync(runPath, `${JSON.stringify(exported.run, null, 2)}\n`, {
                flag: flags.force === true ? "w" : "wx",
              });
            } catch (error) {
              if (
                flags.force !== true &&
                (error as NodeJS.ErrnoException).code === "EEXIST"
              ) {
                throw new CliError(
                  `panel run already exists: ${runPath} (choose another --out, or pass --force)`,
                  "INVALID_PANEL_SCORE",
                );
              }
              throw error;
            }
            writeFileSync(
              join(out, "cards.jsonl"),
              `${exported.cards.map((card) => JSON.stringify(card)).join("\n")}\n`,
            );
            writeFileSync(join(out, "cards.md"), renderPanelCardsMarkdown(exported));
            const summary = {
              run_id: exported.run.run_id,
              seed: exported.run.seed,
              out,
              cases: exported.cards.length,
              excluded: exported.run.excluded,
            };
            if (jsonOutput) emit(summary);
            else {
              console.log(`run: ${summary.run_id}`);
              console.log(`seed: ${summary.seed}`);
              console.log(`cards: ${summary.cases}`);
              console.log(`excluded: ${summary.excluded.length}`);
              console.log(`out: ${summary.out}`);
            }
            return 0;
          }

          const runPath = typeof flags.run === "string" ? flags.run : undefined;
          const scoresPath = typeof flags.scores === "string" ? flags.scores : undefined;
          if (runPath === undefined || scoresPath === undefined) throw new CliError(panelUsage);
          if (format !== undefined && !["md", "json"].includes(format)) {
            throw new CliError(`--format must be one of md, json, got "${format}"`);
          }
          const readPanelJson = (path: string, label: string): unknown => {
            let raw: string;
            try {
              raw = readFileSync(resolve(path), "utf8");
            } catch {
              throw new CliError(`${label} not found: ${path}`, "NOT_FOUND");
            }
            try {
              return JSON.parse(raw) as unknown;
            } catch {
              throw new CliError(`${label} is not valid JSON: ${path}`, "INVALID_JSON");
            }
          };
          const runValue = readPanelJson(runPath, "panel run");
          if (
            typeof runValue !== "object" ||
            runValue === null ||
            typeof (runValue as { run_id?: unknown }).run_id !== "string" ||
            !Array.isArray((runValue as { cases?: unknown }).cases) ||
            !(runValue as { cases: unknown[] }).cases.every(
              (entry) =>
                typeof entry === "object" &&
                entry !== null &&
                typeof (entry as { case_id?: unknown }).case_id === "string" &&
                Number.isInteger((entry as { order?: unknown }).order),
            )
          ) {
            throw new CliError("panel run is not a run record", "INVALID_PANEL_SCORE");
          }
          const run = runValue as PanelRunRecord;
          let sheetText: string;
          try {
            sheetText = readFileSync(resolve(scoresPath), "utf8");
          } catch {
            throw new CliError(`score sheet not found: ${scoresPath}`, "NOT_FOUND");
          }
          const sheet = sheetText
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line !== "");
          try {
            const parsed = sheet.map((line) => {
              let value: unknown;
              try {
                value = JSON.parse(line) as unknown;
              } catch {
                throw new PanelScoreError("PANEL_LINE_INVALID", `score line is not JSON: ${line}`);
              }
              return parsePanelScoreLine(value, run);
            });
            const summary = summarizePanel(run, parsed);
            if (format === "md") {
              console.log(renderPanelMarkdown(summary));
            } else if (format === "json" || jsonOutput) {
              emit(summary);
            } else {
              console.log(`cases: ${summary.cases}`);
              console.log(`scored: ${summary.scored}`);
              console.log(
                `agreement: ${(summary.agreement * 100).toFixed(1)}% (95% CI ${(summary.wilson.low * 100).toFixed(1)}%-${(summary.wilson.high * 100).toFixed(1)}%)`,
              );
              console.log(`disagreements: ${summary.disagreements.length}`);
              console.log(`unresolved: ${summary.unresolved}`);
            }
            return 0;
          } catch (error) {
            if (error instanceof PanelScoreError) {
              throw new CliError(error.message, "INVALID_PANEL_SCORE", { code: error.code });
            }
            throw error;
          }
        }

        // One loader for both directory commands: `eval replay --cases` and
        // `eval report --suite` must agree on what a suite is, so a report can
        // never be computed over a different set of cases than the replay run.
        const loadSuite = async (
          casesDirPath: string,
        ): Promise<{
          suite: string;
          cases: Array<ReplayResult & { misses: ReplayMiss[] }>;
          misses: ReplayMiss[];
          totals: { cases: number; passed: number; failed: number };
          gate: SuiteGateSummary;
          collision: SuiteCollisionSummary;
        }> => {
          const dir = resolve(casesDirPath);
          let names: string[];
          try {
            names = readdirSync(dir)
              .filter((name) => name.endsWith(".json"))
              .sort();
          } catch {
            throw new CliError(`replay suite not found: ${casesDirPath}`, "NOT_FOUND");
          }
          if (names.length === 0) {
            throw new CliError(
              `replay suite has no cases: ${casesDirPath}`,
              "INVALID_REPLAY_CASE",
            );
          }
          const cases: Array<ReplayResult & { misses: ReplayMiss[] }> = [];
          const gatePredictor = createReplayGatePredictor(igem);
          const collisionDetector = createReplayCollisionDetector();
          for (const name of names) {
            const replay = readCase(join(dir, name), name);
            const result = await runReplayCase({
              case: replay,
              vertical: igem,
              reconstructor,
              gatePredictor,
              collisionDetector,
            });
            const caseMisses = replayMisses(result);
            // The named misses are the report's contract, but `result.passed`
            // is the core's. If the two ever disagree the CLI is judging by a
            // stale rule, so say so instead of printing a confident number.
            if ((caseMisses.length === 0) !== result.passed) {
              throw new CliError(
                `replay scoring disagrees with @latent/core for ${result.case_id}`,
                "INTERNAL",
              );
            }
            cases.push({ ...result, misses: caseMisses });
          }
          const misses = cases.flatMap((result) => result.misses);
          const passed = cases.filter((result) => result.misses.length === 0)
            .length;
          const summary = summarizeReplaySuite({ suite: dir, cases });
          return {
            suite: dir,
            cases,
            misses,
            totals: {
              cases: cases.length,
              passed,
              failed: cases.length - passed,
            },
            gate: summary.gate,
            collision: summary.collision,
          };
        };

        if (sub === "report") {
          const summary = summarizeReplaySuite(await loadSuite(suiteDir as string));
          // A report is a rate with an interval, so `--json` and `--format md`
          // print the same object; the status stays 0 even with disagreements,
          // because a report that exits non-zero for a failed case is a gate,
          // and every gate already exists (`docs/review.md`).
          if (flags.json || format === "json") {
            emit(summary);
            return 0;
          }
          if (format === "md") {
            console.log(renderSuiteSummaryMarkdown(summary));
            return 0;
          }
          console.log(`cases: ${summary.cases}`);
          console.log(
            `agreement: ${(summary.agreement * 100).toFixed(1)}% (95% CI ${(summary.wilson.low * 100).toFixed(1)}%-${(summary.wilson.high * 100).toFixed(1)}%)`,
          );
          if (summary.illustrative > 0) {
            console.log(
              `illustrative: ${summary.illustrative} of ${summary.cases} (demo cases, not evidence)`,
            );
          }
          console.log(`disagreements: ${summary.disagreements.length}`);
          console.log(
            summary.gate.available_cases === 0
              ? `gate: unavailable (0 of ${summary.cases} case(s))`
              : `gate: ${((summary.gate.mean_agreement ?? 0) * 100).toFixed(1)}% mean agreement over ${summary.gate.compared} comparison(s)`,
          );
          for (const line of renderSuiteCollisionMarkdown(summary.collision)) {
            console.log(line);
          }
          for (const disagreement of summary.disagreements) {
            for (const miss of disagreement.misses) {
              console.log(
                `  ${disagreement.case_id} ${miss.axis}: expected ${miss.expected}, got ${miss.actual}`,
              );
            }
          }
          return 0;
        }

        // Directory mode: `latent eval replay --cases <dir>`. One bad case
        // fails the whole run instead of being skipped and averaged away.
        if (sub === "replay" && casesDir !== undefined) {
          const report = {
            generated_at: new Date().toISOString(),
            ...(await loadSuite(casesDir)),
          };
          const out =
            typeof flags.out === "string"
              ? flags.out
              : "data/runtime/replay-report.json";
          const outPath = resolve(out);
          mkdirSync(dirname(outPath), { recursive: true });
          writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);

          // A suite that prints `failed: 1` and exits 0 is not a gate; the
          // status is the one thing a caller sees (review finding 1).
          const status = report.totals.failed === 0 ? 0 : 1;
          if (format === "md") {
            console.log(renderReplaySuiteMarkdown(report));
            return status;
          }
          if (format === "json" || flags.json === true) {
            emit(report);
            return status;
          }
          console.log(`cases: ${report.totals.cases}`);
          console.log(`passed: ${report.totals.passed}`);
          console.log(`failed: ${report.totals.failed}`);
          console.log(`report: ${out}`);
          return status;
        }

        // The suite branch returned above, so only the file form is left; the
        // repeat check is what narrows `file` for the reader below.
        if (!file) throw new CliError(evalUsage);
        const replay = readCase(file, file);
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
        if (format === "md") {
          console.log(renderReplayMarkdown(result));
        } else {
          emit(result);
        }
        return 0;
      }

      case "variant": {
        // `latent variant accept|edit|keep|delete <idea-id> <variant> [--diff-size n]`
        // (#194). One command, one event: the metric is derived from these rows, so
        // a command that wrote two would silently double a numerator.
        const verb = positionals[0];
        const ideaId = positionals[1];
        const variant = positionals[2];
        const verbToDecision: Record<string, "accept" | "edit" | "keep" | "delete"> = {
          accept: "accept",
          edit: "edit",
          keep: "keep",
          delete: "delete",
        };
        const decision = verb === undefined ? undefined : verbToDecision[verb];
        if (!decision) {
          throw new CliError(
            "latent variant <accept|edit|keep|delete> <idea-id> <variant> [--diff-size <n>]",
          );
        }
        if (ideaId === undefined || variant === undefined) {
          throw new CliError("both an idea id and a variant are required");
        }
        const rawDiff = flags["diff-size"];
        let diffSize: number | undefined;
        if (rawDiff !== undefined) {
          diffSize = Number(rawDiff);
          if (!Number.isInteger(diffSize) || diffSize < 0) {
            throw new CliError(
              `--diff-size must be a non-negative whole number, got "${String(rawDiff)}"`,
            );
          }
        }
        const recorded = app.recordReconstructionDecision(ideaId, variant, decision, {
          ...(diffSize === undefined ? {} : { diffSize }),
        });
        emit({
          idea_id: ideaId,
          variant,
          decision,
          event_id: recorded.event_id,
          event_type: recorded.type,
        });
        return 0;
      }

      case "taste": {
        // `#200`: preferences a person can look at and switch off. `show` is a
        // pure read of the events; `clear` moves the baseline, it does not
        // rewrite history; `disable` is a stored marker that also stops writes.
        const sub = positionals[0];
        const usage = "latent taste <show|clear|enable|disable>";
        if (!sub) throw new CliError(usage);
        if (positionals.length > 1) {
          throw new CliError(`${usage}\nunexpected argument: ${positionals[1]}`);
        }
        if (sub === "show") {
          const shown = taste.show();
          if (jsonOutput) {
            emit(shown);
            return 0;
          }
          if (!shown.enabled) {
            console.log("taste: disabled (LATENT_TASTE=off or `latent taste disable`)");
            return 0;
          }
          console.log(`enabled: yes`);
          console.log(`samples: ${shown.samples}`);
          for (const row of shown.features) {
            const sign = row.weight >= 0 ? "+" : "";
            console.log(`  ${row.name.padEnd(12)} ${sign}${row.weight.toFixed(4)}`);
          }
          if (shown.samples === 0) {
            console.log("(cold-start default: no keep/edit/delete signal yet)");
          }
          return 0;
        }
        if (sub === "clear") {
          const result = taste.clear();
          if (jsonOutput) emit(result);
          else console.log("cleared the learned preferences (the history is kept)");
          return 0;
        }
        if (sub === "disable") {
          const result = taste.disable();
          if (jsonOutput) emit(result);
          else console.log("taste disabled: no signal is written from now on");
          return 0;
        }
        if (sub === "enable") {
          const result = taste.enable();
          if (jsonOutput) emit(result);
          else console.log("taste enabled: keep/edit/delete signals are learned again");
          return 0;
        }
        // `#608` AC2: an unknown subcommand is the model's own signal code, not
        // a generic usage error; the exit map puts it at 1.
        throw new TasteError("TASTE_UNKNOWN_SIGNAL", `${usage}\nunknown subcommand: ${sub}`);
      }

      case "novelty": {
        const sub = positionals[0];
        const file = positionals[1];
        if (sub !== "check" || !file) {
          // #340: the printer adds `USAGE: `, so this literal never does.
          throw new CliError(
            "latent novelty check <candidate.json> [--prior <file>] [--blast <tabular>] [--format md|json]",
          );
        }
        let raw: string;
        try {
          raw = readFileSync(resolve(file), "utf8");
        } catch {
          throw new CliError(`candidate not found: ${file}`, "NOT_FOUND");
        }
        let value: unknown;
        try {
          value = JSON.parse(raw) as unknown;
        } catch {
          throw new CliError(
            `candidate is not valid JSON: ${file}`,
            "INVALID_JSON",
          );
        }
        const issues = validateCandidate(value);
        if (issues.length > 0) {
          throw new CliError(
            `candidate is invalid:\n${issues.map((issue) => `  - ${issue}`).join("\n")}`,
            "INVALID_CANDIDATE",
            { issues },
          );
        }
        const candidate = value as CandidateMechanism;
        const graph = new NoveltyGraph();
        if (typeof flags.prior === "string") {
          let priorRaw: string;
          try {
            priorRaw = readFileSync(resolve(flags.prior), "utf8");
          } catch {
            throw new CliError(`prior file not found: ${flags.prior}`, "NOT_FOUND");
          }
          let priorValue: unknown;
          try {
            priorValue = JSON.parse(priorRaw) as unknown;
          } catch {
            throw new CliError(
              `prior file is not valid JSON: ${flags.prior}`,
              "INVALID_JSON",
            );
          }
          const priorIssues = validatePriors(priorValue);
          if (priorIssues.length > 0) {
            throw new CliError(
              `prior file is invalid:\n${priorIssues.map((issue) => `  - ${issue}`).join("\n")}`,
              "INVALID_PRIOR",
              { issues: priorIssues },
            );
          }
          const built = graphFromPriorArt(priorValue as PriorArtEntry[]);
          for (const node of built.nodes()) graph.addNode(node);
        }
        let sequenceHits: SequenceHit[] = [];
        if (typeof flags.blast === "string") {
          let blastRaw: string;
          try {
            blastRaw = readFileSync(resolve(flags.blast), "utf8");
          } catch {
            throw new CliError(`BLAST file not found: ${flags.blast}`, "NOT_FOUND");
          }
          sequenceHits = parseBlastTabular(blastRaw);
        }
        const format = typeof flags.format === "string" ? flags.format : undefined;
        if (format !== undefined && !["md", "json"].includes(format)) {
          throw new CliError(`--format must be one of md, json, got "${format}"`);
        }
        const report = collisionReport(candidate, graph, { sequenceHits });
        if (format === "md") console.log(renderCollisionMarkdown(report));
        else emit(report);
        return 0;
      }

      case "promote": {
        const ideaId = positionals[0];
        if (!ideaId) {
          throw new CliError(
            "latent promote <idea-id> [--mode gates|waiver] [--reason \"...\"]",
          );
        }
        const rawMode = typeof flags.mode === "string" ? flags.mode : "gates";
        if (rawMode !== "gates" && rawMode !== "waiver") {
          throw new CliError(
            `--mode must be gates or waiver, got "${rawMode}"`,
          );
        }
        const idea = app.promote(ideaId, {
          mode: rawMode,
          reason: typeof flags.reason === "string" ? flags.reason : null,
        });
        if (jsonOutput) {
          emit(idea);
        } else {
          console.log(`promoted ${idea.id}: ${idea.status} (v${idea.version})`);
        }
        return 0;
      }

      case "spec": {
        const idea = requireIdea(store, positionals[0]);
        const claims = store.listClaims(idea.id, PRINCIPAL.ownerId);
        const gates = store.listGates(idea.id, PRINCIPAL.ownerId);
        const spec = compileSpec({ idea, claims, gates });
        // `#191` AC1: a compile is appended to `spec_versions`, so the document a
        // person was shown can be recovered after a recompile. The store refuses a
        // spec that does not validate against `spec.schema.json`.
        store.appendSpecVersion(spec, PRINCIPAL.ownerId);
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

      case "claim": {
        const sub = positionals[0];
        const ideaId = positionals[1];
        const claimId = positionals[2];
        if (sub === "add-source") {
          const usage =
            "latent claim add-source <idea-id> <claim-id> --kind <kind> --url <url> --span <text>";
          if (!ideaId || !claimId) throw new CliError(usage);
          const kind = typeof flags.kind === "string" ? flags.kind : undefined;
          const url = typeof flags.url === "string" ? flags.url : undefined;
          if (!kind || !url) throw new CliError(usage);
          let content: string | undefined;
          const contentFile =
            typeof flags["content-file"] === "string"
              ? flags["content-file"]
              : undefined;
          if (contentFile !== undefined) {
            if (!existsSync(contentFile)) {
              throw new CliError(
                `MEDIA_UNREADABLE: no such file: ${contentFile}`,
                "MEDIA_UNREADABLE",
              );
            }
            content = readFileSync(contentFile, "utf8");
          }
          const result = await app.attachClaimSource(ideaId, claimId, {
            kind,
            url,
            ...(typeof flags.span === "string" ? { span: flags.span } : {}),
            ...(typeof flags.title === "string" ? { title: flags.title } : {}),
            ...(content === undefined ? {} : { content }),
            ...(typeof flags["snapshot-hash"] === "string"
              ? { snapshot_hash: flags["snapshot-hash"] }
              : {}),
            ...(typeof flags["accessed-at"] === "string"
              ? { accessed_at: flags["accessed-at"] }
              : {}),
          });
          emit(result);
          return 0;
        }
        if (sub === "verify") {
          if (!ideaId || !claimId) {
            throw new CliError("latent claim verify <idea-id> <claim-id>");
          }
          emit(await app.rejudgeClaim(ideaId, claimId));
          return 0;
        }
        throw new CliError(
          "latent claim add-source|verify <idea-id> <claim-id>",
        );
      }

      case "source": {
        const sub = positionals[0];
        const ideaId = positionals[1];
        const claimId = positionals[2];
        const usage =
          "latent source fetch <idea-id> <claim-id> --query <text> [--adapter fixture|crossref] [--cutoff YYYY-MM-DD] [--limit N] [--fixtures <dir>] [--mailto <email>]";
        if (sub !== "fetch" || !ideaId || !claimId) throw new CliError(usage);
        const query = typeof flags.query === "string" ? flags.query.trim() : "";
        if (query === "") throw new CliError("--query needs a value", "USAGE");
        const cutoff = typeof flags.cutoff === "string" ? flags.cutoff : null;
        // `Date.parse` reads much more than ISO: slash dates, dot dates and
        // month names, and it rolls an impossible day (`2020/02/30` becomes
        // March 1) instead of refusing it. The core calendar guard only knows
        // the hyphenated ISO leading date (`#658`, `#664`, `#678`, `#684`), so
        // a non-ISO spelling would slip past it and widen the cutoff. This
        // command advertises an ISO date or date-time, so the date part has to
        // be one before a time suffix reaches the guard.
        const isoCutoff = /^\d{4}(?:-\d{2}(?:-\d{2})?)?(?:[Tt \t]|$)/;
        if (
          cutoff !== null &&
          (!isoCutoff.test(cutoff.trim()) || !Number.isFinite(Date.parse(cutoff)))
        ) {
          throw new CliError(
            `--cutoff must be an ISO date or date-time, got "${cutoff}"`,
            "USAGE",
          );
        }
        const limit = flags.limit === undefined ? 5 : Number(flags.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
          throw new CliError("--limit needs an integer from 1 to 50", "USAGE");
        }
        const adapterName =
          typeof flags.adapter === "string" ? flags.adapter : "fixture";
        let adapter: SourceAdapter;
        try {
          if (adapterName === "fixture") {
            const dir = resolve(
              typeof flags.fixtures === "string"
                ? flags.fixtures
                : "data/sources/fixtures",
            );
            adapter = loadFixtureSourceAdapter(dir);
          } else if (adapterName === "crossref") {
            adapter = new CrossrefSourceAdapter({
              mailto:
                typeof flags.mailto === "string"
                  ? flags.mailto
                  : process.env.LATENT_CROSSREF_MAILTO,
            });
          } else {
            throw new CliError(
              `unknown source adapter: ${adapterName}`,
              "USAGE",
            );
          }
        } catch (error) {
          if (error instanceof CliError) throw error;
          throw new CliError(
            error instanceof Error ? error.message : String(error),
            "USAGE",
          );
        }
        const idea = requireIdea(store, ideaId);
        const claim = store
          .listClaims(idea.id, PRINCIPAL.ownerId)
          .find((item) => item.id === claimId);
        if (!claim) {
          throw new CliError(`claim not found: ${claimId}`, "NOT_FOUND");
        }
        const result = await acquireSource({
          claim,
          adapter,
          query,
          cutoff,
          limit,
        });
        // The snapshot is content-addressed; writing it before the claim is
        // harmless if the claim write refuses, because nothing points at it.
        store.putSnapshot(result.snapshot);
        const attached = await app.attachClaimSource(
          idea.id,
          claim.id,
          result.attachInput,
        );
        emit({
          claim_id: attached.claim.id,
          status: attached.promotion.status,
          outcome: attached.promotion.outcome,
          // A claim the scorer cannot index refuses for its own reason, so the
          // two silences do not print the same string (#624).
          reason: spanRefusalReason(
            result.span_refusal,
            attached.promotion.reason,
          ),
          source: attached.source,
          snapshot_hash: result.snapshot.hash,
          candidates: result.candidates.map((candidate) => ({
            id: candidate.id,
            url: candidate.url,
            published_at: candidate.published_at,
          })),
        });
        return 0;
      }

      case "ledger": {
        const sub = positionals[0];
        const ideaId = positionals[1];
        if (sub !== "export" || !ideaId) {
          throw new CliError(
            "latent ledger export <idea-id> [--format jsonl|md]",
          );
        }
        const idea = requireIdea(store, ideaId);
        const claims = store.listClaims(idea.id, PRINCIPAL.ownerId);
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

      case "status": {
        // #187 AC2: what the operator needs before deciding where to look next.
        const ideaId = positionals[0];
        if (!ideaId) throw new CliError("latent status <idea-id>");
        const view = app.getIdeaView(ideaId);
        const blocking = blockingGates(view.gates);
        // "Open" is `unconfirmed` in the schema; the word on the line is the
        // operator's, the enum stays the schema's.
        const openAssumptions = view.idea.assumptions.filter(
          (assumption) => assumption.status === "unconfirmed",
        ).length;
        // The usage rows carry a job id, not an idea id, so this is the
        // process-wide recorded spend and says so: a per-idea number would be
        // invented. "0" means nothing was metered, not that the idea is free.
        const spend = store.totals();
        if (jsonOutput) {
          emit({
            id: view.idea.id,
            status: view.idea.status,
            title: view.idea.title,
            open_assumptions: openAssumptions,
            assumptions: view.idea.assumptions.length,
            blocking_gates: blocking.length,
            blocking_questions: view.blocking,
            gates: view.gates.length,
            spend: { cost_cny: spend.cost_cny, calls: spend.calls },
          });
          return 0;
        }
        console.log(
          `${view.idea.status} · ${openAssumptions} open assumption${openAssumptions === 1 ? "" : "s"} · ` +
            `${blocking.length} blocking gate${blocking.length === 1 ? "" : "s"} · ` +
            `spent ¥${spend.cost_cny.toFixed(2)}`,
        );
        return 0;
      }

      case "job": {
        if (positionals[0] !== "list") {
          throw new CliError(`unknown command: ${commandName}\n\n${HELP}`, "UNKNOWN_COMMAND");
        }
        const rawStatus = flags.status;
        const status =
          rawStatus === undefined
            ? undefined
            : JOB_STATUSES.find((candidate) => candidate === rawStatus);
        if (rawStatus !== undefined && status === undefined) {
          throw new CliError(
            `--status must be one of: ${JOB_STATUSES.join(", ")}`,
            "INVALID_STATUS",
          );
        }
        const rawLimit = flags.limit;
        let limit = 20;
        if (rawLimit !== undefined) {
          if (typeof rawLimit !== "string" || !/^\d+$/.test(rawLimit)) {
            throw new CliError("--limit must be a whole number from 1 to 200");
          }
          limit = Number(rawLimit);
          if (limit < 1 || limit > 200) {
            throw new CliError("--limit must be a whole number from 1 to 200");
          }
        }
        const { jobs } = store.listJobsPage({ status, limit });
        if (jsonOutput) {
          emit({ items: jobs });
          return 0;
        }
        if (jobs.length === 0) {
          console.log("no jobs");
          return 0;
        }
        for (const job of jobs) {
          const errorLine = job.error?.split(/\r?\n/, 1)[0];
          console.log(
            `${job.id}  ${job.kind}  ${job.status}  ${job.key}  ${job.attempts}  ${job.updated_at}` +
              (errorLine === undefined ? "" : `  error=${errorLine}`),
          );
        }
        return 0;
      }

      case "list": {
        // #187 AC1: the loop cannot be run by someone who has to remember ids.
        const subject = positionals[0] ?? "ideas";
        if (subject !== "ideas" && subject !== "fragments") {
          throw new CliError(`latent list [fragments|ideas] [--limit N]\nunknown subject: ${subject}`);
        }
        const rawLimit = flags.limit;
        let limit = 20;
        if (rawLimit !== undefined) {
          if (typeof rawLimit !== "string" || !/^\d+$/.test(rawLimit)) {
            throw new CliError("--limit must be a whole number from 1 to 200");
          }
          limit = Number(rawLimit);
          if (limit < 1 || limit > 200) {
            throw new CliError("--limit must be a whole number from 1 to 200");
          }
        }
        if (subject === "fragments") {
          const items = store.listFragments(PRINCIPAL.ownerId, limit);
          if (jsonOutput) {
            emit({ items });
            return 0;
          }
          if (items.length === 0) {
            console.log("no fragments");
            return 0;
          }
          for (const fragment of items) {
            console.log(`${fragment.id}  ${fragment.kind ?? "text"}  ${fragment.content.slice(0, 60)}`);
          }
          return 0;
        }
        // `store.listIdeas()` orders by id; the card asks for created_at, so the
        // sort happens here rather than changing an ordering other callers rely on.
        const items = [...store.listIdeas(PRINCIPAL.ownerId)]
          .sort((left, right) => {
            const byTime = (right.created_at ?? "").localeCompare(left.created_at ?? "");
            return byTime !== 0 ? byTime : right.id.localeCompare(left.id);
          })
          .slice(0, limit);
        if (jsonOutput) {
          emit({ items });
          return 0;
        }
        if (items.length === 0) {
          console.log("no ideas");
          return 0;
        }
        for (const idea of items) {
          console.log(`${idea.id}  ${idea.status}  ${idea.title}`);
        }
        return 0;
      }

      case "show": {
        const id = positionals[0];
        if (!id) throw new CliError("latent show <id>");
        if (id.startsWith("frg_")) {
          const fragment = store.getFragment(id, PRINCIPAL.ownerId);
          if (!fragment) throw new CliError(`fragment not found: ${id}`, "NOT_FOUND");
          emit(fragment);
          return 0;
        }
        if (id.startsWith("brf_")) {
          const brief = store.getBrief(id, PRINCIPAL.ownerId);
          if (!brief) throw new CliError(`brief not found: ${id}`, "NOT_FOUND");
          emit(brief);
          return 0;
        }
        const idea = requireIdea(store, id);
        emit({
          idea,
          claims: store.listClaims(idea.id, PRINCIPAL.ownerId),
          gates: store.listGates(idea.id, PRINCIPAL.ownerId),
          brief: store.getBriefByIdea(idea.id, PRINCIPAL.ownerId),
        });
        return 0;
      }

      case "memory": {
        const sub = positionals[0];
        // `--owner` still lets an operator read another owner's memory in a
        // shared install; without it the scope is this process's principal,
        // never an unowned row (#165).
        const ownerFlag =
          typeof flags.owner === "string" ? flags.owner : undefined;
        const ownerId = ownerFlag ?? PRINCIPAL.ownerId;
        if (sub === "search") {
          const query = positionals.slice(1).join(" ").trim();
          if (!query) throw new CliError("latent memory search <query>");
          const hits = store.searchMemory(query, ownerId);
          emit({ owner_id: ownerId, hits });
          return 0;
        }
        if (sub === "connect") {
          const fromId = positionals[1];
          const toId = positionals[2];
          if (!fromId || !toId) {
            throw new CliError(
              "latent memory connect <from-id> <to-id> [--depth N]",
            );
          }
          const depth = flags.depth === undefined ? 3 : Number(flags.depth);
          if (!Number.isInteger(depth) || depth < 1) {
            throw new CliError("--depth needs a positive integer", "USAGE");
          }
          emit(
            store.connectionExplanation(
              { type: nodeTypeFromId(fromId), id: fromId },
              { type: nodeTypeFromId(toId), id: toId },
              ownerId,
              depth,
            ),
          );
          return 0;
        }
        if (sub === "export") {
          emit(store.exportMemory({ ownerId }));
          return 0;
        }
        if (sub === "import") {
          const file = positionals[1];
          if (!file) {
            throw new CliError(
              "latent memory import <file> [--owner <id>]",
            );
          }
          let raw: string;
          try {
            raw = readFileSync(resolve(file), "utf8");
          } catch {
            throw new CliError(`memory export not found: ${file}`, "NOT_FOUND");
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw) as unknown;
          } catch {
            throw new CliError(
              `memory export is not valid JSON: ${file}`,
              "INVALID_JSON",
            );
          }
          emit(store.importMemory(parsed, { ownerId: ownerFlag }));
          return 0;
        }
        if (sub === "delete") {
          const fragmentId = positionals[1];
          if (!fragmentId) {
            throw new CliError("latent memory delete <fragment-id> [--mark]");
          }
          // Read the media hash before the row is soft-deleted, so the blob can
          // be removed with the fragment (#190 E2).
          const before = store.getFragment(fragmentId, PRINCIPAL.ownerId);
          const result = store.deleteFragment(fragmentId, ownerId, {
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
          const blob = before?.media ? retainedMedia(before.media) : null;
          if (blob !== null) {
            const bytes = statSync(blob).size;
            rmSync(blob, { force: true });
            emit({ ...result, media: `removed ${bytes}` });
            return 0;
          }
          emit(result);
          return 0;
        }
        throw new CliError("latent memory <search|connect|import|export|delete>");
      }

      case "audit": {
        const sub = positionals[0];
        // The window is read in one place (the store package) so the CLI cannot
        // disagree with itself about what "90 days" means.
        const { windowDays, configured } = auditRetentionDays(process.env);
        if (sub === "retention") {
          const usage = "latent audit retention [--json]";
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
            "latent audit purge [--dry-run] [--yes] [--include-evidence] [--json]";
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
            store.purgeAuditEvents(PRINCIPAL.ownerId, {
              windowDays,
              dryRun,
              includeEvidence: flags["include-evidence"] === true,
            }),
          );
          return 0;
        }
        throw new CliError(
          "latent audit retention [--json] | latent audit purge [--dry-run] [--yes] [--include-evidence] [--json]",
        );
      }

      case "token": {
        const sub = positionals[0];
        // A row id is the handle the owner gets from `list`; `--owner` narrows
        // both commands, so a caller cannot retire another owner's token by
        // guessing an id.
        const owner = typeof flags.owner === "string" ? flags.owner : undefined;
        if (sub === "list") {
          const usage = "latent token list [--owner <id>] [--json]";
          if (positionals.length > 1) {
            throw new CliError(`${usage}\nunexpected argument: ${positionals[1]}`);
          }
          const tokens = store.listTokens(owner);
          if (jsonOutput) {
            emit({ owner_id: owner ?? null, tokens });
            return 0;
          }
          if (tokens.length === 0) {
            console.log("no tokens");
            return 0;
          }
          for (const token of tokens) {
            const state =
              token.revokedAt === null ? "active" : `revoked ${token.revokedAt}`;
            console.log(
              `${token.id}  ${token.ownerId}  ${token.kind}  ` +
                `created ${token.createdAt}  last used ${token.lastUsedAt ?? "never"}  ${state}`,
            );
          }
          return 0;
        }
        if (sub === "revoke") {
          const id = positionals[1];
          const usage = "latent token revoke <id> [--owner <id>] [--json]";
          if (!id) throw new CliError(usage);
          if (positionals.length > 2) {
            throw new CliError(`${usage}\nunexpected argument: ${positionals[2]}`);
          }
          const token = store.listTokens(owner).find((row) => row.id === id);
          if (token === undefined) {
            throw new CliError(`token not found: ${id}`, "NOT_FOUND");
          }
          // Revoking twice is not an error: the second call reports that the
          // credential was already retired instead of pretending it did work.
          const at = new Date().toISOString();
          const revoked = token.revokedAt === null && store.revokeTokenById(id, at);
          emit({
            id,
            revoked,
            revoked_at: token.revokedAt ?? (revoked ? at : null),
          });
          return 0;
        }
        throw new CliError(
          "latent token list [--owner <id>] [--json] | latent token revoke <id> [--owner <id>] [--json]",
        );
      }

      case "ops": {
        const sub = positionals[0];
        if (sub === "restore-drill") {
          const usage =
            "latent ops restore-drill --db <path> --backup <path> [--json]";
          const db = flags.db;
          const backup = flags.backup;
          if (typeof db !== "string" || typeof backup !== "string") {
            throw new CliError(usage);
          }
          if (positionals.length > 1) {
            throw new CliError(`${usage}\nunexpected argument: ${positionals[1]}`);
          }
          const report = restoreDrill({ db, backup });
          if (jsonOutput) {
            emit(report);
            return 0;
          }
          console.log(
            `restored ${report.backup} -> ${report.db}: ` +
              `${String(report.tables["ideas"]?.restored ?? 0)} ideas, ` +
              `${String(report.tables["claims"]?.restored ?? 0)} claims, ` +
              `schema ${String(report.schema_version.restored)}`,
          );
          if (report.representative !== null) {
            console.log(
              `read ${report.representative.idea_id}: ` +
                `${report.representative.claims} claims, ${report.representative.events} events`,
            );
          }
          console.log(`temporary copy removed: ${String(report.temporary_removed)}`);
          return 0;
        }
        if (sub === "media-check") {
          if (positionals.length > 1) {
            throw new CliError(
              `latent ops media-check\nunexpected argument: ${positionals[1]}`,
            );
          }
          return opsMediaCheck(store);
        }
        if (sub === "encrypt-media") {
          if (positionals.length > 1) {
            throw new CliError(
              `latent ops encrypt-media [--dry-run]\nunexpected argument: ${positionals[1]}`,
            );
          }
          return opsEncryptMedia(store, flags["dry-run"] === true);
        }
        const usage = "latent ops slo [--url http://127.0.0.1:4310] [--json]";
        if (sub !== "slo") throw new CliError(usage);
        if (positionals.length > 1) {
          throw new CliError(`${usage}\nunexpected argument: ${positionals[1]}`);
        }
        // #205 AC5: the counters live in the server process, so this reads the
        // scrape the server already serves. `LATENT_PORT` is the same default
        // the server listens on; a different host is `--url`.
        const port = process.env.LATENT_PORT ?? "4310";
        const rawUrl = flags.url;
        if (rawUrl !== undefined && typeof rawUrl !== "string") {
          throw new CliError(usage);
        }
        // `--url` is a base URL: a scraper that is handed the endpoint itself
        // would otherwise ask for `/metrics/metrics` and read the 404 as an outage.
        const url = (rawUrl ?? `http://127.0.0.1:${port}`)
          .replace(/\/+$/, "")
          .replace(/\/metrics$/, "");
        let text: string;
        try {
          const response = await fetch(`${url}/metrics`, {
            signal: AbortSignal.timeout(5000),
          });
          if (!response.ok) {
            throw new CliError(`GET ${url}/metrics -> HTTP ${response.status}`);
          }
          text = await response.text();
        } catch (error) {
          if (error instanceof CliError) throw error;
          throw new CliError(
            `metrics endpoint did not answer at ${url}/metrics: ${error instanceof Error ? error.message : String(error)}`,
            "UNREACHABLE",
          );
        }
        const day = new Date().toISOString().slice(0, 10);
        const usageTotals = store.totals({ day });
        emit(computeSlo(text, usageTotals.cost_cny, new Date().toISOString()));
        return 0;
      }

      case "search": {
        const query = positionals.join(" ").trim();
        if (!query) throw new CliError("latent search <query>");
        let minScore: number | undefined;
        const rawMinScore = flags["min-score"];
        if (rawMinScore !== undefined) {
          // #356: `Number("")` is 0 and `Number(true)` is 1, so the old check
          // turned a missing argument into "no floor" and a bare flag into
          // "floor 1". A floor is a plain decimal in [0, 1] or a refusal.
          if (
            typeof rawMinScore !== "string" ||
            !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(rawMinScore)
          ) {
            throw new CliError("minScore must be between 0 and 1");
          }
          const value = Number(rawMinScore);
          if (!Number.isFinite(value) || value < 0 || value > 1) {
            throw new CliError("minScore must be between 0 and 1");
          }
          minScore = value;
        }
        // #172: the same corpus and the same call site as the server route —
        // the store's fragments and claims, indexed in process for this one
        // command. Nothing is persisted; that is #171's card.
        const { index, truncated } = await buildStoreIndex(store, PRINCIPAL.ownerId);
        const evidence = index
          ? await index.searchEvidence({
              text: query,
              ...(minScore === undefined ? {} : { minScore }),
            })
          : { hits: [], weak: [], no_match: true, evidence_sufficiency: "none" as const };
        // #356: a cut corpus must say so on every answer, or `none` reads as
        // "the store holds nothing" when it means "we did not read all of it".
        const truncationWarning =
          "Corpus truncated to the newest 200 fragments; older fragments were not searched.";
        if (jsonOutput) {
          emit({
            query,
            hits: evidence.hits,
            weak: evidence.weak,
            no_match: evidence.no_match,
            evidence_sufficiency: evidence.evidence_sufficiency,
            corpus_truncated: truncated,
          });
          return 0;
        }
        if (truncated) console.log(truncationWarning);
        if (evidence.evidence_sufficiency === "none") {
          console.log("No evidence found for this query");
          return 0;
        }
        const shown = evidence.hits.length > 0 ? evidence.hits : evidence.weak;
        if (evidence.hits.length === 0) {
          console.log("No evidence above the floor; weak matches only:");
        }
        for (const hit of shown) {
          console.log(`${hit.score.toFixed(3)}  ${hit.title}  ${hit.url}`);
        }
        return 0;
      }

      case "resurface": {
        // `#764`: the CLI surface of `recordResurfacingDecision`, not a second
        // writer. The application owns the owner scope, the one-decision rule and
        // the human-principal check; this case parses the verb, defaults the
        // window from the same clock as the digest/eval, and prints the event.
        const decision =
          positionals[0] === "accept"
            ? "accepted"
            : positionals[0] === "ignore"
              ? "ignored"
              : undefined;
        const ideaId = positionals[1];
        if (decision === undefined || ideaId === undefined || positionals.length > 2) {
          throw new CliError(
            "latent resurface <accept|ignore> <idea-id> [--window YYYY-Www] [--json]",
          );
        }
        const nowRaw = process.env.LATENT_NOW;
        const now = nowRaw === undefined ? new Date() : new Date(nowRaw);
        if (Number.isNaN(now.getTime())) {
          throw new CliError(
            `LATENT_NOW must be an ISO 8601 timestamp: ${nowRaw}`,
          );
        }
        const windowValue = flags.window;
        const digestWindow =
          typeof windowValue === "string"
            ? windowValue.trim()
            : resurfacingDigestWindow(now);
        const result = app.recordResurfacingDecision(ideaId, decision, digestWindow);
        if (jsonOutput) {
          emit({
            event_id: result.event_id,
            type: result.type,
            stable_id: result.stable_id,
            idea_id: ideaId,
            digest_window: digestWindow,
          });
        } else {
          console.log(`resurface ${decision} ${ideaId} for ${digestWindow}`);
        }
        return 0;
      }

      case "digest": {
        // #199: the CLI surface of `rankResurfacing`, not a second ranker. The
        // pool is every idea the store has, with the two counters the ranker
        // asks for; the ranker itself drops resolved ideas and ideas with
        // nothing unresolved, so no exclusion rule is duplicated here.
        const frequency = process.env.LATENT_DIGEST_FREQUENCY ?? "daily";
        if (frequency !== "off" && frequency !== "daily" && frequency !== "weekly") {
          throw new CliError(
            `LATENT_DIGEST_FREQUENCY must be one of off, daily, weekly: ${frequency}`,
            "INVALID_FREQUENCY",
          );
        }
        // One clock for both uses: `generated_at` and the score must not read
        // the system clock at different instants, or the arithmetic AC1 pins
        // would only be reproducible by accident.
        const nowRaw = process.env.LATENT_NOW;
        const now = nowRaw === undefined ? new Date() : new Date(nowRaw);
        if (Number.isNaN(now.getTime())) {
          throw new CliError(
            `LATENT_NOW must be an ISO 8601 timestamp: ${nowRaw}`,
          );
        }
        const generatedAt = now.toISOString();
        const candidates = store.listIdeas(PRINCIPAL.ownerId).map((idea) => ({
          id: idea.id,
          title: idea.title,
          status: idea.status,
          updated_at: idea.updated_at ?? idea.created_at ?? generatedAt,
          open_questions: idea.open_questions?.length ?? 0,
          // `Idea.claims` holds ids, not claim objects; the blocking count has
          // to come from the store, or an `unsupported` claim reads as zero.
          unresolved_claims: store.listClaims(idea.id, PRINCIPAL.ownerId).filter(blocksBrief).length,
        }));
        // `off` is the user's own switch, not a failure: the list is empty and
        // `generated_at` stays, so a caller can still tell when it ran.
        const items =
          frequency === "off" ? [] : rankResurfacing({ now, ideas: candidates });
        // #763: record the shown set for this digest week; the writer's stable
        // id makes reruns and both output forms idempotent.
        for (const item of items) {
          app.recordResurfacingShown(item.idea_id, resurfacingDigestWindow(now));
        }
        if (jsonOutput) {
          emit({ items, generated_at: generatedAt });
          return 0;
        }
        if (items.length === 0) {
          console.log("No ideas need attention right now");
          return 0;
        }
        for (const item of items) {
          console.log(`${item.idea_id}  ${item.score.toFixed(6)}  ${item.reason}`);
        }
        return 0;
      }

      case "redteam": {
        const ideaId = positionals[0];
        if (!ideaId) throw new CliError("latent redteam <idea-id> [--json]");
        if (flags.model === true) {
          throw new CliError(
            "error: MODEL_UNAVAILABLE: the deterministic critic is the only producer wired; " +
              "unset --model (a model-backed critic is tracked in #576)",
            "MODEL_UNAVAILABLE",
          );
        }
        const idea = store.getIdea(ideaId, PRINCIPAL.ownerId);
        if (!idea) throw new CliError(`idea not found: ${ideaId}`, "NOT_FOUND");
        const book = openSuggestionBook(store);
        const result = proposeRedTeam(
          book,
          {
            idea,
            claims: store.listClaims(idea.id, PRINCIPAL.ownerId),
            gates: store.listGates(idea.id, PRINCIPAL.ownerId),
            constraint: store.getConstraintState(idea.id, PRINCIPAL.ownerId),
          },
          // The producer is not the human: it proposes as an agent, so the
          // suggestion machine refuses an accept from this identity.
          { id: "producer:redteam:deterministic", kind: "agent" },
        );
        for (const proposal of result.created) persistSuggestion(store, proposal.suggestion);
        if (jsonOutput) {
          emit({
            idea_id: result.idea_id,
            created: result.created.map((proposal) => proposal.suggestion),
            skipped: result.skipped.map((proposal) => proposal.suggestion.id),
            findings: result.findings,
          });
          return 0;
        }
        console.log(renderRedTeamMarkdown(result));
        for (const proposal of result.created) {
          console.log(
            `Decide: latent suggestions decide ${proposal.suggestion.id} accepted`,
          );
        }
        return 0;
      }

      case "suggestions": {
        if (positionals[0] === "decide") {
          const id = positionals[1];
          const decision = positionals[2];
          if (!id || !decision) {
            throw new CliError(
              "latent suggestions decide <suggestion-id> <accepted|rejected|withdrawn>",
            );
          }
          if (!["accepted", "rejected", "withdrawn"].includes(decision)) {
            throw new CliError(
              `decision must be accepted, rejected or withdrawn, got "${decision}"`,
            );
          }
          // #775: the book is rehydrated from every owner's rows, so check the
          // suggestion's parent idea under this run's owner before deciding.
          const row = store.getSuggestion(id);
          if (row === null || store.getIdea(row.idea_id, PRINCIPAL.ownerId) === null) {
            throw new CliError(`no suggestion ${id}`, "NOT_FOUND");
          }
          const book = openSuggestionBook(store);
          const suggestion = book.decide(
            id,
            decision as "accepted" | "rejected" | "withdrawn",
            PRINCIPAL,
          );
          persistSuggestion(store, suggestion);
          if (jsonOutput) {
            emit(suggestion);
          } else {
            console.log(`${suggestion.id}: ${suggestion.status} by ${suggestion.decided_by}`);
          }
          return 0;
        }

        const ideaId = positionals[0];
        if (!ideaId) throw new CliError("latent suggestions <idea-id> [--json]");
        const idea = store.getIdea(ideaId, PRINCIPAL.ownerId);
        if (!idea) throw new CliError(`idea not found: ${ideaId}`, "NOT_FOUND");
        const items = store.listSuggestions(idea.id);
        if (jsonOutput) {
          emit({ items });
          return 0;
        }
        if (items.length === 0) {
          console.log(`No suggestions for ${idea.id}`);
          return 0;
        }
        for (const item of items) {
          console.log(`${item.id}  ${item.status}  ${item.kind}  ${String(item.payload["title"] ?? "")}`);
        }
        return 0;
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

/** Where captured media lives; a runtime directory, never the repository (`#190 E1`). */
function mediaDirOf(env: Record<string, string | undefined> = process.env): string {
  return env.LATENT_MEDIA_DIR ?? join("data", "runtime", "media");
}

/**
 * Copy a capture's original beside the database, named by its sha256 so the
 * same file twice is one blob (`#190 E1`). When the store has an open key the
 * blob is sealed under the same DEK as the rows (`#582`); without a key the
 * deployment is plaintext end to end and the copy stays a plain copy. The
 * transcript is the fragment's content; the file is kept so `memory delete` can
 * remove it later.
 */
function retainMedia(store: Store, path: string, sha256: string): string {
  const dir = mediaDirOf();
  mkdirSync(dir, { recursive: true });
  const target = join(dir, `${sha256}${extname(path).toLowerCase()}`);
  // Write once through a private temp file and rename. A content-addressed
  // target may already exist (the same bytes twice is one blob, #190 E1), and
  // checking first then writing is a check-then-use race; the rename is the
  // atomic publish and a concurrent writer with the same hash wins harmlessly
  // with identical plaintext (or a second valid envelope of it).
  const temp = join(dir, `.tmp-${process.pid}-${randomUUID()}`);
  try {
    if (store.hasDataKey()) {
      writeFileSync(temp, store.sealBlob(readFileSync(path)), { mode: 0o600 });
    } else if (existsSync(target)) {
      // Sealing is monotonic (`#646`). The name is the content hash alone, so an
      // existing blob at this path already holds these bytes; without a key this
      // process cannot tell whether they are sealed, and a plaintext copy here
      // would replace a sealed envelope with the original. Leave it untouched:
      // the same content twice is still one blob, and a deployment that lost its
      // key does not silently decrypt what it wrote when it had one.
      return target;
    } else {
      copyFileSync(path, temp);
    }
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return target;
}

/** The blob for a media hash, if this machine still has it. */
function retainedMedia(sha256: string): string | null {
  const dir = mediaDirOf();
  if (!existsSync(dir)) return null;
  const name = readdirSync(dir).find((entry) => !entry.startsWith(".tmp-") && entry.startsWith(`${sha256}.`));
  return name === undefined ? null : join(dir, name);
}

/** `whisper.cpp 1.7.4-fake` → `1.7.4-fake`: provenance carries the version, not the whole banner. */
function versionOfModel(model: string): string {
  const parts = model.trim().split(/\s+/);
  return (parts.length > 1 ? parts.slice(1).join("-") : parts[0]) || "unknown";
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
  if (error instanceof AdmissionError) {
    return {
      code: "HUMAN_REQUIRED",
      message: error.message,
      details: { policy_version: error.policy_version },
      plain: "agent and service principals cannot disable the biosafety screen",
    };
  }
  if (error instanceof BiosafetyError) {
    // The category is the machine answer; the message never echoes the term.
    return {
      code: "BIOSAFETY_BLOCKED",
      message: error.message,
      details: {
        category: error.verdict.category,
        bsl: error.verdict.bsl,
        reason: error.verdict.reason,
        policy_version: error.verdict.policy_version,
      },
      plain: error.verdict.category,
    };
  }
  if (error instanceof IdeaOutcomeError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof DiversityError) {
    // #444 F2: a row stored before the gate existed is legal old data; compiling
    // its brief is refused by name instead of surfacing as an internal error.
    // `diversity_code` keeps `DIVERSITY_TOO_LOW` and `DUPLICATE_VARIANTS`
    // machine-distinguishable without parsing prose.
    return {
      code: "DIVERSITY_BLOCKED",
      message: error.message,
      details: {
        diversity_code: error.code,
        score: error.score,
        floor: error.floor,
      },
    };
  }
  if (error instanceof TasteError) {
    // `#200`: the code is the model's own (`TASTE_UNKNOWN_SIGNAL`), so a
    // script keying on it needs no prose.
    return { code: error.code, message: error.message };
  }
  if (error instanceof TransitionError) {
    return { code: "GATE_BLOCKED", message: `${error.code}: ${error.message}` };
  }
  if (error instanceof GateError) {
    // `#166`: the CLI names the same code the API answers — a non-human hard-gate
    // decision is `HUMAN_REQUIRED`, a waiver missing half its evidence is
    // `APPROVAL_REQUIRED` — so a script can key on one string across both
    // surfaces instead of parsing `GATE_BLOCKED: CODE:` out of prose.
    if (error.code === "HUMAN_REQUIRED" || error.code === "APPROVAL_REQUIRED") {
      return { code: error.code, message: error.message };
    }
    return { code: "GATE_BLOCKED", message: `${error.code}: ${error.message}` };
  }
  if (error instanceof ApplicationNotFoundError) {
    return { code: "NOT_FOUND", message: error.message };
  }
  if (error instanceof TranscriberUnavailable || error instanceof MediaUnreadable) {
    // #190 C1/C2: the first stderr line names the code, so a script can tell a
    // missing binary from an unreadable file without parsing prose.
    return {
      code: error.code,
      message: error.message,
      plain: `error: ${error.code}: ${error.message}`,
    };
  }
  if (error instanceof MemoryImportError) {
    return { code: error.code, message: error.message, details: error.details };
  }
  if (error instanceof RestoreDrillError) {
    // The error already carries `CODE: text`; a plain without the prefix would
    // print the code twice (`BACKUP_NOT_FOUND: BACKUP_NOT_FOUND: …`).
    return {
      code: error.code,
      message: error.message,
      plain: `error: ${error.message}`,
    };
  }
  if (error instanceof SourceAcquisitionError) {
    return {
      code: error.code,
      message: error.message,
      plain: `error: ${error.code}: ${error.message}`,
    };
  }
  if (error instanceof SuggestionError) {
    // Keep the suggestion machine's code instead of collapsing it into
    // `INTERNAL`: a script deciding on `HUMAN_REQUIRED` or an illegal edge
    // should read the same string the API answers.
    if (error.code === "SUGGESTION_NOT_FOUND") {
      return { code: "NOT_FOUND", message: error.message };
    }
    return { code: error.code, message: error.message };
  }
  if (error instanceof ClaimSourceError) {
    return { code: "USAGE", message: `${error.code}: ${error.message}` };
  }
  if (error instanceof ApplicationValidationError) {
    if (
      error.code === "INVALID_DIGEST_WINDOW" ||
      error.code === "RESURFACE_ALREADY_DECIDED" ||
      error.code === "HUMAN_REQUIRED"
    ) {
      return { code: error.code, message: error.message };
    }
    return { code: "USAGE", message: error.message };
  }
  // An unexpected throw is not a usage error: reporting it as one told the
  // operator to fix their command line when the fault was ours (`#324`).
  return {
    code: "INTERNAL",
    message: error instanceof Error ? error.message : String(error),
  };
}

const isCliEntry =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCliEntry) {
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
      // A `plain` that already carries its prefix (`error: CODE: …`, #190) is the
      // whole line; the other plains are the code's answer (a biosafety
      // category) and take the `CODE: ` prefix.
      const line = failure.plain ?? failure.message;
      console.error(line.startsWith("error: ") ? line : `${failure.code}: ${line}`);
      const details = failure.details as
        | { issues?: unknown[]; variables?: string[] }
        | undefined;
      // `brief`/`spec` issues are whole sentences and print as lines; a
      // structured record (replay/prior/candidate validation) is already
      // rendered into the message, so repeating it here only printed
      // `[object Object]` (review finding 2 at `79dd032`).
      for (const line of details?.issues ?? details?.variables ?? []) {
        // A structured record is already rendered into the message; a plain
        // string the message also carries would print twice (review finding 6).
        if (typeof line !== "string" || failure.message.includes(line)) continue;
        console.error(`  - ${line}`);
      }
    }
    process.exit(EXIT_BY_CODE[failure.code]);
  });
}

/**
 * `#582`/`#686`: the read side of the media envelope. Only a shape-valid envelope
 * goes to `openBlob`; anything else is legacy plaintext the migration command
 * has to name, even when it starts with `v1:`. A shape-valid blob that cannot
 * open is `unreadable`, not sealed, and `plaintext_bytes` is `null` for it.
 */
function opsMediaReport(store: Store): {
  dir: string;
  blobs: Array<{
    name: string;
    status: "sealed" | "plaintext" | "unreadable";
    bytes: number;
    plaintext_bytes: number | null;
    error: string | null;
  }>;
  counts: { sealed: number; plaintext: number; unreadable: number };
  ok: boolean;
} {
  const dir = mediaDirOf();
  const names = existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => {
          if (name.startsWith(".tmp-")) return false;
          try {
            return statSync(join(dir, name)).isFile();
          } catch {
            return false;
          }
        })
        .sort()
    : [];
  const blobs = names.map((name) => {
    const stored = readFileSync(join(dir, name));
    if (!hasSealedEnvelopeShape(stored.toString("utf8"))) {
      return {
        name,
        status: "plaintext" as const,
        bytes: stored.length,
        plaintext_bytes: stored.length,
        error: null,
      };
    }
    try {
      const plaintext = store.openBlob(stored);
      return {
        name,
        status: "sealed" as const,
        bytes: stored.length,
        plaintext_bytes: plaintext.length,
        error: null,
      };
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      return {
        name,
        status: "unreadable" as const,
        bytes: stored.length,
        plaintext_bytes: null,
        error: typeof code === "string" ? code : "DECRYPT_FAILED",
      };
    }
  });
  const counts = {
    sealed: blobs.filter((blob) => blob.status === "sealed").length,
    plaintext: blobs.filter((blob) => blob.status === "plaintext").length,
    unreadable: blobs.filter((blob) => blob.status === "unreadable").length,
  };
  return {
    dir,
    blobs,
    counts,
    ok: counts.plaintext === 0 && counts.unreadable === 0,
  };
}

/** Exit `1` when any blob is plaintext or cannot be opened; the report is the data. */
function opsMediaCheck(store: Store): number {
  const report = opsMediaReport(store);
  emit(report);
  return report.ok ? 0 : 1;
}

/**
 * `#582`/`#686` scope 4: migrate legacy plaintext blobs, never silently. The
 * command refuses before touching the directory when no key is open, so a dry
 * run and a real run agree about whether migration is possible. A shape-valid
 * envelope is opened before it is called `already_sealed`; a wrong-key or corrupt
 * one is `failed`, left untouched, and makes the command exit `1`. `--dry-run`
 * writes nothing and reports what would move.
 */
function opsEncryptMedia(store: Store, dryRun: boolean): number {
  if (!store.hasDataKey()) {
    throw new CliError(
      "ENC_KEY_MISSING: set LATENT_STORE_KEK or LATENT_STORE_KEK_FILE before migrating media blobs",
      "ENC_KEY_MISSING",
    );
  }
  const dir = mediaDirOf();
  const names = existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => {
          if (name.startsWith(".tmp-")) return false;
          try {
            return statSync(join(dir, name)).isFile();
          } catch {
            return false;
          }
        })
        .sort()
    : [];
  let migrated = 0;
  let alreadySealed = 0;
  let failed = 0;
  for (const name of names) {
    const path = join(dir, name);
    const stored = readFileSync(path);
    if (hasSealedEnvelopeShape(stored.toString("utf8"))) {
      try {
        store.openBlob(stored);
        alreadySealed += 1;
      } catch {
        failed += 1;
      }
      continue;
    }
    if (dryRun) {
      migrated += 1;
      continue;
    }
    const temp = join(dir, `.tmp-${String(process.pid)}-${name}`);
    try {
      writeFileSync(temp, store.sealBlob(stored), { mode: 0o600 });
      renameSync(temp, path);
      migrated += 1;
    } catch {
      rmSync(temp, { force: true });
      failed += 1;
    }
  }
  const report = {
    dir,
    dry_run: dryRun,
    migrated,
    already_sealed: alreadySealed,
    failed,
  };
  emit(report);
  return failed === 0 ? 0 : 1;
}

/** `#782`: test-only fixture; absent keeps the skipped stub, no network default. */
function existenceFixture(value: string | boolean | undefined) {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new ApplicationValidationError(
      "INVALID_EXISTENCE_FIXTURE",
      "--existence-fixture needs 'offline' or a JSON object",
    );
  }
  if (value === "offline") return new FixtureExistenceProvider({ offline: true });
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new ApplicationValidationError(
      "INVALID_EXISTENCE_FIXTURE",
      "--existence-fixture must be 'offline' or a JSON object",
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApplicationValidationError(
      "INVALID_EXISTENCE_FIXTURE",
      "--existence-fixture JSON must be an object",
    );
  }
  return new FixtureExistenceProvider(
    parsed as ConstructorParameters<typeof FixtureExistenceProvider>[0],
  );
}
