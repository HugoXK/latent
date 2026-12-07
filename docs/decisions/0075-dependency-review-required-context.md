# 0075 — reading the required contexts of `main` honestly

- Status: accepted
- Date: 2026-12-06
- Decision owner: Latent Dev Lead, on Owner authorisation recorded in #351
- Context issue: #351
- Risk tier: **T2**. It adds a gate script and records how a required-check setting is
  read; it does not touch the ledger, a verifier, the gate engine, the promotion rule
  or a schema, so no migration and no owner approval beyond #351's recorded one.

## Context

`dependency-review` runs in its own workflow with `fail-on-severity: high`. `ci-ok`
aggregates only the jobs in `ci.yml`, and a job in another workflow never reaches
`needs:`, so editing the aggregator cannot make this check blocking. A required status
check is the only place the requirement can live — and #351 was filed because the
required set was read as `ci-ok`, `pr-lint`, `review-gate` only.

**The read is the finding.** Two mechanisms can require a context, and both apply at
once: the classic branch protection and every active ruleset with a
`required_status_checks` rule. On 2026-12-06 the same endpoint answered two ways to two
identities:

- with a reviewer token, `GET /repos/HugoXK/latent/branches/main/protection` answers
  `404 Not Found`;
- with an admin token, the same path returns `200`, and
  `required_status_checks.contexts` is `["ci-ok", "pr-lint", "review-gate",
  "dependency-review"]`, with the four `checks` entries all bound to app `15368` and
  `enforce_admins: true`.

`GET /repos/HugoXK/latent/rules/branches/main` adds one more rule, from
`ruleset 28843014` (`chief-merge-fence-20261206`, active):
`required_status_checks = [{"context": "chief-merge-authorization"}]`.

Three consequences follow, and this ADR records them rather than resolving them by
assumption:

1. **A 404 cannot be read as "absent".** GitHub answers 404 both when the setting does
   not exist and when the token cannot see it. Any script that turns 404 into "missing"
   reports a state it did not observe.
2. **The effective set is a union.** An admin read on 2026-12-06 shows the four contexts
   live in the classic setting and the fence context live in the ruleset; the honest
   report names both sources.
3. **One required context has no producer.** `chief-merge-authorization` is required
   and no workflow produces it: it is signed by hand during the freeze window. A
   required context that nothing produces is unfalsifiable, which is worse than a
   missing one. Retiring or owning that ruleset belongs to whoever created it; it is
   recorded here, not changed here.

Whether `dependency-review` was absent when #351 was filed or was already present and
hidden by the 404 is not something this record can settle. What it can settle is the
read: the script must show its source, and must refuse to conclude absence from a 404.

ADR 0031 is the precedent in the other direction: a different workflow's signal was
pulled into `ci-ok` through a `codeql-required` job that reads the check-run. That route
needs a polling job and a workflow change; #351's scope is the settings layer, and the
check already exists at the right name.

## Decision

1. **The expected set is `ci-ok`, `pr-lint`, `review-gate`, `dependency-review`.**
   Compared as a set over the union of both mechanisms. The context string is the job's
   own name; renaming the job silently detaches the protection, so `--check` re-reads
   the live strings instead of trusting this list.
2. **`--check` reads both sources and names each one.**
   `.github/scripts/branch_protection.py --check` reads the classic protection object and
   `rules/branches/main`, prints the count per source (`classic branch protection: 4
   required context(s)`, `ruleset 28843014: 1 required context(s)`), unions them, and
   names every missing context with rc 1. It is run by hand with an admin token and never
   from CI, so no token reaches a workflow.
3. **An unreadable source is rc 2, not "absent".** A 404 from the classic endpoint prints
   `unreadable` with the reason that GitHub answers it both for an absent setting and for
   a token that cannot read it. The script never subtracts an unread source from the
   comparison and never prints `ok` from a partial read.
4. **The write is deferred, with its shape recorded.** `--apply` writes nothing and says
   so (rc 3), naming the sources it read: changing what may merge is a decision, not a
   script side effect. When a later card writes the set, it must keep the shape the read
   returned — an App-reported check is stored app-bound (`checks: [{context, app_id}]`),
   and the bare `contexts` shape against such a set answered HTTP 500 here. Without a
   single app for a new context the write must refuse rather than guess; that is a
   finding for the next author, not a silent fallback.
5. **`dependency-audit` stays out.** It is a separate, advisory scheduled scan; #351 does
   not widen to it.

## Alternatives

- **Read only the ruleset, because it is "the mechanism that actually protects the
  branch".** Rejected: the admin read shows four contexts in the classic setting that the
  ruleset does not carry. Reading one source reports a set that is not the effective one,
  and it is exactly the read that produced the 404 conclusion this ADR corrects.
- **Read only the classic setting.** Rejected for the symmetric reason: the fence context
  is a real rule and a report that omits it hides the reason merges block.
- **Treat 404 as absent and exit 0 on the ruleset alone.** Rejected: it converts a
  permission error into a green report.
- **Move the job into `ci.yml` and extend `REQUIRED_JOBS`.** Out of scope here: it changes
  the workflow, `ci_ok.py` and a frozen assertion together. Recorded in #351 as the
  alternative route.
- **Keep `dependency-review` advisory.** Rejected: the failure mode is a high-severity
  advisory merged into `main`, which no later check can undo.

## Consequences

- A pull request that introduces a high-severity advisory cannot merge while
  `dependency-review` is red, provided the context is in one of the two live sources;
  `--check` names the missing context in one command when it is not.
- If the workflow stops running (rename, `paths:` filter, disabled workflow, deleted
  job) the required context stays absent and every pull request blocks. That is
  fail-closed by design.
- The reconciliation command requires an admin token. That is deliberate — the setting is
  not readable otherwise — and it means a reviewer cannot run it; reviewer reads must be
  reported as unreadable, not as absence.
- `REQUIRED_CONTEXTS` in `.github/scripts/branch_protection.py` is the expected side;
  `--check` is the reconciliation command; nothing else reads the tuple.
- **Recorded, not fixed here:** `chief-merge-authorization` is required and produced by no
  workflow. Until the fence ruleset is retired, a merge needs a hand-signed context or a
  ruleset edit, and neither is this script's action.

## Risk and rollback

Reading the live set is side-effect free: nothing here changes what may merge, and no
token enters CI. There is nothing to roll back, because no write path exists. If the
script proves wrong, dropping the file and this ADR restores the previous state; the
branch-protection setting itself is untouched by this change.

## Reconsider when

- The fence ruleset is retired or edited, which changes the union `--check` reports.
- The job is renamed or the workflow gains a `paths:` filter, which would leave a
  required context that never reports.
- A second required check is added from another workflow, at which point the expected set
  should probably be read from one repository file instead of a Python tuple.
