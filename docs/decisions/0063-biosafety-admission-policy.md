# 0063 — Biosafety is an admission policy, not one check on the develop path

- Status: proposed (T3; a PASS at the tip and Owner approval are the gate)
- Date: 2026-12-06
- Decision owner: Latent Dev 2 (implementation); merge gate is the review PASS plus Owner approval
- Context issue: #167 (group G1: #165, #166, #167, #168)

## Context

`checkBiosafety` was called from `develop`, and only there. Capture, brief
compilation, constraint answers and the CLI could accept the same select-agent
text without the classifier ever seeing it; a caller that wrote a fragment
through the API and never asked for an idea had a persisted private record the
screen would have refused. The screen was also addressed by a per-pack flag, so
a new science vertical that forgot the flag skipped it.

## Decision

1. **One gate, many callers.** `assertAdmission(text, {team_bsl, principal})`
   is the policy entry point. `POST /v1/fragments`, `POST /v1/ideas`,
   `POST /v1/ideas/:id/brief`, `POST /v1/ideas/:id/constraints/answer` and
   `latent capture` call it before they write or compile. The reconstruction
   path keeps `screenBiosafety` as a second, independent screen for fragments
   that were seeded outside the API; both start from the same classifier.
2. **Refusals are typed and content-free.** `BiosafetyError` carries the verdict
   (`category`, `bsl`, `reason`, `policy_version`); the HTTP mapping is `422`
   with that `details` object, the CLI mapping is exit `3` and one line naming
   the category. The matched term, the fragment text and the request body stay
   out of the response, the log and the audit event.
3. **`policy_version` is part of the verdict.** `2026.1` today. A change to the
   term lists bumps it and adds a test; a refusal cannot be compared across
   versions without saying so.
4. **The override is human-only and audited.** `LATENT_BIOSAFETY=off` is a
   local-mode opt-out, not request input. `assertAdmission` returns
   `overridden: true` only for `principal.kind === "human"`; an `agent` or
   `service` principal gets `HUMAN_REQUIRED` (`403` on the API, exit `3` on the
   CLI). The caller writes one `biosafety.override` event with `principal_id`,
   `principal_kind`, `reason` and `policy_version`. This is the one recorded way
   to turn the screen off, and it is attributable to a person.
5. **A vertical cannot opt out.** The flag stays in the pack for BSL-aware
   routing, but admission does not consult it: the classifier runs on every
   entry point whatever the pack says.

## Alternatives

- **Keep the check in `develop` and add calls in each route ad hoc.** Rejected:
  the next route repeats the omission, which is the defect this card is about.
  A single named function is greppable and testable.
- **Make the override a request field.** Rejected: a model or a compromised
  caller could then turn the screen off; the variable is process-wide and its
  use is gated by principal kind.
- **Return `400` for a refusal.** Rejected: the request is well-formed and the
  direction is the problem; `422` is what the existing envelope and the API
  documentation already use for `BIOSAFETY_BLOCKED`.

## Consequences

- A refused capture writes nothing, so a caller who needs to keep the raw text
  for a biosafety officer must send it outside the product. That is the point.
- `assertAdmission` needs a principal. Routes already resolve one (#165); the
  CLI resolves `PRINCIPAL` once at start-up. `#164` replaces the resolver, and
  the admission decision follows it without change.
- The classifier still runs on the full text at brief compilation, which is the
  one place a previously capture-cleared text can have been rewritten into a
  different direction; a refusal there is the same envelope.
- Term-list edits are now policy edits: they bump `policy_version`, and the
  version appears in every response and override event.
