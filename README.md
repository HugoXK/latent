<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/latent-wordmark-dark.svg">
    <img src="docs/images/latent-wordmark.svg" alt="Latent — 显影" width="420">
  </picture>
</p>

<p align="center">
  <b>Turn fragments into whole ideas.</b><br>
  Capture the half-thought. Latent reconstructs it, shows what it guessed, verifies what it can, and compiles it into something you can act on.
</p>

<p align="center">
  <a href="https://github.com/HugoXK/latent/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/HugoXK/latent/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache_2.0-green"></a>
  <img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A522.9-339933?logo=node.js&logoColor=white">
  <img alt="Schemas" src="https://img.shields.io/badge/schemas-JSON%20Schema%202020--12-6e7781">
  <a href="https://github.com/HugoXK/latent/releases"><img alt="Release" src="https://img.shields.io/github/v/release/HugoXK/latent?label=release"></a>
  <img alt="Status" src="https://img.shields.io/badge/status-alpha-orange">
</p>

<p align="center">English | <a href="README.zh.md">中文</a> · <a href="docs/vision.md">Vision</a> · <a href="docs/architecture.md">Architecture</a> · <a href="docs/prior-art.md">Prior art</a></p>

---

> **Status:** alpha, and specific about what that means. The latest published
> release is [`v0.3.0`](https://github.com/HugoXK/latent/releases); `main` carries
> the work that ships next. What exists is a working vertical slice: the core
> state machine, the claim ledger, the gate engine, the brief compiler, an
> information-gain interviewer, a SQLite store, a CLI, a Fastify API, a no-build
> console and four vertical packs (iGEM, research, startup, grant). Reconstruction
> is a deterministic template by default, **not a model**; a model adapter ships
> in the package and is opt-in (`LATENT_RECONSTRUCTOR=model` plus
> `LATENT_MODEL_BASE_URL`, `LATENT_MODEL_API_KEY`, `LATENT_MODEL_NAME`;
> `LATENT_MODEL_REPLAY=1` replays offline). The non-iGEM packs are structurally
> complete but have not had a domain-expert review, and the `v0.3` evaluation exit
> criterion is **not** met — see [Evaluation](#evaluation). Nothing here claims a
> production agent, and the schemas and decisions remain the contract the runtime
> is held to.

Latent is an **evidence-driven idea development platform**. It is not an idea
generator. Most tools optimise for producing more text; Latent optimises for the
thing a person actually needs after a good idea arrives half-formed: **a version
they can see, question, test, and act on.**

You wake up with three keywords. Latent gives you three candidate reconstructions,
the assumptions it had to make, the confidence behind each one, the questions that
would collapse the uncertainty fastest, and a one-page brief you can hand to a
person or an agent.

## Table of contents

- [Why Latent](#why-latent)
- [What it is](#what-it-is)
- [What it is not](#what-it-is-not)
- [The loop](#the-loop)
- [Five primitives](#five-primitives)
- [How it works](#how-it-works)
- [Quick start](#quick-start)
- [Idea workspace](#idea-workspace)
- [Deploying](#deploying)
- [Design principles](#design-principles)
- [Verticals](#verticals)
- [Prior art and evidence](#prior-art-and-evidence)
- [Evaluation](#evaluation)
- [Repository layout](#repository-layout)
- [Roadmap](#roadmap)
- [Security and privacy](#security-and-privacy)
- [FAQ](#faq)
- [Contributing](#contributing)
- [License](#license)
- [Built with](#built-with)

## Why Latent

Implementation is getting cheap. The scarce things are now **articulation,
judgement, verification and follow-through**:

- A fragment in your head is not yet an idea; it has no edges, no assumptions, no
  test.
- A generic model will happily invent the missing parts and hide that it did.
- A note-taking app will store the fragment forever and never develop it.
- An autonomous agent will run with a guess you never approved.

Latent exists to close exactly that gap. The name comes from the photographic
**latent image**: after the shutter, the picture is already on the film, invisible
until the developer brings it out. An idea is like that. The job is not to invent a
different picture; it is to develop the one that is already there, and to show the
grain honestly.

- English tagline: **Don't generate. Develop.**
- Chinese tagline: **不替你造，只帮你显。**

See [docs/decisions/0001-name.md](docs/decisions/0001-name.md) for the naming
decision, the candidates, and the fallbacks.

## What it is

- A **capture-first workspace** for fragments: text, voice, images, links, sketches.
- A **reconstruction engine** that turns an incomplete thought into a small set of
  explicit hypotheses, each with an assumption ledger and a confidence.
- An **interviewer** that asks the highest-information-gain constraint question,
  with a blocking set that must be answered before verification.
- An **evidence ledger** where every claim is either sourced, marked as inferred,
  or marked unknown. No claim silently becomes a fact.
- A **portfolio of gates** — falsifiers, controls, and go/no-go rules — that a
  human can inspect and decide on.
- A **compiler** that emits a one-page brief or an executable spec for a person, a
  coding agent, or a research team.
- A **longitudinal memory** of what you believed, what you shipped, and how it
  turned out, so the next idea starts from your taste, not the model's average.

## What it is not

- **Not an idea factory.** More ideas is not the goal; a better-developed idea is.
- **Not a chatbot with a template.** The ledger, the gates and the provenance are
  the product; the prose is an output.
- **Not an autonomous decision-maker.** Latent proposes; a human approves every
  gate that changes scope, spend or risk.
- **Not a code runner.** It compiles a spec for a runtime; it does not execute
  your repository.
- **Not a replacement for a domain expert.** In high-stakes verticals it is a
  research and structuring tool, with the human as the reviewer of record.

## The loop

```mermaid
flowchart LR
  C[Capture] --> D[Develop]
  D --> I[Incubate]
  I --> V[Verify]
  V --> P[Compile]
  P --> L[Learn]
  L -. feeds taste and calibration .-> D
  V -. gate fails: shrink, switch, park .-> D
```

1. **Capture** — one keystroke or one voice note. Structure is optional.
2. **Develop** — reconstruct into 1–3 hypotheses; list every assumption; ask the
   question with the highest expected information gain.
3. **Incubate** — background agents connect the fragment to new evidence, prior
   fragments, and each other. Ideas are allowed to wait.
4. **Verify** — retrieve sources, run cheap experiments, red-team the mechanism,
   and score each gate with a falsifier and a fallback.
5. **Compile** — emit a brief or a spec with numbers, units, conditions, risks and
   an explicit "what we still don't know".
6. **Learn** — record what was approved, what failed, and why; calibrate the next
   reconstruction against the outcome.

## Five primitives

Every vertical is a configuration of the same five objects. They are versioned as
JSON Schema in [`data/schemas/`](data/schemas/).

| Primitive | What it holds | Why it exists |
|---|---|---|
| **Fragment** | A raw capture: text, voice, image, link, sketch, with provenance. | Ideas arrive before structure. Capture must not demand structure. |
| **Idea** | Hypotheses, assumptions, open questions, status and version. | The unit that can be developed, parked, killed or promoted. |
| **Claim** | A statement with value, unit, conditions, sources, status and confidence. | Separates what is known from what the model guessed. |
| **Gate** | A falsifier, controls, evidence and a go/no-go decision. | Makes "is this worth doing?" inspectable instead of rhetorical. |
| **Brief** | A compiled, one-page or one-spec output with risks and unknowns. | The handoff to a person, a coding agent or a research team. |

Confidence follows the vertical's evidence scale. In the iGEM vertical it is
`A` (peer-reviewed characterisation), `B` (registry or team-wiki data only) and
`C` (sequence only, no functional data). A `C` component is budgeted as "we must
re-characterise it", never as "we can use it". See
[docs/vertical-igem.md](docs/vertical-igem.md).

## How it works

```mermaid
flowchart TB
  subgraph Client
    UI[Web / CLI / bot]
  end
  subgraph Core
    ORCH[Orchestrator<br/>state machine]
    INT[Interviewer<br/>constraint elicitation]
    DEV[Developer<br/>reconstruction]
    INC[Incubator<br/>background agents]
    LED[Claim ledger<br/>+ verifiers]
    NOV[Novelty graph<br/>+ collision check]
    GATE[Gate engine]
    COMP[Brief / spec compiler]
    MEM[Memory<br/>idea graph + taste]
  end
  subgraph Adapters
    MODEL[Model provider]
    SEARCH[Retrieval / search]
    RUNTIME[Runtime<br/>FlyBot]
    EVOLVE[Evolver<br/>AgentDescent]
    CAL[Calibrator<br/>Janus-style ledger]
    RESEARCH[Research tools<br/>ScienceDiscovery]
  end
  UI --> ORCH
  ORCH --> INT & DEV & INC & GATE & COMP
  INT & DEV & GATE --> LED
  DEV --> NOV
  LED --> COMP
  ORCH --> MEM
  ORCH -. ports .-> MODEL & SEARCH & RUNTIME & EVOLVE & CAL & RESEARCH
```

The core is a **state machine**, not a prompt chain. Every transition has an exit
condition, every artifact is versioned, and every claim is traceable to a source
or explicitly marked `unknown`. The full design, trust boundaries and failure
modes are in [docs/architecture.md](docs/architecture.md).

## Quick start

Requirements: **Node 22.9+** and **pnpm 11+**. The store uses `node:sqlite`, so
Node 22.9+ is required. Python is **not** needed to run Latent. The repository's
CI uses it for the gate scripts under `.github/scripts/` and for the inline
checks in the `spec` job of
[`.github/workflows/ci.yml`](.github/workflows/ci.yml) — schema metaschema
validation, local links and required files.

```sh
git clone https://github.com/HugoXK/latent.git
cd latent
pnpm install

# Check that every schema file parses. This is a JSON syntax check, not schema
# validation, and it is all the standard library can do. CI does more: the
# `spec` job asserts each file declares the 2020-12 dialect and validates it
# against the metaschema with `jsonschema`.
python3 - <<'PY'
import glob, json
for path in glob.glob("data/schemas/*.schema.json"):
    with open(path, encoding="utf-8") as fh:
        json.load(fh)
    print("ok", path)
PY

# The local gate: typecheck, the whole test suite and the documentation anchors.
# CI adds the `spec` job's schema and local-link checks on top of it.
pnpm check

# Offline vertical slice: fragment -> develop -> confirm -> decide -> brief.
export LATENT_DB_PATH=/tmp/latent-demo.sqlite
pnpm latent capture "用土壤菌群做重金属现场检测，但读出还不清楚"
pnpm latent develop <fragment-id>
pnpm latent ask <idea-id>                    # the next highest-information question
pnpm latent interview <idea-id>              # ask every remaining question, one line each
pnpm latent answer <idea-id> lab.bsl 1       # answer a blocking constraint
pnpm latent constraints <idea-id>            # what is still unknown or blocking
pnpm latent confirm <idea-id> --all          # a human decision, recorded
pnpm latent decide <idea-id> --all pass --reason "design partner pilot"
pnpm latent brief <idea-id>                  # refuses if a constraint, gate or assumption blocks

# Evidence. A claim stays `inferred` until a source you actually read supports
# it: this is the only path to `verified`, and the verifier reports its reason
# whichever way it decides.
pnpm latent ledger export <idea-id>          # every claim and what it rests on
pnpm latent claim add-source <idea-id> <claim-id> --kind paper \
  --url https://example.org/study --span "the exact sentence you read"
pnpm latent claim verify <idea-id> <claim-id>  # re-judge the sources already attached

pnpm latent memory search "biosensor"        # find fragments and ideas
pnpm latent memory connect <fragment-id> <idea-id>  # explain the path
pnpm latent memory export                    # open JSON graph; delete blocks on references
pnpm latent memory import memory.json        # restore edges from an export; nodes are validated, not created
pnpm latent novelty check <candidate.json>   # collision report; needs a candidate file you write
```

The CLI contract is specified in [docs/api.md](docs/api.md). The local job queue
is readable with `latent job list [--status <status>] [--limit N] [--json]`,
newest first. The default reconstructor is a deterministic template so the
pipeline is testable without a provider. `latent export <idea-id> --out <dir>`
writes a portable package (`manifest.json`, `idea.json`, `claims.json`,
`gates.json`, and `brief.md`/`spec.json` when they compile) into an empty
existing directory. The brief's `existence` validator stays `skipped` without an
existence provider; the CLI's `--existence-fixture` is test-only.

### Using a model

`ModelReconstructor` implements the same port and speaks the OpenAI-compatible
chat-completions API:

```sh
export LATENT_RECONSTRUCTOR=model
export LATENT_MODEL_BASE_URL=https://api.openai.com/v1
export LATENT_MODEL_API_KEY=...
export LATENT_MODEL_NAME=...
# Private fragments are refused unless you opt in:
export LATENT_MODEL_SEND_PRIVATE=true
pnpm latent develop <fragment-id>
```

The adapter enforces a strict contract: three variants, non-empty assumptions and
claims, only `inferred`/`unknown` claims, and `confidence_basis: "C"`. A `verified`
claim is rejected and repaired once; a second failure stops the job. There is no
silent fallback to the template. A model is not a source; the ledger upgrades a
claim only when a real source supports it.

### Spend limits

A model call costs money, so the adapter prices it before sending it and records
what it actually cost:

| Variable | Meaning | Default |
|---|---|---|
| `LATENT_MAX_TOKENS` | Output ceiling sent as `max_tokens` on every call | `2048` |
| `LATENT_JOB_BUDGET_CNY` | Hard cap per job (a job is one fragment id unless the caller passes `jobId`); needs both unit prices | unset: no cap |
| `LATENT_DAILY_BUDGET_CNY` | Hard cap per UTC day; needs both unit prices | unset: no cap |
| `LATENT_PRICE_INPUT_CNY_PER_1K` | Input price per 1,000 tokens | unset: calls are `usage.unpriced` |
| `LATENT_PRICE_OUTPUT_CNY_PER_1K` | Output price per 1,000 tokens | unset: calls are `usage.unpriced` |

The estimate is `max_tokens` at the output price plus every character of the
prompt and of the system message at one token per character — the conservative
side of a BPE tokenizer, where a CJK character is about one token. The check and
the reservation happen under one lock and in-flight calls count as reserved
spend, so two overlapping calls cannot both slip under the same cap; the request
is priced **before** it leaves the machine, and a refusal records a
`budget.exceeded` event and throws `MODEL_BUDGET_EXCEEDED`. Every priced response — accepted,
rejected or truncated, because a refused parse still costs money — appends one
`model_usage` row with the token counts, the CNY cost and an `outcome`, which
`latent` and the API query by job and by day; the caps therefore bound spend, not
accepted spend. Setting one price but not the other is a
configuration error, and so is a cap without both prices: a ceiling that cannot
be enforced is refused at startup instead of silently spending nothing. With
neither price set, the tokens are recorded with `cost_cny: 0` and a
`usage.unpriced` event; a priced provider that answers without `usage` records
the pre-call estimate and a `usage.missing` event, so an empty ledger never
looks like a free one. `finish_reason: "length"` is a
`MODEL_OUTPUT_TRUNCATED` refusal: no half JSON is parsed or stored, and a
`model.truncated` event is recorded. To approve an over-budget run, raise the
cap and rerun; there is no flag that spends on the model's behalf.

Read the spec in this order:

1. [docs/vision.md](docs/vision.md) — the problem and the thesis.
2. [docs/architecture.md](docs/architecture.md) — components, state machine, ports.
3. [docs/prior-art.md](docs/prior-art.md) — what exists, and why this is different.
4. [docs/vertical-igem.md](docs/vertical-igem.md) — the first end-to-end vertical.
5. [docs/roadmap.md](docs/roadmap.md) — what ships next and how it is judged.

## Idea workspace

[Configure GitHub sign-in](docs/decisions/0108-github-workspaces.md) with
`LATENT_GITHUB_CLIENT_ID` and `LATENT_GITHUB_CLIENT_SECRET`, then run `pnpm dev`
and open http://127.0.0.1:4310/ui. The local OAuth callback is
`http://127.0.0.1:4310/auth/callback`. For a local-only demo without an account,
use `LATENT_AUTH=off LATENT_DB_PATH=:memory: pnpm dev` with GitHub settings unset.

Write a sentence or edit an example, choose a project type and explore the
directions. Answer the next question, add evidence and review checks before
creating a brief. Open the workspace menu to create a team, invite another
registered user by numeric GitHub ID or accept an invitation. Team members can
read and edit everything in that team. GitHub mode defaults to templates.
To use a configured model, set `LATENT_RECONSTRUCTOR=model` and list eligible
workspace IDs in `LATENT_MODEL_WORKSPACES` (comma-separated, e.g. `personal_123`).
Personal workspaces also require `LATENT_MODEL_SEND_PRIVATE=true`. The console
asks before sending an idea. Budgets apply per workspace.

The page asks the server what produced a reading (`GET /v1/runtime`). When the
deterministic template is active it says so on the exposures block, labels each
confidence value as a placeholder and draws no confidence bars: a template
reading is scaffolding, not model analysis. A model engine serving recorded
responses from `LATENT_MODEL_REPLAY=1` keeps `engine.mode: "model"` and sets
`engine.replay: true`; it gets the same scaffold notice and is labelled **model
replay** rather than a plain model badge.
Each claim in the ledger can take a source the person actually read — kind, URL,
title and the exact span — through the same attach route the CLI uses, and the
page shows whether the claim was promoted, contradicted, left unsupported or
unchanged, with the verifier's reason and the claim it concerns. **Re-check
sources** re-judges the sources already attached.

The capture form picks a scenario: **iGEM season**, **research study**, **startup
validation** or **grant proposal**. The pack is stored on the idea, so the same
store can hold all four and each idea keeps its own interviewer, gates and brief
template. For iGEM, the Plan tab also offers a component planner (reuse /
re-characterise / build) and a season timeline that is explicitly labelled
*illustrative* because it is simulated from a task template, not a real season.

Before Compile, the page names the refusal the compiler would give — unanswered
blocking questions, high-risk unconfirmed assumptions, unsupported or
contradicted claims, hard gates that are still open, and readings that collapsed
— and links each one to the place that can clear it. A compiled brief warns when
a later idea version, gate decision or claim verification made it older than the
record.

Every request goes to the documented `/v1` routes — `fragments`, `ideas`, the
idea bundle including `brief` and `next_question`, `/v1/verticals`, and the
read-only `/v1/ideas/{id}/plan` projection. The page sets
`default-src 'self'`, loads no fonts or scripts from anywhere else, is
keyboard-navigable, and stays usable at 375 px with `prefers-reduced-motion`
respected. The selected frame is in the URL hash, so a refresh keeps it.

The chrome is bilingual: the **中 / EN** control rewrites the interface copy and
sets `<html lang>` to `zh-Hans` or `en`, while hypotheses, assumptions and brief
prose stay in the fragment's own language. The theme control offers **system**,
**light** and **dark**; both choices persist and `/assets/boot.js` applies them
before first paint, so a reload does not flash the wrong palette.

The original API remains available separately. The browser no longer takes
bearer tokens. Existing local data stays in the original database.

## Deploying

The following settings apply to the legacy API without GitHub configuration.

`pnpm dev` is a loopback tool. For a shared instance, [`deploy/`](deploy/README.md)
has a compose file, a Caddy TLS proxy and a persistent SQLite volume. Three
variables are required for a non-loopback bind — `LATENT_HOST`,
`LATENT_AUTH_TOKEN` and `LATENT_ALLOWED_HOSTS` — and the process exits at startup
without the last two. The token is refused with `AUTH_TOKEN_WEAK` unless it has
**at least 43 characters and at least 128 estimated bits of entropy**;
`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
produces one that passes.

The deployment is deliberately **single-tenant**: one shared token, one store, no
accounts and no per-caller isolation (#580). Store payloads and captured media
blobs are encrypted at rest only with a `LATENT_STORE_KEK` (#168, #454, #582);
without one the SQLite file and the retained blobs are plaintext. Model-provider
keys are read from the environment and stored nowhere. Treat it as an invite-only
workbench for non-sensitive material until per-caller isolation lands. The bind
default and the token gate are recorded in
[ADR 0083](docs/decisions/0083-server-exposure.md).

## Design principles

1. **Cite or abstain.** A claim without a source is `inferred` or `unknown`.
   Never dress a gap in a fluent sentence.
2. **Assumptions are first-class.** Every reconstruction lists what it had to
   invent. The user can confirm, correct or delete each assumption.
3. **Confidence is calibrated, not asserted.** Track predicted confidence against
   real outcomes; prefer `defer` to a confident answer with no evidence.
4. **Human decides.** Models propose; humans approve anything that changes scope,
   spend, safety or publication.
5. **Anti-homogenisation.** Enforce multi-persona, cross-domain and adversarial
   passes. LLM ideas are measurably less diverse at the set level.
6. **Local-first and private.** Thoughts are sensitive. Export is a first-class
   feature; store payloads and retained media blobs are encrypted at rest when a
   `LATENT_STORE_KEK` is set (#168, #582), and server logs redact credential and
   content keys (#205). Without a key the deployment is plaintext end to end, and
   this page says so.
7. **Ports, not dependencies.** Runtime, model, search, evolution and calibration
   are adapters. The core does not require any one vendor.

The reasoning behind each principle is in [docs/vision.md](docs/vision.md) and the
ADRs under [docs/decisions/](docs/decisions/).

## Verticals

The core is domain-agnostic; a vertical supplies the interviewer's variables, the
evidence scale, the gates and the compiler template.

| Vertical | Status | What it adds |
|---|---|---|
| **iGEM topic selection** | Implemented (`v0.2`) | Constraints (BSL, equipment, budget, term-time), Registry/parts review, A/B/C evidence, DBTL feasibility, medal strategy, component planner, season timeline |
| Research proposal | Implemented pack; expert review pending | Falsifiable question, field, prior work, method, data, ethics, validation and reporting gates |
| Startup idea | Implemented pack; expert review pending | Demand evidence, competitive scan, unit economics, MVP scope, distribution and retention gates |
| Grant / fellowship | Implemented pack; expert review pending | Funder fit, novelty, methods, budget, timeline, evaluation and compliance gates |

Each pack is runtime data: a question list with priors and blocking flags, an
evidence scale, gate definitions and a brief template. An idea records the pack
it was developed against, so one store holds all four without the interviewer
leaking one domain's questions into another. The iGEM vertical is the reference
implementation because it has a clear objective function, a semi-structured
corpus, and an annual evaluation cycle; the other packs reuse the same machinery
but are not yet calibrated against a panel of practitioners. See
[docs/vertical-igem.md](docs/vertical-igem.md) and
[docs/architecture.md](docs/architecture.md).

## Prior art and evidence

Latent is built on a simple reading of the evidence:

- LLM ideas are often judged **more novel but less feasible** than expert ideas
  ([Si et al., 2024](https://arxiv.org/abs/2409.04109)).
- LLM product ideas can be higher quality on average but are **less novel and
  less diverse at the set level** ([2026 study](https://arxiv.org/abs/2607.27553)).
- Recovering a true research idea from only its pre-publication bibliography is
  still hard: frontier models match roughly **3–15%** of the time
  ([Reconstruction, 2026](https://arxiv.org/abs/2608.16645)).
- A novel idea can still be **under-specified for implementation**; that gap now
  has its own benchmark ([IdeaAMBIG, 2026](https://arxiv.org/abs/2609.10539)).
- Multi-agent critique improves diversity and feasibility
  ([2025](https://arxiv.org/abs/2507.08350)).

The full landscape — sibling projects (Fledge, Janus, AgentDescent,
ScienceDiscovery, FlyBot), external products, and the academic record — is in
[docs/prior-art.md](docs/prior-art.md).

## Evaluation

A development platform that cannot be evaluated is a demo. Latent is judged on
four levels:

| Level | Metric | Target |
|---|---|---|
| Claim integrity | Unsupported claims in a compiled brief | `0` |
| Reconstruction | Assumptions the user accepts without editing | `> 60%` |
| Verification | Gate verdicts agreeing with an expert panel | `> 75%` |
| Outcome | Ideas that reach a decided state (shipped, tested, parked, killed) | tracked, not vanity |

The first benchmark is a blind replay of historical iGEM projects: given only
pre-season information, does Latent recover a viable topic and the right
collision report? The case format and fixtures live in
[`data/replay/`](data/replay/); validate a case with
`pnpm latent eval validate <file>`. The plan is in
[docs/replay-plan.md](docs/replay-plan.md).

### What is measured today

`data/replay/fixtures/valid/` holds **20 cases**: 4 illustrative (shaped
examples, not evidence) and 16 built from public iGEM Registry part records.

| Command | Result on `main` |
|---|---|
| `pnpm latent eval replay --cases data/replay/fixtures/valid` | 18 passed, 2 failed; gate mean 95.0% over 56 comparisons; collision 20 of 20 available (JSON/Markdown) |
| `pnpm latent eval report --suite data/replay/fixtures/valid` | agreement 90.0% (95% CI 69.9%–97.2%), 4 of 20 illustrative; gate mean 95.0% over 56 comparisons; collision 20 of 20 available (4 illustrative, 16 registry), mean precision 100.0%, mean recall 0.0% |
| `pnpm latent eval collisions --labels data/eval/collision-labels.json --cases data/replay/fixtures/valid` | recall 1.000 (95% CI 0.722–1.000), false-positive rate 0.000, 36 labelled pairs |

Read those numbers with three caveats, because each one is easy to over-trust:

- **`agreement` is the case pass rate, not panel agreement.**
  `summarizeReplaySuite` counts a case as agreeing when it has no named miss
  under the harness rule: the seed candidate recovered, no claim that blocks the
  brief, gate agreement at the threshold. The suite runner now uses a
  deterministic pre-cutoff gate predictor, so the gate axis is measured: 20
  available cases, 20 compared cases, 56 compared verdicts, mean per-case
  agreement 95.0%. The suite carries 120 held-out labels, but only 56 compare:
  64 labels (`sequence`, `documentation`, `usage`, `chassis`, 16 each) name
  keys `vertical.gates` does not define and are never compared. The full label
  distribution is 72 `pass`, 48 `unknown`, 0 `fail`; every case has at least
  one `unknown`, and the 16 registry cases are not panel-scored. An `unknown`
  label is not a measured negative, and the mean is the unweighted mean of
  per-case agreement. These numbers are not a `v0.3` panel measurement.
- **Collision availability is measured, but precision and recall need care.**
  The detector runs on all 20 cases (4 illustrative, 16 registry): availability
  20 of 20, mean precision 100.0%, mean recall 0.0%. Precision 1 follows the
  empty-prediction convention — no surviving hypothesis currently matches a
  prior-art mechanism, so the denominator is empty. Recall 0.0% is a real miss
  against 24 expected collision labels (2 per illustrative case, 1 per registry
  case). The separate 36-pair labelled baseline in
  `data/eval/collision-labels.json` is still illustrative-only and measures
  recall 1.000 (10/10) with a different denominator; #760 corrected four labels
  whose priors state a different mechanism. Do not read the two as one number.
- **No expert panel has scored a run.** `latent eval panel export` writes
  de-identified cards and `latent eval panel score` reduces returned sheets to
  agreement with an interval, but no panel run is recorded in this repository.
  The protocol, the kit and the reason illustrative cases are excluded from a
  panel are in [docs/eval/expert-panel.md](docs/eval/expert-panel.md).

`latent eval resurfacing` is the acceptance report for the weekly-resurfacing
criterion: it replays the `resurface.shown` / `accepted` / `ignored` event log
per owner, discloses the sample, and reports a zero-accepted week as zero. The
weekly digest now records one `resurface.shown` event per returned item for its
ISO week; the write side is `latent resurface <accept|ignore> <idea-id> [--window YYYY-Www] [--json]`
(#764), which records one human decision through the existing writer. This is still
a harness with fixture coverage, not evidence that the `v0.4` criterion is met
until real weekly usage contributes both. See
[docs/eval/resurfacing.md](docs/eval/resurfacing.md).

### The `v0.3` exit criterion is not met

[docs/roadmap.md](docs/roadmap.md) gates `v0.3` on "gate verdict agrees with an
expert panel on 20 replayed iGEM projects; collision recall measured". There are
20 cases, but 4 are illustrative; the 16 registry cases carry `license: null`,
no consent, redaction or reviewer record, an `unstated` village, and gate labels
derived from the registry record rather than judged by an expert; and no panel
has scored a run. They therefore do not meet the real-case definition in
[`data/replay/README.md`](data/replay/README.md). The harness, the panel export
and the scoring path all exist. The evidence does not.

## Repository layout

| Path | What it is |
|---|---|
| `README.md`, `README.zh.md` | The public contract and the quick tour |
| `docs/vision.md` | Problem, thesis, principles, non-goals |
| `docs/architecture.md` | Components, state machine, ports, failure modes |
| `docs/prior-art.md` | Sibling projects, external products, academic evidence |
| `docs/vertical-igem.md` | The first vertical, end to end |
| `docs/api.md` | REST and CLI contract |
| `docs/security.md` | Threat model and data handling |
| `docs/replay-plan.md` | Replay plan: fixtures, seeds and scoring |
| `docs/eval/` | What each evaluation command measures, and what it does not |
| `docs/examples/igem-brief.md` | A worked one-page iGEM brief (illustrative numbers), checked by `packages/vertical-igem/src/brief-doc.ts` |
| `docs/decisions/` | Architecture decision records |
| `data/schemas/` | JSON Schema 2020-12 for the five primitives |
| `packages/core/` | State machine, ledger, gates, compiler, ports, the application service the CLI and the API both call |
| `packages/store/` | SQLite store (`node:sqlite`), events, counts |
| `packages/adapters/` | Deterministic reconstructor, model adapter and offline fakes |
| `packages/novelty/` | Collision check, candidate canonicalisation and the novelty graph |
| `packages/retrieval/` | BM25 index, embeddings and rerank over the local store |
| `packages/vertical-igem/` | The iGEM pack as runtime data |
| `packages/vertical-research/`, `packages/vertical-startup/`, `packages/vertical-grant/` | The other three packs |
| `packages/client/` | Typed client for the HTTP API |
| `data/replay/` | Replay cases: 4 illustrative and 16 iGEM Registry-sourced |
| `data/eval/` | Hand-labelled collision pairs used by `latent eval collisions` |
| `openapi/` | OpenAPI 3.1 description of the HTTP API |
| `apps/cli/` | The `latent` CLI |
| `apps/server/` | Fastify API and the no-build console |
| `deploy/` | Container, Caddy proxy, backups and the public checklist |
| `verticals/` | Vertical notes and one-page brief templates for all four packs |
| `changelog.d/` | Release fragments; `pending/` holds fragments for work that has not landed |
| `scripts/` | Documentation-anchor and release tooling |
| `.github/` | CI, the review gate and the two-phase release workflow |
| `pnpm-workspace.yaml`, `pnpm-lock.yaml` | The workspace and the locked dependency graph |
| `AGENTS.md` | Binding rules for AI agents working on this repo |
| `LESSONS.md` | Dated, open constraints |

The runtime layout is specified in [docs/architecture.md](docs/architecture.md).

## Roadmap

| Version | Focus | Exit criteria |
|---|---|---|
| `v0.1` | Spec: schemas, architecture, iGEM vertical, evaluation plan | Schemas validate; docs reviewed; three design partners interviewed |
| `v0.2` | **Shipped** as [`v0.2.0`](https://github.com/HugoXK/latent/releases) on 2026-12-04: capture + interview + develop + gates + brief, SQLite, CLI, API, console, four packs, model adapter | Fragment → brief with zero unsupported claims. The "first 10 real fragments" criterion has no recorded evidence in this repository |
| `v0.3` | **In progress**: retrieval adapters, novelty graph, gate engine, red team, calibration report | Gate verdict agrees with an expert panel on 20 replayed projects. **Not met** — see [Evaluation](#evaluation) |
| `v0.4` | Incubate: background agents, resurfacing, memory, taste model | Weekly resurfacing produces at least one accepted connection per active user |
| `v0.5` | Ecosystem: FlyBot runtime, AgentDescent evolution, Janus calibration, ScienceDiscovery tools | One vertical runs end to end on the shared stack |
| `v1.0` | Team workspaces, Postgres, public API, vertical SDK | D30 retention and a paid pilot with a real team |

Full workstreams, open questions and exit criteria: [docs/roadmap.md](docs/roadmap.md).

## Security and privacy

Thoughts are among the most sensitive data a person has. Latent is **local-first**
by default: the store and the CLI run on your machine, and no private fragment is
sent to a third-party model without an explicit, per-provider setting. Store
payloads and retained media blobs are encrypted at rest when a `LATENT_STORE_KEK`
is set (#168, #582) and the server's logs redact credential and content keys
(#205). Without a key the database and the media directory are plaintext, and this
page does not claim otherwise.

- No secrets in git; `.env` is ignored; recorded replay fixtures are redacted.
- Retrieved content is treated as **untrusted**; it cannot rewrite the ledger or
  the gates.
- Science verticals carry a biosafety and dual-use classifier; unsafe directions
  are refused, not softened.
- A compiled brief always shows what is inferred, what is sourced and what is
  unknown.

Report a vulnerability privately: see [SECURITY.md](SECURITY.md). The full model
is in [docs/security.md](docs/security.md).

## FAQ

**Is this just ChatGPT with a template?**
No. The value is the ledger, the gates, the provenance and the memory. A chat
model can write the prose; it cannot tell you which sentences it invented, which
assumptions are load-bearing, or which gate your idea fails.

**Does it generate ideas for me?**
It can propose, but the product is designed to **develop** what you bring. If you
want volume, any model will give you volume. Latent optimises for a version you
can defend.

**Why start with iGEM?**
It has a hard objective (a medal, one DBTL loop), a semi-structured corpus
(Registry, team wikis, papers), and a yearly cadence for evaluation. It is a
forcing function for honesty.

**Will it work for startups or research proposals?**
The core is domain-agnostic. A vertical is a configuration of variables, evidence
scales, gates and a compiler template. iGEM is first because it is the strictest
small world we could find.

**Is it open source?**
Apache-2.0. See [LICENSE](LICENSE).

**Does it run locally?**
The target is local-first: a single-writer SQLite store and your own model keys.
A hosted version is optional, not required.

## Contributing

Contributions are welcome when they follow [CONTRIBUTING.md](CONTRIBUTING.md),
[AGENTS.md](AGENTS.md) and [docs/code-standards.md](docs/code-standards.md).

- One issue, one branch, one PR.
- `main` is protected: a PR needs `ci-ok`, `pr-lint` and a `review-gate` PASS from
  `HugoXK-bot` at the tip. See [docs/review.md](docs/review.md).
- Schemas are the source of truth; a schema change needs an ADR and a migration note.
- Bilingual READMEs and user-facing copy stay in step.
- Never commit secrets. Never open a public issue with exploit detail.

## License

[Apache-2.0](LICENSE). By contributing you agree that your contribution is licensed
under the same terms (section 5 of the licence).

## Built with

TypeScript and Node 22.9+; SQLite via `node:sqlite`; JSON Schema 2020-12; and the
sibling projects it is designed to plug into —
[FlyBot](https://github.com/ThinkFlowLab/FlyBot) as a runtime,
[AgentDescent](https://github.com/ThinkFlowLab/agentdescent) as an offline evolver,
[Janus](https://github.com/HugoXK/janus) as a calibration reference, and
[ScienceDiscovery](https://github.com/HugoXK/sciencediscovery) as a research-tool
adapter.

---

<p align="center"><sub>Latent / 显影 · turn fragments into whole ideas · Don't generate. Develop.</sub></p>
