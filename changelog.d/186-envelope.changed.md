cli: one JSON envelope and one exit-code table (#186)

Output had 19 hand-built payloads and eight `process.exit` numbers guessed from
the exception type. Every command now answers one success envelope
(`{ok, command, data}`) and one failure envelope
(`{ok:false, command, error:{code, message, details?}}` on stderr with an empty
stdout); the three document commands (`brief`, `spec`, `ledger export`) still
print their document, and `--json` asks for the envelope instead. The codes map
to exit statuses through a single `EXIT_BY_CODE` table (`2` not found, `3`
blocked), so a refusal is `FRAGMENT_IN_USE`, `INVALID_REPLAY_CASE`,
`CONSTRAINT_BLOCKED`, `SPEC_BLOCKED` or `BRIEF_BLOCKED` instead of a payload
shaped like a result; `4` and `5` stay documented as planned (#164, #179).
`HELP` and `docs/api.md` carry the exit-code table and the per-command
`--json` rows, and `apps/cli/test/cli.test.ts` pins every command in `HELP`.
