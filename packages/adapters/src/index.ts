import type {
  AgentRuntime,
  Calibrator,
  EventSink,
  ModelProvider,
  ReconstructInput,
  ReconstructOutput,
  Reconstructor,
  SearchHit,
  SearchProvider,
  UsageMeter,
} from "@latent/core";
import { ModelReconstructor, createReplayFetch } from "./model-reconstructor.js";
import type {
  BudgetGuard,
  UsagePrices,
} from "./model-reconstructor.js";
import { HttpAgentRuntime, RuntimeError } from "./http-runtime.js";

export * from "./model-reconstructor.js";
export * from "./http-runtime.js";
export * from "./fixture-source.js";
export * from "./crossref-source.js";
export * from "./science-discovery-source.js";
export * from "./transcribe.js";

/**
 * A deterministic, offline reconstructor for the v0.2 vertical slice.
 * It is not a model and does not claim to be one. It exists so the pipeline
 * (capture → develop → gate → brief) can be tested and demonstrated without a
 * provider. A real model adapter replaces it behind the same port.
 */
/**
 * The generic assumptions a pack must answer before its template can be
 * trusted. They are deliberately domain-shaped: an iGEM fragment should not
 * inherit a grant reviewer's budget worry, and a startup fragment should not be
 * asked about a BSL cabinet. The reconstructor knows the pack id, so the
 * offline path stays honest across the registry instead of replaying iGEM.
 */
interface TemplateReading {
  conservative: string;
  ambitious: string;
  crossDomain: string;
  assumptions: Array<{ statement: string; risk: "low" | "medium" | "high" }>;
  claim: string;
  questions: Array<{
    question: string;
    expected_information_gain: number;
    variable: string;
  }>;
}

function templateReading(
  verticalId: string,
  text: string,
  answers: Record<string, unknown>,
): TemplateReading {
  const metric = answers["success.metric"];
  const metricText =
    typeof metric === "string" ? ` The success metric is ${metric}.` : "";

  if (verticalId === "research") {
    const dataKnown = typeof answers["data.available"] === "string";
    const priorKnown =
      typeof answers["prior.studies"] === "number" &&
      answers["prior.studies"] > 0;
    return {
      conservative: `Conservative reading: ${text} — replicate the closest prior study in a new sample and report whether the effect holds.${metricText}`,
      ambitious: `Ambitious reading: ${text} — test a mechanism-level explanation with a sharper manipulation and a pre-registered analysis.`,
      crossDomain: `Cross-domain reading: ${text} — borrow an identification strategy from causal inference and apply it to this observation.`,
      assumptions: [
        {
          statement:
            "The observation can be operationalised as a measurable outcome with a comparison group.",
          risk: "high",
        },
        {
          statement:
            "A dataset or cohort exists that can answer the question within the stated time.",
          risk: dataKnown ? "medium" : "high",
        },
        {
          statement:
            "The closest prior studies support the gap rather than already closing it.",
          risk: priorKnown ? "medium" : "high",
        },
      ],
      claim: "The outcome, comparison group and data path are not yet confirmed.",
      questions: [
        {
          question: "What is the one measurable outcome that could falsify the claim?",
          expected_information_gain: 0.72,
          variable: "outcome.metric",
        },
        {
          question: "Does an existing dataset or cohort already contain the needed units?",
          expected_information_gain: 0.61,
          variable: "data.available",
        },
        {
          question: "Which field and subfield is this question in?",
          expected_information_gain: 0.55,
          variable: "field",
        },
      ],
    };
  }

  if (verticalId === "startup") {
    const paying = answers["willingness.pay"];
    const runway = answers["runway.weeks"];
    return {
      conservative: `Conservative reading: ${text} — sell the same job to the same buyer with a narrower wedge and prove willingness to pay.${metricText}`,
      ambitious: `Ambitious reading: ${text} — change the buyer and the channel so the product owns a workflow rather than a feature.`,
      crossDomain: `Cross-domain reading: ${text} — borrow a distribution or pricing model from an adjacent market and test it with the same customer.`,
      assumptions: [
        {
          statement: "A specific buyer already pays for a worse workaround.",
          risk: typeof paying === "string" ? "medium" : "high",
        },
        {
          statement: "The wedge can reach a paying pilot inside the runway.",
          risk:
            typeof runway === "number" && runway >= 12 ? "medium" : "high",
        },
        {
          statement: "Unit economics survive the first acquisition channel.",
          risk: "high",
        },
      ],
      claim: "The buyer, the pain and the willingness to pay are not yet confirmed.",
      questions: [
        {
          question: "Who is the buyer, and what do they spend on the workaround today?",
          expected_information_gain: 0.72,
          variable: "customer",
        },
        {
          question: "What price would the first pilot pay, and what does it cost to serve?",
          expected_information_gain: 0.64,
          variable: "unit.price",
        },
        {
          question: "How many weeks of runway remain to reach a paying pilot?",
          expected_information_gain: 0.55,
          variable: "runway.weeks",
        },
      ],
    };
  }

  if (verticalId === "grant") {
    const deadline = answers["call.deadline"];
    const budget = answers["budget.total"];
    return {
      conservative: `Conservative reading: ${text} — frame the aim as a feasible extension of the team's published work for this scheme.${metricText}`,
      ambitious: `Ambitious reading: ${text} — propose a new aim the funder's call explicitly prioritises, with a partner covering the gap.`,
      crossDomain: `Cross-domain reading: ${text} — reframe the impact for the funder's evaluation criteria and borrow the budget shape of a funded neighbouring proposal.`,
      assumptions: [
        {
          statement: "The call's aims and eligibility still match the project at submission.",
          risk: typeof deadline === "string" ? "medium" : "high",
        },
        {
          statement: "The team and partners can deliver the workplan inside the budget.",
          risk: typeof budget === "number" ? "medium" : "high",
        },
        {
          statement: "The prior evidence is strong enough for reviewers to call the aim credible.",
          risk: "high",
        },
      ],
      claim: "The call fit, the aim and the budget are not yet confirmed.",
      questions: [
        {
          question: "Which funder and scheme is this aim being written for?",
          expected_information_gain: 0.72,
          variable: "funder",
        },
        {
          question: "What is the one aim the reviewers must remember after reading?",
          expected_information_gain: 0.61,
          variable: "aim",
        },
        {
          question: "What total budget does the scheme allow, and what is already justified?",
          expected_information_gain: 0.55,
          variable: "budget.total",
        },
      ],
    };
  }

  const bsl = answers["lab.bsl"];
  const bslKnown = bsl === 1 || bsl === 2;
  const weeks = answers["time.summer_weeks"];
  const dbtlRisk = typeof weeks === "number" && weeks >= 6 ? "medium" : "high";
  return {
    conservative: `Conservative reading: ${text} — keep the mechanism and choose the cheapest readout that has been characterised before.${metricText}`,
    ambitious: `Ambitious reading: ${text} — change the host and the readout so the novelty lives in the interface, not the mechanism.`,
    crossDomain: `Cross-domain reading: ${text} — borrow a measurement approach from another field and adapt it to this host.`,
    assumptions: [
      {
        statement: "The readout can be made quantitative with a dose response.",
        risk: "high",
      },
      {
        statement:
          "The host and lab operations are within the team's BSL clearance.",
        risk: bslKnown ? "low" : "high",
      },
      {
        statement: "One DBTL loop can close within the season.",
        risk: dbtlRisk,
      },
    ],
    claim: "The readout, host and sample matrix are not yet confirmed.",
    questions: [
      {
        question: "What is the one measurable number that decides success?",
        expected_information_gain: 0.72,
        variable: "success.metric",
      },
      {
        question:
          "Does the team have the host, the equipment and the BSL level this needs?",
        expected_information_gain: 0.61,
        variable: "lab.bsl",
      },
      {
        question:
          "Who has the problem today, and what do they pay for the workaround?",
        expected_information_gain: 0.55,
        variable: "problem.who",
      },
    ],
  };
}

export class TemplateReconstructor implements Reconstructor {
  async reconstruct(input: ReconstructInput): Promise<ReconstructOutput> {
    const text = input.fragment.content.trim();
    const short = text.length > 80 ? `${text.slice(0, 77)}...` : text;
    const answers = Object.fromEntries(
      Object.entries(input.constraints?.variables ?? {}).map(([key, value]) => [
        key,
        value.value,
      ]),
    );
    const reading = templateReading(input.verticalId, text, answers);
    const igemBsl = answers["lab.bsl"];
    const conservativeConfidence =
      input.verticalId === "igem" && (igemBsl === 1 || igemBsl === 2)
        ? 0.48
        : 0.42;

    return {
      title: short.length > 0 ? short : "(untitled fragment)",
      one_liner: text.length > 0 ? text : "(empty fragment)",
      hypotheses: [
        {
          variant: "conservative",
          statement: reading.conservative,
          confidence: conservativeConfidence,
          confidence_basis: "C",
        },
        {
          variant: "ambitious",
          statement: reading.ambitious,
          confidence: 0.28,
          confidence_basis: "C",
        },
        {
          variant: "cross_domain",
          statement: reading.crossDomain,
          confidence: 0.22,
          confidence_basis: "C",
        },
      ],
      assumptions: reading.assumptions,
      claims: [
        {
          text: reading.claim,
          status: "unknown",
          confidence: 0.2,
          confidence_basis: "C",
        },
      ],
      open_questions: reading.questions,
    };
  }
}

export class FakeModelProvider implements ModelProvider {
  constructor(private readonly reply = "fake completion") {}

  async complete(_input: { prompt: string; system?: string }): Promise<{ text: string }> {
    return { text: this.reply };
  }

  async embed(input: string[]): Promise<number[][]> {
    return input.map(() => [0, 0, 0]);
  }
}

export class FakeSearchProvider implements SearchProvider {
  constructor(private readonly hits: SearchHit[] = []) {}

  async search(query: string, limit = 10): Promise<SearchHit[]> {
    return this.hits
      .filter((h) => h.title.includes(query) || h.snippet.includes(query))
      .slice(0, limit);
  }
}

export class NoopAgentRuntime implements AgentRuntime {
  async schedule(_job: { id: string; kind: string; payload: unknown }): Promise<{ ref: string }> {
    return { ref: "noop" };
  }

  async cancel(): Promise<void> {
    return;
  }
}

export function runtimeFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): AgentRuntime {
  const kind = (env.LATENT_RUNTIME ?? "").trim().toLowerCase();
  const baseUrl = (env.LATENT_RUNTIME_URL ?? env.FLYBOT_BASE_URL ?? "").trim();
  const token = (env.LATENT_RUNTIME_TOKEN ?? env.FLYBOT_RUNTIME_TOKEN ?? "").trim();

  if (kind === "none" || kind === "local") {
    return new NoopAgentRuntime();
  }
  if (kind === "" && baseUrl === "" && token === "") {
    return new NoopAgentRuntime();
  }
  if (kind !== "" && kind !== "flybot") {
    throw new RuntimeError(
      "RUNTIME_CONFIG_INCOMPLETE",
      `unknown LATENT_RUNTIME value: ${kind}; use flybot, none, local or an empty kind with a URL pair`,
    );
  }
  if (baseUrl === "" || token === "") {
    throw new RuntimeError(
      "RUNTIME_CONFIG_INCOMPLETE",
      "set LATENT_RUNTIME_URL and LATENT_RUNTIME_TOKEN (or FlyBot aliases), or LATENT_RUNTIME=none",
    );
  }
  return new HttpAgentRuntime({
    baseUrl,
    token,
    callbackUrl: env.LATENT_CALLBACK_URL?.trim() || undefined,
    keyId: env.LATENT_RUNTIME_KEY_ID?.trim() || undefined,
  });
}

export class InMemoryCalibrator implements Calibrator {
  readonly rows: Array<{ prediction: { id: string; confidence: number }; outcome: { id: string; value: boolean } }> = [];

  async record(
    prediction: { id: string; confidence: number },
    outcome: { id: string; value: boolean },
  ): Promise<void> {
    this.rows.push({ prediction, outcome });
  }
}

/**
 * The spend side of a model adapter: where usage is written, where budget and
 * truncation events go, and what has already been spent. `Store` satisfies all
 * three structurally, so the CLI and the server pass the same object.
 */
export interface SpendWiring {
  meter?: UsageMeter;
  events?: EventSink;
  budget?: BudgetGuard;
}

function envNumber(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback?: number,
): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative number, got: ${raw}`);
  }
  return value;
}

/**
 * Both unit prices or neither. A half-configured price list would silently
 * price one direction at an invented zero, which is the failure mode #178
 * exists to prevent.
 */
function pricesFromEnv(env: NodeJS.ProcessEnv): UsagePrices | undefined {
  const input = envNumber(env, "LATENT_PRICE_INPUT_CNY_PER_1K");
  const output = envNumber(env, "LATENT_PRICE_OUTPUT_CNY_PER_1K");
  if (input === undefined && output === undefined) return undefined;
  if (input === undefined || output === undefined) {
    throw new Error(
      "set both LATENT_PRICE_INPUT_CNY_PER_1K and LATENT_PRICE_OUTPUT_CNY_PER_1K, or neither",
    );
  }
  return { inputPer1kCny: input, outputPer1kCny: output };
}

function spendOptions(
  env: NodeJS.ProcessEnv,
  wiring: SpendWiring,
): {
  maxTokens: number;
  meter?: UsageMeter;
  events?: EventSink;
  budget?: BudgetGuard;
  jobCapCny?: number;
  dailyCapCny?: number;
  prices?: UsagePrices;
} {
  const jobCapCny = envNumber(env, "LATENT_JOB_BUDGET_CNY");
  const dailyCapCny = envNumber(env, "LATENT_DAILY_BUDGET_CNY");
  const prices = pricesFromEnv(env);
  return {
    maxTokens: envNumber(env, "LATENT_MAX_TOKENS", 2048) ?? 2048,
    ...(wiring.meter ? { meter: wiring.meter } : {}),
    ...(wiring.events ? { events: wiring.events } : {}),
    ...(wiring.budget ? { budget: wiring.budget } : {}),
    ...(jobCapCny !== undefined ? { jobCapCny } : {}),
    ...(dailyCapCny !== undefined ? { dailyCapCny } : {}),
    ...(prices ? { prices } : {}),
  };
}

/**
 * `LATENT_MODEL_SEED` is optional; when set it must be a whole number, because
 * a silently ignored typo would turn a reproducible run into a random one.
 */
function seedFromEnv(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.LATENT_MODEL_SEED;
  if (raw === undefined || raw === "") return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `LATENT_MODEL_SEED must be a non-negative integer, got ${JSON.stringify(raw)}`,
    );
  }
  return Number(raw);
}

export function reconstructorFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  wiring: SpendWiring = {},
): Reconstructor {
  const mode = env.LATENT_RECONSTRUCTOR ?? "template";
  if (mode === "template") return new TemplateReconstructor();
  if (mode === "model" && env.LATENT_MODEL_REPLAY === "1") {
    const temperature = Number(env.LATENT_MODEL_TEMPERATURE ?? "0");
    return new ModelReconstructor({
      baseUrl: env.LATENT_MODEL_BASE_URL ?? "http://replay.invalid",
      apiKey: env.LATENT_MODEL_API_KEY ?? "replay",
      model: env.LATENT_MODEL_NAME ?? "replay-model",
      jsonMode: env.LATENT_MODEL_JSON_MODE !== "false",
      temperature: Number.isFinite(temperature) ? temperature : 0,
      // Replay is offline, but the same default-deny applies: a private
      // fragment is only reconstructed when the operator sets
      // LATENT_MODEL_SEND_PRIVATE. Recording it under data/ is refused anyway.
      allowPrivate: env.LATENT_MODEL_SEND_PRIVATE === "true",
      seed: seedFromEnv(env),
      ...spendOptions(env, wiring),
      fetchImpl: createReplayFetch({
        dir: env.LATENT_MODEL_REPLAY_DIR ?? "data/model-replay",
      }),
    });
  }
  if (mode === "model") {
    const baseUrl = env.LATENT_MODEL_BASE_URL;
    const apiKey = env.LATENT_MODEL_API_KEY;
    const model = env.LATENT_MODEL_NAME;
    if (!baseUrl || !apiKey || !model) {
      throw new Error(
        "LATENT_RECONSTRUCTOR=model needs LATENT_MODEL_BASE_URL, LATENT_MODEL_API_KEY and LATENT_MODEL_NAME",
      );
    }
    const temperature = Number(env.LATENT_MODEL_TEMPERATURE ?? "0");
    return new ModelReconstructor({
      baseUrl,
      apiKey,
      model,
      jsonMode: env.LATENT_MODEL_JSON_MODE !== "false",
      temperature: Number.isFinite(temperature) ? temperature : 0,
      allowPrivate: env.LATENT_MODEL_SEND_PRIVATE === "true",
      seed: seedFromEnv(env),
      ...spendOptions(env, wiring),
    });
  }
  throw new Error(`unknown LATENT_RECONSTRUCTOR: ${mode}`);
}
