import type { VerticalPack } from "@latent/core";

/**
 * The grant pack is a fit test before it is a writing tool. Most rejected
 * proposals are not badly written; they answer a call the funder did not ask.
 * The gates therefore start with the call text and the funder's own criteria,
 * then move to feasibility, budget and the evaluation the funder can check.
 */
export const grant: VerticalPack = {
  id: "grant",
  name: "Grant proposal",
  description:
    "Test a proposal against one funder's call, a feasible aim and a budget and evaluation plan a reviewer can check.",
  evidenceScale: [
    "A: the funder's published call or a reviewer's written criterion",
    "B: a comparable funded project or a programme officer's answer",
    "C: a rumour, a template or an unsourced assumption",
  ],
  rules: {
    version: "grant-2026.1",
    checked_at: "2026-12-01",
  },
  variables: [
    "funder",
    "scheme",
    "call.deadline",
    "call.fit",
    "aim",
    "gap",
    "prior.evidence",
    "method",
    "team",
    "partners",
    "budget.total",
    "budget.justified",
    "cost.share",
    "ethics",
    "impact",
    "evaluation",
    "risk",
    "resubmission",
    "buffer.weeks",
  ],
  questions: [
    {
      id: "q.funder",
      variable: "funder",
      prompt: "Which funder and scheme is this for?",
      kind: "text",
      options: [],
      blocking: true,
    },
    {
      id: "q.scheme",
      variable: "scheme",
      prompt: "Paste the call's one-sentence purpose in your own words.",
      kind: "text",
      options: [],
    },
    {
      id: "q.call.deadline",
      variable: "call.deadline",
      prompt: "What is the submission deadline, including timezone?",
      kind: "text",
      options: [],
      blocking: true,
    },
    {
      id: "q.call.fit",
      variable: "call.fit",
      prompt: "Which published criterion does this proposal answer most directly?",
      kind: "text",
      options: [],
      blocking: true,
    },
    {
      id: "q.aim",
      variable: "aim",
      prompt:
        "State one aim with a measurable endpoint the funder could verify.",
      kind: "text",
      options: [],
      blocking: true,
    },
    {
      id: "q.gap",
      variable: "gap",
      prompt: "What is missing today, and who is affected?",
      kind: "text",
      options: [],
    },
    {
      id: "q.prior.evidence",
      variable: "prior.evidence",
      prompt:
        "What preliminary result or prior evidence shows this team can do it?",
      kind: "single",
      options: [
        { value: "pilot", label: "A completed pilot", prior: 0.3 },
        { value: "preprint", label: "A preprint or dataset", prior: 0.25 },
        { value: "unpublished", label: "Unpublished lab results", prior: 0.2 },
        { value: "analogy", label: "Only work by others", prior: 0.2 },
        { value: "none", label: "None yet", prior: 0.05 },
      ],
      blocking: true,
    },
    {
      id: "q.method",
      variable: "method",
      prompt:
        "What method produces the endpoint, and what would make it fail?",
      kind: "text",
      options: [],
      blocking: true,
    },
    {
      id: "q.team",
      variable: "team",
      prompt: "Who does the work, and what have they delivered before?",
      kind: "text",
      options: [],
      blocking: true,
    },
    {
      id: "q.partners",
      variable: "partners",
      prompt: "Which partners or letters of support are required?",
      kind: "text",
      options: [],
    },
    {
      id: "q.budget.total",
      variable: "budget.total",
      prompt: "What is the total request, and what is the scheme's ceiling?",
      kind: "number",
      min: 0,
      options: [],
      blocking: true,
    },
    {
      id: "q.budget.justified",
      variable: "budget.justified",
      prompt: "Which line is hardest to justify, and why is it necessary?",
      kind: "text",
      options: [],
    },
    {
      id: "q.cost.share",
      variable: "cost.share",
      prompt: "What cost share or match funding is committed?",
      kind: "text",
      options: [],
    },
    {
      id: "q.ethics",
      variable: "ethics",
      prompt: "What ethics, safety or data-protection approval is required?",
      kind: "single",
      options: [
        { value: "not_needed", label: "Not needed", prior: 0.35 },
        { value: "approved", label: "Already approved", prior: 0.25 },
        { value: "planned", label: "Planned in the project", prior: 0.25 },
        { value: "unknown", label: "Not checked", prior: 0.15 },
      ],
      blocking: true,
    },
    {
      id: "q.impact",
      variable: "impact",
      prompt: "What changes for whom if the aim succeeds?",
      kind: "text",
      options: [],
    },
    {
      id: "q.evaluation",
      variable: "evaluation",
      prompt: "How will the funder know the aim was met?",
      kind: "text",
      options: [],
      blocking: true,
    },
    {
      id: "q.risk",
      variable: "risk",
      prompt: "What is the main risk, and what is the fallback?",
      kind: "text",
      options: [],
    },
    {
      id: "q.resubmission",
      variable: "resubmission",
      prompt: "Has this proposal been submitted before? What changed?",
      kind: "boolean",
      options: [],
    },
    {
      id: "q.buffer.weeks",
      variable: "buffer.weeks",
      prompt: "How many weeks before the deadline will the full draft be ready?",
      kind: "number",
      min: 0,
      max: 52,
      options: [],
      blocking: true,
    },
  ],
  gates: [
    {
      key: "fit",
      name: "call fit",
      criteria:
        "The aim answers a published criterion in this call, in the funder's own terms.",
      falsifier:
        "The proposal would fit a different scheme better, or the call does not fund this kind of work.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "aim",
      name: "measurable aim",
      criteria:
        "One aim has an endpoint the funder can verify without interviewing the team.",
      falsifier: "The aim is a topic, an aspiration or a list of activities.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "evidence",
      name: "preliminary evidence",
      criteria:
        "The team has a pilot, preprint, dataset or unpublished result that de-risks the method.",
      falsifier:
        "The only evidence is work by others, with no result from this team.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "feasibility",
      name: "feasible method",
      criteria:
        "The method, sample and timeline can produce the endpoint inside the award.",
      falsifier:
        "The endpoint needs a method that has not worked at this scale, or more time than the award allows.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "team",
      name: "team capability",
      criteria:
        "Named people have delivered this kind of work, and required partners have agreed.",
      falsifier:
        "The team has not done this work and the required partner has not agreed.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "budget",
      name: "budget justified",
      criteria:
        "Every major line maps to an activity, and the total is inside the ceiling.",
      falsifier:
        "A major line has no activity, or the request exceeds the scheme ceiling.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "ethics",
      name: "ethics and compliance",
      criteria:
        "Required approvals are granted or scheduled inside the project with enough lead time.",
      falsifier:
        "A required approval is unstarted and would block the first year of work.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "evaluation",
      name: "evaluation plan",
      criteria:
        "The funder's success measure has a named data source and a reporting point.",
      falsifier:
        "Success is asserted but no data source or reporting point exists.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "deadline",
      name: "deadline buffer",
      criteria:
        "A complete draft exists at least two weeks before the deadline, with a named reviewer.",
      falsifier:
        "The draft would be finished in the final week, with no external review.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "impact",
      name: "impact pathway",
      criteria:
        "A named beneficiary and a plausible route from result to use are stated.",
      falsifier:
        "Impact is a general good with no beneficiary or route.",
      fallback: "none",
      hard: false,
    },
  ],
  briefTemplate: "verticals/grant/brief.md",
};
