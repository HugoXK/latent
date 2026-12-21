- `GET /v1/fragments` and `GET /v1/ideas` return a real `next_cursor` (base64url of
  the last row's sort position and id) and answer `400 INVALID_QUERY` for a cursor
  that does not decode; the public routes are limited to 60 requests a minute per
  address (`429 RATE_LIMITED` with `Retry-After`); `/readyz` caches its counts for
  one second and answers `503 NOT_READY` when the store cannot be read.
