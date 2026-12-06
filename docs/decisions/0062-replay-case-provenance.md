# 0062 — A replay case names the public page it came from

- Status: proposed (additive; `#192`'s corpus is not written yet)
- Date: 2026-12-06
- Decision owner: Latent Dev Lead, reviewed by `HugoXK-bot`
- Context issue: #192

## Context

`#192` AC2 asks for sixteen real iGEM cases, each `illustrative: false` and each
carrying `owner`, `license`, `temporal_cutoff` and `source_grade`, with a `url`
that "must point at a public iGEM/registry page" and a test that asserts the host
is on an allow-list.

The shipped schema could not express two of those fields.
`data/schemas/replay-case.schema.json` declares
`metadata.additionalProperties: false` and lists `owner` and `license` but not
`url` or `source_grade`, so a fixture carrying provenance fails validation with
`must NOT have additional properties`. That is the schema doing its job: a field
nobody declared is a field nobody agreed on.

The failure mode this closes is specific. A replay case whose only trace is a
title and a season cannot be checked by a reader — matching a de-identified
fragment back to a project is a memory test, and a corpus built by trusting the
author's memory is the fabricated-citation failure in `AGENTS.md` rule 2, one
step removed.

## Decision

`metadata` gains two **optional** properties:

- `url` — `{ "type": "string", "format": "uri" }`. Absolute, and asserted by the
  corpus test to sit on `igem.org`, `parts.igem.org` or `registry.igem.org`,
  matched on the parsed host rather than a string prefix so `eviligem.org` fails.
- `source_grade` — `{ "enum": ["registry", "team-wiki", "publication"] }`: which
  kind of public record the case was reconstructed from. It is deliberately not a
  confidence score; the strength of a claim about a case belongs in the case, not
  in a label about its source.

Both are optional, so the four illustrative cases and every stored case stay
valid and nothing is re-written. Enum membership and URI syntax are refused when
wrong, which is the error-path half of the fixture.

## Alternatives

- **Put provenance in `prior_art` instead of `metadata`.** Rejected: `prior_art`
  is evidence the *reconstruction* may use, not a statement about which record
  the case itself is drawn from; conflating them would let a case cite a paper it
  never used.
- **A free-text `notes` field.** Rejected: it cannot be asserted, and an
  unassertable provenance claim is decoration.
- **Require both fields on every case.** Rejected: it would invalidate the four
  illustrative cases and any stored replay case, a breaking change to buy a field
  four demo fixtures cannot honestly fill.

## Migration

None required, and this is the point of choosing optionality: no stored object
gains a key, no reader changes, `schema_version` is not bumped. A case written
before this record validates exactly as it did. The permission is additive; the
obligation lands on new real cases through the corpus test, not on the schema.

## Fixtures

`packages/core/test/replay-case-schema.test.ts` builds a real case with both
fields and asserts clean validation, then asserts the two refusals (an unknown
`source_grade`, a non-URI `url`), and asserts an untouched illustrative case still
validates. The sixteen cases themselves are blocked on sourcing — see the
2026-12-06 comment on `#192`: `parts.igem.org` answers an AWS WAF challenge
(`405`, `<title>Human Verification</title>`) and `api.igem.org` has no anonymous
route, so no page could be read to cite.
