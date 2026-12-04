# 0049 — Metrics, traces and logs without a telemetry stack

- Status: accepted
- Date: 2026-12-04
- Card: #205 (`#204` + `#205` share one branch)
- Supersedes: none

## Context

`#205` asks for four things an operator can assert: request/model/retrieval
counters, a p95, a trace id that survives from the HTTP request into the ledger,
and a log level with redaction. The server is one process on a laptop and the
only release artefact is a container; adding an OpenTelemetry collector or a
Prometheus server would add two services to a deployment that today has one.

## Decision

1. **Metrics are in-process and pulled.** `apps/server/src/metrics.ts` keeps
   counters and a millisecond histogram (50/100/250/500/1000/2500) in memory and
   renders Prometheus text at `GET /metrics`. No push, no client library. The
   endpoint is unauthenticated because it carries aggregates only, and a test
   puts a fragment body in the store and asserts the body never appears in the
   scrape. The scrape itself is excluded from `http_requests_total`, so a
   reading does not depend on how often it is read.
2. **p95 is a bucket bound, and `null` past the last bucket.** The 95th
   percentile is reported as the upper bound of the bucket that covers it. When
   the percentile falls past 2500 ms the answer is `null`: reporting 2500 would
   state a latency the service did not meet. The server's `p95()` applies it and
   has a test for the outlier case; the CLI reader (`computeSlo()`, `latent ops
   slo`) applies the same rule and ships in the stacked pull request named below.
3. **The trace id rides an `AsyncLocalStorage` and a store proxy.** The `onRequest`
   hook takes `x-request-id` when it matches `^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$`
   and generates one otherwise, echoes it in the response, and opens
   `runWithTrace` around the rest of the request, so every route that writes a
   ledger event is inside the context without wrapping itself. A proxy around `Store.appendEvent`
   merges `trace_id` into the event's `data` while a trace is open. Outside a
   request (the CLI) no id is invented: an event with a made-up trace is worse
   than one without.
4. **Log level from the environment, redaction by key.** `LATENT_LOG_LEVEL`
   accepts `debug|info|warn|error`, defaults to `info`, and an unknown value
   throws while the server is built. Redaction covers `authorization`, `cookie`,
   `x-api-key`, `apiKey`, `content`, `body`, `fragment`, `prompt` at the top
   level and one level down, censored as `[Redacted]`. Matching values such as
   `Bearer …` would only catch the shapes we happened to think of; a key is
   either sensitive or it is not.
5. **The CLI reader is a follow-up, in a stacked pull request.** `latent ops slo`
   and `docs/ops/slo.md` are not in this diff: after the size triage the CLI half
   moved to a stacked pull request based on this branch, and this record is the
   design it implements. The server endpoint and the p95 rule land here; the
   command that reads them does not exist on `main` until that pull request does.
6. **`jobs_total` is not exposed.** The card lists it, but this codebase has no
   in-process job runner — the only job boundary is the runtime adapter, which
   the server does not construct. A counter with no producer reads zero forever
   and looks like a healthy system. It ships with the first job runner.

## Consequences

- A restart resets the counters; a window longer than one process is a sum over
  scrapes kept by the operator.
- `p95_ms: null` needs a human to look at the histogram instead of a dashboard
  showing a number.
- The store proxy is one more thing between the application and SQLite; it is
  exercised by the trace test, which asserts every event of one `develop` shares
  the request's id.
- Cost is read from `model_usage`, so it covers calls the server did not make
  only insofar as they were recorded in the same store.

## Reconsider when

- More than one server process serves traffic: per-process counters stop being
  a service-level number, and a collector or a shared store becomes necessary.
- A job runner lands in the server: `jobs_total` gains a producer and this ADR
  is amended rather than silently contradicted.
