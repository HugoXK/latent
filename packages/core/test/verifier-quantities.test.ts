import test from "node:test";
import assert from "node:assert/strict";
import { DeterministicClaimVerifier, spanHash } from "../src/index.js";
import type { Claim } from "../src/index.js";

const NOW = "2026-12-01T00:00:00Z";

function claimWith(text: string, spans: string[]): Claim {
  return {
    id: "clm_quant0001",
    text,
    status: "verified",
    confidence: 0.8,
    confidence_basis: "A",
    sources: spans.map((span, index) => ({
      kind: "paper" as const,
      url: `https://example.org/source-${index}`,
      span,
      accessed_at: NOW,
    })),
  };
}

function verifier(): DeterministicClaimVerifier {
  return new DeterministicClaimVerifier({ now: () => NOW });
}

async function verify(text: string, spans: string[]) {
  return verifier().verify(claimWith(text, spans));
}

// A. 量值闸门 — the claim's numbers and units must be supported by the span.
test("A1/A2: 10 ng/mL is not supported by 1000 ng/mL", async () => {
  const result = await verify(
    "the culture reached 10 ng/mL",
    ["the culture reached 1000 ng/mL"],
  );
  assert.equal(result.supported, false);
  assert.match(result.reason, /^NUMERIC_MISMATCH:/);
  assert.ok(result.span_hash);
});

test("A3: an equivalent concentration in other units is supported", async () => {
  const result = await verify(
    "the titre reached 10 mg/L",
    ["the titre reached 0.01 g/L"],
  );
  assert.equal(result.supported, true);
});

test("A4: the same literal value in different units is not support", async () => {
  const result = await verify(
    "the reactor ran 10 mg/mL glucose",
    ["the reactor ran 10 ug/mL glucose"],
  );
  assert.equal(result.supported, false);
  assert.match(result.reason, /^UNIT_MISMATCH:/);
});

test("A5: units outside the table still compare when the unit string matches", async () => {
  const cases: Array<[string, string, boolean]> = [
    [
      "the culture grew at 30 °C",
      "the culture grew at 30 °C",
      true,
    ],
    ["the culture grew at 10 %", "the culture grew at 10 %", true],
    [
      "the culture reached 1e6 cfu/mL",
      "the culture reached 1e6 cfu/mL",
      true,
    ],
    ["the culture grew at 30 °C", "the culture grew at 37 °C", false],
    ["the culture grew at 10 %", "the culture grew at 40 %", false],
  ];
  for (const [text, span, supported] of cases) {
    const result = await verify(text, [span]);
    assert.equal(result.supported, supported, `${text} vs ${span}`);
    if (!supported) assert.match(result.reason, /^NUMERIC_MISMATCH:/);
  }
});

test("A5b: different unit strings fail closed instead of falling back to words", async () => {
  const cases: Array<[string, string]> = [
    ["the culture grew at 30 °C", "the culture grew at 303 K"],
    ["the culture reached 10 %", "the culture reached 10 cfu/mL"],
  ];
  for (const [text, span] of cases) {
    const result = await verify(text, [span]);
    assert.equal(result.supported, false, `${text} vs ${span}`);
    assert.match(
      result.reason,
      /^UNIT_NOT_COMPARABLE:/,
      `${text} vs ${span} -> ${result.reason}`,
    );
  }
});

test("A6: a quantity in the claim with no quantity in the span is unsupported", async () => {
  const result = await verify(
    "the culture reached 10 ng/mL",
    ["the culture reached high density"],
  );
  assert.equal(result.supported, false);
  assert.match(result.reason, /^NUMERIC_MISSING_IN_SPAN:/);
});

test("A7: zero, fractions, exponents and thousands separators are compared", async () => {
  const supported: Array<[string, string]> = [
    ["the culture reached 0 ng/mL", "the culture reached 0 ng/mL"],
    ["the culture reached 0.5 ng/mL", "the culture reached 0.5 ng/mL"],
    ["the culture reached 1e-3 ng/mL", "the culture reached 1e-3 ng/mL"],
    ["the culture reached 1,000 ng/mL", "the culture reached 1,000 ng/mL"],
  ];
  for (const [text, span] of supported) {
    const result = await verify(text, [span]);
    assert.equal(result.supported, true, `${text} vs ${span}: ${result.reason}`);
  }
  const rejected = await verify(
    "the culture reached 0.5 ng/mL",
    ["the culture reached 0.6 ng/mL"],
  );
  assert.equal(rejected.supported, false);
  assert.match(rejected.reason, /^NUMERIC_MISMATCH:/);
});

// B. 全 span 检查 — a contradicting span vetoes, a silent span does not.
test("B1: a contradicting span vetoes an otherwise supported claim", async () => {
  const result = await verify("the culture reached 10 ng/mL", [
    "the culture reached 10 ng/mL",
    "the culture reached 1000 ng/mL",
  ]);
  assert.equal(result.supported, false);
  assert.match(result.reason, /^CONTRADICTED_BY_SPAN:/);
  assert.equal(
    result.span_hash,
    spanHash("the culture reached 1000 ng/mL"),
  );
});

test("B2: a span without numbers is silent, not a contradiction", async () => {
  const result = await verify("the culture reached 10 ng/mL", [
    "the culture reached 10 ng/mL",
    "the culture reached high density",
  ]);
  assert.equal(result.supported, true);
});

// C. 否定与条件 — polarity is decided before quantities.
test("C2: a negated claim is not supported by its affirmative span", async () => {
  const result = await verify(
    "the strain was not safe at 10 mg/mL",
    ["the strain was safe at 10 mg/mL"],
  );
  assert.equal(result.supported, false);
  assert.match(result.reason, /^POLARITY_MISMATCH:/);
});

test("C3: the same temperature unit compares by value and does not guess scales", async () => {
  const result = await verify(
    "the strain was stored at 4 °C for 3 days",
    ["the strain was stored at 37 °C for 3 days"],
  );
  assert.equal(result.supported, false);
  assert.match(result.reason, /^NUMERIC_MISMATCH:/);
});

// D. 属性测试 — fixed seed, pure PRNG, deterministic output.
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MASS: Record<string, number> = {
  g: 1,
  mg: 1e-3,
  ug: 1e-6,
  ng: 1e-9,
};
const VOLUME: Record<string, number> = { L: 1, mL: 1e-3, uL: 1e-6 };
const MASS_UNITS = Object.keys(MASS);
const VOLUME_UNITS = Object.keys(VOLUME);

interface Sample {
  value: number;
  unit: string;
}

function factor(sample: Sample): number {
  const [mass, volume] = sample.unit.split("/");
  return (MASS[mass as string] as number) / (VOLUME[volume as string] as number);
}

function randomConcentration(rng: () => number): Sample {
  const mass = MASS_UNITS[Math.floor(rng() * MASS_UNITS.length)] as string;
  const volume =
    VOLUME_UNITS[Math.floor(rng() * VOLUME_UNITS.length)] as string;
  const value = rng() < 0.1 ? 0 : Number((0.1 + rng() * 99).toFixed(3));
  return { value, unit: `${mass}/${volume}` };
}

function equivalent(sample: Sample, rng: () => number): Sample {
  const mass = MASS_UNITS[Math.floor(rng() * MASS_UNITS.length)] as string;
  const volume =
    VOLUME_UNITS[Math.floor(rng() * VOLUME_UNITS.length)] as string;
  const unit = `${mass}/${volume}`;
  const value = (sample.value * factor(sample)) / factor({ value: 1, unit });
  return { value, unit };
}

function magnitudeOff(sample: Sample): Sample {
  return { value: sample.value * 1000, unit: sample.unit };
}

async function propertyRun(seed: number) {
  const rng = mulberry32(seed);
  const outcomes: string[] = [];
  for (let round = 0; round < 200; round += 1) {
    const claim = randomConcentration(rng);
    const same = equivalent(claim, rng);
    const text = `the culture reached ${claim.value} ${claim.unit}`;
    const sameSpan = `the culture reached ${same.value} ${same.unit}`;
    const equal = await verify(text, [sameSpan]);
    outcomes.push(`equal:${equal.supported}:${equal.reason}`);
    assert.equal(
      equal.supported,
      true,
      `round ${round}: ${text} vs ${sameSpan}: ${equal.reason}`,
    );

    if (claim.value === 0) continue;
    const off = magnitudeOff(claim);
    const offSpan = `the culture reached ${off.value} ${off.unit}`;
    const different = await verify(text, [offSpan]);
    outcomes.push(`different:${different.supported}:${different.reason}`);
    assert.equal(
      different.supported,
      false,
      `round ${round}: ${text} vs ${offSpan}`,
    );
    assert.match(
      different.reason,
      /^(NUMERIC_MISMATCH|UNIT_MISMATCH):/,
      `round ${round}: ${different.reason}`,
    );
  }
  return outcomes;
}

test("A8: a factor the extractor cannot parse fails closed instead of agreeing on words", async () => {
  const verifier = new DeterministicClaimVerifier({ now: () => NOW });
  const result = await verifier.verify(
    claimWith("the culture reached a 10-fold increase in titer", [
      "the culture reached a 2-fold increase in titer",
    ]),
  );
  assert.equal(
    result.supported,
    false,
    `10-fold vs 2-fold must not be support: ${result.reason}`,
  );
  assert.match(result.reason, /^UNIT_NOT_COMPARABLE:/, result.reason);
});

test("A9: an unread endpoint fails the span closed instead of supporting on the read one", async () => {
  const verifier = new DeterministicClaimVerifier({ now: () => NOW });
  const result = await verifier.verify(
    claimWith("the titer reached 1\u201320 ng/mL in the culture", [
      "the titer reached 10\u201320 ng/mL in the culture",
    ]),
  );
  assert.equal(
    result.supported,
    false,
    `a range must not be support: ${result.reason}`,
  );
  assert.match(result.reason, /^UNIT_NOT_COMPARABLE:/, result.reason);
});

test("A13: a range's verdict follows the parsed endpoint, and the spelling decides what is parsed", async () => {
  // The compact form parses only its second endpoint: a contradicting claim
  // mismatches on that endpoint, and a matching claim falls through to the
  // unread first number. A spelled-out range parses both numbers.
  const compact = async (text: string) =>
    new DeterministicClaimVerifier({ now: () => NOW }).verify(
      claimWith(text, ["the titer reached 10\u201320 ng/mL in the culture"]),
    );

  const contradicting = await compact(
    "the titer reached 10 ng/mL in the culture",
  );
  assert.equal(contradicting.supported, false, contradicting.reason);
  assert.match(contradicting.reason, /^NUMERIC_MISMATCH:/, contradicting.reason);

  const matching = await compact("the titer reached 20 ng/mL in the culture");
  assert.equal(matching.supported, false, matching.reason);
  assert.match(matching.reason, /^UNIT_NOT_COMPARABLE:/, matching.reason);

  const spelled = await new DeterministicClaimVerifier({
    now: () => NOW,
  }).verify(
    claimWith("the titer reached 20 ng/mL in the culture", [
      "the titer reached 10 to 20 ng/mL in the culture",
    ]),
  );
  assert.equal(spelled.supported, true, spelled.reason);
});

test("A10: a date is inconclusive, not a contradiction", async () => {
  // A date leaves a bare digit ("2026-12-01"), so the extractor cannot claim it.
  // That must fail closed, not become evidence against an otherwise supported
  // claim: a span that merely carries a date is not a contradiction.
  const withSupport = await verify("the culture reached 10 ng/mL", [
    "the culture reached 10 ng/mL",
    "on 2026-12-01 the culture reached 10 ng/mL",
  ]);
  assert.equal(
    withSupport.supported,
    true,
    `a dated span must not veto support: ${withSupport.reason}`,
  );

  // Alone the same span is inconclusive: unsupported, not contradicted.
  const alone = await verify("the culture reached 10 ng/mL", [
    "on 2026-12-01 the culture reached 10 ng/mL",
  ]);
  assert.equal(alone.supported, false);
  assert.match(alone.reason, /^UNIT_NOT_COMPARABLE:/, alone.reason);
});

test("A11: a date must not neutralize a contradicting quantity in the same span", async () => {
  // The date leaves a bare digit, but the span also states 1000 ng/mL against a
  // claim of 10 ng/mL. Running the unparsed-numeral check first scored that span
  // as inconclusive and let the clean span carry the claim: a true contradiction
  // read as agreement, fail-open on a frozen path.
  const result = await verify("the culture reached 10 ng/mL", [
    "the culture reached 10 ng/mL",
    "on 2026-12-01 the culture reached 1000 ng/mL",
  ]);
  assert.equal(
    result.supported,
    false,
    `a dated span must not neutralize its contradicting number: ${result.reason}`,
  );
  assert.match(
    result.reason,
    /^CONTRADICTED_BY_SPAN: NUMERIC_MISMATCH:/,
    result.reason,
  );
  assert.equal(
    result.span_hash,
    spanHash("on 2026-12-01 the culture reached 1000 ng/mL"),
  );
});

test("A12: two parsed quantities in different units contradict when nothing is unparsed", async () => {
  // 300 K is 26.85 °C, so the span contradicts a claim of 37 °C. The gate parses
  // both numbers but cannot convert them, which is UNIT_NOT_COMPARABLE, not a
  // shrug: with no unparsed numeral left on either side the span is evidence
  // against the claim and vetoes, exactly as it did before the gate moved ahead
  // of the unparsed check.
  const withSupport = await verify("the culture grew at 37 °C", [
    "the culture grew at 37 °C",
    "the culture grew at 300 K",
  ]);
  assert.equal(
    withSupport.supported,
    false,
    `a non-comparable parsed quantity must veto: ${withSupport.reason}`,
  );
  assert.match(
    withSupport.reason,
    /^CONTRADICTED_BY_SPAN: UNIT_NOT_COMPARABLE:/,
    withSupport.reason,
  );
  assert.equal(
    withSupport.span_hash,
    spanHash("the culture grew at 300 K"),
  );

  // Alone the same span is still a contradiction, not "unsupported, nothing to
  // say": the claim is not left standing on a number that disagrees.
  const alone = await verify("the culture grew at 37 °C", [
    "the culture grew at 300 K",
  ]);
  assert.equal(alone.supported, false);
  assert.match(alone.reason, /^UNIT_NOT_COMPARABLE:/, alone.reason);
});

test("D1: 200 fixed-seed rounds agree on equivalents and reject orders of magnitude", async () => {
  const outcomes = await propertyRun(162);
  assert.equal(outcomes.length > 200, true);
});

test("D2: the same seed reproduces the same bytes", async () => {
  const first = await propertyRun(162);
  const second = await propertyRun(162);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});
