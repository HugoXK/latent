# 0039 — State and its event commit together, and the outbox is delivery bookkeeping

- Status: accepted (T2: `MIGRATIONS` entry, `user_version` 4 → 5)
- Date: 2026-12-02
- Issue: #159
- Note on numbering: `0038` is reserved for `#200`; this card takes `0039` so the
  two migrations cannot collide.

## Context

`packages/store/src/index.ts` had exactly two transactions before this change:
`#migrate()` and `deleteFragment()`. Every other multi-step write autocommitted
each row. The multi-step writes themselves live in
`packages/core/src/application.ts`, not in the store: `develop()` writes an idea,
its claims, its gates, its constraint state, its edges and one `idea.developed`
event; `compileBrief()` writes claims, the brief, the idea and `brief.compiled`.
A throw in the middle leaves "state saved, event missing" — an audit hole, and
for a system whose premise is "auditable", a correctness bug rather than a
cosmetic one.

The naive fix — wrap the whole use case, awaits included — is worse than the bug.
`BEGIN IMMEDIATE` takes the SQLite write lock, and a model call or a verifier run
can take seconds; the second writer would then sit on `busy_timeout` and fail
with `SQLITE_BUSY`.

## Decision

1. **A primitive, not a convention.** `Store.transaction<T>(fn: () => T & Sync<T>): T`
   opens `BEGIN IMMEDIATE`, commits only on a clean return, and on a throw rolls
   back and rethrows the *same* error instance. Nesting throws `STORE_TX_NESTED`
   instead of silently opening a second transaction; the outer transaction stays
   usable after the rejected inner call.
2. **The callback must be synchronous, and that is enforced in three places.**
   First, the callback *shape* is refused before `BEGIN`: an `async` function
   (and an async generator) suspends at its first `await`, so a check made after
   the callback ran would roll back an empty transaction and let the continuation
   autocommit its writes outside the lock — the exact hole this card closes. A
   plain generator is refused there too, because its body has not run when the
   callback returns. Second, `Sync<T>` in the signature makes a pending return a
   `tsc` error for TypeScript callers. Third, the returned value is tested for a
   `then` method after the return and refused with `STORE_TX_ASYNC`, which is the
   net for plain-JS callers; it reads the duck type rather than `instanceof
   Promise`, so a custom thenable cannot slip through. Work that such a callback
   already scheduled is not cancellable, and the contract says so.
3. **Only the block after the last `await` goes inside.** The call sites that
   adopt this shape are `develop`, `decideGate` and `compileBrief`, and they
   ship with `#314` (merge order: this PR, then `#314`), with the bulk
   `decideGates` adopting it in `#315`; the reconstructor and verifier calls
   stay outside the transaction.
4. **The outbox records delivery, not truth.** The event remains the only record
   of what happened, in `events`. An `outbox` row says "this event still has to
   be delivered". `enqueueOutbox()` runs inside the same transaction as the state
   write, so a state row cannot commit without its delivery row, and it carries
   the event's own `data` object as the payload, so a consumer that delivers from
   the outbox sends exactly what the audit row records.
5. **Delivery is at-least-once, not at-most-once.** `drainOutbox()` hands out
   undelivered rows **without** marking them; `ackOutbox(ids)` marks them
   delivered in its own transaction, after the caller's delivery succeeded. The
   earlier shape marked inside the drain transaction, which meant a crash between
   `COMMIT` and the HTTP POST silently dropped the event forever — losing an
   audit-relevant event to avoid a duplicate is the wrong trade. A process that
   dies between drain and ack re-delivers, which is why the ack is a separate,
   explicit step.
6. **History is not backfilled.** Events written before the migration have no
   outbox row on purpose: their delivery already happened by definition, and
   replaying history into an outbox would re-deliver old work.
7. **One row per event.** The outbox row's primary key is the event id, so
   enqueuing the same event twice is a no-op instead of a second delivery.
8. **No worker in this card.** `drainOutbox` / `ackOutbox` are the seam; retry
   policy, backoff and the background process are out of scope here. Because
   `drainOutbox` does not mark, a caller that never acks drains the same rows
   again — visible, not silent.

## Migration note

`MIGRATIONS` gains a fifth entry (4 → 5) creating `outbox` and
`idx_outbox_pending`. `#migrate()` applies it in a transaction and sets
`user_version` to 5. Existing databases keep every `ideas` / `events` row; the
outbox starts empty. The fixture in `packages/store/test/transaction.test.ts`
recreates the v4 shape (`DROP TABLE outbox`, `PRAGMA user_version = 4`) and
asserts the upgrade.

The migration constant is registered at the end of `packages/store/src/index.ts`,
not beside the other schema strings: `docs/invariants.md` pins line numbers in
that file, and a constant inserted above them would move every pin for a change
that has nothing to do with those rules.

## Consequences

- A site that forgets `transaction()` is not forced to use it by the type system,
  only by review; the port makes the capability available and the tests pin the
  three sites that matter now. `capture`, `answerConstraint`,
  `decideAssumption(s)` and `decideGates` are the follow-up rather than a silent
  omission.
- `compileBrief` now rolls back its verified claims when a blocking constraint
  refuses the brief. That is the intent: a refused brief leaves no half-write.
- Every wrapped site also enqueues its event (`idea.developed`, `gate.decided`,
  `brief.compiled`); a wrapped write without a delivery row would be an
  inconsistency this card otherwise creates. The three wrapped call sites ship in
  `#314`, not in the store PR this record rides with.
- A caller that opens a transaction and awaits inside it deadlocks other writers
  until `busy_timeout`; the callback is refused before `BEGIN` when it is an
  `async` function, and after the return when it returns a thenable.

### Tier

T2 — a `MIGRATIONS` entry under `packages/store/src/index.ts` raises
`user_version` 4 → 5. Frozen paths: none touched — the ledger, the verifiers, the
gate engine and the promotion rule are unchanged; the transaction wrapper takes a
callback and passes no new argument to any of them. The call sites that adopt it
are `#314`'s diff, not this one. Owner
approval beyond this ADR's review is therefore not required.

## Alternatives rejected

- **`SAVEPOINT`-based nesting.** It would allow a nested call, but it also hides
  a caller that has lost track of whether it already holds the write lock. A
  typed refusal is easier to audit.
- **Wrapping the await.** Simplest to write and wrong under load; see Context.
- **Marking `delivered_at` inside the drain transaction.** At-most-once by
  construction, and it loses the event on a crash after `COMMIT`; see Decision 5.
- **Outbox as the event store.** It would duplicate the audit trail. The outbox
  is a queue that happens to live in the same database, nothing more.
