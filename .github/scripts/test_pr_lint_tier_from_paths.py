"""`#651`: a body cannot declare a tier lower than the paths the diff touches.

`docs/code-standards.md` §6 says the tier is "computed from the diff and the
touched paths, never from a label", but `pr_lint` read the body's checkbox and
nothing compared it to the files. `#639` merged declaring T0 with a `+9/-4` in
`apps/server/src/auth.ts`, and `#666` was open with T1 and the same file.

The table can only **raise** a declared tier: it never lowers one, and it never
decides a requirement directly, so `TIER_RE`, the single-tier check and the
T2/T3 rows keep reading one value. That keeps `docs/code-standards.md`'s "never
computes one from the diff" true in the sense that matters — there is still one
place that decides what the requirements are.

This file is head-only on purpose: `test_pr_lint.py` exists at the base branch
and test-integrity forbids editing a base test, so the new assertions live in a
module the gate runs because it does not exist at base.
"""

from __future__ import annotations

import os
import unittest

from pathlib import Path

from test_pr_lint import ADR, ADR_FILE, body, run

REPO_ROOT = Path(os.environ.get("REPO_ROOT") or Path(__file__).resolve().parents[2])

AUTH = {"filename": "apps/server/src/auth.ts", "status": "modified"}
SCHEMA = {"filename": "data/schemas/claim.json", "status": "modified"}
LEDGER = {"filename": "packages/core/src/ledger.ts", "status": "modified"}
UI = {"filename": "apps/cli/src/index.ts", "status": "modified"}
FRAGMENT = {"filename": "changelog.d/651.changed.md", "status": "added"}


class TheDeclaredTierCannotBeLowerThanThePaths(unittest.TestCase):
    def test_t0_for_an_auth_change_is_refused_and_names_the_path(self) -> None:
        code, out = run(body("T0"), files=[AUTH, FRAGMENT])
        self.assertEqual(code, 1, out)
        self.assertIn("apps/server/src/auth.ts needs T3", out)

    def test_t1_for_an_auth_change_is_refused(self) -> None:
        code, out = run(body("T1"), files=[AUTH, FRAGMENT])
        self.assertEqual(code, 1, out)
        self.assertIn("apps/server/src/auth.ts needs T3", out)

    def test_t0_for_a_schema_change_is_refused_and_asks_for_t2(self) -> None:
        code, out = run(body("T0"), files=[SCHEMA, FRAGMENT])
        self.assertEqual(code, 1, out)
        self.assertIn("data/schemas/ needs T2", out)

    def test_t0_for_the_ledger_is_refused(self) -> None:
        code, out = run(body("T0"), files=[LEDGER, FRAGMENT])
        self.assertEqual(code, 1, out)
        self.assertIn("packages/core/src/ledger.ts needs T2", out)

    def test_raising_also_applies_the_higher_tier_rows(self) -> None:
        # T0 with an ADR line is not enough once the paths say T3: the owner row
        # is owed as well, because the table raises the tier the rows read.
        code, out = run(body("T0", adr=ADR), files=[AUTH, FRAGMENT, ADR_FILE])
        self.assertEqual(code, 1, out)
        self.assertIn("apps/server/src/auth.ts needs T3", out)
        self.assertIn("a T3 pull request needs an owner approval line", out)


class TheTableOnlyRaises(unittest.TestCase):
    def test_a_declared_t3_is_never_lowered_or_blamed_on_a_path(self) -> None:
        code, out = run(body("T3", adr=ADR), files=[UI, FRAGMENT, ADR_FILE])
        self.assertEqual(code, 1, out)  # the owner row is still owed for T3
        self.assertNotIn("needs T", out)

    def test_a_path_outside_the_table_keeps_the_declared_tier(self) -> None:
        code, out = run(body("T2", adr=ADR), files=[UI, FRAGMENT, ADR_FILE])
        self.assertEqual(code, 0, out)
        self.assertNotIn("needs T", out)

    def test_the_table_only_lists_paths_that_exist_on_main(self) -> None:
        # A rename must break this test, not silently drop the check. The root
        # comes from REPO_ROOT because gate-tests.sh runs the base copies from a
        # flat temp directory (#670 review finding 1); the __file__ walk is only
        # the fallback for a local run from the checkout.
        for path in ("apps/server/src/auth.ts", "packages/core/src/ledger.ts", "data/schemas"):
            self.assertTrue(
                os.path.exists(REPO_ROOT / path),
                f"{path} is in pr_lint's tier table but no longer exists",
            )


if __name__ == "__main__":
    unittest.main()
