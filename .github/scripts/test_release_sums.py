"""Tests for the release checksum manifest."""

from __future__ import annotations

import hashlib
import tempfile
import unittest
from pathlib import Path

import release


class SumsTests(unittest.TestCase):
    def test_lines_are_sha256sum_format_sorted_by_name(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive = root / "latent-0.3.0.tar.gz"
            sbom = root / "sbom.json"
            archive.write_bytes(b"archive-bytes")
            sbom.write_bytes(b"sbom-bytes")

            output = release.sha256sums([sbom, archive])

            self.assertEqual(
                output,
                f"{hashlib.sha256(b'archive-bytes').hexdigest()}  latent-0.3.0.tar.gz\n"
                f"{hashlib.sha256(b'sbom-bytes').hexdigest()}  sbom.json\n",
            )

    def test_a_missing_artifact_is_refused_by_name(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            missing = Path(directory) / "gone.tar.gz"
            with self.assertRaises(release.ReleaseError) as raised:
                release.sha256sums([missing])
            self.assertIn("artifact is missing", str(raised.exception))
            self.assertIn("gone.tar.gz", str(raised.exception))

    def test_an_empty_manifest_is_refused(self) -> None:
        with self.assertRaises(release.ReleaseError):
            release.sha256sums([])

    def test_the_command_prints_the_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            artifact = Path(directory) / "sbom.json"
            artifact.write_bytes(b"x")
            self.assertEqual(release.main(["--version", "0.3.0", "--sha256sums", str(artifact)]), 0)


if __name__ == "__main__":
    unittest.main()
