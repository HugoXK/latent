import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import {
  BiosafetyError,
  BriefValidationError,
  ConstraintAnswerError,
  GateError,
  TransitionError,
  answerConstraint,
  blockingQuestions,
  compileBrief,
  createConstraintState,
  decideGate,
  develop,
  developEdges,
  findQuestion,
  newId,
  nextQuestion,
  questionKind,
  transition,
} from "@latent/core";
import type {
  AssumptionStatus,
  Fragment,
  Idea,
  IdeaStatus,
  QuestionDefinition,
} from "@latent/core";
import { TemplateReconstructor, reconstructorFromEnv } from "@latent/adapters";
import { Store } from "@latent/store";
import { igem } from "@latent/vertical-igem";
import type { Reconstructor } from "@latent/core";

export interface ServerOptions {
  store: Store;
  logger?: boolean;
  reconstructor?: Reconstructor;
}

const VERSION = "0.2.0-alpha.0";

const PUBLIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "public");
const WEB_CSP =
  "default-src 'self'; connect-src 'self'; img-src 'self' data:; " +
  "style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'";
const STATIC_ROUTES: Record<string, { file: string; type: string }> = {
  "index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "assets/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "assets/style.css": { file: "style.css", type: "text/css; charset=utf-8" },
  "assets/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" },
};
const IDEA_STATUSES: IdeaStatus[] = [
  "fragment",
  "developed",
  "incubating",
  "verifying",
  "viable",
  "parked",
  "killed",
  "briefed",
  "learned",
];

function serveStatic(reply: FastifyReply, route: keyof typeof STATIC_ROUTES) {
  const entry = STATIC_ROUTES[route]!;
  try {
    const body = readFileSync(resolve(PUBLIC_DIR, entry.file));
    reply.header("cache-control", "no-cache");
    reply.header("x-content-type-options", "nosniff");
    if (entry.type.startsWith("text/html")) {
      reply.header("content-security-policy", WEB_CSP);
      reply.header("referrer-policy", "no-referrer");
    }
    return reply.type(entry.type).send(body);
  } catch {
    return reply
      .code(404)
      .send({ error: { code: "NOT_FOUND", message: "asset not found" } });
  }
}

function limitFrom(raw: unknown, fallback: number, max = 200): number {
  const value = Number.parseInt(String(raw ?? fallback), 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(value, 1), max);
}

function normalizeSingle(
  question: QuestionDefinition,
  value: unknown,
): unknown {
  if (typeof value === "string") {
    const byValue = question.options.find((o) => String(o.value) === value);
    if (byValue) return byValue.value;
    const byLabel = question.options.find(
      (o) => o.label.toLowerCase() === value.toLowerCase(),
    );
    if (byLabel) return byLabel.value;
  }
  return value;
}

function normalizeAnswer(
  question: QuestionDefinition | null,
  value: unknown,
): unknown {
  if (!question) return value;
  const kind = questionKind(question);
  if (kind === "text") return value;
  if (kind === "multi") {
    const raw = Array.isArray(value)
      ? value
      : typeof value === "string"
        ? value.split(",")
        : [value];
    return raw.map((item) => normalizeSingle(question, item));
  }
  return normalizeSingle(question, value);
}

export function buildServer(options: ServerOptions): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false });
  const { store } = options;
  const reconstructor = options.reconstructor ?? new TemplateReconstructor();

  app.get("/healthz", async () => ({ status: "ok", version: VERSION }));
  app.get("/readyz", async () => ({ status: "ok", counts: store.counts() }));

  app.get("/", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/index.html", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/ui", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/ui/", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/ui/index.html", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/assets/app.js", async (_req, reply) => serveStatic(reply, "assets/app.js"));
  app.get("/assets/style.css", async (_req, reply) =>
    serveStatic(reply, "assets/style.css"),
  );
  app.get("/assets/favicon.svg", async (_req, reply) =>
    serveStatic(reply, "assets/favicon.svg"),
  );

  app.get("/v1/fragments", async (req) => {
    const query = req.query as { limit?: string };
    const items = store.listFragments(limitFrom(query.limit, 50));
    return { items, next_cursor: null };
  });

  app.get("/v1/ideas", async (req) => {
    const query = req.query as { limit?: string; status?: string };
    const status = IDEA_STATUSES.includes(query.status as IdeaStatus)
      ? (query.status as IdeaStatus)
      : undefined;
    const items = store
      .listIdeas(status)
      .sort((a, b) =>
        String(b.updated_at ?? b.created_at ?? "").localeCompare(
          String(a.updated_at ?? a.created_at ?? ""),
        ),
      )
      .slice(0, limitFrom(query.limit, 50));
    return { items, next_cursor: null };
  });

  app.post("/v1/fragments", async (req, reply) => {
    const body = req.body as
      | { kind?: string; content?: string; privacy?: string }
      | null;
    if (!body?.content || typeof body.content !== "string") {
      return reply
        .code(400)
        .send({ error: { code: "INVALID_FRAGMENT", message: "content is required" } });
    }
    const privacy =
      body.privacy === "team" || body.privacy === "public"
        ? body.privacy
        : "private";
    const fragment: Fragment = {
      id: newId("frg"),
      captured_at: new Date().toISOString(),
      kind: "text",
      content: body.content,
      privacy,
      source: "api",
      schema_version: "1.0.0",
    };
    store.putFragment(fragment);
    store.appendEvent("fragment.captured", fragment.id, { kind: fragment.kind });
    return reply.code(201).send(fragment);
  });

  app.get("/v1/fragments/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const fragment = store.getFragment(id);
    if (!fragment) {
      return reply
        .code(404)
        .send({ error: { code: "NOT_FOUND", message: `fragment not found: ${id}` } });
    }
    return fragment;
  });

  app.post("/v1/ideas", async (req, reply) => {
    const body = req.body as
      | { fragment_id?: string; vertical?: string; bsl?: number }
      | null;
    if (!body?.fragment_id) {
      return reply.code(400).send({
        error: { code: "INVALID_IDEA", message: "fragment_id is required" },
      });
    }
    if (
      body.bsl !== undefined &&
      (!Number.isInteger(body.bsl) || body.bsl < 1 || body.bsl > 4)
    ) {
      return reply.code(400).send({
        error: { code: "INVALID_BSL", message: "bsl must be an integer from 1 to 4" },
      });
    }
    const fragment = store.getFragment(body.fragment_id);
    if (!fragment) {
      return reply.code(404).send({
        error: {
          code: "NOT_FOUND",
          message: `fragment not found: ${body.fragment_id}`,
        },
      });
    }
    const vertical = body.vertical ?? igem.id;
    if (vertical !== igem.id) {
      return reply.code(400).send({
        error: { code: "UNKNOWN_VERTICAL", message: `unknown vertical: ${vertical}` },
      });
    }
    let result;
    try {
      result = await develop({
        fragment,
        vertical: igem,
        reconstructor,
        team_bsl: body.bsl,
      });
    } catch (error) {
      if (error instanceof BiosafetyError) {
        store.appendEvent("biosafety.refused", fragment.id, {
          category: error.verdict.category,
          bsl: error.verdict.bsl,
        });
        return reply.code(422).send({
          error: {
            code: error.code,
            message: error.message,
            details: {
              category: error.verdict.category,
              bsl: error.verdict.bsl,
            },
          },
        });
      }
      throw error;
    }
    store.putIdea(result.idea);
    store.putClaims(result.idea.id, result.claims);
    store.putGates(result.idea.id, result.gates);
    store.putConstraintState(result.idea.id, result.constraint);
    for (const edge of developEdges({
      idea: result.idea,
      fragmentId: fragment.id,
    })) {
      store.putEdge(edge);
    }
    store.appendEvent("idea.developed", result.idea.id, {
      fragment_id: fragment.id,
    });
    return reply
      .code(201)
      .send({ idea: result.idea, claims: result.claims, gates: result.gates });
  });

  app.get("/v1/ideas/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const idea = store.getIdea(id);
    if (!idea) {
      return reply
        .code(404)
        .send({ error: { code: "NOT_FOUND", message: `idea not found: ${id}` } });
    }
    const constraint =
      store.getConstraintState(id) ??
      createConstraintState(idea.vertical ?? igem.id, igem.questions);
    return {
      idea,
      claims: store.listClaims(id),
      gates: store.listGates(id),
      brief: store.getBriefByIdea(id),
      constraint,
      blocking: blockingQuestions(constraint, igem.questions).map(
        (q) => q.variable,
      ),
      next_question: nextQuestion(constraint, igem.questions),
    };
  });

  app.get("/v1/ideas/:id/constraints", async (req, reply) => {
    const { id } = req.params as { id: string };
    const idea = store.getIdea(id);
    if (!idea) {
      return reply
        .code(404)
        .send({ error: { code: "NOT_FOUND", message: `idea not found: ${id}` } });
    }
    const constraint =
      store.getConstraintState(id) ??
      createConstraintState(idea.vertical ?? igem.id, igem.questions);
    return {
      constraint,
      blocking: blockingQuestions(constraint, igem.questions).map(
        (q) => q.variable,
      ),
      next_question: nextQuestion(constraint, igem.questions),
    };
  });

  app.post("/v1/ideas/:id/constraints/answer", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as
      | { variable?: string; value?: unknown; confidence?: number }
      | null;
    const idea = store.getIdea(id);
    if (!idea) {
      return reply
        .code(404)
        .send({ error: { code: "NOT_FOUND", message: `idea not found: ${id}` } });
    }
    if (!body?.variable || body.value === undefined) {
      return reply.code(400).send({
        error: {
          code: "INVALID_CONSTRAINT",
          message: "variable and value are required",
        },
      });
    }
    const confidence = body.confidence ?? 1;
    if (confidence < 0 || confidence > 1) {
      return reply.code(400).send({
        error: {
          code: "INVALID_CONFIDENCE",
          message: "confidence must be between 0 and 1",
        },
      });
    }
    const state =
      store.getConstraintState(id) ??
      createConstraintState(idea.vertical ?? igem.id, igem.questions);
    const question = findQuestion(igem.questions, body.variable);
    const value = normalizeAnswer(question, body.value);
    const updated = answerConstraint(
      state,
      igem.questions,
      body.variable,
      value,
      confidence,
    );
    store.putConstraintState(id, updated);
    store.appendEvent("constraint.answered", id, { variable: body.variable });
    return {
      constraint: updated,
      blocking: blockingQuestions(updated, igem.questions).map(
        (q) => q.variable,
      ),
      next_question: nextQuestion(updated, igem.questions),
    };
  });

  app.post("/v1/ideas/:id/assumptions/:assumptionId/decide", async (req, reply) => {
    const { id, assumptionId } = req.params as {
      id: string;
      assumptionId: string;
    };
    const body = req.body as { status?: string } | null;
    const idea = store.getIdea(id);
    if (!idea) {
      return reply
        .code(404)
        .send({ error: { code: "NOT_FOUND", message: `idea not found: ${id}` } });
    }
    const status = body?.status;
    if (status !== "confirmed" && status !== "refuted") {
      return reply.code(400).send({
        error: {
          code: "INVALID_ASSUMPTION_STATUS",
          message: "status must be confirmed or refuted",
        },
      });
    }
    if (!idea.assumptions.some((a) => a.id === assumptionId)) {
      return reply.code(404).send({
        error: {
          code: "NOT_FOUND",
          message: `assumption not found: ${assumptionId}`,
        },
      });
    }
    const saved: Idea = {
      ...idea,
      assumptions: idea.assumptions.map((a) =>
        a.id === assumptionId
          ? { ...a, status: status as AssumptionStatus, decided_by: "human" }
          : a,
      ),
      version: idea.version + 1,
      updated_at: new Date().toISOString(),
    };
    store.putIdea(saved);
    store.appendEvent("assumption.decided", id, {
      assumption_id: assumptionId,
      status,
      decided_by: "human",
    });
    return saved;
  });

  app.post("/v1/ideas/:id/gates/:gateId/decide", async (req, reply) => {
    const { id, gateId } = req.params as { id: string; gateId: string };
    const body = req.body as { status?: string; reason?: string } | null;
    const idea = store.getIdea(id);
    if (!idea) {
      return reply
        .code(404)
        .send({ error: { code: "NOT_FOUND", message: `idea not found: ${id}` } });
    }
    const gates = store.listGates(id);
    const gate = gates.find((g) => g.id === gateId);
    if (!gate) {
      return reply
        .code(404)
        .send({ error: { code: "NOT_FOUND", message: `gate not found: ${gateId}` } });
    }
    const status = body?.status;
    if (
      status !== "pass" &&
      status !== "fail" &&
      status !== "unknown" &&
      status !== "waive"
    ) {
      return reply.code(400).send({
        error: {
          code: "INVALID_GATE_STATUS",
          message: "status must be pass, fail, unknown or waive",
        },
      });
    }
    const decided = decideGate(
      gate,
      status === "waive" ? "waived" : status,
      "human",
      body?.reason ?? null,
    );
    store.putGates(
      id,
      gates.map((g) => (g.id === gateId ? decided : g)),
    );
    store.appendEvent("gate.decided", id, {
      gate_id: gateId,
      status: decided.status,
      decided_by: "human",
    });
    return decided;
  });

  app.post("/v1/ideas/:id/brief", async (req, reply) => {
    const { id } = req.params as { id: string };
    const idea = store.getIdea(id);
    if (!idea) {
      return reply
        .code(404)
        .send({ error: { code: "NOT_FOUND", message: `idea not found: ${id}` } });
    }
    const claims = store.listClaims(id);
    const gates = store.listGates(id);

    const constraint = store.getConstraintState(id);
    const blocking = constraint
      ? blockingQuestions(constraint, igem.questions)
      : [];
    if (blocking.length > 0) {
      return reply.code(409).send({
        error: {
          code: "BLOCKING_CONSTRAINTS",
          message: "Answer the blocking constraints first.",
          details: blocking.map((q) => q.variable),
        },
      });
    }

    let next = idea;
    if (next.status === "developed") next = transition(next, "verifying");
    if (next.status === "verifying") next = transition(next, "viable");
    if (next.status === "viable") next = transition(next, "briefed");

    const brief = compileBrief({ idea: next, claims, gates });
    const saved: Idea = { ...next, brief_ref: brief.id };
    store.putBrief(brief);
    store.putIdea(saved);
    store.appendEvent("brief.compiled", id, { brief_id: brief.id });
    return reply.code(201).send(brief);
  });

  app.get("/v1/ideas/:id/brief", async (req, reply) => {
    const { id } = req.params as { id: string };
    const brief = store.getBriefByIdea(id);
    if (!brief) {
      return reply.code(404).send({
        error: { code: "NOT_FOUND", message: `brief not found for idea: ${id}` },
      });
    }
    return brief;
  });

  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof BriefValidationError) {
      return reply.code(422).send({
        error: {
          code: "BRIEF_VALIDATION_FAILED",
          message: error.message,
          details: error.issues,
        },
      });
    }
    if (error instanceof ConstraintAnswerError) {
      return reply.code(400).send({
        error: {
          code: error.code,
          message: error.message,
          details: { variable: error.variable },
        },
      });
    }
    if (error instanceof TransitionError) {
      return reply.code(409).send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof GateError) {
      return reply.code(409).send({ error: { code: error.code, message: error.message } });
    }
    return reply
      .code(500)
      .send({
        error: {
          code: "INTERNAL",
          message: error instanceof Error ? error.message : String(error),
        },
      });
  });

  return app;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const dbPath = process.env.LATENT_DB_PATH ?? "data/runtime/latent.sqlite";
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(resolve(dbPath)), { recursive: true });
  }
  const store = new Store(dbPath);
  const app = buildServer({
    store,
    logger: true,
    reconstructor: reconstructorFromEnv(),
  });
  const port = Number(process.env.LATENT_PORT ?? 4310);
  app
    .listen({ port, host: "127.0.0.1" })
    .then(() => {
      console.error(`latent listening on http://127.0.0.1:${port}`);
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    });
}
