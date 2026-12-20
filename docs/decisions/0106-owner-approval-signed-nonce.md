# 0106 — An owner approval is a signed nonce bound to the head, the pull request and a counter

- Status: proposed (lands with the change it describes)
- Date: 2026-12-20
- Decision owner: Latent Dev 1 (allocation comment `7879463214`), required by
  Chief ruling `7821147450`
- Context issue: #663
- Risk: T3 (review gate; changes what counts as an owner approval)

## Context

`pr_lint` established an owner approval from a `- Owner approval: <comment id>`
line by fetching the comment and requiring (a) its author to be in `writers`
minus the bot seats, (b) its body to name the head sha, and (c) it not to be
edited (ADR 0070, 0080, 0088, 0091). The credential is therefore the shared
`HugoXK` login: anyone who can write with that login can mint an approval,
including the person who opened the pull request. The check also lacked
pull-request affinity and recency, and it could not distinguish an approval from
any other owner comment that happened to name the head. On 2026-12-10, four
comments in that shape were cited as owner rows (#663; recorded void in
`7809127452`). `HugoXK-bot` is a reviewer seat, but "the owner wrote it" was
never a second, non-shared identity.

The revisit trigger in ADR 0088 names this fix: if an immutable signature is
needed, mint a nonce in the approval comment and quote it from the pull request
body.

## Decision

### The interim rule (in force now)

Per Chief ruling `7821147450` (2026-12-19): **any owner-approval comment that
does not carry the Owner/Chief delegation citation and the exact 40-character head
SHA is void and must not be cited by any gate.** While the nonce below is not
operational, a T3 row uses the Chief-delegated route already used at #680 and
#683: the Chief posts the Owner approval at the exact head naming the PASS and
Security CLEAR ids, the pull request body cites that comment and its timestamp,
and the checks are rerun at the same head. The four forged rows from 2026-12-10
remain void, and historical owner rows stay untrusted; #663's sweep is comment `7809127452`. The scope is #663's fix pull
request and its acceptance criteria; it does not block a T3 merge whose row is
issued under the Owner's 2026-12-01 09:36 CST delegation.

This record is the rule, not a new `pr_lint` predicate: the workflow checks out
the base copy of `.github/scripts/pr_lint.py`, and its frozen tests pin the login
rule. A row that lacks the citation or the exact 40-character head is void even if
the old gate accepts its shape.

### The durable recognition rule

When the base policy (`.github/agent/review-policy.json`) carries
`ownerApprovalNonce`, the login rule is replaced by a signed nonce. The policy
names the algorithm, a key id and an RSA public key (JWK `n`/`e`, at least 2048
bits); the private key is not in the repository. A valid approval comment carries
exactly one line

    Owner-approval-nonce: v1 keyId=<id> head=<40 hex> pr=<number> counter=<n> sig=<base64url>

and the signature is RSASSA-PKCS1-v1_5 with SHA-256 over

    latent-owner-approval-nonce-v1
    repo=HugoXK/latent
    head=<40 hex>
    pr=<number>
    counter=<n>

The cited comment must be unedited and on the pull request. The gate requires the
key id to be the configured one, the head to be the current head, the pull
request number to be the current pull request, the signature to verify, and the
counter to be positive. The cited counter must be the newest among the valid
signed approvals on that pull request and must not be reused by a distinct signed
message for another head; an older cited counter is stale, and a reused counter
is refused. Any new commit changes the head and voids the approval.

The rule is a replacement, not an addition: once the key is configured, the login
author check is not also required. The key holder and the second, non-shared
identity that issues approvals are still an open decision; until they are named,
the verifier ships with the test-key interface only, and no production private
key or signer is added.

## Alternatives

- **HMAC with a shared gate secret.** Rejected: the gate would hold the forging
  secret, so a compromised workflow or a reader of the secret could mint an
  approval. A signature verified with a public key does not put the credential in
  the gate.
- **Require the owner login and a nonce.** Rejected: it keeps the shared-login
  defect, and the signature is the credential; a second identity that is not in
  `writers` would still be refused for the wrong reason.
- **Ed25519.** Viable, but the gate would need a new dependency; RSASSA-PKCS1-v1_5
  with SHA-256 verifies with the standard library the gate already imports.
- **Store the counter in the repository.** Rejected: it would need a writer and a
  merge to advance the counter, and a reverted or branched file could go
  backwards. The pull request's comment history is the record the gate already
  reads; a fixed page cap fails closed rather than silently dropping an approval.
- **Put the nonce only in the pull request body.** The approval row quotes a
  comment id, so the signed text belongs in the comment the gate fetches. The
  body may quote it, but it cannot be the only copy.

## Consequences

- A copied approval comment does not create a second use of its counter; the gate
  deduplicates by signature. Copying it after a new commit still fails on the
  head.
- Rotation is a base-policy change: a new key id and public key invalidate
  approvals signed by the retired key.
- Without an `ownerApprovalNonce` entry the interim login behavior remains, so the
  frozen tests and existing callers continue. Setting the entry to a malformed
  key fails closed with "malformed" instead of falling back.
- This pull request's own gates do not use the nonce: the workflow checks out the
  base policy, and its own row is issued by the Chief-delegated route. This record
  and the verifier land before a production key exists.
- Rollback is a revert of this change. The old gate ignores the nonce line and
  falls back to its login check; if the signer is not an owner login, the row
  becomes invalid.

## Risk and rollback

The gate gets stricter only when the base policy names a key. With no entry, the
old behavior is byte-for-byte the old rule (the frozen test suites are unchanged
and pass). With an entry, a bad key configuration refuses every T3 pull request
rather than opening the gate. To roll back, revert this change and remove the
policy entry together; do not remove the entry while this code is live unless the
login rule is intended again.

## Reconsider when

- The Chief/Owner names the key holder or the second identity; the signer and the
  production key then follow this interface, and a rotation ADR records the first
  key.
- More than one signing key must be valid at once; the field becomes a list and
  the verifier tries each id, which is a new decision.
- The comment page cap (30 pages of 100) is reached on a real pull request; the
  gate fails closed, and the record must move the counter to a bounded store
  rather than raise the cap silently.
