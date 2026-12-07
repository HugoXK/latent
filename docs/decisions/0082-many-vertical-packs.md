# 0082 — One store, many vertical packs

- Status: proposed
- Date: 2026-12-07
- Decision owner: Latent Product
- Context issue: #509

## Context

`0.2` shipped one vertical (iGEM) and the application service held a single
`vertical` option. The console therefore assumed one interviewer, one gate set
and one brief template, and the API had no way to say which pack an idea
belonged to. Research, startup and grant were roadmap rows, not usable packs.

That shape cannot answer the product question the console exists for: a person
with a half-thought should be able to choose the kind of development they want
without a second deployment, and an old idea must keep the questions and gates it
was actually developed against.

## Decision

1. A vertical is runtime data (`VerticalPack`): id, name, description, optional
   evidence scale and rules version, variables, questions, gates and a brief
   template.
2. `createApplication` accepts a registry (`verticals`) and `develop` accepts a
   `vertical` id. The chosen id is stored on the idea. Every later read —
   interviewer, priors, constraints, gates, brief, plan — resolves through the
   idea's own pack, not through the process default.
3. The default is `igem`. Four packs ship: `igem`, `research`, `startup`,
   `grant`. The three new packs reuse the same schema and validation as iGEM;
   their domain questions are uncalibrated and are labelled as such.
4. The API exposes `GET /v1/verticals` (authenticated: requires `ideas:read`;
   metadata only) and a read-only
   `GET /v1/ideas/{id}/plan`. `POST /v1/ideas` names the pack; an unknown id is
   `400 UNKNOWN_VERTICAL` before a row is written.
5. A non-loopback bind is a public exposure. The process exits at startup unless
   an operator-configured token (`LATENT_AUTH_TOKEN`, at least 16 characters, or
   `LATENT_AUTH_TOKEN_FILE`) and a non-empty `LATENT_ALLOWED_HOSTS` are present;
   a token this process generated for itself does not count. The Host allowlist
   is enforced on every request; the bearer token is required on every data
   route. Probes and the static shell stay public, and `/v1/verticals` is not an
   exception: it is a `/v1` route and needs `ideas:read`.

## Alternatives

- **One deployment per vertical.** Rejected: it multiplies stores, tokens and
  backups, and makes cross-domain work impossible.
- **A global `vertical` switch.** Rejected: an old idea would be re-interpreted
  by a pack it was never developed against, silently changing its gates and
  brief.
- **Free-form pack JSON per request.** Rejected: the pack is a contract with the
  compiler and the store, not a prompt fragment.
- **Loopback-only, no public mode.** Rejected for the console goal, but kept as
  the safe default. The startup guard is what makes the public mode honest.

## Consequences

- One store can hold all four domains; an idea's pack is part of its record.
- The offline template reconstructor reads the pack id too, so a research,
  startup or grant demo does not inherit iGEM's BSL/DBTL assumptions. This is
  still a deterministic demo, not a domain model.
- The three new packs are structurally complete but not expert-reviewed. The
  README and the pack itself must keep saying so.
- Adding a fifth pack is data plus a package export, not a new state machine.
- The public mode is an invite-only workbench: one shared token, no accounts, no
  per-user scoping. That is accepted only until #164/#454 land.
- Encryption at rest is still absent; the deployment docs must not imply
  otherwise.

## Risk and rollback

The main risk is a pack that passes `validateVerticalPack` but asks questions the
compiler cannot use. The mitigation is the same fixture and pack-contract test
the iGEM pack uses, plus an end-to-end multi-vertical test that develops a
research idea and reads its constraints, plan and brief.

Rollback is deleting the three pack packages, reverting the registry option and
the two routes. Existing rows keep a `vertical` column that already existed in
the idea schema, so the data does not need a destructive migration.

## Reconsider when

- #454 lands owner scoping and envelope encryption, which changes the public
  deployment story.
- A pack gets a real expert panel; its status moves from “implemented pack” to
  “calibrated”.
- A fifth pack needs behaviour the shared `VerticalPack` shape cannot express.
