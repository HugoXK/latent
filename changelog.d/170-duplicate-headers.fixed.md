- `POST /v1/fragments` and `POST /v1/ideas` answer `400
  INVALID_IDEMPOTENCY_KEY` when a request carries more than one
  `Idempotency-Key` header. Node joins duplicate header lines with `", "`, so the
  old code stored a key that matched neither value, and a retry that sent the
  header once was a different key that wrote a second resource.
