docs, cli(test): pin the envelope for every command (#186)

`docs/api.md` described the `--json` contract command by command, and the
envelope work changed all of them at once, so the document is rewritten around
the single shape: one table of the commands that answer JSON, the exit-code
table, and the refusal codes with the exact stderr text each one produces. The
new tests make that document enforceable rather than descriptive: *every command
answers the same envelope, and a refusal is one too* walks every row,
*envelope: every command in HELP is covered* fails when a command ships without
a pin, and *the `--json` table lists exactly the commands the envelope test pins
(#280)* fails when the table and the pin set disagree in either direction.

The twelve `implemented |` pins in the table were re-measured against this head
(`apps/cli/src/index.ts:518/573/685/987/994/810/856/752/1005`,
`apps/cli/test/cli.test.ts:647`, `apps/server/test/openapi.test.ts:150/118`);
against the base this head sits on, `main@d15c374`, all twelve pointed at an
unrelated line — the nine CLI pins had drifted with the parent,
`apps/cli/test/cli.test.ts:496` named an unrelated assertion, and the two
`apps/server/test/openapi.test.ts` pins (`:108`/`:124`) had been stale since
`#280`.
