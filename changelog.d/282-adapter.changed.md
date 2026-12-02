adapters: expose the prompt as named fields, and preview the exact bytes a send would carry

`buildPrompt` used to return one concatenated string, so nothing could name the
sections of a model request or show which bytes came from where. It now exports
`PROMPT_FIELDS` and `buildPromptLayout`, which return the same text the real
call sends (`user` stays byte-identical to `messages[1].content`) plus a
`fields[]` list of `name` / `included` / `bytes` (UTF-8). `ModelReconstructor`
gains `preview(input, { exclude })`, which builds that layout without sending
anything, and shares its private-fragment refusal with the real call through one
helper instead of relying on two paths staying in step. Dropping a field with
`--exclude` removes its section and its separator, with no blank placeholder.

The preview cannot bypass the private-fragment refusal: without
`LATENT_MODEL_SEND_PRIVATE=true` a private fragment fails with
`PRIVATE_FRAGMENT_BLOCKED` and no payload is printed. Redaction is still #205's
work; the preview reports `redaction: "not implemented (#205)"` rather than
implying otherwise.
