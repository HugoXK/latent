import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";
import { ideaReadiness } from "@latent/core";
import type { Claim, ConstraintState, Idea } from "@latent/core";
import { igem } from "@latent/vertical-igem";

/**
 * #503: the idea view must name the reasons `POST /v1/ideas/{id}/brief` will
 * refuse, so the console can show them before Compile is pressed. The projection
 * reads the same predicates as the compiler; it does not decide anything.
 */

type App = ReturnType<typeof buildServer>;

async function develop(app: App): Promise<{
  idea: Idea;
  gates: Array<{ id: string }>;
  claims: Claim[];
}> {
  const fragment = await app.inject({
    method: "POST",
    url: "/v1/fragments",
    payload: { content: "soil biosensor for heavy metals" },
  });
  assert.equal(fragment.statusCode, 201);
  const { id } = fragment.json() as { id: string };
  const developed = await app.inject({
    method: "POST",
    url: "/v1/ideas",
    payload: { fragment_id: id, vertical: "igem" },
  });
  assert.equal(developed.statusCode, 201);
  return developed.json() as {
    idea: Idea;
    gates: Array<{ id: string }>;
    claims: Claim[];
  };
}

async function ideaView(app: App, id: string): Promise<any> {
  const res = await app.inject({ method: "GET", url: `/v1/ideas/${id}` });
  assert.equal(res.statusCode, 200);
  return res.json() as any;
}

test("API: readiness names the compile blockers and clears as they are resolved", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const { idea, gates } = await develop(app);

    const before = await ideaView(app, idea.id);
    assert.ok(before.readiness, "GET /v1/ideas/:id must expose readiness");
    assert.equal(before.readiness.ready, false);

    const codes = before.readiness.blockers.map((blocker: any) => blocker.code);
    assert.ok(codes.includes("BLOCKING_CONSTRAINT"), "unanswered blocking questions");
    assert.ok(codes.includes("BLOCKING_GATE"), "undecided hard gates");
    assert.ok(codes.includes("BLOCKING_ASSUMPTION"), "high-risk unconfirmed assumptions");

    for (const blocker of before.readiness.blockers) {
      assert.equal(typeof blocker.message, "string");
      assert.ok(blocker.message.length > 0, `${blocker.code} needs a message`);
      assert.ok(
        ["margin", "ledger", "gates", "exposures"].includes(blocker.target),
        `${blocker.code} has an unknown target ${blocker.target}`,
      );
    }

    const constraintCodes = before.readiness.blockers
      .filter((blocker: any) => blocker.code === "BLOCKING_CONSTRAINT")
      .map((blocker: any) => blocker.ref)
      .sort();
    assert.deepEqual(
      constraintCodes,
      before.readiness.blocking_questions.map((question: any) => question.variable).sort(),
    );

    const refused = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea.id}/brief`,
    });
    assert.equal(refused.statusCode, 409, "not ready means the compiler still refuses");

    for (const [variable, value] of [
      ["lab.bsl", 1],
      ["lab.readers", "plate_reader"],
      ["time.summer_weeks", 6],
      ["success.metric", "detection_limit"],
    ] as Array<[string, unknown]>) {
      const res = await app.inject({
        method: "POST",
        url: `/v1/ideas/${idea.id}/constraints/answer`,
        payload: { variable, value },
      });
      assert.equal(res.statusCode, 200);
    }

    const answered = await ideaView(app, idea.id);
    assert.equal(
      answered.readiness.blockers.some((blocker: any) => blocker.code === "BLOCKING_CONSTRAINT"),
      false,
      "answering the blocking questions clears the constraint blockers",
    );
    assert.equal(answered.readiness.blocking_questions.length, 0);
    assert.ok(
      answered.readiness.blockers.some((blocker: any) => blocker.code === "BLOCKING_ASSUMPTION"),
    );

    for (const assumption of idea.assumptions) {
      const res = await app.inject({
        method: "POST",
        url: `/v1/ideas/${idea.id}/assumptions/${assumption.id}/decide`,
        payload: { status: "confirmed" },
      });
      assert.equal(res.statusCode, 200);
    }

    const assumed = await ideaView(app, idea.id);
    assert.equal(
      assumed.readiness.blockers.some((blocker: any) => blocker.code === "BLOCKING_ASSUMPTION"),
      false,
    );
    assert.ok(
      assumed.readiness.blockers.some((blocker: any) => blocker.code === "BLOCKING_GATE"),
      "the hard gates are still undecided",
    );

    for (const gate of gates) {
      const res = await app.inject({
        method: "POST",
        url: `/v1/ideas/${idea.id}/gates/${gate.id}/decide`,
        payload: { status: "pass", reason: "test" },
      });
      assert.equal(res.statusCode, 200);
    }

    const ready = await ideaView(app, idea.id);
    assert.equal(ready.readiness.ready, true);
    assert.deepEqual(ready.readiness.blockers, []);

    const compiled = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea.id}/brief`,
    });
    assert.equal(compiled.statusCode, 201, "the projection agrees with the compiler");
  } finally {
    await app.close();
    store.close();
  }
});

test("readiness mirrors the ledger, claim and diversity refusals", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const { idea, claims } = await develop(app);
    const view = await ideaView(app, idea.id);
    const constraint = view.constraint as ConstraintState;

    const unsupported: Claim = { ...claims[0]!, status: "unsupported" };
    const ledger = ideaReadiness({
      idea,
      claims: [...claims, unsupported],
      gates: [],
      constraint,
      questions: igem.questions,
    });
    assert.ok(
      ledger.blockers.some(
        (blocker) => blocker.code === "UNSUPPORTED_CLAIM" && blocker.ref === unsupported.id,
      ),
      "an unsupported claim is named with its id",
    );
    assert.equal(
      ledger.blockers.some((blocker) => blocker.code === "BLOCKING_GATE"),
      false,
      "no gate was supplied, so no gate can be blamed",
    );

    const collapsed: Idea = {
      ...idea,
      // Exactly the same reading three times: the defect the compiler's
      // diversity check exists for.
      hypotheses: [idea.hypotheses[0]!, idea.hypotheses[0]!, idea.hypotheses[0]!],
    };
    const diversity = ideaReadiness({
      idea: collapsed,
      claims: [],
      gates: [],
      constraint,
      questions: igem.questions,
    });
    assert.ok(
      diversity.blockers.some((blocker) =>
        ["DUPLICATE_VARIANTS", "DIVERSITY_TOO_LOW"].includes(blocker.code),
      ),
      `a collapsed set of readings is a refusal, not a ready brief (codes: ${diversity.blockers
        .map((blocker) => blocker.code)
        .join(", ")})`,
    );
  } finally {
    await app.close();
    store.close();
  }
});
