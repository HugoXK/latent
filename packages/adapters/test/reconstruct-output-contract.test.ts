import test from "node:test";
import assert from "node:assert/strict";
import { assertValid } from "@latent/core";
import type {
  Fragment,
  ReconstructInput,
  ReconstructOutput,
  Reconstructor,
} from "@latent/core";
import {
  ModelReconstructionError,
  ModelReconstructor,
  TemplateReconstructor,
} from "../src/index.js";
import type { FetchLike } from "../src/index.js";

/**
 * The `Reconstructor` port contract (#181).
 *
 * The wire contract is the canonical schema
 * `data/schemas/reconstruct-output.schema.json`; both implementations must
 * return a value that validates against it. The rejection cases below pin the
 * schema's limits at the model boundary (they are red on the pre-#181 tip,
 * where `parseOutput` only checked presence).
 */

const CONTRACT = "reconstructOutput" as const;

function fragment(id: string, content: string): Fragment {
  return {
    id,
    captured_at: "2026-11-25T00:00:00Z",
    kind: "text",
    content,
    privacy: "team",
  };
}

function validOutput() {
  return {
    title: "soil biosensor",
    one_liner: "A soil biosensor for heavy metals.",
    hypotheses: [
      {
        variant: "conservative",
        statement: "Use a characterised whole-cell reporter.",
        confidence: 0.42,
        confidence_basis: "C",
      },
      {
        variant: "ambitious",
        statement: "Change the host and the readout.",
        confidence: 0.28,
        confidence_basis: "C",
      },
      {
        variant: "cross_domain",
        statement: "Borrow an electrochemical readout.",
        confidence: 0.22,
        confidence_basis: "C",
      },
    ],
    assumptions: [
      { statement: "The readout can be quantitative.", risk: "high" },
    ],
    claims: [
      {
        text: "The host is not yet confirmed.",
        status: "unknown",
        confidence: 0.2,
        confidence_basis: "C",
      },
    ],
    open_questions: [
      {
        question: "What is the one measurable number?",
        expected_information_gain: 0.7,
        variable: "success.metric",
      },
    ],
  };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function reply(payload: unknown): FetchLike {
  return async () => ({
    ok: true,
    status: 200,
    text: async () => "",
    json: async () => ({
      choices: [{ message: { content: JSON.stringify(payload) } }],
    }),
  });
}

function modelWith(payload: unknown): ModelReconstructor {
  return new ModelReconstructor({
    baseUrl: "https://example.test/v1",
    apiKey: "test-key",
    model: "test-model",
    fetchImpl: reply(payload),
    timeoutMs: 1000,
  });
}

function input(): ReconstructInput {
  return {
    fragment: fragment("frg_contract01", "soil biosensor for heavy metals"),
    verticalId: "igem",
  };
}

function assertContract(out: ReconstructOutput): void {
  assert.equal(out.hypotheses.length, 3, "exactly three hypotheses");
  assert.deepEqual(
    out.hypotheses.map((h) => h.variant).sort(),
    ["ambitious", "conservative", "cross_domain"],
    "one hypothesis per variant",
  );
  assert.ok(
    out.assumptions.length >= 1 && out.assumptions.length <= 20,
    "assumptions in 1..20",
  );
  assert.ok(out.claims.length >= 1 && out.claims.length <= 50, "claims in 1..50");
  assert.ok(out.open_questions.length <= 20, "open questions in 0..20");
  assert.ok(out.title.length >= 1 && out.title.length <= 200);
  assert.ok(out.one_liner.length >= 1 && out.one_liner.length <= 400);
  for (const hypothesis of out.hypotheses) {
    assert.ok(hypothesis.confidence >= 0 && hypothesis.confidence <= 1);
  }
  for (const claim of out.claims) {
    assert.ok(claim.confidence >= 0 && claim.confidence <= 1);
  }
  for (const question of out.open_questions) {
    assert.ok(
      question.expected_information_gain >= 0 &&
        question.expected_information_gain <= 1,
    );
  }
  assert.deepEqual(Object.keys(out).sort(), [
    "assumptions",
    "claims",
    "hypotheses",
    "one_liner",
    "open_questions",
    "title",
  ]);
}

const implementations: Array<[string, () => Reconstructor]> = [
  ["TemplateReconstructor", () => new TemplateReconstructor()],
  ["ModelReconstructor", () => modelWith(validOutput())],
];

const cases: Array<[string, Fragment]> = [
  [
    "a plain fragment",
    fragment("frg_contract01", "soil biosensor for heavy metals"),
  ],
  [
    "a fragment with a different topic",
    fragment("frg_contract02", "an enzyme that degrades PET at ambient temperature"),
  ],
];

for (const [implementationName, make] of implementations) {
  for (const [caseName, frag] of cases) {
    test(`${implementationName} satisfies the port contract for ${caseName}`, async () => {
      const out = await make().reconstruct({ fragment: frag, verticalId: "igem" });
      assertContract(out);
      assert.doesNotThrow(() => assertValid(CONTRACT, out));
    });
  }
}

async function rejectionMessage(payload: unknown): Promise<string> {
  try {
    await modelWith(payload).reconstruct(input());
  } catch (error) {
    assert.ok(error instanceof ModelReconstructionError, `got ${String(error)}`);
    assert.equal(error.code, "MODEL_INVALID_OUTPUT");
    return error.message;
  }
  assert.fail("expected the model output to be rejected by the wire contract");
}

test("B1: a title over 200 characters is rejected at /title", async () => {
  const message = await rejectionMessage({
    ...clone(validOutput()),
    title: "z".repeat(201),
  });
  assert.match(message, /\/title/);
  assert.match(message, /must NOT have more than 200 characters/);
});

test("B1: a one_liner over 400 characters is rejected at /one_liner", async () => {
  const message = await rejectionMessage({
    ...clone(validOutput()),
    one_liner: "z".repeat(401),
  });
  assert.match(message, /\/one_liner/);
  assert.match(message, /must NOT have more than 400 characters/);
});

test("B2: a 200000-character statement is rejected at the hypothesis", async () => {
  const output = clone(validOutput());
  output.hypotheses[0]!.statement = "z".repeat(200000);
  const message = await rejectionMessage(output);
  assert.match(message, /\/hypotheses\/0\/statement/);
});

test("B3: 5000 assumptions are rejected at /assumptions", async () => {
  const output = clone(validOutput());
  output.assumptions = Array.from({ length: 5000 }, () => ({
    statement: "x",
    risk: "low",
  }));
  const message = await rejectionMessage(output);
  assert.match(message, /\/assumptions/);
  assert.match(message, /must NOT have more than 20 items/);
});

test("B3: an empty assumptions list is still rejected", async () => {
  const message = await rejectionMessage({
    ...clone(validOutput()),
    assumptions: [],
  });
  assert.match(message, /\/assumptions/);
});

test("B4: 51 claims are rejected at /claims", async () => {
  const output = clone(validOutput());
  output.claims = Array.from({ length: 51 }, (_, i) => ({
    text: `claim ${i}`,
    status: "unknown",
    confidence: 0.2,
    confidence_basis: "C",
  }));
  const message = await rejectionMessage(output);
  assert.match(message, /\/claims/);
});

test("B4: a 2001-character claim is rejected at /claims/0/text", async () => {
  const output = clone(validOutput());
  output.claims[0]!.text = "z".repeat(2001);
  const message = await rejectionMessage(output);
  assert.match(message, /\/claims\/0\/text/);
});

test("B4: 21 open questions are rejected at /open_questions", async () => {
  const output = clone(validOutput());
  output.open_questions = Array.from({ length: 21 }, () => ({
    question: "q?",
    expected_information_gain: 0.5,
    variable: "v",
  }));
  const message = await rejectionMessage(output);
  assert.match(message, /\/open_questions/);
});

test("B4: a 501-character question and a 201-character variable are rejected", async () => {
  const longQuestion = clone(validOutput());
  longQuestion.open_questions[0]!.question = "z".repeat(501);
  assert.match(
    await rejectionMessage(longQuestion),
    /\/open_questions\/0\/question/,
  );

  const longVariable = clone(validOutput());
  longVariable.open_questions[0]!.variable = "z".repeat(201);
  assert.match(
    await rejectionMessage(longVariable),
    /\/open_questions\/0\/variable/,
  );
});

test("B5: the rejection message is short and does not echo the model content", async () => {
  const marker = "z".repeat(200000);
  const output = clone(validOutput());
  output.hypotheses[0]!.statement = marker;
  const message = await rejectionMessage(output);
  assert.ok(message.length < 400, `message is ${message.length} chars`);
  assert.ok(!message.includes("zzzzzzzz"), "message echoes model content");
});

test("C1: a duplicate variant is rejected by name", async () => {
  const output = clone(validOutput());
  output.hypotheses.push({ ...output.hypotheses[0]! });
  const message = await rejectionMessage(output);
  assert.match(message, /duplicate variant conservative/);
});

test("C2: three distinct, legal hypotheses still pass", async () => {
  const out = await modelWith(validOutput()).reconstruct(input());
  assert.equal(out.hypotheses.length, 3);
});

test("C3: a missing variant keeps its existing message", async () => {
  const output = clone(validOutput());
  output.hypotheses = output.hypotheses.filter(
    (hypothesis) => hypothesis.variant !== "cross_domain",
  );
  const message = await rejectionMessage(output);
  assert.match(message, /hypotheses must include the cross_domain variant/);
});

test("D1: an unknown root field is rejected, not dropped", async () => {
  const message = await rejectionMessage({
    ...clone(validOutput()),
    audit_note: "kept?",
  });
  assert.match(message, /additional properties/);
});

test("D2: a root confidence_basis smuggled in is rejected", async () => {
  const message = await rejectionMessage({
    ...clone(validOutput()),
    confidence_basis: "A",
  });
  assert.match(message, /additional properties/);
});

test("D3: an accepted output has exactly the six wire keys", async () => {
  const out = await modelWith(validOutput()).reconstruct(input());
  assert.deepEqual(Object.keys(out).sort(), [
    "assumptions",
    "claims",
    "hypotheses",
    "one_liner",
    "open_questions",
    "title",
  ]);
});

test("D4: assumption_ids is not part of the wire contract", async () => {
  const output = clone(validOutput());
  (output.hypotheses[0] as unknown as Record<string, unknown>).assumption_ids =
    ["asm_1"];
  const message = await rejectionMessage(output);
  assert.match(message, /additional properties/);
});
