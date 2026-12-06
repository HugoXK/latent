- server: `GET /v1/ideas/{id}/audit` returns the event log verbatim and the claims
  with a span hash derived at read time (never stored), and the console gains an
  Audit tab over the same read surface; the OpenAPI path, the client method and
  `docs/api.md` follow. (#360)
