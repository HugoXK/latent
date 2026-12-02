Adopt `Store.transaction` in the application write paths (`develop`,
`decideGates`, `compileBrief`). Each state write and its event now commit or roll
back together, and `claims.verified` gets the outbox row the other two always had:
before this change `compileBrief` wrote the event but enqueued no delivery row for
it, so a consumer draining the outbox never learned the claims were verified.
