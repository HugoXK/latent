"""A T3 owner approval must be a signed nonce, not an owner-authored comment (#663).

`pr_lint` used to accept any comment written by an owner-ish login that named the
head. That let a comment written for another purpose, and a shared login, bind an
approval to a head the owner never saw. The durable fix is a nonce the owner's
key signs over the repository, head, pull request and a monotonically increasing
counter; this file carries the red tests and a test-only RSA key. No production
key or signer is here.

New file, not an edit of the frozen tests: `test-integrity.sh` allows a new gate
test while the base copies stay byte-identical.
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import io
import json
import os
import unittest
from unittest import mock

os.environ.setdefault("GITHUB_REPOSITORY", "HugoXK/latent")
os.environ.setdefault("PR", "1")

import pr_lint

# A test-only RSA-2048 key. Nothing signs a real approval with it.
N_B64 = (
    "uAwh8ZKTKiSguUw9FizbN2Q6fH32Bc1y1B6zGmIjvYXkrnK3H9PstZyNBlK_ItJR3_w5YgrgO3CO"
    "258gYVRZqNpW5rbqmbZ-tquYGDWo41SjK-V25pMim3IDSH_moQOCx5jpMu8v6OzCaR_u7qdHBISq"
    "3K_MLpzvbJ0O1NiIcswr6edNqMFzva_BGTG7_BAbGehrG41rwwRFauryp-py-RSLpFUSlha7gl58"
    "D5hXsALl1nnmYIS92_V8-wT8uaBRZEcMbYBtbEUHvGqsDfi4tCwrbiv-addf1ePywcorxSpGFItE"
    "qEZ1fcLEzVty3TcZqrH1OFvf3i8p92ytc4P4oQ"
)
E_B64 = "AQAB"
D_B64 = (
    "L7-guXZi4nbI5p9LjzU-qmBBIYs3CMpZwC6MHjbX5D5DK1RtA2o36eYeWvBHe6vqZ0dIm-cLxbVY"
    "sCHYhL0dhcZ07-ZaIbGhrkKryEbOSixAfmL0i112Ml33UW0yqGirb_J74yWq3a3kbOGcBiPf3jbi"
    "col-r5kyLzuQCCh6k010TcsyyoOTLBum4p1NnXAXCnJe9EWd5wYIk_7qL5Yk-1GgB4BxWXbE6bku"
    "Z0rV_hqhGgB0UJhbIkWUlfctCYE_Y7ryVSuOdEFHBnLublQ19RvTMMZbPJww38jGqywt2IpCG0nG"
    "CXfN7uLV4nmMBReeOA8O4yDRwDA2a7CaQOT1"
)
SHA256_PREFIX = bytes.fromhex("3031300d060960864801650304020105000420")
HEAD = "a" * 40
OLDER_HEAD = "b" * 40
COMMENT = "9000000101"
SECOND = "9000000102"
CREATED = "2026-12-20T03:00:00Z"
ADR = "docs/decisions/0106-owner-approval-signed-nonce.md"
POLICY = {
    "writers": ["HugoXK", "HugoXK-bot"],
    "ownerApprovalNonce": {
        "algorithm": "RSASSA-PKCS1-v1_5-SHA-256",
        "keyId": "test-key",
        "publicKey": {"kty": "RSA", "n": N_B64, "e": E_B64},
    },
}


def unsigned(message: bytes) -> int:
    return int.from_bytes(message, "big")


def sign(head: str, pr: int, counter: int) -> str:
    key = int.from_bytes(base64.urlsafe_b64decode(N_B64 + "=" * (-len(N_B64) % 4)), "big")
    d = int.from_bytes(base64.urlsafe_b64decode(D_B64 + "=" * (-len(D_B64) % 4)), "big")
    size = (key.bit_length() + 7) // 8
    message = (
        "latent-owner-approval-nonce-v1\n"
        f"repo=HugoXK/latent\nhead={head}\npr={pr}\ncounter={counter}\n"
    ).encode()
    block = (
        b"\x00\x01"
        + b"\xff" * (size - len(SHA256_PREFIX) - 32 - 3)
        + b"\x00"
        + SHA256_PREFIX
        + hashlib.sha256(message).digest()
    )
    signature = pow(unsigned(block), d, key).to_bytes(size, "big")
    return base64.urlsafe_b64encode(signature).decode().rstrip("=")


def nonce(head: str = HEAD, pr: int = 1, counter: int = 1, key_id: str = "test-key") -> str:
    return (
        f"Owner-approval-nonce: v1 keyId={key_id} head={head} pr={pr} "
        f"counter={counter} sig={sign(head, pr, counter)}"
    )


def comment(com_id: str, body: str, login: str = "HugoXK") -> dict[str, object]:
    return {
        "id": int(com_id),
        "user": {"login": login},
        "body": body,
        "created_at": CREATED,
        "updated_at": CREATED,
    }


def body(com_id: str) -> str:
    return f"""\
Fixes #663

## What and why

Change.

## Evidence

Ran: the tests below.
Not run: nothing.

## Risk tier

- [x] T3
- ADR: {ADR}
- Owner approval: {com_id} at {CREATED}
"""


def run(
    comments: list[dict[str, object]],
    cited: str = COMMENT,
    head: str = HEAD,
    policy: dict[str, object] | None = None,
    listed: list[dict[str, object]] | None = None,
) -> tuple[int, str]:
    pull = {
        "user": {"login": "dev"},
        "body": body(cited),
        "changed_files": 1,
        "base": {"sha": "base-sha"},
        "head": {"sha": head},
    }
    visible = comments if listed is None else listed
    encoded = base64.b64encode(
        json.dumps(policy if policy is not None else POLICY).encode()
    ).decode()

    def fake_api(path: str):
        if path == "/pulls/1":
            return pull
        if path == "/contents/.github/agent/review-policy.json?ref=base-sha":
            return {"content": encoded}
        if path.startswith("/issues/comments/"):
            wanted = int(path.rsplit("/", 1)[1])
            for item in comments:
                if item["id"] == wanted:
                    return item
            raise pr_lint.NotFound("GitHub API 404 " + path)
        if path == "/issues/1/comments?per_page=100&page=1":
            return visible
        if path == "/issues/1/comments?per_page=100&page=2":
            return []
        raise AssertionError("unexpected api call: " + path)

    out = io.StringIO()
    code = 0
    with mock.patch.object(pr_lint, "api", side_effect=fake_api), mock.patch.object(
        pr_lint, "all_files", return_value=[{"filename": ADR, "status": "added"}]
    ), mock.patch.object(pr_lint, "PR", "1"), mock.patch.object(pr_lint, "TOKEN", "t"):
        with contextlib.redirect_stdout(out):
            try:
                pr_lint.main()
            except SystemExit as exc:
                code = int(exc.code or 0)
    return code, out.getvalue()


def approved(com_id: str = COMMENT, head: str = HEAD, counter: int = 1) -> dict[str, object]:
    return comment(com_id, f"Approval for `{head}`\n{nonce(head=head, counter=counter)}")


class SignedNoncePasses(unittest.TestCase):
    def test_a_nonce_for_the_current_head_passes(self) -> None:
        code, out = run([approved()])
        self.assertEqual(code, 0, out)
        self.assertIn("pr-lint: PASS", out)

    def test_the_signature_not_the_login_is_the_approval(self) -> None:
        # A second non-shared identity may carry the owner's signature; only the
        # holder of the key can mint one, and the login is no longer the check.
        code, out = run([comment(COMMENT, approved()["body"], login="HugoXK-bot")])
        self.assertEqual(code, 0, out)

    def test_a_copied_approval_is_not_a_reused_counter(self) -> None:
        # Anyone can copy a genuine approval comment. The same signed message is
        # the same approval, not a second use of its counter.
        first = approved(COMMENT)
        second = approved(SECOND)
        code, out = run([first, second], cited=COMMENT)
        self.assertEqual(code, 0, out)


class RejectsAnOldOrForeignApproval(unittest.TestCase):
    def test_a_nonce_for_an_older_head_fails(self) -> None:
        code, out = run([comment(COMMENT, f"approved `{OLDER_HEAD}`\n{nonce(head=OLDER_HEAD)}")])
        self.assertEqual(code, 1)
        self.assertIn("bound to head", out)

    def test_the_text_naming_the_head_does_not_rescue_an_old_signature(self) -> None:
        # The comment text names the current head, but the signed message binds
        # the older one. The signature, not the prose, decides.
        code, out = run(
            [comment(COMMENT, f"approved `{HEAD}`\n{nonce(head=OLDER_HEAD)}")]
        )
        self.assertEqual(code, 1)
        self.assertIn("bound to head", out)

    def test_a_new_commit_voids_a_signed_approval(self) -> None:
        code, out = run([approved(head=OLDER_HEAD)], head=HEAD)
        self.assertEqual(code, 1)
        self.assertIn("bound to head", out)

    def test_a_nonce_for_another_pull_request_fails(self) -> None:
        # Signed for PR 2 while the gate is checking PR 1.
        code, out = run([comment(COMMENT, f"approved `{HEAD}`\n{nonce(pr=2)}")])
        self.assertEqual(code, 1)
        self.assertIn("bound to pull request #2", out)


class RejectsAReusedOrStaleCounter(unittest.TestCase):
    def test_a_stale_counter_fails(self) -> None:
        old = approved(COMMENT, counter=1)
        new = approved(SECOND, counter=2)
        code, out = run([old, new], cited=COMMENT)
        self.assertEqual(code, 1)
        self.assertIn("stale", out)
        self.assertIn("counter 2", out)

    def test_the_newest_counter_passes(self) -> None:
        old = approved(COMMENT, counter=1)
        new = approved(SECOND, counter=2)
        code, out = run([old, new], cited=SECOND)
        self.assertEqual(code, 0, out)

    def test_a_counter_reused_for_another_head_fails(self) -> None:
        older = approved(COMMENT, head=OLDER_HEAD, counter=1)
        current = approved(SECOND, head=HEAD, counter=1)
        code, out = run([older, current], cited=SECOND)
        self.assertEqual(code, 1)
        self.assertIn("reuses counter", out)

    def test_a_newer_counter_resolves_an_earlier_reuse(self) -> None:
        older = approved(COMMENT, head=OLDER_HEAD, counter=1)
        current = approved(SECOND, head=HEAD, counter=1)
        newer = approved("9000000103", head=HEAD, counter=2)
        code, out = run([older, current, newer], cited="9000000103")
        self.assertEqual(code, 0, out)


class RejectsAnUnverifiableApproval(unittest.TestCase):
    def test_an_owner_login_without_a_nonce_fails(self) -> None:
        code, out = run([comment(COMMENT, f"approved `{HEAD}`")])
        self.assertEqual(code, 1)
        self.assertIn("signed nonce", out)

    def test_a_bad_signature_fails(self) -> None:
        line = nonce()
        bad = line.rsplit("sig=", 1)[0] + "sig=" + ("A" * 342)
        code, out = run([comment(COMMENT, f"approved `{HEAD}`\n{bad}")])
        self.assertEqual(code, 1)
        self.assertIn("does not verify", out)

    def test_an_unknown_key_id_fails(self) -> None:
        code, out = run([comment(COMMENT, f"approved `{HEAD}`\n{nonce(key_id='other')}")])
        self.assertEqual(code, 1)
        self.assertIn("keyId", out)

    def test_an_edited_comment_fails(self) -> None:
        item = approved()
        item["updated_at"] = "2026-12-20T03:01:00Z"
        code, out = run([item])
        self.assertEqual(code, 1)
        self.assertIn("edited", out)

    def test_two_nonces_in_one_comment_are_ambiguous(self) -> None:
        code, out = run(
            [
                comment(
                    COMMENT,
                    f"approved `{HEAD}`\n{nonce(counter=1)}\n{nonce(counter=2)}",
                )
            ]
        )
        self.assertEqual(code, 1)
        self.assertIn("more than one", out)

    def test_a_malformed_policy_fails_closed(self) -> None:
        policy = dict(POLICY)
        policy["ownerApprovalNonce"] = {"algorithm": "RSASSA-PKCS1-v1_5-SHA-256"}
        code, out = run([approved()], policy=policy)
        self.assertEqual(code, 1)
        self.assertIn("malformed", out)


class RejectsAPathologicalCommentList(unittest.TestCase):
    def test_a_comment_from_another_pull_request_fails(self) -> None:
        # The id resolves, but the comment is not in this PR's list.
        code, out = run([approved()], listed=[])
        self.assertEqual(code, 1)
        self.assertIn("not a comment on this pull request", out)

    def test_the_cited_comment_must_be_among_the_signed_approvals(self) -> None:
        # The individual fetch sees a valid nonce while the list endpoint sees a
        # later, non-signed text. This is the branch that fails closed when the
        # cited approval cannot be matched to the list used for the counter.
        code, out = run([approved()], listed=[comment(COMMENT, f"approved `{HEAD}`")])
        self.assertEqual(code, 1)
        self.assertIn("not among the signed approvals", out)

    def test_a_second_approval_does_not_vouch_for_an_unsigned_citation(self) -> None:
        # The list endpoint sees the cited id as unsigned, while another comment
        # carries a valid approval with the same counter for a different head.
        # That second approval must not let the cited, unsigned comment pass.
        code, out = run(
            [
                approved(COMMENT, head=HEAD),
                approved(SECOND, head=OLDER_HEAD, counter=1),
            ],
            listed=[
                comment(COMMENT, f"approved `{HEAD}`"),
                approved(SECOND, head=OLDER_HEAD, counter=1),
            ],
        )
        self.assertEqual(code, 1)
        self.assertIn("not among the signed approvals", out)

    def test_a_signed_approval_without_a_head_fails_closed(self) -> None:
        code, out = run([approved()], head="")
        self.assertEqual(code, 1)
        self.assertIn("without the head sha", out)


if __name__ == "__main__":
    unittest.main()
