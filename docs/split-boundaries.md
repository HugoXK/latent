# Split boundaries

动到某个已登记区域的任何变更，先按该节的分面开 PR，并在 PR body 引用本节。

登记只记录边界与约定，不记录行数（行数会腐烂）。每一节对应一张 `[split]` 卡；下一次变更按分面拆开，各自 ≤ 800 有效行。

## #602 — source acquisition: port vs adapters/CLI

A 面（端口与纯规则）：`packages/core/src/source-acquisition.ts`, `packages/core/test/source-acquisition.test.ts`, `docs/decisions/0094-source-acquisition-port.md`, `packages/core/src/ports.ts`, `packages/core/src/claim-sources.ts`, `packages/core/src/generated/schemas.ts`, `data/schemas/claim.schema.json`, `data/fixtures/claim/valid.json`, `docs/architecture.md`, `packages/core/src/index.ts`

B1 面（适配器）：`packages/adapters/src/crossref-source.ts`, `packages/adapters/src/fixture-source.ts`, `packages/adapters/src/index.ts`, `packages/adapters/test/crossref-source.test.ts`, `packages/adapters/test/fixture-source.test.ts`, `data/sources/fixtures/igem-readout.json`

B2 面（CLI 与文档）：`apps/cli/src/index.ts`, `apps/cli/test/cli.test.ts`, `docs/api.md`, `docs/security.md`, `changelog.d/573.added.md`

共享文件：`packages/core/src/index.ts` 属 A（B 面不得加 export）；`data/schemas/claim.schema.json` 属 A（B 面不得改 schema —— 适配器返回的 `content_hash` 必须满足 A 已定的字段，改字段就是 A 的 bug，回 A 修）。

- 每个 PR 的 body 写 `Refs #573`。
- 每个 PR 的 body 写 `Split of #602: side A|B1|B2`。
- B1 面在本卡里就是 side B1（适配器）；B2 是 CLI 与文档。
- 禁止 `Fixes`/`Closes`（防止误关 `#573`）；每片 ≤ 800 有效行。

## #591 — red team critic: module+test vs CLI

A 面（模块与其测试）：`packages/core/src/red-team.ts`, `packages/core/test/red-team.test.ts`, `docs/architecture.md`, `packages/core/src/index.ts`（A 面正好 800 行；再超就在 `packages/core/src/red-team.ts` 的 341 行切：发现规则 1–340 / 建议与渲染 341–443，测试按 describe 段跟走）

B 面（CLI 表面）：`apps/cli/src/index.ts`, `apps/cli/test/redteam.test.ts`, `apps/cli/test/cli.test.ts`, `docs/api.md`, `changelog.d/576.added.md`, `docs/decisions/0036-contradicted-claim-blocks-brief.md`（+1/−1 锚点）

无共享文件：`packages/core/src/index.ts` 属 A，`apps/cli/src/index.ts` 属 B —— 三个例外里唯一能零交集切开的。

`0036` 那一行归 B，按本卡 Product note（2026-12-09）的裁定：锚点随移动它的那次改动走，不提前。`#604` 的登记表也照这条规则写。

- 每个 PR 的 body 写 `Refs #576`。
- 每个 PR 的 body 写 `Split of #591: side A|B`；禁止 `Fixes`/`Closes`；每片 ≤ 800 有效行。
- 两条不变量（动这个区域前先核）：`git grep -n "\.decide(" packages/core/src/red-team.ts` 为空（批评者只提议）；批评者规则必须有确定性反例，同一输入两次输出逐字节相同。

## #586 — read-only jobs view: store vs API

A 面（存储与主体类型）：`packages/store/src/index.ts`（纯读投影：不写、不改 `schema_version`）、`packages/core/src/principal.ts`（`jobs:read` 类型位）、`packages/core/test/principal.test.ts`

B 面（API 表面）：`apps/server/test/jobs.test.ts`, `openapi/latent.openapi.json`（生成物，不手改）, `apps/server/src/index.ts`, `docs/decisions/0096-read-only-jobs-view.md`, `docs/api.md`, `packages/client/src/index.ts`, `packages/client/test/client.test.ts`, `docs/security.md`, `apps/server/src/auth.ts`（`ROUTE_SCOPES`）, `changelog.d/575.added.md`, `docs/decisions/0036-contradicted-claim-blocks-brief.md`、`docs/decisions/0046-verifier-ensemble.md`、`docs/decisions/0054-api-idempotency-and-paging.md`、`docs/decisions/0086-auth-token-containment.md`（被 `docs/api.md` 插入挪动的锚点，随 B 走）

B 面 788 行只剩 12 行余量：再要加字段/参数就按 B1（路由与鉴权 370）/B2（契约与文档 418）切；若 A 独立不成片，退路是只按 B1/B2 切、A 的 84 行并入 B1（454）。

无共享文件：`packages/store/**`、`packages/core/src/principal.ts` 属 A；`apps/server/**`、`packages/client/**`、`openapi/**` 属 B。

- 每个 PR 的 body 写 `Refs #575`。
- 每个 PR 的 body 写 `Split of #586: side A|B`；禁止 `Fixes`/`Closes`。
- 不变量：A 必须纯读 —— `git grep -nE "INSERT|UPDATE|DELETE|CREATE TABLE" packages/store/src/index.ts` 的命中数不得高于本文记录的基线；`openapi` 由生成器产出，手改生成物直接打回；`jobs:read` 是既有唯一 scope，不得复用它绕过 `ROUTE_SCOPES`。T3 片仍需 head SHA 上的 owner 批准 —— 拆分不减批准次数。
- baseline（2026-12-14 实测于 `3368c1ac3f`）：store 命中 96 次；`apps/server/src/auth.ts` 中 `jobs:read` 命中 2 次。

## #593 — restore drill: store vs CLI vs docs

合并：`bc2d95ad` @ 2026-12-09T17:19:12Z，+880/−25，10 文件。
建卡时读数 844 / 11 文件（head `3cf5d561`）；合并后实测 905 行。

store 半：`packages/store/src/index.ts` 的 `restoreDrill` / `RestoreDrillError` / `BACKUP_NOT_FOUND` / `BACKUP_INTEGRITY_FAILED` / `BACKUP_SCHEMA_TOO_NEW` / `BACKUP_RESTORE_MISMATCH` / `ENC_KEY_MISMATCH`，临时目录与 finally 清理；`packages/store/test/restore-drill.test.ts` 同卡。不引用 `apps/cli`。

CLI 半：argv/flag 白名单（`"ops restore-drill": ["db","backup"]`）、help 两行、`CliCode` 的 5 个 code 与退出码映射（2/1）、`case "ops"` 的 restore-drill 分支、`RestoreDrillError` 的 plain 映射；`apps/cli/test/restore-drill.test.ts` 与 `apps/cli/test/cli.test.ts` 的 drill 段同卡。只 import `{ restoreDrill, RestoreDrillError }`，不复制实现。

docs 半：`docs/ops/restore-drill.md` 整篇（可独立成 T0 文档 PR）；`docs/api.md`、`docs/security.md` 里引用 `packages/store/src/index.ts` 行号的行，跟着它引用的那一半。

**一条值得记住的教训**：docs 半单独摘出来并不便宜 —— `docs/security.md` 里指向 `docs/ops/restore-drill.md` 的链接是该文件的唯一引用点，单独删文档会让 CI 的 `Check local links`（扫 `**/*.md`）变红。所以 docs 半随最后一块走，或者作为独立 T0 PR 与它同时合并。

body 约定：`Part of #593`；一个子 PR 一个目标；跨半必须在 body 说明为什么无法拆，否则打回重切。
