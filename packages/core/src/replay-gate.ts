/**
 * A deterministic pre-cutoff gate predictor for replay cases.
 *
 * It reads only what a team could know before the cutoff: the fragment, the
 * prior art, the constraint answers and the developed idea/claims. The held-out
 * labels, expected candidates and outcome are never part of the signal, and a
 * gate without the input it needs is `unknown` rather than a guess.
 */

import type { ReplayCase } from "./replay.js";
import type {
  ReplayGatePredictor,
  ReplayGateVerdict,
} from "./replay-runner.js";
import type { Claim, Idea } from "./types.js";
import type { GateDefinition, VerticalPack } from "./vertical.js";

interface PredictInput {
  case: ReplayCase;
  idea: Idea;
  claims: Claim[];
}

type Rule = (
  input: PredictInput,
  signal: string,
  gate: GateDefinition,
) => ReplayGateVerdict;

/**
 * The rules below encode the iGEM gate definitions. They only apply while the
 * pack still says what they were written for; a redesigned gate returns
 * `unknown` instead of an answer to a different question.
 */
function sameDefinition(
  gate: GateDefinition,
  criteria: RegExp,
  falsifier: RegExp,
): boolean {
  return criteria.test(gate.criteria) && falsifier.test(gate.falsifier);
}

function variable(input: PredictInput, key: string): unknown {
  return input.case.constraints.variables[key]?.value;
}

function text(value: unknown): string {
  if (typeof value === "string") return value.trim().toLowerCase();
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

/**
 * The evidence a pre-cutoff reader would have. Assumptions are deliberately
 * absent: the template reconstructor states generic readings there ("One DBTL
 * loop can close within the season"), and treating an unconfirmed assumption as
 * a measured fact turns every case into a pass.
 */
function evidence({ case: replay, idea, claims }: PredictInput): string {
  return [
    replay.fragment.content,
    ...replay.prior_art.flatMap((prior) => [
      prior.title,
      prior.mechanism,
      prior.interface,
    ]),
    idea.title,
    idea.one_liner,
    ...idea.hypotheses.map((hypothesis) => hypothesis.statement),
    ...claims.flatMap((claim) => [
      claim.text,
      String(claim.value ?? ""),
      claim.unit ?? "",
    ]),
  ]
    .join(" ")
    .toLowerCase();
}

const READOUT_NEGATED =
  /\b(?:no|not|without|cannot|can't)\b[^.;]{0,50}\b(?:readout|readouts|measurement|assay|signal)\b/;
const READOUT_FAILED =
  /\b(?:no|without)\s+(?:(?:a|any|the|measurable|clear|usable|reliable|quantitative)\s+)*(?:readout|readouts|measurement|assay)\b/;
const STAKEHOLDER_FAILED =
  /\b(?:no|not|without)\b[^.;]{0,30}\b(?:stakeholder|stakeholders|interview)\b/;
const CONTRIBUTION_FAILED =
  /\b(?:no|not|without|cannot|can't)\s+(?:a\s+|any\s+)?(?:share|sharing|reus(?:e|able)|contribut(?:e|ion))\b/;
const CONTRIBUTION_ARTIFACT =
  /\b(?:part|parts|plasmid|toolkit|protocol|software|hardware|dataset|sequence|device|generator|biobrick|biosensor|paper strip|consortium|pathway|vector|marker|assay|sensor)\b/;

const rules: Record<string, Rule> = {
  readout(input, signal, gate) {
    if (
      !sameDefinition(gate, /readout|assay|measurement/i, /readout|response/i)
    ) {
      return "unknown";
    }
    if (variable(input, "lab.readers") === undefined) return "unknown";
    if (variable(input, "success.metric") === undefined) return "unknown";
    if (READOUT_FAILED.test(signal)) return "fail";
    if (READOUT_NEGATED.test(signal)) return "unknown";
    const readers = text(variable(input, "lab.readers"));
    if (["", "none", "no", "unknown", "n/a"].includes(readers)) return "fail";
    return "pass";
  },

  bsl(input, signal, gate) {
    if (!sameDefinition(gate, /bsl/i, /clearance/i)) {
      return "unknown";
    }
    const level = variable(input, "lab.bsl");
    if (level === undefined || level === null) return "unknown";
    const numeric = Number(level);
    if (!Number.isFinite(numeric)) return "unknown";
    if (numeric <= 1) return "pass";
    if (numeric === 2) {
      if (/\b(?:no|without|lacks?)\b[^.;]{0,20}\bclearance\b/.test(signal)) {
        return "fail";
      }
      return "pass";
    }
    return "unknown";
  },

  design(_input, signal, gate) {
    if (
      !sameDefinition(
        gate,
        /design|characteri[sz]|validat/i,
        /design|characteri[sz]|validat/i,
      )
    ) {
      return "unknown";
    }
    const design =
      /\b(?:de novo|design(?:ed)?|engineer(?:ed)?|protein|enzyme|pathway|construct|plasmid)\b/;
    if (!design.test(signal)) return "unknown";
    if (
      /\b(?:no|not|without)\b[^.;]{0,40}\b(?:validat(?:ed|ion)?|characteri[sz](?:ed|ation)|tested)\b/.test(
        signal,
      )
    ) {
      return "fail";
    }
    if (
      /\b(?:validat(?:ed|ion)?|characteri[sz](?:ed|ation)|assembled|cloned|synthesi[sz]ed|tested)\b/.test(
        signal,
      )
    ) {
      return "pass";
    }
    return "unknown";
  },

  dbtl(input, signal, gate) {
    if (
      !sameDefinition(gate, /dbtl|loop|week/i, /dbtl|loop|week/i)
    ) {
      return "unknown";
    }
    const weeks = variable(input, "time.summer_weeks");
    if (typeof weeks !== "number" || !Number.isFinite(weeks)) return "unknown";
    if (
      /\b(?:two|three|four|multiple|more than one|[2-9])\b[^.;]{0,30}\b(?:dbtl|loops?|iterations?|cycles?)\b/.test(
        signal,
      )
    ) {
      return "fail";
    }
    if (
      /\b(?:one|a single|single|1)\b[^.;]{0,30}\b(?:dbtl|loop|iteration|cycle)\b/.test(
        signal,
      )
    ) {
      return weeks > 8 ? "fail" : "pass";
    }
    return "unknown";
  },

  advantage(_input, signal, gate) {
    if (
      !sameDefinition(
        gate,
        /2×|2x|order.of.magnitude|fold/i,
        /2×|2x|order.of.magnitude|fold/i,
      )
    ) {
      return "unknown";
    }
    if (
      /\b(?:no|not|without)\b[^.;]{0,30}\b(?:advantage|improvement|better|reduction)\b/.test(
        signal,
      )
    ) {
      return "fail";
    }
    if (
      /\b(?:order of magnitude|fold|two[- ]fold|ten[- ]fold|2x|10x)\b/.test(
        signal,
      ) ||
      /\b\d+(?:\.\d+)?\s*(?:x\b|×)/.test(signal) ||
      /\b(?:outperform|better than|reduction in failure|reduce[sd]? (?:failure|labour|labor))\b/.test(
        signal,
      )
    ) {
      return "pass";
    }
    return "unknown";
  },

  stakeholder(input, signal, gate) {
    if (!sameDefinition(gate, /stakeholder/i, /stakeholder/i)) {
      return "unknown";
    }
    const who = variable(input, "problem.who");
    if (who === undefined || who === null) return "unknown";
    const name = text(who);
    if (["", "unknown", "none", "tbd", "n/a"].includes(name)) return "unknown";
    if (STAKEHOLDER_FAILED.test(signal)) return "fail";
    return "pass";
  },

  contribution(_input, signal, gate) {
    if (
      !sameDefinition(
        gate,
        /shareable|part|protocol|software|hardware|dataset/i,
        /reusable|shareable|part|protocol|software|hardware|dataset/i,
      )
    ) {
      return "unknown";
    }
    if (
      CONTRIBUTION_FAILED.test(signal) ||
      /\bnothing\s+(?:is\s+)?(?:reusable|shareable|shared|contributed)\b/.test(
        signal,
      )
    ) {
      return "fail";
    }
    return CONTRIBUTION_ARTIFACT.test(signal) ? "pass" : "unknown";
  },
};

export function createReplayGatePredictor(
  vertical: VerticalPack,
): ReplayGatePredictor {
  return {
    async predict(input) {
      const signal = evidence(input);
      return Object.fromEntries(
        vertical.gates.map((gate) => {
          const rule = rules[gate.key];
          return [gate.key, rule ? rule(input, signal, gate) : "unknown"];
        }),
      );
    },
  };
}
