import {
  ConstraintAnswerError,
  constraintSummary,
  isDecimalLiteral,
  questionApplies,
  questionKind,
} from "@latent/core";
import type { ConstraintView, QuestionDefinition } from "@latent/core";

/**
 * #189: the interview loop, kept out of `index.ts` so a test can drive it with
 * an injected input/output instead of a real TTY. The loop never holds answers
 * in memory across a question: each one goes through `answerConstraint`, which
 * persists it, so an interrupt or a `q` loses nothing.
 */

export interface InterviewApp {
  nextQuestion(ideaId: string): ConstraintView;
  answerConstraint(ideaId: string, variable: string, value: unknown): unknown;
}

export interface InterviewIO {
  ask(prompt: string): Promise<string>;
  say(line: string): void;
}

function optionValue(
  question: QuestionDefinition,
  raw: string,
): unknown | undefined {
  const byValue = question.options.find(
    (option) => String(option.value) === raw,
  );
  if (byValue) return byValue.value;
  const byLabel = question.options.find(
    (option) => option.label.toLowerCase() === raw.toLowerCase(),
  );
  return byLabel?.value;
}

/** Turn one line of REPL input into the typed answer the case expects. */
export function parseInterviewAnswer(
  question: QuestionDefinition,
  raw: string,
): unknown {
  const kind = questionKind(question);
  const text = raw.trim();
  if (kind === "text") {
    if (text === "") {
      throw new ConstraintAnswerError(
        question.variable,
        `${question.variable} needs a non-empty text answer`,
      );
    }
    return text;
  }
  if (kind === "boolean") {
    const lower = text.toLowerCase();
    if (["y", "yes", "true", "1"].includes(lower)) return true;
    if (["n", "no", "false", "0"].includes(lower)) return false;
    throw new ConstraintAnswerError(
      question.variable,
      `${question.variable} needs y or n, got ${JSON.stringify(raw)}`,
    );
  }
  if (kind === "number") {
    // #390: `Number()` reads `0x100`, `0b…`, `0o…` and exponents; the REPL must
    // refuse those here, or it would hand `answerConstraint` a number it accepts.
    const numeric = isDecimalLiteral(text) ? Number(text) : Number.NaN;
    if (!Number.isFinite(numeric)) {
      throw new ConstraintAnswerError(
        question.variable,
        `${question.variable} needs a decimal number, got ${JSON.stringify(raw)}`,
      );
    }
    return numeric;
  }
  if (kind === "multi") {
    const items = text
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== "");
    if (items.length === 0) {
      throw new ConstraintAnswerError(
        question.variable,
        `${question.variable} needs at least one value`,
      );
    }
    return items.map((item) => {
      const matched = optionValue(question, item);
      return matched === undefined ? item : matched;
    });
  }
  const matched = optionValue(question, text);
  if (matched !== undefined) return matched;
  if (text === "") {
    throw new ConstraintAnswerError(
      question.variable,
      `${question.variable} needs an answer`,
    );
  }
  return text;
}

function hintFor(question: QuestionDefinition): string {
  const kind = questionKind(question);
  if (kind === "multi") return "comma-separated";
  if (kind === "boolean") return "y/n";
  if (kind === "number") {
    const bounds =
      question.min !== undefined || question.max !== undefined
        ? ` ${question.min ?? "-inf"}..${question.max ?? "inf"}`
        : "";
    return `number${bounds}`;
  }
  if (kind === "text") return "text";
  return "pick one";
}

/**
 * The envelope's progress, from one place: `complete` is the loop's own
 * predicate (`question === null`), and `remaining` counts only the questions
 * that can still be asked. `total` counts every constraint variable, including
 * ones a `dependsOn` rule never asks, so a finished idea would otherwise report
 * one question left while the same command prints "0 questions remaining".
 */
export function interviewProgress(view: ConstraintView): {
  remaining: number;
  complete: boolean;
} {
  if (view.question === null) return { remaining: 0, complete: true };
  // #389: the count is the askable-and-unanswered set, not `total - answered`.
  // `total` includes variables a `dependsOn` rule never asks (`lab.flow_model`),
  // so the open range has to filter on `questionApplies` — the same predicate
  // the loop uses to skip — and on the variable being unanswered.
  const remaining = view.questions.filter(
    (question) =>
      questionApplies(question, view.state) &&
      view.state.variables[question.variable] === undefined,
  ).length;
  return { remaining, complete: false };
}

/**
 * Ask until no question remains. Returns 0 for both a completed interview and
 * a `q` pause; `q` is a user choice, not a failure.
 */
export async function runInterview(
  ideaId: string,
  app: InterviewApp,
  io: InterviewIO,
): Promise<number> {
  for (;;) {
    const view = app.nextQuestion(ideaId);
    const question = view.question;
    if (!question) {
      io.say("interview complete: 0 questions remaining");
      return 0;
    }
    const summary = constraintSummary(view.state);
    const prompt = `[${summary.answered + 1}/${summary.total}] ${question.prompt} (${hintFor(question)}) `;
    const raw = await io.ask(prompt);
    if (raw.trim().toLowerCase() === "q") {
      io.say("interview paused; answers so far are saved");
      return 0;
    }
    try {
      const value = parseInterviewAnswer(question, raw);
      // Persist before confirming: the confirmation line never claims an answer
      // the store does not hold.
      app.answerConstraint(ideaId, question.variable, value);
      io.say(`recorded ${question.variable} = ${JSON.stringify(value)}`);
    } catch (error) {
      // A refused answer is not a lost interview: say why and ask the same
      // question again, because nothing was written.
      if (!(error instanceof ConstraintAnswerError)) throw error;
      io.say(`not recorded: ${error.message}`);
    }
  }
}
