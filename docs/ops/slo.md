# Service objectives

Numbers a running `latent serve` is judged by, and how to read them. The
targets are deliberately modest: this is a single-process local server, and an
objective that a laptop can meet is more useful than one only a cluster can.

| Objective | Target | Where it comes from |
|---|---|---|
| Availability (non-5xx share) | ≥ 99.5 % | `http_requests_total` |
| Error rate (4xx + 5xx) | ≤ 0.5 % | `http_requests_total` |
| Latency p95 | ≤ 2500 ms | `http_request_duration_ms` buckets |
| Model spend | ≤ ¥200 / day | `model_usage` rows for the UTC day |

## Reading the current values

```
latent ops slo                       # JSON, against http://127.0.0.1:4310
latent ops slo --url http://host:4310 --json
```

`--url` is a **base** URL: both forms above and `--url http://host:4310/metrics`
reach the same exposition. `LATENT_PORT` is the default when the flag is absent.
A dead endpoint is `UNREACHABLE` (exit `1`) with the URL in the message — it is
never reported as a reading, because a zeroed report looks like a healthy
service and a timeout is not a syntax error.

The command scrapes `GET /metrics` from the server and reads the day's
`model_usage` rows from the local store. It prints:

- `requests` — requests counted, `/metrics` scrapes excluded;
- `availability` — `1 − 5xx/requests`, `null` when nothing was served;
- `error_rate` — `(4xx + 5xx)/requests`, `null` when nothing was served;
- `p95_ms` — the smallest histogram bucket covering the 95th percentile of the
  slowest route, `null` when that percentile is past the last finite bucket
  (2500 ms) — an outlier above the ceiling is not reported as the ceiling;
- `cost_cny` — spend for the UTC day, from `model_usage`;
- `targets` — the four values from the table above.

`null` means "not measured", never "perfect": a fresh server has no requests,
and reporting `availability: 1` there would make the first scrape the best one
the service ever has.

## Scrape by hand

```
curl -s http://127.0.0.1:4310/metrics | grep -E '^http_requests_total|^http_request_duration_ms_count'
```

## What the numbers do not cover

- No alert delivery: this file states the thresholds; nothing pages.
- No cross-process aggregation: counters are per process. Restarting the
  server resets them, so a long window is a sum over scrapes kept elsewhere.
- `jobs_total` is not exposed. The server starts no job runner — the only job
  boundary in the codebase is the runtime adapter, which the server does not
  construct — so a `jobs_total` series would read zero forever and look like
  health. It arrives with the first in-process job runner.
