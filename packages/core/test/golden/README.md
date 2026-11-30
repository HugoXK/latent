# Brief export goldens

`brief.fixture.json` is a real `compileBrief` output; the other three files are
that `Brief` exported by `exportBriefJson`, `exportBriefHtml` and
`renderBriefMarkdown`. `exporters-golden.test.ts` recompiles the input, so a
fixture that drifts from the compiler fails instead of being silently accepted.

Never hand-edit these files. Regenerate all four with:

```sh
UPDATE_GOLDEN=1 node --test packages/core/test/exporters-golden.test.ts
```

Then review the diff: a changed byte is a changed public export.
