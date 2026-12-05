"""Tests for the SBOM evidence fields and the verifier gate.

The builder's original two tests stay in `test_sbom.py`, which the gate requires
to be byte-identical to the base branch: a PR may add a gate test, never edit one.

Every fixture is a file in a temp directory: no network, no real `node_modules`.
"""

from __future__ import annotations

import base64
import json
import tempfile
import unittest
from pathlib import Path

import sbom

ROOT = {"name": "latent", "version": "0.3.0"}
TIMESTAMP = "2026-11-27T00:00:00Z"


def digest(byte: int = 7) -> tuple[str, str]:
    """A base64 `sha512-...` integrity plus the hex CycloneDX should carry."""
    raw = bytes([byte]) * 64
    return "sha512-" + base64.b64encode(raw).decode("ascii"), raw.hex()


class TempTree:
    """A throwaway lockfile and node_modules tree."""

    def __init__(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)

    def cleanup(self) -> None:
        self.directory.cleanup()

    def license(self, name: str, value: str | None) -> None:
        manifest = self.root / "node_modules" / name / "package.json"
        manifest.parent.mkdir(parents=True, exist_ok=True)
        document: dict[str, str] = {"name": name, "version": "1.0.0"}
        if value is not None:
            document["license"] = value
        manifest.write_text(json.dumps(document), encoding="utf-8")

    def lockfile(self, entries: dict[str, str], *, quoted: bool = False) -> Path:
        lines = ["lockfileVersion: '9.0'", "", "packages:", ""]
        for key, integrity in entries.items():
            rendered = f"'{key}'" if quoted else key
            lines.append(f"  {rendered}:")
            lines.append(f"    resolution: {{integrity: {integrity}}}")
        path = self.root / "pnpm-lock.yaml"
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return path


class BuildTests(unittest.TestCase):
    def test_a_component_carries_its_hash_its_license_and_its_edges(self) -> None:
        tree = TempTree()
        try:
            integrity, hex_digest = digest()
            tree.lockfile({"a@1.0.0": integrity, "@scope/b@2.0.0": integrity, "c@3.0.0": integrity})
            tree.license("a", "MIT")
            tree.license("@scope/b", "Apache-2.0")
            tree.license("c", "MIT")
            value = [
                {
                    "name": "latent",
                    "version": "0.3.0",
                    "dependencies": {
                        "a": {
                            "name": "a",
                            "version": "1.0.0",
                            "dependencies": {
                                "@scope/b": {"name": "@scope/b", "version": "2.0.0"},
                                "c": "^3.0.0",
                            },
                        },
                    },
                }
            ]
            lockfile = sbom.read_lockfile(tree.root / "pnpm-lock.yaml")
            seen: dict[str, dict] = {}
            edges: dict[str, set[str]] = {}
            sbom.walk(value, seen, edges, lockfile)
            document = sbom.build(
                seen,
                ROOT,
                TIMESTAMP,
                lockfile=lockfile,
                node_modules=tree.root / "node_modules",
                edges=edges,
            )
            by_name = {component["name"]: component for component in document["components"]}

            self.assertEqual(
                by_name["a"]["hashes"], [{"alg": "SHA-512", "content": hex_digest}]
            )
            self.assertEqual(by_name["a"]["licenses"], [{"license": {"name": "MIT"}}])
            self.assertEqual(by_name["@scope/b"]["purl"], "pkg:npm/%40scope/b@2.0.0")
            self.assertNotIn("dependencies", by_name["a"])
            self.assertEqual(by_name["a"]["bom-ref"], "pkg:npm/a@1.0.0")
            self.assertEqual(
                document["dependencies"],
                [
                    {
                        "ref": "pkg:npm/a@1.0.0",
                        "dependsOn": ["pkg:npm/%40scope/b@2.0.0", "pkg:npm/c@3.0.0"],
                    }
                ],
            )
            self.assertEqual(sbom.verify(document), [])
        finally:
            tree.cleanup()

    def test_a_component_list_without_edges_is_refused(self) -> None:
        c = {"hashes": [{"alg": "SHA-512", "content": "0" * 128}], "licenses": [{"license": {"name": "MIT"}}]}
        document = {"bomFormat": "CycloneDX", "specVersion": "1.5", "components": [
            {"purl": "pkg:npm/a@1.0.0", **c}, {"purl": "pkg:npm/b@1.0.0", **c}]}
        self.assertIn("no dependency edges", " ".join(sbom.verify(document)))

    def test_workspace_comes_from_the_project_path_not_a_missing_hash(self) -> None:
        tree = TempTree()
        try:
            value = [
                {"name": "latent", "version": "0.3.0", "path": "/repo"},
                {"name": "@latent/core", "version": "0.2.0", "path": "/repo/packages/core"},
                {
                    "name": "latent",
                    "version": "0.3.0",
                    "path": "/repo",
                    "dependencies": {
                        "a": {
                            "name": "a",
                            "version": "1.0.0",
                            "dependencies": {
                                "@latent/core": {"name": "@latent/core", "version": "0.2.0"},
                                "zod": {
                                    "name": "zod",
                                    "version": "3.23.8",
                                    "path": "/repo/node_modules/.pnpm/zod@3.23.8/node_modules/zod",
                                },
                            },
                        }
                    },
                },
            ]
            seen: dict[str, dict] = {}
            edges: dict[str, set[str]] = {}
            sbom.walk(value, seen, edges, {})
            document = sbom.build(
                seen,
                ROOT,
                TIMESTAMP,
                lockfile={},
                node_modules=tree.root / "node_modules",
                edges=edges,
                workspace=sbom.workspace_projects(value),
            )
            by_name = {component["name"]: component for component in document["components"]}

            self.assertEqual(
                by_name["@latent/core"]["properties"],
                [{"name": "latent:source", "value": "workspace"}],
            )
            self.assertNotIn(
                "latent:source",
                {entry["name"] for entry in by_name["a"].get("properties", [])},
            )
            self.assertNotIn("hashes", by_name["a"])
            self.assertNotIn(
                "latent:source",
                {entry["name"] for entry in by_name["zod"].get("properties", [])},
            )
            self.assertEqual(
                sbom.verify(document),
                [
                    "pkg:npm/a@1.0.0: no hash and not marked as a workspace package",
                    "pkg:npm/zod@3.23.8: no hash and not marked as a workspace package",
                ],
            )
        finally:
            tree.cleanup()

    def test_a_missing_lockfile_is_refused_instead_of_verified(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "package.json").write_text(
                json.dumps({"name": "latent", "version": "0.3.0", "license": "Apache-2.0"}),
                encoding="utf-8",
            )
            (root / "pnpm-list.json").write_text(
                json.dumps(
                    [
                        {"name": "latent", "version": "0.3.0", "path": str(root)},
                        {
                            "name": "@latent/core",
                            "version": "0.2.0",
                            "path": str(root / "packages" / "core"),
                        },
                        {
                            "name": "latent",
                            "version": "0.3.0",
                            "path": str(root),
                            "dependencies": {"a": {"name": "a", "version": "1.0.0"}},
                        },
                    ]
                ),
                encoding="utf-8",
            )
            output = root / "sbom.json"
            self.assertEqual(
                sbom.main(
                    [
                        "--input",
                        str(root / "pnpm-list.json"),
                        "--output",
                        str(output),
                        "--lockfile",
                        str(root / "absent.yaml"),
                        "--node-modules",
                        str(root / "node_modules"),
                        "--root-package",
                        str(root / "package.json"),
                        "--timestamp",
                        TIMESTAMP,
                    ]
                ),
                0,
            )
            document = json.loads(output.read_text(encoding="utf-8"))
            by_name = {component["name"]: component for component in document["components"]}
            self.assertNotIn(
                "latent:source",
                {entry["name"] for entry in by_name["a"].get("properties", [])},
            )
            self.assertEqual(sbom.main(["--verify", str(output)]), 1)

    def test_the_lockfile_reader_handles_quoted_keys_and_missing_files(self) -> None:
        tree = TempTree()
        try:
            integrity, _ = digest()
            path = tree.lockfile({"@types/node@22.9.0": integrity}, quoted=True)
            self.assertEqual(
                sbom.read_lockfile(path), {"@types/node@22.9.0": integrity}
            )
            self.assertEqual(sbom.read_lockfile(tree.root / "absent.yaml"), {})
        finally:
            tree.cleanup()

    def test_an_integrity_that_is_not_a_full_digest_is_dropped(self) -> None:
        short = base64.b64encode(b"short").decode("ascii")
        self.assertIsNone(sbom.hash_entry("sha512-" + short))
        self.assertIsNone(sbom.hash_entry("md5-abc"))


class VerifyWorkspaceTests(unittest.TestCase):
    def component(self) -> dict:
        return {
            "type": "library",
            "name": "@latent/core",
            "version": "0.2.0",
            "purl": "pkg:npm/%40latent/core@0.2.0",
            "bom-ref": "pkg:npm/%40latent/core@0.2.0",
            "licenses": [{"license": {"name": "Apache-2.0"}}],
            "properties": [{"name": "latent:source", "value": "workspace"}],
        }

    def document(self) -> dict:
        return {
            "bomFormat": "CycloneDX",
            "specVersion": "1.5",
            "components": [self.component()],
        }

    def test_a_workspace_package_needs_no_registry_hash(self) -> None:
        self.assertEqual(sbom.verify(self.document()), [])

    def test_no_assertion_licenses_must_explain_themselves(self) -> None:
        document = self.document()
        document["components"][0]["licenses"] = [{"license": {"name": "NOASSERTION"}}]
        self.assertEqual(
            sbom.verify(document),
            [
                "pkg:npm/%40latent/core@0.2.0: NOASSERTION without "
                "latent:license-note, which hides why"
            ],
        )
        document["components"][0]["properties"].append(
            {"name": "latent:license-note", "value": "not installed in this tree"}
        )
        self.assertEqual(sbom.verify(document), [])


class VerifyTests(unittest.TestCase):
    def document(self) -> dict:
        _, hex_digest = digest()
        return {
            "bomFormat": "CycloneDX",
            "specVersion": "1.5",
            "version": 1,
            "metadata": {"component": {"type": "application", "name": "latent"}},
            "components": [
                {
                    "type": "library",
                    "name": "a",
                    "version": "1.0.0",
                    "purl": "pkg:npm/a@1.0.0",
                    "bom-ref": "pkg:npm/a@1.0.0",
                    "hashes": [{"alg": "SHA-512", "content": hex_digest}],
                    "licenses": [{"license": {"name": "MIT"}}],
                }
            ],
        }

    def test_a_complete_document_has_no_problems(self) -> None:
        self.assertEqual(sbom.verify(self.document()), [])

    def test_a_malformed_purl_is_refused(self) -> None:
        document = self.document()
        document["components"][0]["purl"] = "pkg/npm/a@1.0.0"
        self.assertEqual(
            sbom.verify(document), ["pkg/npm/a@1.0.0: purl is not the canonical npm form"]
        )

    def test_a_missing_hash_is_refused(self) -> None:
        document = self.document()
        document["components"][0].pop("hashes")
        self.assertEqual(
            sbom.verify(document),
            ["pkg:npm/a@1.0.0: no hash and not marked as a workspace package"],
        )

    def test_a_short_hash_is_refused(self) -> None:
        document = self.document()
        document["components"][0]["hashes"] = [{"alg": "SHA-512", "content": "abcd"}]
        self.assertEqual(
            sbom.verify(document),
            ["pkg:npm/a@1.0.0: hash is not a known algorithm with a full digest"],
        )

    def test_a_missing_license_is_refused(self) -> None:
        document = self.document()
        document["components"][0].pop("licenses")
        self.assertEqual(sbom.verify(document), ["pkg:npm/a@1.0.0: no license"])

    def test_an_edge_to_an_absent_component_is_refused(self) -> None:
        document = self.document()
        document["dependencies"] = [
            {"ref": "pkg:npm/a@1.0.0", "dependsOn": ["pkg:npm/ghost@9.9.9"]}
        ]
        self.assertEqual(
            sbom.verify(document),
            [
                "pkg:npm/a@1.0.0: depends on 'pkg:npm/ghost@9.9.9', "
                "which is not in the document"
            ],
        )

    def test_a_component_level_dependency_is_refused(self) -> None:
        document = self.document()
        document["components"][0]["dependencies"] = [{"ref": "pkg:npm/ghost@9.9.9"}]
        self.assertEqual(
            sbom.verify(document),
            [
                "pkg:npm/a@1.0.0: component-level dependencies is not CycloneDX 1.5; "
                "the graph belongs in the BOM-level array"
            ],
        )

    def test_a_bom_level_edge_is_accepted(self) -> None:
        document = self.document()
        document["components"].append(
            {
                "type": "library",
                "name": "b",
                "version": "2.0.0",
                "purl": "pkg:npm/b@2.0.0",
                "bom-ref": "pkg:npm/b@2.0.0",
                "hashes": [{"alg": "SHA-512", "content": "0" * 128}],
                "licenses": [{"license": {"name": "MIT"}}],
            }
        )
        document["dependencies"] = [
            {"ref": "pkg:npm/a@1.0.0", "dependsOn": ["pkg:npm/b@2.0.0"]}
        ]
        self.assertEqual(sbom.verify(document), [])

    def test_an_empty_document_is_refused(self) -> None:
        document = self.document()
        document["components"] = []
        self.assertEqual(
            sbom.verify(document),
            ["no components: an SBOM with nothing in it proves nothing"],
        )


class CommandTests(unittest.TestCase):
    def test_verify_exits_non_zero_for_a_document_that_is_not_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "sbom.json"
            path.write_text(
                json.dumps(
                    {
                        "bomFormat": "CycloneDX",
                        "specVersion": "1.5",
                        "components": [{"name": "a", "purl": "pkg:npm/a@1.0.0"}],
                    }
                ),
                encoding="utf-8",
            )
            self.assertEqual(sbom.main(["--verify", str(path)]), 1)

    def test_verify_exits_zero_for_a_complete_document(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "sbom.json"
            path.write_text(json.dumps(VerifyTests().document()), encoding="utf-8")
            self.assertEqual(sbom.main(["--verify", str(path)]), 0)


if __name__ == "__main__":
    unittest.main()
