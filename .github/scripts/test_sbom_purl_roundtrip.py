"""The builder and the verifier must agree on what a canonical npm purl is.

`purl()` builds a component reference with `quote(..., safe="")`; `PURL` decides
whether `--verify` accepts it. They disagree today on two shapes the build can
really emit:

    pkg:npm/foo@1.0.0%2Bbuild.1    # version with build metadata: `%2B` is the
                                  # purl encoding of `+`, and `PURL` allowed no `%`
    pkg:npm/foo~bar@1.0.0         # `~` is unreserved in RFC 3986, so `quote`
                                  # leaves it raw, and `PURL` allowed no `~`

So `release.yml` could refuse a document `sbom.py` had just built, with no
operator-side fix. The assertions are the invariant, not a sample: every case the
build can produce must match `PURL`, and decoding the result must return the
inputs — a pattern that merely stops rejecting (`%ZZ` would pass acceptance) fails
the round trip.

These tests live in their own file because `test_sbom.py` and
`test_sbom_evidence.py` are base gate tests: `test-integrity.sh` refuses any diff
in them, and adding tests to a new module is the route that does not need an ADR.
"""

from __future__ import annotations

import unittest
from urllib.parse import unquote

import sbom

CASES = [
    ("foo", "1.0.0"),
    ("@scope/pkg", "1.0.0"),
    ("foo~bar", "1.0.0"),
    ("foo", "1.0.0+build.1"),
    ("@scope/pkg", "1.0.0+build.1"),
    ("foo+bar", "1.0.0"),
    ("foo+bar", "1.0.0+build.1"),
    ("@scope/pkg/", "1.0.0"),
    ("@scope/pkg", "1.0.0-rc.1"),
    ("a.b-c_d", "0.0.0"),
]


def split(reference: str) -> tuple[str, str]:
    """Recover `(name, version)` from a purl, the way a consumer would."""
    body = reference[len("pkg:npm/") :]
    path, version = body.rsplit("@", 1)
    if path.startswith("%40"):
        scope, base = path[len("%40") :].split("/", 1)
        return f"@{unquote(scope)}/{unquote(base)}", unquote(version)
    return unquote(path), unquote(version)


class PurlAgreementTests(unittest.TestCase):
    def test_the_builder_only_emits_references_its_own_verifier_accepts(self) -> None:
        for name, version in CASES:
            with self.subTest(name=name, version=version):
                reference = sbom.purl(name, version)
                self.assertIsNotNone(
                    sbom.PURL.fullmatch(reference),
                    f"{reference} is emitted by purl() and rejected by PURL",
                )

    def test_the_reference_decodes_back_to_its_inputs(self) -> None:
        for name, version in CASES:
            with self.subTest(name=name, version=version):
                self.assertEqual(split(sbom.purl(name, version)), (name, version))

    def test_an_escape_that_is_not_an_octet_still_fails(self) -> None:
        # The looser pattern must not become a blanket: `%ZZ` is neither a name
        # nor a version `quote` can produce, and a consumer would fail to decode it.
        self.assertIsNone(sbom.PURL.fullmatch("pkg:npm/foo@1.0.0%ZZ"))
        self.assertIsNone(sbom.PURL.fullmatch("pkg:npm/foo%ZZ@1.0.0"))
        self.assertIsNone(sbom.PURL.fullmatch("pkg:npm/foo@"))


if __name__ == "__main__":
    unittest.main()
