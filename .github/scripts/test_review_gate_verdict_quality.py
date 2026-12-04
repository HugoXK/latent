"""Unit tests for the verdict-quality rule inside the review gate.

The gate has always asked "is there a PASS at the tip?". #375 merged on a PASS
that named no file, no command and no answer to the review that preceded it, so
the gate now asks a second question: is that PASS a review anyone can check?
"""

from __future__ import annotations

import unittest
from unittest.mock import patch

import review_gate

GOOD = """Verdict: PASS at {head}

Diff review:
- `apps/cli/src/slo.ts:74-131` — the percentile is the smallest finite bucket.
- `docs/api.md:406` — the row matches the shape the binary prints.

Ran: `TMPDIR=/tmp pnpm check` -> `# tests 841 / # pass 841 / # fail 0`.
Not run: `docker build`.

Written-by: Latent Reviewer 1 (HugoXK-bot)
"""

MINIMAL = """Verdict: PASS at {head}

Diff review:
- `packages/store/src/index.ts:12` — one file is enough to be checkable.

Ran: `node --import tsx --test packages/store/test/store.test.ts` -> `# pass 7`.
"""


def body(text: str, head: str = "a" * 40) -> str:
    return text.replace("{head}", head)


class QualityTests(unittest.TestCase):
    def test_the_marker_line_may_carry_the_references(self) -> None:
        # The shape two merged PASSes used, and what `verdict-lint.sh` counts.
        text = (
            "Verdict: PASS at " + "a" * 40 + "\n\n"
            "Diff review: one file at `apps/cli/src/index.ts:12` and `apps/cli/src/slo.ts:40`.\n\n"
            "Ran: `TMPDIR=/tmp pnpm check` -> `# pass 841`.\n"
        )
        self.assertEqual(review_gate.verdict_quality_problems(text, 40, False), [])

    def test_build_files_count_as_references(self) -> None:
        text = body(MINIMAL).replace(
            "- `packages/store/src/index.ts:12` — one file is enough to be checkable.",
            "- `Dockerfile:3` — the base image is pinned.\n- `Makefile:12` — the target is new.",
        )
        self.assertEqual(review_gate.verdict_quality_problems(text, 20, False), [])

    def test_an_indented_ran_is_not_the_evidence(self) -> None:
        text = body(MINIMAL).replace(
            "Ran: `node --import tsx --test packages/store/test/store.test.ts` -> `# pass 7`.",
            "    Ran: `quoted from an earlier verdict`",
        )
        self.assertTrue(
            any("Ran:" in p for p in review_gate.verdict_quality_problems(text, 9, False))
        )

    def test_a_heading_form_of_diff_review_passes(self) -> None:
        text = body(GOOD).replace("Diff review:", "## Diff review")
        self.assertEqual(review_gate.verdict_quality_problems(text, 120, False), [])

    def test_a_bold_opener_is_not_a_section(self) -> None:
        text = body(GOOD).replace("Diff review:", "**Diff review:**")
        problems = review_gate.verdict_quality_problems(text, 120, False)
        self.assertTrue(any("Diff review:" in p for p in problems), problems)

    def test_a_numbered_diff_review_passes(self) -> None:
        self.assertEqual(review_gate.verdict_quality_problems(body(GOOD), 120, False), [])

    def test_missing_diff_review_is_rejected(self) -> None:
        problems = review_gate.verdict_quality_problems(
            body("Verdict: PASS at {head}\n\nRan: `pnpm check` -> green."), 40, False
        )
        self.assertTrue(any("Diff review:" in p for p in problems), problems)

    def test_one_file_reference_is_not_enough(self) -> None:
        text = body(MINIMAL).replace(
            "Diff review:\n- `packages/store/src/index.ts:12` — one file is enough to be checkable.\n",
            "Diff review:\n- `packages/store/src/index.ts:12` — only one.\n",
        )
        problems = review_gate.verdict_quality_problems(text, 9, False)
        self.assertTrue(any("two are required" in p for p in problems), problems)

    def test_the_same_reference_twice_counts_once(self) -> None:
        text = body(MINIMAL) + "- `packages/store/src/index.ts:12` — again.\n"
        problems = review_gate.verdict_quality_problems(text, 9, False)
        self.assertTrue(any("1 distinct" in p for p in problems), problems)

    def test_ran_without_a_backticked_command_is_rejected(self) -> None:
        text = body(GOOD).replace(
            "Ran: `TMPDIR=/tmp pnpm check` -> `# tests 841 / # pass 841 / # fail 0`.",
            "Ran: tests pass.",
        )
        self.assertTrue(
            any("Ran:" in p for p in review_gate.verdict_quality_problems(text, 120, False))
        )

    def test_pass_after_changes_requested_needs_addressed(self) -> None:
        problems = review_gate.verdict_quality_problems(body(GOOD), 120, True)
        self.assertTrue(any("Addressed:" in p for p in problems), problems)

    def test_addressed_section_satisfies_it(self) -> None:
        text = body(GOOD).replace("Diff review:", "Addressed: B1 — the row now says one envelope.\n\nDiff review:")
        self.assertEqual(review_gate.verdict_quality_problems(text, 120, True), [])

    def test_a_large_diff_without_a_split_note_is_rejected(self) -> None:
        problems = review_gate.verdict_quality_problems(body(GOOD), 1330, False)
        self.assertTrue(any("800" in p and "Split" in p for p in problems), problems)

    def test_a_large_diff_with_a_split_note_passes(self) -> None:
        text = body(GOOD).replace("Diff review:", "## Split\nPart 1 of 2; part 2 is #999.\n\nDiff review:")
        self.assertEqual(review_gate.verdict_quality_problems(text, 1330, False), [])

    def test_a_large_diff_with_a_declared_waiver_passes(self) -> None:
        text = body(GOOD).replace("Diff review:", "## Split\nSingle slice, no natural seam; 1330 lines accepted by the reviewer.\n\nDiff review:")
        self.assertEqual(review_gate.verdict_quality_problems(text, 1330, False), [])


class ChangedLinesTests(unittest.TestCase):
    def test_a_lockfile_does_not_count_toward_the_ceiling(self) -> None:
        files = [
            {"filename": "pnpm-lock.yaml", "additions": 900, "deletions": 40},
            {"filename": "apps/cli/src/slo.ts", "additions": 30, "deletions": 2},
        ]
        with patch.object(review_gate, "api", lambda path, method="GET", data=None: files):
            self.assertEqual(review_gate.changed_lines(7), 32)

    def test_a_file_without_counts_is_still_counted(self) -> None:
        files = [{"filename": "docs/review.md"}]
        with patch.object(review_gate, "api", lambda path, method="GET", data=None: files):
            self.assertEqual(review_gate.changed_lines(7), 0)


if __name__ == "__main__":
    unittest.main()
