# 0075 — `dependency-review` is a required context on `main`

- Status: accepted
- Date: 2026-12-06
- Decision owner: Latent Dev Lead, on Owner authorisation recorded in #351
- Context issue: #351
- Risk tier: **T2**. It changes a required-check setting and adds a gate script;
  it does not touch the ledger, a verifier, the gate engine, the promotion rule or
  a schema, so no migration and no owner approval beyond #351's recorded one.

## Context

`dependency-review` runs in its own workflow with `fail-on-severity: high`, but it
was not a required context. `ci-ok` aggregates only the jobs in `ci.yml`, and a job
in another workflow never reaches `needs:`, so editing the aggregator cannot make
this check blocking. Branch protection required exactly `ci-ok`, `pr-lint` and
`review-gate`: a pull request that added a high-severity vulnerable dependency got
a red `dependency-review` and could still merge.

ADR 0031 is the precedent in the other direction: there, a different workflow's
signal was pulled into `ci-ok` through a `codeql-required` job that reads the
check-run. That route needs a polling job and a workflow change; #351's scope is
the settings layer, and the check already exists at the right name.

## Decision

1. **`dependency-review` joins the required contexts of `main`.** Required set,
   compared as a set: `ci-ok`, `pr-lint`, `review-gate`, `dependency-review`. The
   context string is the job's own name; renaming the job silently detaches the
   protection, so `--check` re-reads the live string.
2. **The write is a scripted, idempotent API call, not a click.**
   `.github/scripts/branch_protection.py --check` fails naming every missing
   context; `--apply` PATCHes only the union of what is present and what the card
   wants, so it never removes a context and a second run sends no write. It is run
   by hand with an admin token and never from CI, so no token reaches a workflow.
3. **The PATCH keeps the shape the read returned.** A required check reported by
   the GitHub Actions App is stored app-bound (`checks: [{context, app_id}]`).
   Sending the bare `contexts` shape against such a set answered HTTP 500 on this
   repository; sending `checks` with the existing `app_id` succeeds and keeps the
   binding, and the API then reports the same four names in `contexts`.
4. **`dependency-audit` stays out.** It is a separate, advisory scheduled scan;
   #351 does not widen to it.

## Alternatives

- **Move the job into `ci.yml` and extend `REQUIRED_JOBS`.** Rejected here: it
  changes the workflow, `ci_ok.py` and a frozen assertion together, turning a
  settings change into a larger code change with a migration of the shipped gate
  contract. Recorded in #351 as the out-of-scope alternative.
- **Read the check-run from `ci-ok` with a polling job (ADR 0031's route).** It
  works, but it duplicates a signal that branch protection can require directly and
  adds minutes of polling to every run.
- **Keep it advisory.** Rejected: the failure mode is a high-severity advisory
  merged into `main`, which no later check can undo.

## Consequences

- A pull request that introduces a high-severity advisory now cannot merge while
  `dependency-review` is red, even though the workflow is not part of `ci-ok`.
- If the workflow stops running (rename, paths filter, disabled workflow, deleted
  job) the required context stays absent and every pull request blocks. That is
  fail-closed by design; `--check` names the missing context in one command.
- The required set now lives in two places that must agree: the branch-protection
  setting and `REQUIRED_CONTEXTS` in `.github/scripts/branch_protection.py`.
  `--check` is the reconciliation command; nothing else reads the tuple.

## Risk and rollback

The change only adds a required context; it weakens no existing control and
removes no permission or pin. Rollback is one PATCH removing
`dependency-review` from the required checks (the script's union does not remove
it, so the rollback is an explicit API call, not a script flag), followed by one
commit that drops the context from `REQUIRED_CONTEXTS`; the check itself keeps
running and reporting.

## Reconsider when

- The job is renamed or the workflow gains a `paths:` filter, which would leave a
  required context that never reports.
- A second required check is added from another workflow, at which point the
  expected set should probably be read from one repository file instead of a
  Python tuple.
