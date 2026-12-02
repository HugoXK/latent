# Model replay fixtures

`LATENT_MODEL_REPLAY=1` runs the model adapter without a provider. The request key
is a SHA-256 over `model`, `temperature`, `messages` and `response_format`; it is
the **file name**, not a field in the JSON, so a fixture never repeats a
high-entropy hash. The messages are hashed, never stored. A missing fixture is a
`ModelReplayError` (`REPLAY_FIXTURE_MISSING`), never a network fallback.

```sh
LATENT_RECONSTRUCTOR=model \
LATENT_MODEL_REPLAY=1 \
LATENT_MODEL_REPLAY_DIR=data/model-replay \
LATENT_MODEL_NAME=<model> \
LATENT_MODEL_TEMPERATURE=0 \
LATENT_MODEL_SEED=7 \
pnpm latent develop <fragment-id>
```

`LATENT_MODEL_SEED` pins the sampling seed (#180). A fixture records the seed it
was made with, and a replay under a different seed is refused
(`MODEL_REPLAY_MISMATCH`) rather than answered with the old output — with an
unpinned seed every run draws a new one, so a replay needs the seed pinned on
both sides.

A fixture recorded without a `baseUrl` gets `base_url_host: "unknown"`, and a
replay treats `"unknown"` as "no identity was recorded" rather than comparing it:
such a fixture still checks the model, the temperature and the seed, but it
**cannot** detect that the endpoint changed. Pass the URL when recording if that
check matters.

A private fragment is refused in replay: nothing leaves the machine, but a
fixture file name is a fingerprint of the request, so private content is never
recorded.

## Offline is not the same as safe to commit

The file name is a deterministic hash of the request messages, so it is a stable
content fingerprint of the fragment, not an anonymous id. A fixture recorded from
a private fragment would therefore join that idea to a public git history forever,
even though replay never touches the network.

The rules:

- **Replay of a private fragment still needs the explicit opt-in.** The replay
  branch uses `LATENT_MODEL_SEND_PRIVATE=true` exactly like the live branch; the
  default is deny.
- **A private fragment is never recorded under `data/`.** `writeModelReplayFixture`
  refuses `privacy: "private"` when the target directory resolves inside the
  repository's committed `data/` tree, even with `allowPrivate: true`.
- **A committed fixture must be redacted.** An unredacted write under `data/` is
  refused (`REPLAY_UNREDACTED_IN_COMMITTED_PATH`); pass `redact` with every string
  that must not be stored.
- **Private content outside `data/` needs a per-call opt-in.** `allowPrivate: true`
  on the call is the only way to record it, and only into a scratch directory.
- **`privacy` defaults to `"private"`.** A caller must say `privacy: "public"` to
  record public content, so forgetting a flag fails closed.

## Fixture format

```json
{
  "model": "replay-model",
  "temperature": 0,
  "redacted": true,
  "provider": {
    "name": "openai-compatible",
    "base_url_host": "api.example.test",
    "model": "replay-model",
    "temperature": 0,
    "seed": 7
  },
  "response": {
    "choices": [{ "message": { "content": "..." } }]
  }
}
```

`provider` is the identity the answer came from: the adapter family, the
endpoint **host** (never the URL, its query string or the key), the model, the
temperature and the seed. A fixture written before #180 has no such block and
still replays; a fixture that has one is checked field by field, and a recorded
`"unknown"` host or a `null` seed means "not recorded", not a value to match.

`response` is the raw OpenAI-compatible envelope. The request messages are not
stored.

## Record

Use `writeModelReplayFixture({ dir, requestBody, response, redact, privacy, allowPrivate, baseUrl, providerName })`
from [`packages/adapters/src/model-reconstructor.ts`](../../packages/adapters/src/model-reconstructor.ts).
It computes the key, replaces every string in `redact` with `[redacted]`, and
writes `<key>.json` only after the privacy and committed-path checks pass. A CLI
is not shipped yet.

## Sample

No fixture is committed. `data/model-replay/` holds local, untracked fixtures for
public content only; recording a private fragment is refused by the adapter.
