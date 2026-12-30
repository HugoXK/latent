import type {
  Brief,
  CalibrationReport,
  Claim,
  ConstraintState,
  Fragment,
  Gate,
  Idea,
  Outcome,
  QuestionPrior,
} from "@latent/core";

export interface QuestionOption {
  value: unknown;
  label: string;
  prior?: number;
}

export interface Question {
  id: string;
  variable: string;
  prompt: string;
  blocking?: boolean;
  options: QuestionOption[];
}

export interface ConstraintResponse {
  constraint: ConstraintState;
  blocking: string[];
  next_question: Question | null;
  questions?: Question[];
  priors?: QuestionPrior[];
}

/** `GET /v1/runtime`: what produced a reading, never a credential. */
export interface RuntimeReport {
  version: string;
  engine: {
    mode: "template" | "model" | "custom";
    model: string | null;
    replay: boolean;
    scaffolding: boolean;
  };
  auth: { mode: "token" | "off" };
}

/** One selectable pack, as `GET /v1/verticals` reports it. */
export interface VerticalSummary {
  id: string;
  name: string;
  description: string | null;
  evidence_scale: string[];
  rules: { version: string; checked_at: string } | null;
  variables: number;
  questions: number;
  gates: number;
  brief_template: string;
}

export interface VerticalsResponse {
  items: VerticalSummary[];
}

export interface IgemComponentInput {
  id?: string;
  name: string;
  source: string;
  grade: "A" | "B" | "C";
  host?: string;
  function?: string;
  length_bp?: number;
  needs?: string[];
}

export interface IgemComponentAssessment {
  component: IgemComponentInput & { id: string };
  decision: "reuse" | "recharacterise" | "build";
  rationale: string;
  estimated_weeks: number;
  estimated_cost_usd: number;
}

export interface IgemComponentResponse {
  table: {
    rows: IgemComponentAssessment[];
    reuse: number;
    recharacterise: number;
    build: number;
    total_weeks: number;
    max_weeks: number;
    total_cost_usd: number;
  };
  markdown: string;
}

export interface IdeaPlan {
  idea_id: string;
  vertical: string;
  pack: {
    id: string;
    name: string;
    description: string | null;
    evidence_scale: string[];
    rules: { version: string; checked_at: string } | null;
  };
  answers: Array<{
    variable: string;
    prompt: string;
    value: unknown;
    confidence: number | null;
  }>;
  unanswered: Array<{ variable: string; prompt: string; blocking: boolean }>;
  blocking: string[];
  next_question: Question | null;
  timeline: {
    runs: number;
    available_weeks: number;
    p50_weeks: number;
    p90_weeks: number;
    probability_within_8_weeks: number;
    probability_within_available: number;
    bottleneck_tasks: string[];
  } | null;
  illustrative: boolean;
}

export interface IdeaBundle {
  idea: Idea;
  claims: Claim[];
  gates: Gate[];
  brief: Brief | null;
  constraint: ConstraintState;
  blocking: string[];
  next_question: Question | null;
}

export interface ListResponse<T> {
  items: T[];
  next_cursor: string | null;
}

/** One row of the incubation queue, as `GET /v1/jobs` reports it (#575). */
export interface Job {
  id: string;
  kind: string;
  key: string;
  status: "queued" | "running" | "paused" | "done" | "failed" | "cancelled";
  attempts: number;
  checkpoint: string | null;
  created_at: string;
  updated_at: string;
  error: string | null;
  not_before: string | null;
}

/** One event-log row, as the audit view returns it (#360). */
export interface AuditTransition {
  id: string;
  at: string;
  type: string;
  data: unknown;
}

/** A claim's source in the audit view: the span hash is derived at read time. */
export interface AuditSource {
  kind: string;
  url: string;
  span_sha256: string | null;
}

export interface AuditClaim {
  id: string;
  status: string;
  verifier: string | null;
  verified_at: string | null;
  sources: AuditSource[];
}

export interface AuditView {
  idea_id: string;
  transitions: AuditTransition[];
  claims: AuditClaim[];
}

export interface DevelopResponse {
  idea: Idea;
  claims: Claim[];
  gates: Gate[];
}

export interface Health {
  status: string;
  version: string;
}

export interface Ready {
  status: string;
  counts: Record<string, number>;
}

/** The pooled priors `GET /v1/priors` reports, one per vertical question (#262). */
export interface PriorsResponse {
  priors: QuestionPrior[];
}

/** The append-only outcome history of one idea, oldest first (#262). */
export interface OutcomesResponse {
  outcomes: Outcome[];
}

/** One ranked document, as `searchEvidence()` returns it (#172). */
export interface RetrievalHit {
  id: string;
  title: string;
  url: string;
  snippet: string;
  snapshot_hash: string;
  score: number;
  bm25: number;
  vector: number;
  rerank: number;
  metadata: Record<string, unknown>;
}

/** The retrieval classification; `none` is an answer, not an error (#172). */
export interface RetrievalEvidence {
  hits: RetrievalHit[];
  weak: RetrievalHit[];
  no_match: boolean;
  evidence_sufficiency: "sufficient" | "weak" | "none";
  /**
   * #356: whether the index read only the newest 200 fragments. `true` means a
   * `none` on this answer is "not in those 200", not "not in the store".
   */
  corpus_truncated: boolean;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export class LatentApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "LatentApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface LatentClientOptions {
  /**
   * Sent as `Authorization: Bearer <token>`. The current server has no
   * authentication hook and ignores it; token scopes land with #164.
   */
  token: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}

export interface ClaimSourceInput {
  kind: string;
  url: string;
  title?: string | null;
  span?: string | null;
  content?: string;
  snapshot_hash?: string | null;
  accessed_at?: string | null;
}

export interface ClaimPromotion {
  status: string;
  outcome: "verified" | "contradicted" | "unsupported" | "unchanged";
  reason: string;
}

export interface ClaimSourceResult {
  claim: Claim;
  source: Record<string, unknown>;
  verification: Record<string, unknown>;
  promotion: ClaimPromotion;
  snapshot_basis: "explicit" | "content" | "span" | "none";
}

export interface ClaimVerifyResult {
  claim: Claim;
  verification: Record<string, unknown>;
  promotion: ClaimPromotion;
}

export interface ClientOperation {
  operationId: string;
  method: "get" | "post";
  path: string;
}

/**
 * The client-side operation manifest. It is compared with the committed OpenAPI
 * spec in the test suite, so a route change without a client/spec update fails.
 */
export const CLIENT_OPERATIONS: readonly ClientOperation[] = [
  { operationId: "consoleAccount", method: "get", path: "/account" },
  { operationId: "health", method: "get", path: "/healthz" },
  { operationId: "ready", method: "get", path: "/readyz" },
  // #205: text, not JSON — listed so the spec/client parity test keeps both
  // sides honest, and read with `text()` rather than the JSON helper.
  { operationId: "metrics", method: "get", path: "/metrics" },
  { operationId: "listVerticals", method: "get", path: "/v1/verticals" },
  { operationId: "getRuntime", method: "get", path: "/v1/runtime" },
  { operationId: "assessIgemComponents", method: "post", path: "/v1/verticals/igem/components" },
  { operationId: "listFragments", method: "get", path: "/v1/fragments" },
  { operationId: "captureFragment", method: "post", path: "/v1/fragments" },
  { operationId: "getFragment", method: "get", path: "/v1/fragments/{id}" },
  { operationId: "listIdeas", method: "get", path: "/v1/ideas" },
  { operationId: "developIdea", method: "post", path: "/v1/ideas" },
  { operationId: "getIdea", method: "get", path: "/v1/ideas/{id}" },
  // #575: the read-only queue view; there is deliberately no create/cancel row.
  { operationId: "listJobs", method: "get", path: "/v1/jobs" },
  { operationId: "getJob", method: "get", path: "/v1/jobs/{id}" },
  { operationId: "getIdeaPlan", method: "get", path: "/v1/ideas/{id}/plan" },
  { operationId: "getConstraints", method: "get", path: "/v1/ideas/{id}/constraints" },
  { operationId: "answerConstraint", method: "post", path: "/v1/ideas/{id}/constraints/answer" },
  { operationId: "decideAssumption", method: "post", path: "/v1/ideas/{id}/assumptions/{assumptionId}/decide" },
  { operationId: "decideGate", method: "post", path: "/v1/ideas/{id}/gates/{gateId}/decide" },
  { operationId: "attachClaimSource", method: "post", path: "/v1/ideas/{id}/claims/{claimId}/sources" },
  { operationId: "verifyClaimSources", method: "post", path: "/v1/ideas/{id}/claims/{claimId}/verify" },
  // #158: promotion is the one gate-backed path to `viable`.
  { operationId: "promoteIdea", method: "post", path: "/v1/ideas/{id}/promote" },
  { operationId: "compileBrief", method: "post", path: "/v1/ideas/{id}/brief" },
  { operationId: "getBrief", method: "get", path: "/v1/ideas/{id}/brief" },
  // #203: the outcome verbs, human-only; the parity test keeps these aligned
  // with `openapi/latent.openapi.json`.
  { operationId: "parkIdea", method: "post", path: "/v1/ideas/{id}/park" },
  { operationId: "killIdea", method: "post", path: "/v1/ideas/{id}/kill" },
  { operationId: "reviveIdea", method: "post", path: "/v1/ideas/{id}/revive" },
  { operationId: "searchRetrieval", method: "post", path: "/v1/retrieval/search" },
  // #201: a model proposes, a human decides; these are listed so the parity test
  // fails if the routes and the client manifest drift apart.
  { operationId: "listSuggestions", method: "get", path: "/v1/ideas/{id}/suggestions" },
  { operationId: "proposeSuggestion", method: "post", path: "/v1/ideas/{id}/suggestions" },
  { operationId: "decideSuggestion", method: "post", path: "/v1/suggestions/{id}/decide" },
  { operationId: "editSuggestion", method: "post", path: "/v1/suggestions/{id}/edit" },
  { operationId: "getIdeaAudit", method: "get", path: "/v1/ideas/{id}/audit" },
  // #262: the four operations `#134` trimmed and the tree can now serve.
  { operationId: "listPriors", method: "get", path: "/v1/priors" },
  { operationId: "getCalibration", method: "get", path: "/v1/calibration" },
  { operationId: "recordOutcome", method: "post", path: "/v1/ideas/{id}/outcome" },
  { operationId: "listOutcomes", method: "get", path: "/v1/ideas/{id}/outcome" },
];

/**
 * Strip trailing slashes with a single linear scan. The base URL is library
 * input, so a `/+$` regexp is a CodeQL ReDoS finding here.
 */
function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

export class LatentClient {
  readonly #baseUrl: string;
  readonly #token: string;
  readonly #fetch: FetchLike;

  constructor(options: LatentClientOptions) {
    if (options.token.trim() === "") throw new Error("token is required");
    this.#baseUrl = stripTrailingSlashes(options.baseUrl ?? "http://127.0.0.1:4310");
    this.#token = options.token;
    this.#fetch = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  async #request<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<T> {
    const response = await this.#fetch(`${this.#baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.#token}`,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      let parsed: ApiErrorBody | null = null;
      try {
        parsed = (await response.json()) as ApiErrorBody;
      } catch {
        parsed = null;
      }
      throw new LatentApiError(
        response.status,
        parsed?.error.code ?? "HTTP_ERROR",
        parsed?.error.message ?? `HTTP ${response.status}`,
        parsed?.error.details,
      );
    }
    return (await response.json()) as T;
  }

  consoleAccount(): Promise<{ local: boolean }> {
    return this.#request<{ local: boolean }>("GET", "/account");
  }

  health(): Promise<Health> {
    return this.#request<Health>("GET", "/healthz");
  }

  ready(): Promise<Ready> {
    return this.#request<Ready>("GET", "/readyz");
  }

  listFragments(input: { limit?: number } = {}): Promise<ListResponse<Fragment>> {
    const query = input.limit === undefined ? "" : `?limit=${encodeURIComponent(String(input.limit))}`;
    return this.#request<ListResponse<Fragment>>("GET", `/v1/fragments${query}`);
  }

  listVerticals(): Promise<VerticalsResponse> {
    return this.#request<VerticalsResponse>("GET", "/v1/verticals");
  }

  getIdeaPlan(id: string): Promise<IdeaPlan> {
    return this.#request<IdeaPlan>(
      "GET",
      `/v1/ideas/${encodeURIComponent(id)}/plan`,
    );
  }

  assessIgemComponents(
    components: IgemComponentInput[],
  ): Promise<IgemComponentResponse> {
    return this.#request<IgemComponentResponse>(
      "POST",
      "/v1/verticals/igem/components",
      { components },
    );
  }

  capture(input: {
    content: string;
    privacy?: Fragment["privacy"];
  }): Promise<Fragment> {
    return this.#request<Fragment>("POST", "/v1/fragments", input);
  }

  getFragment(id: string): Promise<Fragment> {
    return this.#request<Fragment>("GET", `/v1/fragments/${encodeURIComponent(id)}`);
  }

  develop(input: {
    fragment_id: string;
    vertical?: string;
  }): Promise<DevelopResponse> {
    return this.#request<DevelopResponse>("POST", "/v1/ideas", input);
  }

  getIdea(id: string): Promise<IdeaBundle> {
    return this.#request<IdeaBundle>("GET", `/v1/ideas/${encodeURIComponent(id)}`);
  }

  listIdeas(
    input: { status?: Idea["status"]; limit?: number } = {},
  ): Promise<ListResponse<Idea>> {
    const query = new URLSearchParams();
    if (input.status !== undefined) query.set("status", input.status);
    if (input.limit !== undefined) query.set("limit", String(input.limit));
    const encoded = query.toString();
    const suffix = encoded ? `?${encoded}` : "";
    return this.#request<ListResponse<Idea>>("GET", `/v1/ideas${suffix}`);
  }

  listJobs(
    input: { status?: Job["status"]; limit?: number; before?: string } = {},
  ): Promise<ListResponse<Job>> {
    const query = new URLSearchParams();
    if (input.status !== undefined) query.set("status", input.status);
    if (input.limit !== undefined) query.set("limit", String(input.limit));
    if (input.before !== undefined) query.set("before", input.before);
    const encoded = query.toString();
    const suffix = encoded ? `?${encoded}` : "";
    return this.#request<ListResponse<Job>>("GET", `/v1/jobs${suffix}`);
  }

  getJob(id: string): Promise<Job> {
    return this.#request<Job>("GET", `/v1/jobs/${encodeURIComponent(id)}`);
  }

  getConstraints(id: string): Promise<ConstraintResponse> {
    return this.#request<ConstraintResponse>(
      "GET",
      `/v1/ideas/${encodeURIComponent(id)}/constraints`,
    );
  }

  answer(
    id: string,
    input: { variable: string; value: unknown; confidence?: number },
  ): Promise<ConstraintResponse> {
    return this.#request<ConstraintResponse>(
      "POST",
      `/v1/ideas/${encodeURIComponent(id)}/constraints/answer`,
      input,
    );
  }

  decideAssumption(
    id: string,
    assumptionId: string,
    status: "confirmed" | "refuted",
  ): Promise<Idea> {
    return this.#request<Idea>(
      "POST",
      `/v1/ideas/${encodeURIComponent(id)}/assumptions/${encodeURIComponent(assumptionId)}/decide`,
      { status },
    );
  }

  /** #203 AC1: park as a human; the server answers 403 for a model principal. */
  parkIdea(id: string, input: { reason: string; principal: { id: string; kind: "human" | "model" } }) {
    return this.#request<{ id: string; status: string }>(
      "POST",
      `/v1/ideas/${encodeURIComponent(id)}/park`,
      input,
    );
  }

  killIdea(id: string, input: { reason: string; principal: { id: string; kind: "human" | "model" } }) {
    return this.#request<{ id: string; status: string }>(
      "POST",
      `/v1/ideas/${encodeURIComponent(id)}/kill`,
      input,
    );
  }

  /**
   * `#158`: the only client entry that reaches `viable`. `mode: "waiver"` also
   * needs a `reason` and a human actor; the server refuses anything else, so the
   * client sends the body rather than deciding on its own.
   */
  promoteIdea(
    id: string,
    input: { mode?: "gates" | "waiver"; reason?: string | null; actor?: { kind: "rule" | "model" | "human"; id?: string } } = {},
  ) {
    return this.#request<{ id: string; status: string; version: number }>(
      "POST",
      `/v1/ideas/${encodeURIComponent(id)}/promote`,
      input,
    );
  }

  reviveIdea(id: string, input: { principal: { id: string; kind: "human" | "model" } }) {
    return this.#request<{ id: string; status: string }>(
      "POST",
      `/v1/ideas/${encodeURIComponent(id)}/revive`,
      input,
    );
  }

  decideGate(
    id: string,
    gateId: string,
    input: {
      status: "pass" | "fail" | "unknown" | "waive";
      reason?: string | null;
      /** `#166`: the human approval record behind a waiver. */
      approval_id?: string | null;
    },
  ): Promise<Gate> {
    return this.#request<Gate>(
      "POST",
      `/v1/ideas/${encodeURIComponent(id)}/gates/${encodeURIComponent(gateId)}/decide`,
      input,
    );
  }

  attachClaimSource(
    id: string,
    claimId: string,
    input: ClaimSourceInput,
  ): Promise<ClaimSourceResult> {
    return this.#request<ClaimSourceResult>(
      "POST",
      `/v1/ideas/${encodeURIComponent(id)}/claims/${encodeURIComponent(claimId)}/sources`,
      input,
    );
  }

  verifyClaim(id: string, claimId: string): Promise<ClaimVerifyResult> {
    return this.#request<ClaimVerifyResult>(
      "POST",
      `/v1/ideas/${encodeURIComponent(id)}/claims/${encodeURIComponent(claimId)}/verify`,
    );
  }

  compileBrief(id: string): Promise<Brief> {
    return this.#request<Brief>(
      "POST",
      `/v1/ideas/${encodeURIComponent(id)}/brief`,
    );
  }

  getBrief(id: string): Promise<Brief> {
    return this.#request<Brief>(
      "GET",
      `/v1/ideas/${encodeURIComponent(id)}/brief`,
    );
  }

  getIdeaAudit(id: string): Promise<AuditView> {
    return this.#request<AuditView>(
      "GET",
      `/v1/ideas/${encodeURIComponent(id)}/audit`,
    );
  }

  search(input: { query: string; minScore?: number }): Promise<RetrievalEvidence> {
    return this.#request<RetrievalEvidence>(
      "POST",
      "/v1/retrieval/search",
      input,
    );
  }

  listPriors(): Promise<PriorsResponse> {
    return this.#request<PriorsResponse>("GET", "/v1/priors");
  }

  getRuntime(): Promise<RuntimeReport> {
    return this.#request<RuntimeReport>("GET", "/v1/runtime");
  }

  getCalibration(input: { bins?: number } = {}): Promise<CalibrationReport> {
    const query =
      input.bins === undefined ? "" : `?bins=${encodeURIComponent(String(input.bins))}`;
    return this.#request<CalibrationReport>("GET", `/v1/calibration${query}`);
  }

  listOutcomes(id: string): Promise<OutcomesResponse> {
    return this.#request<OutcomesResponse>(
      "GET",
      `/v1/ideas/${encodeURIComponent(id)}/outcome`,
    );
  }

  recordOutcome(
    id: string,
    input: {
      decision: Outcome["decision"];
      decided_at?: string;
      realised_success?: boolean;
      supersedes?: string;
      notes?: string;
    },
  ): Promise<Outcome> {
    return this.#request<Outcome>(
      "POST",
      `/v1/ideas/${encodeURIComponent(id)}/outcome`,
      input,
    );
  }

}
