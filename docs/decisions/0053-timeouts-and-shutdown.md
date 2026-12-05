# 0053 — A refusal has one shape, a request has a deadline, and a signal has an exit

- Status: accepted
- Date: 2026-12-05
- Card: `#169`

## Context

The server answered five different ways. A body that was not JSON came back as
Fastify's plain-text parser error, an oversized body as its own `413`, a
wrong-typed field as a handler exception, an unknown fault as whatever Fastify's
default made of it, and none of those carried an `error.code`. The CLI reads
`error.code` to decide its exit status, so an unclassifiable answer became `INTERNAL`
and `exit 1` — a caller could not tell "you sent a bug" from "the server broke".

Two lifecycle promises were also missing. Nothing bounded how long a handler could
run, so a stuck model call kept the socket until the client gave up. And nothing
handled `SIGTERM`, so a deploy killed the process with a SQLite write in flight.

## Decision

1. **One envelope, one classifier.** `classifyError` in `apps/server/src/errors.ts`
   maps a Fastify parser error, a validation error, and an HTTP status to
   `{status, code, message, details}`; anything it does not name becomes `500
   INTERNAL` with the message `internal error`, never the original text. The table
   is in `docs/api.md` because the caller's switch is built from it.
2. **Schemas validate, they do not repair.** Every `POST` route declares a body
   schema, and `coerceTypes` is off: `{"minScore": true}` and `{"query": 42}` stay
   400s with the handler's own code, rather than being coerced into a valid request
   that then fails somewhere less clear. Where a handler already produces a named
   refusal, the schema is deliberately thin and lets the handler name it.
3. **A handler has a deadline.** Node's `requestTimeout` bounds how long a client
   may take to send a request, not how long a handler may take to answer; an
   `onRequest` hook enforces the second at 10 seconds and answers `408
   REQUEST_TIMEOUT` in the same envelope. The socket ceilings — 5 s to send, 1000
   requests per keep-alive socket — are Fastify's, and `requestIdHeader:
   x-request-id` keeps a caller's correlation id.
4. **A signal is an orderly exit.** `SIGTERM`/`SIGINT` close the listener, let the
   in-flight request finish, close the store and `exit 0`. A second signal is
   ignored rather than racing the first.

## Consequences

- A new route must declare a body schema and throw a `BiosafetyError`-style named
  refusal or an `Error`; the envelope is not per-route anymore. The test that
  counts `app.post(` against `schema: {` is what keeps that true.
- The 10-second deadline is the handler's, so a legitimately long compile that
  needs more than ten seconds must move to a job (the state machine in `#184` is
  where that belongs) rather than raising the ceiling.
- A process killed with `SIGKILL` still loses an in-flight write; this decision
  covers the signal a deploy actually sends.

## Alternatives

- **One generic 500 with the original message.** Simplest, and what the server did
  by accident. Rejected: the message is the only place a caller learns whether to
  fix its request or retry, and a stack-adjacent string is not an interface.
- **Per-route error bodies.** Every handler writes its own shape. Rejected: nine
  codes is a switch the CLI can build once; nine shapes is a switch per route.
- **Raise the handler ceiling instead of a deadline.** A stuck model call is still
  stuck. The deadline is not a performance knob, it is a bound on how long a socket
  and a store write can be held.
- **`process.exit` on signal.** Faster, and it truncates the response the caller is
  waiting for. The test that distinguishes the two is in this diff.

## Risk and rollback

- The deadline answers 408 but does not cancel the handler; a compile that outlives
  it keeps running and could still write after the store closes during shutdown.
  The mitigation today is the ten-second ceiling and the job state machine
  (`#184`) for anything longer; a real cancellation token is a follow-up.
- Rollback is one revert: the classifier, the hook and the signal handlers are
  additive, and the socket knobs are Fastify options that accept 0 to disable.

## Reconsider when

- A legitimate request needs more than ten seconds: move it to a job rather than
  raising the ceiling, and record that here.
- A hosted, multi-tenant deployment arrives: `x-request-id` becomes untrusted input
  and the 500 message must not be the only thing kept off the wire.
- A malformed URL is mapped into the envelope, which removes the exception this
  record lists.

## Frozen paths

Not a frozen path: the ledger, the verifiers, the gate engine and the promotion
rule are untouched. The wire format is a contract, which is why this record exists
and why the table lives in `docs/api.md` rather than only in code.
