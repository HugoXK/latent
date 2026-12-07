import type { VerticalPack } from "@latent/core";

/**
 * The research pack is deliberately about one move: turning an observation into
 * a question that a study can answer, then naming the evidence that would make
 * the answer believable. It is not a literature review tool and it does not
 * pretend to run a meta-analysis.
 *
 * The pack is generic across fields because the gates are about study design,
 * not about a discipline. A field-specific corpus adapter belongs beside this
 * pack, not inside it.
 */
export const research: VerticalPack = {
  id: "research",
  name: "Research study design",
  description:
    "Turn an observation into a falsifiable question, a feasible study and a credible evidence package.",
  evidenceScale: [
    "A: peer-reviewed or independently replicated",
    "B: preprint, dataset or lab notebook with a method",
    "C: anecdote, forum post or an untraceable claim",
  ],
  rules: {
    version: "research-2026.1",
    checked_at: "2026-12-01",
  },
  variables: [
    "field",
    "question",
    "phenomenon",
    "gap.type",
    "prior.studies",
    "prior.contradiction",
    "data.available",
    "data.source",
    "method.established",
    "sample.size",
    "baseline",
    "outcome.metric",
    "effect.threshold",
    "compute.need",
    "ethics.approval",
    "time.weeks",
    "venue",
    "collaborators",
    "preregistration",
    "novelty.checked",
  ],
  questions: [
    {
      id: "q.field",
      variable: "field",
      prompt: "Which field and subfield is this question in?",
      kind: "text",
      options: [],
    },
    {
      id: "q.question",
      variable: "question",
      prompt:
        "State the question so that a result could prove it wrong. What would you measure, and what result would count as no?",
      kind: "text",
      options: [],
      blocking: true,
    },
    {
      id: "q.phenomenon",
      variable: "phenomenon",
      prompt: "What have you observed, and where did you observe it?",
      kind: "text",
      options: [],
    },
    {
      id: "q.gap.type",
      variable: "gap.type",
      prompt: "What kind of gap does this study fill?",
      kind: "single",
      options: [
        { value: "replication", label: "Replication or robustness check", prior: 0.3 },
        { value: "extension", label: "Extension to a new setting", prior: 0.25 },
        { value: "mechanism", label: "Mechanism or explanation", prior: 0.2 },
        { value: "measurement", label: "Better measurement or instrument", prior: 0.15 },
        { value: "dataset", label: "New dataset or benchmark", prior: 0.05 },
        { value: "method", label: "New method", prior: 0.05 },
      ],
    },
    {
      id: "q.prior.studies",
      variable: "prior.studies",
      prompt: "How many directly relevant prior studies have you read?",
      kind: "number",
      min: 0,
      max: 10000,
      options: [],
      blocking: true,
    },
    {
      id: "q.prior.contradiction",
      variable: "prior.contradiction",
      prompt:
        "Do the closest prior studies disagree with each other or with your observation?",
      kind: "boolean",
      options: [],
    },
    {
      id: "q.data.available",
      variable: "data.available",
      prompt: "Where will the data come from?",
      kind: "single",
      options: [
        { value: "new", label: "We will collect new data", prior: 0.4 },
        { value: "public", label: "An existing public dataset", prior: 0.35 },
        { value: "partner", label: "A partner will provide it", prior: 0.15 },
        { value: "none", label: "There is no data path yet", prior: 0.1 },
      ],
      blocking: true,
    },
    {
      id: "q.data.source",
      variable: "data.source",
      prompt: "Name the dataset, cohort or collection instrument.",
      kind: "text",
      options: [],
    },
    {
      id: "q.method.established",
      variable: "method.established",
      prompt:
        "Is the measurement method already established for this kind of sample?",
      kind: "boolean",
      options: [],
      blocking: true,
    },
    {
      id: "q.sample.size",
      variable: "sample.size",
      prompt: "How many independent units will the main analysis use?",
      kind: "number",
      min: 1,
      max: 100000000,
      options: [],
    },
    {
      id: "q.baseline",
      variable: "baseline",
      prompt: "What is the comparison or baseline?",
      kind: "text",
      options: [],
    },
    {
      id: "q.outcome.metric",
      variable: "outcome.metric",
      prompt:
        "What is the primary outcome, with its unit and the smallest effect you care about?",
      kind: "text",
      options: [],
      blocking: true,
    },
    {
      id: "q.effect.threshold",
      variable: "effect.threshold",
      prompt: "What is the smallest effect size that would matter?",
      kind: "number",
      min: 0,
      options: [],
    },
    {
      id: "q.compute.need",
      variable: "compute.need",
      prompt: "What compute does the analysis need?",
      kind: "single",
      options: [
        { value: "none", label: "None beyond a spreadsheet", prior: 0.2 },
        { value: "laptop", label: "A laptop", prior: 0.5 },
        { value: "cluster", label: "A cluster or GPU budget", prior: 0.2 },
        { value: "unknown", label: "Not estimated yet", prior: 0.1 },
      ],
    },
    {
      id: "q.ethics.approval",
      variable: "ethics.approval",
      prompt: "What is the ethics or data-protection status?",
      kind: "single",
      options: [
        { value: "not_needed", label: "Not needed", prior: 0.4 },
        { value: "pending", label: "Submitted, waiting", prior: 0.2 },
        { value: "approved", label: "Approved", prior: 0.3 },
        { value: "unknown", label: "Not checked", prior: 0.1 },
      ],
      blocking: true,
    },
    {
      id: "q.time.weeks",
      variable: "time.weeks",
      prompt: "How many weeks until the first interpretable result?",
      kind: "number",
      min: 1,
      max: 520,
      options: [],
      blocking: true,
    },
    {
      id: "q.venue",
      variable: "venue",
      prompt: "Where should this result go first?",
      kind: "single",
      options: [
        { value: "workshop", label: "Workshop or short paper", prior: 0.3 },
        { value: "conference", label: "Conference", prior: 0.3 },
        { value: "journal", label: "Journal", prior: 0.2 },
        { value: "preprint", label: "Preprint, then decide", prior: 0.2 },
      ],
    },
    {
      id: "q.collaborators",
      variable: "collaborators",
      prompt: "Who must be a co-author or data owner for this to be credible?",
      kind: "text",
      options: [],
    },
    {
      id: "q.preregistration",
      variable: "preregistration",
      prompt: "Will the analysis plan be registered before looking at the outcome?",
      kind: "boolean",
      options: [],
    },
    {
      id: "q.novelty.checked",
      variable: "novelty.checked",
      prompt: "Has a novelty or prior-art check actually run?",
      kind: "boolean",
      options: [],
    },
  ],
  gates: [
    {
      key: "question",
      name: "falsifiable question",
      criteria:
        "The primary outcome has a unit and a result that would count as no.",
      falsifier:
        "No measurement, unit or disconfirming result can be stated in one sentence.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "prior",
      name: "prior work checked",
      criteria:
        "At least five directly relevant studies were read and the closest ones are named.",
      falsifier:
        "Fewer than five relevant studies were read, or the closest result is unknown.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "data",
      name: "data path exists",
      criteria:
        "A named dataset, cohort or instrument can supply the units, with access confirmed.",
      falsifier:
        "The data source is unnamed, unavailable or needs an approval that has not started.",
      fallback: "compute_only",
      hard: true,
    },
    {
      key: "method",
      name: "method established",
      criteria:
        "The measurement has been used on this kind of sample, or a pilot is planned before the main study.",
      falsifier:
        "The method has never been applied to this sample and no pilot is funded.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "baseline",
      name: "comparison named",
      criteria:
        "A baseline or control makes the claimed effect attributable.",
      falsifier:
        "No baseline, control or comparison condition is specified.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "ethics",
      name: "ethics and data protection",
      criteria:
        "Approval is granted, or the study is documented as not needing it.",
      falsifier:
        "Human or personal data would be used without an approved protocol.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "timeline",
      name: "first result inside the window",
      criteria:
        "One interpretable result is achievable in the stated weeks, including a failed run.",
      falsifier:
        "The first interpretable result needs more than the available weeks or more than one full cycle.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "reproducibility",
      name: "reproducibility package",
      criteria:
        "Data, code, materials and the analysis plan can be shared with the result.",
      falsifier:
        "The result cannot be checked because data, code or method will be withheld.",
      fallback: "none",
      hard: false,
    },
    {
      key: "venue",
      name: "venue fit",
      criteria:
        "A concrete venue accepts this kind of contribution and its deadline fits the timeline.",
      falsifier:
        "No venue is named, or the nearest deadline is before the first result.",
      fallback: "none",
      hard: false,
    },
  ],
  briefTemplate: "verticals/research/brief.md",
};
