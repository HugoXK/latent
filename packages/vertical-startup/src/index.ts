import type { VerticalPack } from "@latent/core";

/**
 * The startup pack asks the questions an accelerator would ask after the demo
 * day: who pays, why now, why this team, and what the first ten customers have
 * in common. It does not produce a market-size number from a top-down report;
 * a bottom-up count a person can defend is the only kind admitted here.
 */
export const startup: VerticalPack = {
  id: "startup",
  name: "Startup validation",
  description:
    "Test a venture idea against a paying customer, a reachable channel and a unit economics that can survive.",
  evidenceScale: [
    "A: a signed pilot, paid invoice or measured retention",
    "B: an interview with a budget holder, or a documented test",
    "C: a survey, a waitlist or an opinion",
  ],
  rules: {
    version: "startup-2026.1",
    checked_at: "2026-12-01",
  },
  variables: [
    "customer",
    "job",
    "pain.metric",
    "pain.cost",
    "current.solution",
    "willingness.pay",
    "buyer",
    "market.count",
    "competition",
    "wedge",
    "moat",
    "channel",
    "unit.price",
    "unit.cogs",
    "time.mvp",
    "team.skill",
    "legal.risk",
    "pilot",
    "retention",
    "runway.weeks",
  ],
  questions: [
    {
      id: "q.customer",
      variable: "customer",
      prompt:
        "Who is the customer, described narrowly enough that you could list ten of them by name?",
      kind: "text",
      options: [],
      blocking: true,
    },
    {
      id: "q.job",
      variable: "job",
      prompt: "What job are they trying to get done when they reach for this?",
      kind: "text",
      options: [],
    },
    {
      id: "q.pain.metric",
      variable: "pain.metric",
      prompt:
        "What is the pain, as a number with a unit — hours, error rate, cost per case?",
      kind: "text",
      options: [],
      blocking: true,
    },
    {
      id: "q.pain.cost",
      variable: "pain.cost",
      prompt: "What does the pain cost one customer per year?",
      kind: "number",
      min: 0,
      options: [],
    },
    {
      id: "q.current.solution",
      variable: "current.solution",
      prompt: "What do they use today, and what does it cost?",
      kind: "text",
      options: [],
    },
    {
      id: "q.willingness.pay",
      variable: "willingness.pay",
      prompt: "What evidence shows they will pay, not just that they like it?",
      kind: "single",
      options: [
        { value: "paid", label: "Someone already paid", prior: 0.1 },
        { value: "signed", label: "A signed pilot or LOI", prior: 0.2 },
        { value: "budget", label: "A budget holder said yes", prior: 0.25 },
        { value: "interest", label: "Interest, no commitment", prior: 0.35 },
        { value: "none", label: "No evidence yet", prior: 0.1 },
      ],
      blocking: true,
    },
    {
      id: "q.buyer",
      variable: "buyer",
      prompt: "Who signs the cheque, and is that the same person as the user?",
      kind: "text",
      options: [],
    },
    {
      id: "q.market.count",
      variable: "market.count",
      prompt:
        "How many reachable customers exist, counted bottom-up rather than quoted from a report?",
      kind: "number",
      min: 1,
      options: [],
      blocking: true,
    },
    {
      id: "q.competition",
      variable: "competition",
      prompt:
        "Who is the closest competitor or workaround, and what would make a customer switch?",
      kind: "text",
      options: [],
      blocking: true,
    },
    {
      id: "q.wedge",
      variable: "wedge",
      prompt: "What is the first narrow use case you can win?",
      kind: "text",
      options: [],
    },
    {
      id: "q.moat",
      variable: "moat",
      prompt:
        "What gets harder to copy after the first ten customers: data, workflow, distribution or brand?",
      kind: "text",
      options: [],
    },
    {
      id: "q.channel",
      variable: "channel",
      prompt: "How will the first ten customers hear about this?",
      kind: "single",
      options: [
        { value: "outbound", label: "Direct outbound", prior: 0.3 },
        { value: "community", label: "A community or partner", prior: 0.25 },
        { value: "marketplace", label: "A marketplace", prior: 0.15 },
        { value: "content", label: "Content or search", prior: 0.2 },
        { value: "unknown", label: "Not decided", prior: 0.1 },
      ],
      blocking: true,
    },
    {
      id: "q.unit.price",
      variable: "unit.price",
      prompt: "What is the price per unit or per month?",
      kind: "number",
      min: 0,
      options: [],
      blocking: true,
    },
    {
      id: "q.unit.cogs",
      variable: "unit.cogs",
      prompt: "What does it cost to deliver one unit, including support?",
      kind: "number",
      min: 0,
      options: [],
    },
    {
      id: "q.time.mvp",
      variable: "time.mvp",
      prompt: "How many weeks until a customer can use the smallest useful version?",
      kind: "number",
      min: 1,
      max: 520,
      options: [],
      blocking: true,
    },
    {
      id: "q.team.skill",
      variable: "team.skill",
      prompt: "What can this team do that a smart outsider cannot?",
      kind: "text",
      options: [],
    },
    {
      id: "q.legal.risk",
      variable: "legal.risk",
      prompt: "What licence, privacy or regulatory approval is on the critical path?",
      kind: "text",
      options: [],
    },
    {
      id: "q.pilot",
      variable: "pilot",
      prompt: "What pilot would prove demand in the next eight weeks?",
      kind: "text",
      options: [],
    },
    {
      id: "q.retention",
      variable: "retention",
      prompt: "What would make a customer come back next month?",
      kind: "text",
      options: [],
    },
    {
      id: "q.runway.weeks",
      variable: "runway.weeks",
      prompt: "How many weeks of runway remain at the current burn?",
      kind: "number",
      min: 0,
      max: 520,
      options: [],
    },
  ],
  gates: [
    {
      key: "customer",
      name: "named customer",
      criteria:
        "Ten real customers can be listed by name, and at least three were interviewed.",
      falsifier: "The customer is a category, not a list of names.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "pain",
      name: "quantified pain",
      criteria:
        "The pain is a number with a unit and a cost one customer recognises.",
      falsifier:
        "The pain is described only as annoying, slow or inefficient.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "payment",
      name: "willingness to pay",
      criteria:
        "At least one signed pilot, invoice or budget-holder commitment exists.",
      falsifier:
        "The only signal is interest, a waitlist or a polite conversation.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "market",
      name: "bottom-up market",
      criteria:
        "The reachable customer count is built from named segments, not a top-down report.",
      falsifier:
        "The market size is a percentage of an analyst figure with no customer count.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "differentiation",
      name: "10x or a narrow wedge",
      criteria:
        "The offer is at least 10x cheaper, faster or simpler, or owns a niche the incumbent ignores.",
      falsifier:
        "The offer is a little better on every axis and dominant on none.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "economics",
      name: "unit economics",
      criteria:
        "Price exceeds delivery cost, and the gross margin can pay for acquisition.",
      falsifier:
        "Each unit loses money before acquisition cost, with no path to positive.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "channel",
      name: "reachable channel",
      criteria:
        "A named channel can reach the first ten customers at a cost the margin supports.",
      falsifier:
        "There is no channel, or acquisition cost exceeds lifetime margin.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "mvp",
      name: "MVP inside eight weeks",
      criteria:
        "A customer can use the smallest useful version within eight weeks.",
      falsifier:
        "The first usable version needs more than eight weeks or a licence that has not started.",
      fallback: "reduce_scope",
      hard: true,
    },
    {
      key: "legal",
      name: "legal and regulatory path",
      criteria:
        "Required licences are identified, and none blocks the first pilot.",
      falsifier:
        "A required approval is unknown, unstarted or likely to refuse the use case.",
      fallback: "reduce_scope",
      hard: false,
    },
    {
      key: "retention",
      name: "reason to return",
      criteria:
        "A concrete recurring job explains why the customer comes back.",
      falsifier:
        "The product is a one-off purchase with no recurring job or expansion path.",
      fallback: "none",
      hard: false,
    },
  ],
  briefTemplate: "verticals/startup/brief.md",
};
