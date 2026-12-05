"""Build — and refuse — a deterministic CycloneDX 1.5 SBOM.

The release workflow runs `pnpm list --json --depth Infinity` and feeds the result
here. Components are deduplicated by name@version, sorted, and the workspace links
(`link:`) are omitted. Three fields come from files that are already on disk after
`pnpm install`, so nothing here needs the network:

- `hashes` from the `integrity` of each entry in `pnpm-lock.yaml`;
- `licenses` from the installed `node_modules/<name>/package.json`;
- `dependencies` from the tree the walk already traverses.

`--verify` is the gate: it refuses a document whose purl is not the canonical npm
form, or whose component carries no hash, no license, or an edge to a component the
document does not contain. An SBOM nobody checked is a file, not evidence.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import datetime as dt
import json
import re
import sys
from pathlib import Path
from urllib.parse import quote

DEP_FIELDS = (
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
)

# Lockfile algorithm prefix -> (CycloneDX name, hex length of the digest).
HASH_ALGORITHMS = {"sha512": ("SHA-512", 128), "sha256": ("SHA-256", 64)}
HEX_LENGTHS = {name: length for name, length in HASH_ALGORITHMS.values()}

# The one character set both sides use. `purl()` percent-encodes every byte that is
# not unreserved with `quote(..., safe="")`, so the pattern admits an octet
# (`%2B` for `+`, `%2F` for `/`, `%40` for `@`) rather than growing a list of
# literal characters; `~` stays raw because RFC 3986 makes it unreserved.
OCTET = r"(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})"
PURL = re.compile(rf"^pkg:npm/(?:%40{OCTET}+/)?{OCTET}+@(?:[A-Za-z0-9._+~-]|%[0-9A-Fa-f]{{2}})+$")
LOCK_KEY = re.compile(r"^  '?/?(.+@[^']+)'?:\s*$")
LOCK_INTEGRITY = re.compile(r"integrity:\s*(sha(?:256|512))-([A-Za-z0-9+/=]+)")


class SbomError(Exception):
    """The pnpm list input is not usable."""


def walk(
    node: object,
    seen: dict[str, dict],
    edges: dict[str, set[str]] | None = None,
    lockfile: dict[str, str] | None = None,
) -> None:
    if isinstance(node, list):
        for item in node:
            walk(item, seen, edges, lockfile)
        return
    if not isinstance(node, dict):
        return

    name = node.get("name")
    version = node.get("version")
    key: str | None = None
    if isinstance(name, str) and isinstance(version, str):
        if not version.startswith(("link:", "file:", "workspace:")):
            key = f"{name}@{version}"
            seen.setdefault(key, {
                "type": "library",
                "name": name,
                "version": version,
                "purl": purl(name, version),
            })
            if edges is not None:
                edges.setdefault(key, set())

    for field in DEP_FIELDS:
        dependencies = node.get(field)
        if not isinstance(dependencies, dict):
            continue
        for dependency_name, dependency in dependencies.items():
            if isinstance(dependency, str):
                version = dependency
                if re.fullmatch(r"\d+\.\d+\.\d+(?:[-+][\w.-]+)?", version) is None:
                    versions = {
                        key.rsplit("@", 1)[1]
                        for key in (lockfile or {})
                        if key.startswith(f"{dependency_name}@")
                    }
                    if len(versions) != 1:
                        continue
                    version = versions.pop()
                dependency = {"name": dependency_name, "version": version}
            if not isinstance(dependency, dict):
                continue
            child = dict(dependency)
            child.setdefault("name", dependency_name)
            walk(child, seen, edges, lockfile)
            child_name = child.get("name")
            child_version = child.get("version")
            if (
                edges is not None
                and key is not None
                and isinstance(child_name, str)
                and isinstance(child_version, str)
                and not child_version.startswith(("link:", "file:", "workspace:"))
            ):
                edges[key].add(f"{child_name}@{child_version}")


def workspace_projects(raw: object) -> set[str]:
    """`name@version` of every workspace project in a `pnpm list --json` result.

    The command emits one top-level entry per workspace project, each with a
    `path`; dependencies are nested inside `dependencies` and also carry a
    `path` into `node_modules`, so a `path` anywhere below the top level is not
    membership evidence. Only projects are marked as workspace packages and
    exempt from the registry-hash rule.
    """
    projects = raw if isinstance(raw, list) else [raw]
    found: set[str] = set()
    for project in projects:
        if not isinstance(project, dict) or not isinstance(project.get("path"), str):
            continue
        name = project.get("name")
        version = project.get("version")
        if isinstance(name, str) and isinstance(version, str):
            found.add(f"{name}@{version}")
    return found


def purl(name: str, version: str) -> str:
    """The canonical npm purl: the scope separator `/` stays literal, `@` is `%40`.

    `quote(name, safe="")` would turn `/` into `%2F`, which is not the form every
    purl consumer expects for `@scope/name`.

    Every other byte goes through `quote(..., safe="")`, so the reference can carry
    an escape (`%2B` for build metadata, `%2B` for a `+` in a name, `%2F` for a
    trailing `/`) and `PURL` admits an octet for that reason. The alternative —
    stripping build metadata before emitting — was rejected because it would make
    the document name a different version than the lockfile and than the tarball a
    consumer checks; the escape decodes back to the input, which
    `test_sbom_purl_roundtrip.py` asserts.
    """
    if name.startswith("@") and "/" in name:
        scope, base = name.split("/", 1)
        encoded = f"%40{quote(scope[1:], safe='')}/{quote(base, safe='')}"
    else:
        encoded = quote(name, safe="")
    return f"pkg:npm/{encoded}@{quote(version, safe='')}"


def read_lockfile(path: Path) -> dict[str, str]:
    """`name@version` -> `sha512-...`, read without a YAML parser.

    The lockfile is machine-written and the two shapes that matter are a two-space
    package key followed by a `resolution:` line, which is all this reads. A missing
    lockfile is an empty map, not a crash: the verifier then refuses every registry
    component for having no hash, which is the honest outcome. A workspace package is
    identified from its `path` in the `pnpm list` input, never from a missing hash.
    """
    if not path.exists():
        return {}
    found: dict[str, str] = {}
    current: str | None = None
    for line in path.read_text(encoding="utf-8").splitlines():
        key = LOCK_KEY.match(line)
        if key is not None:
            current = key.group(1)
            continue
        if current is None:
            continue
        integrity = LOCK_INTEGRITY.search(line)
        if integrity is not None:
            found[current] = f"{integrity.group(1)}-{integrity.group(2)}"
            current = None
    return found


def hash_entry(integrity: str) -> dict[str, str] | None:
    algorithm, _, payload = integrity.partition("-")
    known = HASH_ALGORITHMS.get(algorithm)
    if known is None:
        return None
    name, length = known
    try:
        raw = base64.b64decode(payload, validate=True)
    except (ValueError, binascii.Error):
        return None
    content = raw.hex()
    if len(content) != length:
        return None
    return {"alg": name, "content": content}


def store_directory(name: str, version: str) -> str:
    """pnpm's virtual store names a scoped package `@scope+name@version`."""
    return f"{name.replace('/', '+')}@{version}"


def read_license(node_modules: Path, name: str, version: str) -> str | None:
    """The license of an installed package, flat first and then from the store.

    Only direct dependencies are linked into the top-level `node_modules`; a
    transitive package lives at `node_modules/.pnpm/<name>@<version>/node_modules/`.
    """
    candidates = [
        node_modules / name / "package.json",
        node_modules / ".pnpm" / store_directory(name, version) / "node_modules" / name / "package.json",
    ]
    document: dict | None = None
    for manifest in candidates:
        try:
            document = json.loads(manifest.read_text(encoding="utf-8"))
            break
        except (OSError, json.JSONDecodeError):
            continue
    if document is None:
        return None
    license_field = document.get("license")
    if isinstance(license_field, str) and license_field.strip() != "":
        return license_field.strip()
    listed = document.get("licenses")
    if isinstance(listed, list):
        names = [
            entry.get("type")
            for entry in listed
            if isinstance(entry, dict) and isinstance(entry.get("type"), str)
        ]
        if names:
            return " OR ".join(names)
    return None


def repository_license(root: Path, root_package: dict) -> str:
    """The license the workspace packages are released under.

    `package.json` is the first source; the `LICENSE` file is the fallback, because
    this repository carries Apache-2.0 there and no `license` field in the manifest.
    """
    declared = root_package.get("license")
    if isinstance(declared, str) and declared.strip() != "":
        return declared.strip()
    try:
        text = (root / "LICENSE").read_text(encoding="utf-8")
    except OSError:
        return "UNLICENSED"
    if "Apache License" in text and "Version 2.0" in text:
        return "Apache-2.0"
    if "MIT License" in text:
        return "MIT"
    return "UNLICENSED"


def build(
    components: dict[str, dict],
    root: dict,
    timestamp: str,
    *,
    lockfile: dict[str, str] | None = None,
    node_modules: Path | None = None,
    edges: dict[str, set[str]] | None = None,
    workspace: set[str] | None = None,
    workspace_license: str = "UNLICENSED",
) -> dict:
    lockfile = lockfile or {}
    edges = edges or {}
    workspace = workspace or set()
    root_key = f"{root.get('name')}@{root.get('version')}"
    rendered: list[dict] = []
    dependencies: list[dict] = []
    for key in sorted(components, key=lambda item: item.lower()):
        if key == root_key:
            continue
        component = dict(components[key])
        integrity = lockfile.get(key)
        digest = hash_entry(integrity) if integrity is not None else None
        is_workspace = key in workspace
        if digest is not None:
            component["hashes"] = [digest]
        elif is_workspace:
            # A workspace package is built from this repository, so no registry
            # integrity exists for it. Say so in the document instead of leaving
            # the absence unexplained.
            component["properties"] = [{"name": "latent:source", "value": "workspace"}]

        license_name = None
        if node_modules is not None:
            license_name = read_license(
                node_modules, str(component["name"]), str(component["version"])
            )
        if license_name is None:
            if is_workspace:
                license_name = workspace_license
            else:
                license_name = "NOASSERTION"
                component.setdefault("properties", []).append(
                    {"name": "latent:license-note", "value": "not installed in this tree"}
                )
        component["licenses"] = [{"license": {"name": license_name}}]
        references = sorted(
            reference
            for reference in edges.get(key, set())
            if reference in components and reference != root_key
        )
        # CycloneDX 1.5 has no component-level `dependencies`: the graph lives
        # in one BOM-level array of `{ref, dependsOn}` objects, and a component
        # opts in by carrying a `bom-ref` that those objects name. Writing the
        # edges inside a component made the file `specVersion: 1.5` without
        # being one, so no consumer could read the graph.
        component["bom-ref"] = component["purl"]
        if references:
            dependencies.append(
                {
                    "ref": component["bom-ref"],
                    "dependsOn": [components[reference]["purl"] for reference in references],
                }
            )
        rendered.append(component)

    return {
        "bomFormat": "CycloneDX",
        "specVersion": "1.5",
        "version": 1,
        "metadata": {
            "timestamp": timestamp,
            "component": {
                "type": "application",
                "name": str(root.get("name") or "latent"),
                "version": str(root.get("version") or "0.0.0"),
            },
        },
        "components": rendered,
        "dependencies": dependencies,
    }


def verify(document: dict) -> list[str]:
    """Every reason this document is not evidence. An empty list means it is."""
    problems: list[str] = []
    if document.get("bomFormat") != "CycloneDX" or document.get("specVersion") != "1.5":
        problems.append("not a CycloneDX 1.5 document")
    components = document.get("components")
    if not isinstance(components, list) or not components:
        problems.append("no components: an SBOM with nothing in it proves nothing")
        return problems

    if len(components) > 1:
        dependencies = document.get("dependencies")
        if not isinstance(dependencies, list) or not any(
            isinstance(entry, dict) and entry.get("dependsOn") for entry in dependencies
        ):
            problems.append(
                "no dependency edges: a component list without edges is not evidence"
            )
    known = {
        component.get("purl")
        for component in components
        if isinstance(component, dict) and isinstance(component.get("purl"), str)
    }
    for component in components:
        if not isinstance(component, dict):
            problems.append("a component is not an object")
            continue
        reference = component.get("purl")
        label = reference if isinstance(reference, str) else str(component.get("name"))
        if not isinstance(reference, str) or PURL.match(reference) is None:
            problems.append(f"{label}: purl is not the canonical npm form")
        elif component.get("bom-ref") != reference:
            problems.append(f"{label}: bom-ref is not its purl, so an edge cannot resolve it")
        if component.get("dependencies") is not None:
            problems.append(
                f"{label}: component-level dependencies is not CycloneDX 1.5; "
                "the graph belongs in the BOM-level array"
            )

        properties = {
            str(entry.get("name")): str(entry.get("value"))
            for entry in component.get("properties") or []
            if isinstance(entry, dict)
        }
        workspace = properties.get("latent:source") == "workspace"
        hashes = component.get("hashes")
        if not isinstance(hashes, list) or not hashes:
            if not workspace:
                problems.append(f"{label}: no hash and not marked as a workspace package")
        else:
            for entry in hashes:
                if not isinstance(entry, dict):
                    problems.append(f"{label}: a hash entry is not an object")
                    continue
                length = HEX_LENGTHS.get(str(entry.get("alg")))
                content = entry.get("content")
                if length is None or not isinstance(content, str) or len(content) != length:
                    problems.append(f"{label}: hash is not a known algorithm with a full digest")

        licenses = component.get("licenses")
        if not isinstance(licenses, list) or not licenses:
            problems.append(f"{label}: no license")
        elif any(
            isinstance(entry, dict)
            and isinstance(entry.get("license"), dict)
            and entry["license"].get("name") == "NOASSERTION"
            for entry in licenses
        ) and "latent:license-note" not in properties:
            problems.append(
                f"{label}: NOASSERTION without latent:license-note, which hides why"
            )

    edges = document.get("dependencies")
    if isinstance(edges, list):
        for entry in edges:
            if not isinstance(entry, dict):
                problems.append("a dependencies entry is not an object")
                continue
            ref = entry.get("ref")
            if ref not in known:
                problems.append(
                    f"{ref!r}: dependencies names a component that is not in the document"
                )
                continue
            targets = entry.get("dependsOn")
            if not isinstance(targets, list) or not targets:
                problems.append(f"{ref}: dependsOn is not a non-empty list")
                continue
            for target in targets:
                if target not in known:
                    problems.append(
                        f"{ref}: depends on {target!r}, which is not in the document"
                    )
    return problems


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", help="pnpm list --json output")
    parser.add_argument("--output", help="CycloneDX JSON path")
    parser.add_argument(
        "--verify",
        help="verify an existing SBOM and exit non-zero when it is not evidence",
    )
    parser.add_argument("--lockfile", default="pnpm-lock.yaml")
    parser.add_argument("--node-modules", default="node_modules")
    parser.add_argument("--root-package", default="package.json")
    parser.add_argument(
        "--timestamp",
        default=dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv or sys.argv[1:])

    if args.verify is not None:
        try:
            document = json.loads(Path(args.verify).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as error:
            print(f"sbom: {error}", file=sys.stderr)
            return 1
        problems = verify(document)
        if problems:
            for problem in problems[:20]:
                print(f"sbom: {problem}", file=sys.stderr)
            if len(problems) > 20:
                print(f"sbom: ... and {len(problems) - 20} more", file=sys.stderr)
            print(f"sbom: {args.verify} is not evidence", file=sys.stderr)
            return 1
        print(f"sbom: {args.verify} verified")
        return 0

    if args.input is None or args.output is None:
        print(
            "sbom: --input and --output are required unless --verify is used",
            file=sys.stderr,
        )
        return 1
    try:
        raw = json.loads(Path(args.input).read_text(encoding="utf-8"))
        root = json.loads(Path(args.root_package).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise SbomError(str(error)) from error

    seen: dict[str, dict] = {}
    edges: dict[str, set[str]] = {}
    workspace = workspace_projects(raw)
    lockfile = read_lockfile(Path(args.lockfile))
    walk(raw, seen, edges, lockfile)
    document = build(
        seen,
        root,
        args.timestamp,
        lockfile=lockfile,
        node_modules=Path(args.node_modules),
        edges=edges,
        workspace=workspace,
        workspace_license=repository_license(
            Path(args.root_package).resolve().parent, root
        ),
    )
    Path(args.output).write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
    print(f"sbom: {len(document['components'])} component(s) -> {args.output}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SbomError as error:
        print(f"sbom: {error}", file=sys.stderr)
        sys.exit(1)
