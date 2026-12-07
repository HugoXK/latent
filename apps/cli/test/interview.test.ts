import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Store } from "@latent/store";
import { TemplateReconstructor } from "@latent/adapters";
import { igem } from "@latent/vertical-igem";
import {
  ConstraintAnswerError,
  answerConstraint,
  constraintSummary,
  createConstraintState,
  nextQuestion,
  setConstraintVariable,
  questionKind,
  questionApplies,
} from "@latent/core";
import type {
  ConstraintState,
  ConstraintView,
  Idea,
  QuestionDefinition,
} from "@latent/core";
import { createApplication } from "@latent/core";
import {
  parseInterviewAnswer,
  interviewProgress,
  runInterview,
} from "../src/interview.js";
import type { InterviewIO } from "../src/interview.js";

/**
 * #189: `latent interview` asks the remaining questions in one sitting. The
 * loop is tested with an injected IO so the resume, the `q` pause, the refusal
 * and the completion line are all observed without a TTY; the process tests
 * below cover the two boundary behaviours a terminal cannot fake.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dir = mkdtempSync(join(tmpdir(), "latent-interview-"));
const NOW = "2026-12-04T00:00:00.000Z";

function run(args: string[], dbPath = join(dir, "interview.sqlite")) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: { ...process.env, LATENT_DB_PATH: dbPath, LATENT_NOW: NOW },
    encoding: "utf8",
  });
}

/**
 * The guard reads `process.stdin.isTTY`, which `spawnSync` cannot make true: a
 * piped stdin is not a TTY. The preload sets it on the child's stdin so the
 * prompt path runs, and the scripted answers arrive on that same pipe.
 */
function ttyPreload(): string {
  const file = join(dir, "fake-tty.mjs");
  writeFileSync(file, "process.stdin.isTTY = true;\n");
  return pathToFileURL(file).href;
}

function runTty(args: string[], dbPath: string, input: string) {
  return spawnSync(
    process.execPath,
    ["--import", ttyPreload(), "--import", "tsx", cli, ...args],
    {
      cwd: root,
      env: { ...process.env, LATENT_DB_PATH: dbPath, LATENT_NOW: NOW },
      encoding: "utf8",
      input,
    },
  );
}

function idea(id: string): Idea {
  return {
    id,
    version: 1,
    title: `title for ${id}`,
    one_liner: "one line",
    status: "developed" as const,
    hypotheses: [
      {
        id: "hyp_aaaaaaaa",
        variant: "conservative" as const,
        statement: "do the thing",
        confidence: 0.4,
        confidence_basis: "C",
      },
    ],
    assumptions: [],
    claims: [],
    schema_version: "1.0.0",
  };
}

/** A fresh idea, so every applicable question is still open. */
function seedOpen(dbPath: string, id = "idea_interview0"): string {
  const store = new Store(dbPath);
  try {
    store.putIdea(idea(id), "local");
  } finally {
    store.close();
  }
  return id;
}

/** An idea whose every question was answered, so the interview is complete. */
function seedComplete(dbPath: string, id = "idea_complete00"): string {
  const store = new Store(dbPath);
  try {
    store.putIdea(idea(id), "local");
    let state = createConstraintState("igem", igem.questions);
    for (const question of igem.questions) {
      const value =
        questionKind(question) === "text"
          ? "a candidate"
          : (question.options[0]?.value ?? "x");
      state = setConstraintVariable(state, question.variable, value, "user", 1, NOW);
    }
    store.putConstraintState(id, state, "local");
  } finally {
    store.close();
  }
  return id;
}

const DEFAULT_ORDER = [
  "team.wet",
  "budget.total",
  "lab.readers",
  "lab.equipment",
  "candidate.a",
];

function scriptedApp(answers: string[], order: string[] = DEFAULT_ORDER) {
  const asked: string[] = [];
  let queue = [...answers];
  const questions: Record<string, QuestionDefinition> = {
    "team.wet": {
      id: "q.team.wet",
      variable: "team.wet",
      prompt: "Wet lab?",
      kind: "boolean",
      options: [],
    },
    "budget.total": {
      id: "q.budget.total",
      variable: "budget.total",
      prompt: "Budget?",
      kind: "number",
      min: 100,
      max: 5000,
      options: [],
    },
    "lab.readers": {
      id: "q.lab.readers",
      variable: "lab.readers",
      prompt: "Reader?",
      options: [
        { value: "plate_reader", label: "Plate reader" },
        { value: "hplc", label: "HPLC" },
      ],
    },
    "lab.equipment": {
      id: "q.lab.equipment",
      variable: "lab.equipment",
      prompt: "Equipment?",
      kind: "multi",
      options: [
        { value: "plate_reader", label: "Plate reader" },
        { value: "hplc", label: "HPLC" },
      ],
    },
    "candidate.a": {
      id: "q.candidate.a",
      variable: "candidate.a",
      prompt: "Candidate?",
      kind: "text",
      options: [],
    },
  };
  const app = {
    answered: [] as Array<{ variable: string; value: unknown }>,
    nextQuestion(): ConstraintView {
      const variable = order[app.answered.length];
      const question = variable ? questions[variable]! : null;
      let state = createConstraintState("test", order.map((name) => questions[name]!));
      for (const entry of app.answered) {
        state = setConstraintVariable(
          state,
          entry.variable,
          entry.value,
          "user",
          1,
          NOW,
        );
      }
      return {
        idea_id: "idea_interview0",
        ready: question === null,
        blocking: [],
        question,
        state,
        priors: [],
      } as unknown as ConstraintView;
    },
    answerConstraint(
      _ideaId: string,
      variable: string,
      value: unknown,
    ): unknown {
      app.answered.push({ variable, value });
      return value;
    },
  };
  const io: InterviewIO = {
    async ask(prompt: string): Promise<string> {
      asked.push(prompt);
      const next = queue.shift();
      if (next === undefined) throw new Error("asked past the scripted answers");
      return next;
    },
    say() {},
  };
  return { app, io, asked };
}

test("interview: each line becomes the typed answer the question kind expects", async () => {
  const { app, io, asked } = scriptedApp([
    "yes",
    "2500",
    "plate reader",
    "plate_reader, hplc",
    "soil biosensor",
  ]);
  const code = await runInterview("idea_interview0", app, io);
  assert.equal(code, 0);
  assert.deepEqual(app.answered, [
    { variable: "team.wet", value: true },
    { variable: "budget.total", value: 2500 },
    { variable: "lab.readers", value: "plate_reader" },
    { variable: "lab.equipment", value: ["plate_reader", "hplc"] },
    { variable: "candidate.a", value: "soil biosensor" },
  ]);
  // The prompt carries the position and the hint, so the reader knows what is
  // acceptable before typing.
  assert.equal(asked.length, 5);
  assert.match(asked[0]!, /^\[1\/5\] Wet lab\? \(y\/n\) $/);
  assert.match(asked[1]!, /\(number 100\.\.5000\)/);
  assert.match(asked[2]!, /\(pick one\)/);
  assert.match(asked[3]!, /\(comma-separated\)/);
  assert.match(asked[4]!, /\(text\)/);
});

test("interview: a refusal is reported and the same question is asked again", async () => {
  const lines: string[] = [];
  const { app, io } = scriptedApp(["yes"], ["team.wet"]);
  io.say = (line) => lines.push(line);
  // Replace the script with a bad first answer, then a good one; only one
  // question is consumed so the loop must not skip past it.
  let calls = 0;
  io.ask = async () => (calls++ === 0 ? "maybe" : "yes");
  const code = await runInterview("idea_interview0", app, io);
  assert.equal(code, 0);
  assert.ok(lines.some((line) => line.startsWith("not recorded: team.wet")));
  assert.deepEqual(app.answered[0], { variable: "team.wet", value: true });
});

test("interview: q stops at the question, and the answers already given stay", async () => {
  const { app, io } = scriptedApp(["yes", "q"]);
  const lines: string[] = [];
  io.say = (line) => lines.push(line);
  const code = await runInterview("idea_interview0", app, io);
  assert.equal(code, 0);
  assert.deepEqual(app.answered, [{ variable: "team.wet", value: true }]);
  assert.equal(lines.at(-1), "interview paused; answers so far are saved");
});

test("interview: once the last question is answered it says so and stops", async () => {
  const { app, io } = scriptedApp([
    "yes",
    "2500",
    "plate_reader",
    "plate_reader",
    "a candidate",
  ]);
  const lines: string[] = [];
  io.say = (line) => lines.push(line);
  const code = await runInterview("idea_interview0", app, io);
  assert.equal(code, 0);
  assert.equal(lines.at(-1), "interview complete: 0 questions remaining");
});

test("interview: parsing refuses what it cannot type, with the variable named", () => {
  const boolean = {
    id: "q.team.wet",
    variable: "team.wet",
    prompt: "Wet lab?",
    kind: "boolean" as const,
    options: [],
  };
  const numeric = {
    id: "q.budget.total",
    variable: "budget.total",
    prompt: "Budget?",
    kind: "number" as const,
    options: [],
  };
  assert.equal(parseInterviewAnswer(boolean, "Y"), true);
  assert.equal(parseInterviewAnswer(boolean, "NO"), false);
  assert.equal(parseInterviewAnswer(numeric, "12.5"), 12.5);
  for (const [question, raw] of [
    [boolean, "maybe"],
    [boolean, ""],
    [numeric, "abc"],
    [numeric, ""],
    // #390: `Number()` syntax is not an answer a person gave.
    [numeric, "0x100"],
    [numeric, "0b111110100"],
    [numeric, "0o1000"],
    [numeric, "1e3"],
  ] as const) {
    assert.throws(
      () => parseInterviewAnswer(question, raw),
      (error: unknown) =>
        error instanceof ConstraintAnswerError &&
        error.variable === question.variable,
      `${question.variable} ${JSON.stringify(raw)}`,
    );
  }
});

/** A real application over igem, with the IO that answers everything. */
function igemHarness() {
  const dbPath = join(dir, `loop-${Math.random().toString(36).slice(2)}.sqlite`);
  const store = new Store(dbPath);
  const app = createApplication({
    store,
    reconstructor: new TemplateReconstructor(),
    vertical: igem,
  });
  const fragment = app.capture("soil biosensor for heavy metals");
  return { store, app, fragment, dbPath };
}

test("interview: the real loop persists every answer, so a second run is complete", async () => {
  const { store, app, fragment, dbPath } = igemHarness();
  try {
    const developed = await app.develop(fragment.id);
    let last: QuestionDefinition | null = null;
    let prompts = 0;
    const io: InterviewIO = {
      async ask(prompt) {
        prompts += 1;
        assert.match(prompt, /^\[\d+\/\d+\] /);
        last = app.nextQuestion(developed.idea.id).question;
        assert.ok(last);
        const kind = questionKind(last);
        if (kind === "multi") return String(last.options[0]!.value);
        if (kind === "text") return "soil biosensor";
        if (kind === "boolean") return "y";
        if (kind === "number") return String(last.min ?? 1);
        return String(last.options[0]!.value);
      },
      say() {},
    };
    const code = await runInterview(developed.idea.id, app, io);
    assert.equal(code, 0);
    assert.ok(prompts > 0, "the loop must ask at least one question");

    const state = store.getConstraintState(developed.idea.id, "local");
    for (const question of igem.questions) {
      const answered = state?.variables[question.variable];
      if (answered === undefined) continue;
      assert.equal(typeof answered.confidence, "number");
    }
    assert.equal(app.nextQuestion(developed.idea.id).question, null);

    let secondPrompts = 0;
    const second: InterviewIO = {
      async ask() {
        secondPrompts += 1;
        return "should not be asked";
      },
      say() {},
    };
    assert.equal(await runInterview(developed.idea.id, app, second), 0);
    assert.equal(secondPrompts, 0, "a resumed interview asks nothing");
  } finally {
    store.close();
    rmSync(dbPath, { force: true });
  }
});

test("interview: a finished idea exits 0 outside a TTY and says it is complete", () => {
  const dbPath = join(dir, "complete.sqlite");
  const id = seedComplete(dbPath);
  const res = run(["interview", id], dbPath);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), "interview complete: 0 questions remaining");

  const json = run(["interview", id, "--json"], dbPath);
  assert.equal(json.status, 0, json.stderr);
  const envelope = JSON.parse(json.stdout) as {
    ok: boolean;
    command: string;
    data: { idea_id: string; remaining: number; complete: boolean };
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.command, "interview");
  assert.equal(envelope.data.idea_id, id);
  assert.equal(envelope.data.remaining, 0);
  assert.equal(envelope.data.complete, true);
});

test("interview progress: a finished view reports zero, not the unasked variables", () => {
  // `lab.flow_model` is a variable the pack's `dependsOn` rule never asks and
  // never answers, so `total - answered` counts it forever. `complete` comes
  // from the loop's own predicate, so a finished interview must say zero.
  const state = {
    version: 1,
    vertical: "igem",
    variables: { "candidate.a": "soil biosensor" },
    unknowns: ["candidate.a", "lab.flow_model", "nogo.pathogen"],
    blocking_unknowns: [],
    updated_at: NOW,
    schema_version: "1.0.0",
  } as unknown as Parameters<typeof interviewProgress>[0]["state"];
  const finished = {
    idea_id: "idea_x",
    state,
    ready: true,
    blocking: [],
    questions: [],
    question: null,
    priors: [],
  };
  assert.deepEqual(interviewProgress(finished), { remaining: 0, complete: true });
});

test("interview progress: an open view counts the questions left", () => {
  const state = {
    version: 1,
    vertical: "igem",
    variables: { "candidate.a": "soil biosensor" },
    unknowns: ["candidate.a", "lab.flow_model", "nogo.pathogen"],
    blocking_unknowns: [],
    updated_at: NOW,
    schema_version: "1.0.0",
  } as unknown as Parameters<typeof interviewProgress>[0]["state"];
  const question = { variable: "nogo.pathogen", prompt: "pathogens?", kind: "boolean" };
  const open = {
    idea_id: "idea_x",
    state,
    ready: false,
    blocking: [],
    question: question as never,
    // #389: the count is askable-and-unanswered, so the view has to carry the
    // pack's questions — `state.unknowns` alone cannot tell `lab.flow_model`
    // (a `dependsOn` rule never asks it) from a question waiting for an answer.
    questions: [
      { id: "q_candidate_a", variable: "candidate.a", prompt: "candidate?", kind: "text" },
      { id: "q_pathogen", variable: "nogo.pathogen", prompt: "pathogens?", kind: "boolean" },
      {
        id: "q_flow",
        variable: "lab.flow_model",
        prompt: "flow model?",
        kind: "single",
        dependsOn: [{ variable: "lab.readers", equals: "flow" }],
      },
    ] as never,
    priors: [],
  };
  assert.deepEqual(interviewProgress(open), { remaining: 1, complete: false });
});

test("interview: an open idea refuses without a TTY, with an empty stdout", () => {
  const dbPath = join(dir, "open.sqlite");
  const id = seedOpen(dbPath);
  const res = run(["interview", id, "--json"], dbPath);
  assert.equal(res.status, 1, res.stderr);
  assert.equal(res.stdout, "");
  const envelope = JSON.parse(res.stderr) as {
    ok: boolean;
    command: string;
    error: { code: string; message: string };
  };
  assert.equal(envelope.ok, false);
  assert.equal(envelope.command, "interview");
  assert.equal(envelope.error.code, "NEEDS_TTY");
  assert.match(envelope.error.message, /latent answer/);
});

test("interview: a missing or unknown idea is a refusal, not a prompt", () => {
  const dbPath = join(dir, "missing.sqlite");
  seedOpen(dbPath, "idea_present0");
  const missing = run(["interview"], dbPath);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /USAGE: latent interview <idea-id>/);

  const unknown = run(["interview", "idea_nope0000", "--json"], dbPath);
  assert.equal(unknown.status, 2, unknown.stderr);
  assert.equal(unknown.stdout, "");
  const envelope = JSON.parse(unknown.stderr) as {
    error: { code: string };
  };
  assert.equal(envelope.error.code, "NOT_FOUND");
});

test("interview: --json keeps the prompts off stdout (#189 review B1)", () => {
  const dbPath = join(dir, "json-stdout.sqlite");
  const id = seedOpen(dbPath, "idea_jsonprompt");
  // `q` pauses before any answer, so the loop returns without waiting for more
  // input — but the first prompt has already been written by `question()`.
  const res = runTty(["interview", id, "--json"], dbPath, "q\n");
  assert.equal(res.status, 0, res.stderr);

  // The whole point: stdout is exactly one document, so a pipe to `jq` parses.
  const envelope = JSON.parse(res.stdout) as {
    ok: boolean;
    command: string;
    data: { idea_id: string; remaining: number; complete: boolean };
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.command, "interview");
  assert.equal(envelope.data.idea_id, id);
  assert.equal(envelope.data.complete, false);
  // The prompt went to stderr: position marker plus the pause line.
  assert.match(res.stderr, /\[\d+\/\d+\]/);
  assert.match(res.stderr, /interview paused; answers so far are saved/);
});

test("interview: --json reports how many questions remain (#189 review N2)", () => {
  const dbPath = join(dir, "json-remaining.sqlite");
  const id = seedOpen(dbPath, "idea_remaining0");
  const state = createConstraintState("igem", igem.questions);
  // The expected count is the review's predicate, not `total - answered`:
  // `total` includes variables a `dependsOn` rule never asks (`lab.flow_model`),
  // so a pause before any answer must report the askable-and-unanswered set.
  const askable = igem.questions.filter(
    (question) =>
      questionApplies(question, state) &&
      state.variables[question.variable] === undefined,
  ).length;
  const total = constraintSummary(state).total;
  assert.ok(askable > 1, "the fixture needs more than one open question");
  assert.ok(
    askable < total,
    "the fixture needs a variable the pack's `dependsOn` never asks, or this " +
      "test cannot tell the askable count from `total - answered`",
  );

  const res = runTty(["interview", id, "--json"], dbPath, "q\n");
  assert.equal(res.status, 0, res.stderr);
  const envelope = JSON.parse(res.stdout) as {
    data: { remaining: number; complete: boolean };
  };
  // A pause before answering anything leaves every askable question open:
  // `remaining` is that count, not "is there another question" (which was 0|1).
  assert.equal(envelope.data.remaining, askable);
  assert.equal(envelope.data.complete, false);
});

/**
 * The raw line the loop accepts for one question, so an answer can be handed
 * to the CLI child before it starts.
 */
function scriptedAnswer(question: QuestionDefinition): string {
  const kind = questionKind(question);
  if (kind === "text") return "a candidate";
  if (kind === "boolean") return "y";
  if (kind === "number") return String(question.min ?? 1);
  return String(question.options[0]!.value);
}

/**
 * The whole interview the real loop will run, in its own order, derived from
 * the same `nextQuestion` predicate the loop uses — so the plan does not drift
 * when the pack's priors change the ask order.
 */
function completionPlan(
  state: ConstraintState,
): { question: QuestionDefinition; raw: string }[] {
  const plan: { question: QuestionDefinition; raw: string }[] = [];
  let current = state;
  for (;;) {
    const question = nextQuestion(current, igem.questions);
    if (!question) return plan;
    const raw = scriptedAnswer(question);
    plan.push({ question, raw });
    current = answerConstraint(
      current,
      igem.questions,
      question.variable,
      parseInterviewAnswer(question, raw),
      1,
      NOW,
    );
  }
}

test("interview: the envelope says remaining 0 after a run that finishes the interview (#189 review B1)", async () => {
  // The unit test above pins `interviewProgress`; this pins the command, which
  // is where the review measured the contradiction: the loop finishes inside
  // the run, so the envelope is computed from the finished view and stdout has
  // to agree with the `interview complete` line on stderr.
  const { store, app, fragment, dbPath } = igemHarness();
  let ideaId = "";
  let answerLine: string | undefined;
  try {
    const developed = await app.develop(fragment.id);
    ideaId = developed.idea.id;
    const state = store.getConstraintState(ideaId, "local");
    assert.ok(state, "a developed idea needs a constraint state");
    const plan = completionPlan(state);
    assert.ok(plan.length > 1, "the fixture needs a multi-question interview");
    // Everything but the last answer is persisted here: a piped stdin that also
    // claims a TTY delivers one line reliably, so the child gets exactly one
    // question to answer and finishes the interview inside its own run.
    for (const step of plan.slice(0, -1)) {
      app.answerConstraint(
        ideaId,
        step.question.variable,
        parseInterviewAnswer(step.question, step.raw),
      );
    }
    const last = plan[plan.length - 1]!;
    assert.equal(
      app.nextQuestion(ideaId).question?.variable,
      last.question.variable,
    );
    answerLine = last.raw;
  } finally {
    store.close();
  }

  const res = runTty(["interview", ideaId, "--json"], dbPath, `${answerLine}\n`);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /interview complete: 0 questions remaining/);
  const envelope = JSON.parse(res.stdout) as {
    ok: boolean;
    data: { idea_id: string; remaining: number; complete: boolean };
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.data.complete, true);
  // A consumer that retries on `remaining > 0` must not loop on a finished idea.
  assert.equal(envelope.data.remaining, 0);
});

test.after(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("N1: EOF pauses the interview; it is not a silent exit", () => {
  // #389 N1: before the fix the pending `question()` never settled, so the
  // process drained with no pause line and no envelope — exit 0 and nothing
  // written, while `docs/api.md:388` promises both.
  const dbPath = join(dir, "eof.sqlite");
  const id = seedOpen(dbPath, "idea_eof00000");
  const res = runTty(["interview", id, "--json"], dbPath, "");
  assert.equal(res.status, 0, res.stderr);
  const envelope = JSON.parse(res.stdout) as {
    ok: boolean;
    command: string;
    data: { idea_id: string; remaining: number; complete: boolean };
  };
  assert.equal(envelope.command, "interview");
  assert.equal(envelope.data.idea_id, id);
  assert.ok(envelope.data.remaining > 0, "an EOFed interview still has questions");
  assert.equal(envelope.data.complete, false);
  assert.match(res.stderr, /interview paused; answers so far are saved/);
});
