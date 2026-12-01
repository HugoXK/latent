/**
 * Render `docs/invariants.md` from the ledger.
 *
 * The ledger is the single source of truth: `pnpm check` compares the generated
 * document byte for byte, so this script is the only way to change the table.
 *
 *   node --import tsx scripts/render-invariants.ts          # write
 *   node --import tsx scripts/render-invariants.ts --check  # compare only
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  INVARIANTS,
  renderInvariantsDoc,
} from "../packages/core/test/support/invariants.js";

const target = fileURLToPath(new URL("../docs/invariants.md", import.meta.url));
const generated = renderInvariantsDoc(INVARIANTS);

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(target, "utf8");
  } catch {
    current = "";
  }
  if (current !== generated) {
    console.error(
      `${target} is out of date; run \`node --import tsx scripts/render-invariants.ts\``,
    );
    process.exit(1);
  }
} else {
  writeFileSync(target, generated);
}
