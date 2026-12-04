import type * as GeneratedSchemas from "./generated/schemas.js";

export type ConstraintSource = "user" | "inferred" | "tool" | "default";

export interface ConstraintVariable {
  value: unknown;
  confidence: number;
  source: ConstraintSource;
  evidence_ref?: string | null;
  updated_at?: string;
}

export interface ConstraintState {
  version: number;
  vertical: string;
  variables: Record<string, ConstraintVariable>;
  unknowns: string[];
  blocking_unknowns: string[];
  /** Questions not asked, with the dependencies that explain why. */
  skipped_questions?: SkippedQuestion[];
  updated_at?: string;
  schema_version?: "1.0.0";
}

export interface QuestionOption {
  value: unknown;
  label: string;
  prior?: number;
}

export type QuestionKind = "single" | "multi" | "text" | "boolean" | "number";

/**
 * Derived from the question schema (`$defs/question_dependency`) so the schema
 * stays the only source of truth. `equals` is a scalar: the runtime compares
 * with `Object.is`, so arrays and objects are deliberately not expressible.
 */
export type QuestionDependency = GeneratedSchemas.IdeaQuestionDependency;

export type SkippedQuestion = GeneratedSchemas.ConstraintStateSkippedQuestion;
export type UnmetDependency = GeneratedSchemas.ConstraintStateUnmetDependency;

export interface QuestionDefinition {
  id: string;
  variable: string;
  prompt: string;
  options: QuestionOption[];
  blocking?: boolean;
  /** @deprecated use `kind: "text"` */
  freeText?: boolean;
  kind?: QuestionKind;
  allowOther?: boolean;
  /** Bounds for `kind: "number"`; an out-of-range answer is refused, not clamped. */
  min?: number;
  max?: number;
  dependsOn?: QuestionDependency[];
}

export function questionKind(question: QuestionDefinition): QuestionKind {
  return (
    question.kind ??
    (question.freeText === true ? "text" : "single")
  );
}

/**
 * Every unmet `dependsOn` condition, in declaration order. `answered: false`
 * separates "the source variable was never answered" from "it was answered
 * with something else" — a skip reason that cannot tell those apart is not a
 * reason.
 */
export function unmetDependencies(
  question: QuestionDefinition,
  state: ConstraintState,
): UnmetDependency[] {
  const unmet: UnmetDependency[] = [];
  for (const dependency of question.dependsOn ?? []) {
    const answeredVariable = state.variables[dependency.variable];
    if (!Object.is(answeredVariable?.value, dependency.equals)) {
      unmet.push({
        variable: dependency.variable,
        expected: dependency.equals,
        actual: answeredVariable === undefined ? null : answeredVariable.value,
        answered: answeredVariable !== undefined,
      });
    }
  }
  return unmet;
}

export function questionApplies(
  question: QuestionDefinition,
  state: ConstraintState,
): boolean {
  return unmetDependencies(question, state).length === 0;
}

/** The trace an inapplicable question leaves in the constraint state. */
export function skippedQuestions(
  state: ConstraintState,
  questions: QuestionDefinition[],
): SkippedQuestion[] {
  const skipped: SkippedQuestion[] = [];
  for (const question of questions) {
    const unmet = unmetDependencies(question, state);
    if (unmet.length === 0) continue;
    skipped.push({
      question_id: question.id,
      variable: question.variable,
      unmet,
    });
  }
  return skipped;
}

export class ConstraintError extends Error {
  readonly code = "BLOCKING_CONSTRAINTS";
  readonly variables: string[];

  constructor(variables: string[]) {
    super(`Blocking constraints are unanswered: ${variables.join(", ")}`);
    this.name = "ConstraintError";
    this.variables = variables;
  }
}

export class ConstraintAnswerError extends Error {
  readonly code = "INVALID_CONSTRAINT_ANSWER";
  readonly variable: string;

  constructor(variable: string, message: string) {
    super(message);
    this.name = "ConstraintAnswerError";
    this.variable = variable;
  }
}

function optionMatches(
  question: QuestionDefinition,
  value: unknown,
): boolean {
  if (question.options.some((option) => Object.is(option.value, value))) {
    return true;
  }
  return (
    question.allowOther === true &&
    typeof value === "string" &&
    value.trim() !== ""
  );
}

/**
 * A number answer is a decimal literal. `Number()` also reads `0x100`,
 * `0b111110100`, `0o1000` and `1e3`, which are not answers a person typed to a
 * question: rewriting one into a confident decimal is the silent
 * reinterpretation #352 refused for `limit` and #363 refused for CLI flags.
 */
const DECIMAL_LITERAL = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

/** True when `value` is a decimal literal a person could have typed. */
export function isDecimalLiteral(value: string): boolean {
  return DECIMAL_LITERAL.test(value.trim());
}

function validateAnswer(
  question: QuestionDefinition,
  value: unknown,
): void {
  const kind = questionKind(question);
  if (kind === "text") {
    if (typeof value !== "string" || value.trim() === "") {
      throw new ConstraintAnswerError(
        question.variable,
        `${question.variable} needs a non-empty text answer`,
      );
    }
    return;
  }
  if (kind === "boolean") {
    if (typeof value !== "boolean") {
      throw new ConstraintAnswerError(
        question.variable,
        `${question.variable} needs a boolean answer`,
      );
    }
    return;
  }
  if (kind === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new ConstraintAnswerError(
        question.variable,
        `${question.variable} needs a finite number`,
      );
    }
    if (question.min !== undefined && value < question.min) {
      throw new ConstraintAnswerError(
        question.variable,
        `${question.variable} must be at least ${question.min}`,
      );
    }
    if (question.max !== undefined && value > question.max) {
      throw new ConstraintAnswerError(
        question.variable,
        `${question.variable} must be at most ${question.max}`,
      );
    }
    return;
  }
  if (kind === "multi") {
    if (!Array.isArray(value) || value.length === 0) {
      throw new ConstraintAnswerError(
        question.variable,
        `${question.variable} needs at least one selected option`,
      );
    }
    for (const item of value) {
      if (!optionMatches(question, item)) {
        throw new ConstraintAnswerError(
          question.variable,
          `${question.variable} does not accept ${JSON.stringify(item)}`,
        );
      }
    }
    return;
  }
  if (!optionMatches(question, value)) {
    throw new ConstraintAnswerError(
      question.variable,
      `${question.variable} does not accept ${JSON.stringify(value)}`,
    );
  }
}

export function createConstraintState(
  vertical: string,
  questions: QuestionDefinition[],
  now = new Date().toISOString(),
): ConstraintState {
  const unknowns = Array.from(new Set(questions.map((q) => q.variable)));
  const state: ConstraintState = {
    version: 1,
    vertical,
    variables: {},
    unknowns,
    blocking_unknowns: [],
    updated_at: now,
    schema_version: "1.0.0",
  };
  state.blocking_unknowns = Array.from(
    new Set(
      questions
        .filter(
          (q) => q.blocking === true && questionApplies(q, state),
        )
        .map((q) => q.variable),
    ),
  );
  state.skipped_questions = skippedQuestions(state, questions);
  return state;
}

const VARIABLE_SEGMENT = /^[A-Za-z][A-Za-z0-9_-]*$/;
const RESERVED_VARIABLE_NAMES = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Constraint state is a plain object keyed by a caller-provided variable name.
 * Reject anything outside the documented shape so `__proto__`, `constructor`
 * and other prototype keys can never be written (CodeQL
 * js/remote-property-injection).
 */
function assertVariableName(variable: string): void {
  const segments = variable.split(".");
  const valid =
    segments.length > 0 &&
    segments.every((segment) => VARIABLE_SEGMENT.test(segment)) &&
    !RESERVED_VARIABLE_NAMES.has(variable.toLowerCase()) &&
    segments.every(
      (segment) => !RESERVED_VARIABLE_NAMES.has(segment.toLowerCase()),
    );
  if (!valid) {
    throw new ConstraintAnswerError(
      variable,
      `${variable} is not a valid constraint variable name`,
    );
  }
}

export function setConstraintVariable(
  state: ConstraintState,
  variable: string,
  value: unknown,
  source: ConstraintSource = "user",
  confidence = 1,
  now = new Date().toISOString(),
): ConstraintState {
  assertVariableName(variable);
  if (confidence < 0 || confidence > 1) {
    throw new Error("confidence must be between 0 and 1");
  }
  return {
    ...state,
    version: state.version + 1,
    variables: {
      ...state.variables,
      [variable]: { value, confidence, source, updated_at: now },
    },
    unknowns: state.unknowns.filter((u) => u !== variable),
    updated_at: now,
  };
}

export function answerConstraint(
  state: ConstraintState,
  questions: QuestionDefinition[],
  variable: string,
  value: unknown,
  confidence = 1,
  now = new Date().toISOString(),
): ConstraintState {
  const question = questions.find((q) => q.variable === variable);
  if (question) validateAnswer(question, value);
  const next = setConstraintVariable(state, variable, value, "user", confidence, now);
  return {
    ...next,
    blocking_unknowns: blockingQuestions(next, questions).map((q) => q.variable),
    skipped_questions: skippedQuestions(next, questions),
  };
}

export function entropy(weights: number[]): number {
  const total = weights.reduce((sum, w) => sum + w, 0);
  if (total <= 0) return 0;
  let h = 0;
  for (const weight of weights) {
    if (weight <= 0) continue;
    const p = weight / total;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * The v0.2 heuristic: discrete entropy over the option priors, discounted by
 * what we already know, with a priority weight for blocking questions. It is
 * deliberately simple and auditable. A calibrated model replaces the priors in
 * v0.3; the interface stays the same.
 */
export function questionInformationGain(
  question: QuestionDefinition,
  state: ConstraintState,
): number {
  if (!questionApplies(question, state)) return 0;
  const known = state.variables[question.variable];
  const confidence = known?.confidence ?? 0;
  if (confidence >= 0.999) return 0;

  const kind = questionKind(question);
  if (kind === "text" || kind === "boolean" || kind === "number") {
    // These kinds have no option distribution; the confidence in the answer is
    // the only information signal, so they stay askable.
    return 1 - confidence;
  }

  const weights = question.options.map((option) => option.prior ?? 1);
  const base = entropy(weights) * (1 - confidence);
  return question.blocking === true ? base * 3 : base;
}

export function nextQuestion(
  state: ConstraintState,
  questions: QuestionDefinition[],
): QuestionDefinition | null {
  let best: QuestionDefinition | null = null;
  let bestScore = 0;
  for (const question of questions) {
    const score = questionInformationGain(question, state);
    if (score > bestScore) {
      best = question;
      bestScore = score;
    }
  }
  return best;
}

export function blockingQuestions(
  state: ConstraintState,
  questions: QuestionDefinition[],
): QuestionDefinition[] {
  return questions.filter(
    (q) =>
      q.blocking === true &&
      questionApplies(q, state) &&
      (state.variables[q.variable]?.confidence ?? 0) < 0.6,
  );
}

export function isReadyForVerification(
  state: ConstraintState,
  questions: QuestionDefinition[],
): boolean {
  return blockingQuestions(state, questions).length === 0;
}

export function findQuestion(
  questions: QuestionDefinition[],
  variable: string,
): QuestionDefinition | null {
  return questions.find((q) => q.variable === variable) ?? null;
}

export function constraintSummary(state: ConstraintState): {
  answered: number;
  total: number;
  blocking: string[];
} {
  const total = Array.from(new Set([...state.unknowns, ...Object.keys(state.variables)]))
    .length;
  return {
    answered: Object.keys(state.variables).length,
    total,
    blocking: state.blocking_unknowns,
  };
}
