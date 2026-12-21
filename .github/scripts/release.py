"""Fold changelog fragments, bump workspace versions and extract release notes.

The release is intentionally two-phase: `--write` prepares a reviewable release
pull request, and `--notes` supplies the tag/release notes after that PR merges.
No network, no git, no hidden side effects.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import re
import sys
from pathlib import Path

TYPES = ("added", "changed", "fixed", "security", "removed")
HEADINGS = {
    "added": "Added",
    "changed": "Changed",
    "fixed": "Fixed",
    "security": "Security",
    "removed": "Removed",
}
FRAGMENT_RE = re.compile(
    r"^(\d+)(?:-[a-z0-9][a-z0-9-]*)?\.(added|changed|fixed|security|removed)\.md$"
)
VERSION_RE = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$")
# A fragment lives one level below the root, but it is folded into a root-level
# CHANGELOG.md, where `../docs/x` resolves above the repository. Rebase inline
# links by one level so a folded entry points where the fragment pointed.
RELATIVE_LINK_RE = re.compile(r"\]\(\.\./")
DATE_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$")


class ReleaseError(Exception):
    """A release input is not mechanical or not reviewable."""


def read_fragments(directory: Path) -> list[dict]:
    fragments: list[dict] = []
    for path in sorted(directory.glob("*.md")):
        if path.name == "README.md":
            continue
        match = FRAGMENT_RE.match(path.name)
        if not match:
            raise ReleaseError(f"unexpected changelog fragment: {path.name}")
        body = path.read_text(encoding="utf-8").strip()
        if not body:
            raise ReleaseError(f"empty changelog fragment: {path.name}")
        fragments.append(
            {
                "path": path,
                "issue": int(match.group(1)),
                "type": match.group(2),
                "body": body,
            }
        )
    return fragments


def normalize_fragment_links(body: str) -> str:
    """Rebase a fragment body's inline repo-relative links to the repository root."""
    return RELATIVE_LINK_RE.sub("](", body)


LEADING_MARKER_RE = re.compile(r"^[-*+][ \t]+")


def strip_leading_marker(line: str) -> str:
    """The first line of a fragment body as a bullet, without a list marker.

    `changelog.d/README.md` asks a fragment for "one or two sentences in the
    imperative mood", but seventy-five of the fragments on `main` open with a
    `- ` list marker. `fold()` prefixes its own `- **#N** — `, so the marker
    reached `CHANGELOG.md` as a second dash and the release notes read
    `- **#170** — - `GET /v1/fragments` ...`.

    The marker must be followed by whitespace, so a first line that begins with
    `-5 °C` or `--flag` is left alone, and a line that is nothing but a marker
    keeps its text instead of becoming an empty bullet. Continuation lines are
    not touched: `fold()` indents them by two spaces and a nested bullet there
    is intended.

    `bullet_of()` reads the same line, so the duplicate guards compare the
    sentence the fold actually emits. Before this they compared the raw first
    line, which for a marker-led fragment still carried the `- ` and therefore
    could never equal a `published_bullets()` key.
    """
    stripped = LEADING_MARKER_RE.sub("", line, count=1)
    return stripped if stripped.strip() else line


def fold(fragments: list[dict], version: str, date: str) -> str:
    lines = [f"## [{version}] - {date}", ""]
    for kind in TYPES:
        items = sorted(
            (fragment for fragment in fragments if fragment["type"] == kind),
            key=lambda fragment: fragment["issue"],
        )
        if not items:
            continue
        lines.extend([f"### {HEADINGS[kind]}", ""])
        for fragment in items:
            body_lines = normalize_fragment_links(fragment["body"]).splitlines()
            lines.append(
                f"- **#{fragment['issue']}** — {strip_leading_marker(body_lines[0])}"
            )
            for extra in body_lines[1:]:
                lines.append(f"  {extra}" if extra else "")
            lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def insert_section(changelog: str, section: str) -> str:
    match = re.search(r"^## \[", changelog, flags=re.MULTILINE)
    if not match:
        raise ReleaseError("CHANGELOG.md has no '## [' section")
    return changelog[: match.start()] + section + "\n" + changelog[match.start() :]


def insert_release_section(changelog: str, section: str) -> str:
    """Insert a folded release in Keep a Changelog order.

    `## [Unreleased]` stays the first section: the finished release goes directly
    below it and above every released section, so the unreleased notes are not
    stranded under a release that already shipped. A file whose first section is a
    release has nothing unreleased to protect, so the new section still goes first
    (`insert_section`), keeping the newest release on top.
    """
    first = re.search(r"^## \[", changelog, flags=re.MULTILINE)
    if not first:
        raise ReleaseError("CHANGELOG.md has no '## [' section")
    unreleased = re.match(
        r"^## \[Unreleased\][^\n]*\n(?:.*?)(?=^## \[|\Z)",
        changelog[first.start() :],
        flags=re.MULTILINE | re.DOTALL,
    )
    if not unreleased:
        return insert_section(changelog, section)
    start = first.start()
    end = start + unreleased.end()
    block = changelog[start:end].rstrip("\n")
    return changelog[:start] + block + "\n\n" + section + "\n" + changelog[end:].lstrip("\n")


def extract_notes(changelog: str, version: str) -> str:
    pattern = re.compile(
        rf"^## \[{re.escape(version)}\][^\n]*\n(.*?)(?=^## \[|\Z)",
        flags=re.MULTILINE | re.DOTALL,
    )
    match = pattern.search(changelog)
    if not match:
        raise ReleaseError(f"CHANGELOG.md has no section for {version}")
    return match.group(1).strip() + "\n"


def update_versions(root: Path, version: str) -> list[Path]:
    paths = [
        root / "package.json",
        *sorted(root.glob("packages/*/package.json")),
        *sorted(root.glob("apps/*/package.json")),
    ]
    changed: list[Path] = []
    for path in paths:
        if not path.exists():
            continue
        data = json.loads(path.read_text(encoding="utf-8"))
        if data.get("version") == version:
            continue
        data["version"] = version
        path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        changed.append(path)
    spec = root / "openapi" / "latent.openapi.json"
    if spec.exists():
        data = json.loads(spec.read_text(encoding="utf-8"))
        info = data.get("info")
        if not isinstance(info, dict):
            raise ReleaseError(f"{spec} has no info object")
        if info.get("version") != version:
            info["version"] = version
            spec.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
            changed.append(spec)
    return changed


BULLET_RE = re.compile(r"^-\s+\*\*#\d+\*\*\s+\u2014\s+(?P<text>.+)$")


def bullet_of(fragment: dict) -> str:
    """The bullet text `fold` would emit for this fragment, whitespace-collapsed."""
    first = normalize_fragment_links(fragment["body"]).splitlines()[0]
    return " ".join(strip_leading_marker(first).split())


def published_bullets(changelog: str) -> dict[str, int]:
    """Every `- **#N** — text` already in the changelog, keyed by its text, with its line.

    The captured text is normalised through `strip_leading_marker()` because
    three lines already in `CHANGELOG.md` (`:118`, `:600`, `:880`) are
    historical products of the doubled-dash bug: `BULLET_RE` captures their
    text with a leading `- `. Keying them raw while `bullet_of()` strips the
    fragment side meant a fragment repeating one of those sentences was not
    refused (#726 round two).
    """
    published: dict[str, int] = {}
    for number, line in enumerate(changelog.splitlines(), start=1):
        match = BULLET_RE.match(line.strip())
        if match:
            text = " ".join(strip_leading_marker(match.group("text")).split())
            published.setdefault(text, number)
    return published


def find_duplicate_bullet(changelog: str, fragments: list[dict]) -> str | None:
    """Name the first fragment that repeats a bullet already published (#391).

    `CHANGELOG.md` is append-only: every section above `[Unreleased]` is a
    released record, so a matching bullet anywhere means "already shipped". The
    comparison is on the emitted bullet text, after link rebasing and whitespace
    collapsing, so a copy that keeps the title is caught; a retitled copy is not.
    """
    published = published_bullets(changelog)
    for fragment in fragments:
        bullet = bullet_of(fragment)
        if bullet in published:
            return (
                f"changelog fragment {fragment['path'].name} repeats a bullet already "
                f"in CHANGELOG.md:{published[bullet]}: {bullet}"
            )
    return None


TRAILING_REF_RE = re.compile(r"\s*\(#\d+\)$")


def bullet_key(fragment: dict) -> str:
    """The sentence `find_duplicate_fragment` compares: the emitted bullet minus its ref.

    The convention is `title (#<pull request>)`, so two fragments carrying the same
    sentence and differing only in that reference are unequal as emitted bullets
    while rendering the same sentence twice under one heading — the case #401
    accepts as a duplicate. Dropping the trailing reference is the narrowest
    normalisation that catches it: everything before it must still match, so a
    reworded bullet is not caught.
    """
    return TRAILING_REF_RE.sub("", bullet_of(fragment)).rstrip()


def find_duplicate_fragment(fragments: list[dict]) -> str | None:
    """Name the first fragment that repeats a bullet of an earlier one in this fold (#401).

    `#391` covers a bullet that already shipped; this covers the other half: two
    fragments in the same fold render the same bullet into one section, and
    because `CHANGELOG.md` is append-only the duplicate becomes permanent history
    the shipped-bullet guard can no longer see. The comparison is per type, on
    `bullet_key`, so a `changed` and a `fixed` fragment carrying the same line are
    different entries under different headings, while one sentence with two
    different pull-request references is one duplicate.
    """
    seen: dict[tuple[str, str], dict] = {}
    for fragment in sorted(fragments, key=lambda fragment: fragment["path"].name):
        bullet = bullet_of(fragment)
        earlier = seen.get((fragment["type"], bullet_key(fragment)))
        if earlier is not None:
            return (
                f"duplicate changelog bullet in changelog.d/{fragment['path'].name}: "
                f"\"{bullet}\" repeats changelog.d/{earlier['path'].name}"
            )
        seen[(fragment["type"], bullet_key(fragment))] = fragment
    return None


def prepare(root: Path, version: str, date: str) -> tuple[list[dict], str, str]:
    fragments = read_fragments(root / "changelog.d")
    if not fragments:
        raise ReleaseError("no changelog fragments to release")
    changelog_path = root / "CHANGELOG.md"
    changelog = changelog_path.read_text(encoding="utf-8")
    duplicate = find_duplicate_bullet(changelog, fragments)
    if duplicate:
        raise ReleaseError(duplicate)
    duplicate = find_duplicate_fragment(fragments)
    if duplicate:
        raise ReleaseError(duplicate)
    section = fold(fragments, version, date)
    updated = insert_release_section(changelog, section)
    return fragments, section, updated


def write(root: Path, version: str, date: str) -> tuple[list[dict], list[Path]]:
    fragments, _, updated = prepare(root, version, date)
    (root / "CHANGELOG.md").write_text(updated, encoding="utf-8")
    changed = update_versions(root, version)
    for fragment in fragments:
        fragment["path"].unlink()
    return fragments, changed


def sha256sums(paths: list[Path]) -> str:
    """`sha256sum` output for the release artifacts, sorted by file name.

    Two-space separator and a bare basename: that is what `sha256sum -c` accepts,
    and the release publishes the files under those names.
    """
    lines: list[str] = []
    for path in sorted(paths, key=lambda item: item.name):
        if not path.is_file():
            raise ReleaseError(f"artifact is missing: {path}")
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        lines.append(f"{digest}  {path.name}")
    if not lines:
        raise ReleaseError("no artifacts to sum: a release needs at least its archive")
    return "\n".join(lines) + "\n"


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True)
    parser.add_argument("--date", default=dt.date.today().isoformat())
    parser.add_argument("--root", default=str(Path(__file__).resolve().parents[2]))
    parser.add_argument("--write", action="store_true")
    parser.add_argument(
        "--notes",
        action="store_true",
        help="print the CHANGELOG section for --version instead of folding",
    )
    parser.add_argument(
        "--sha256sums",
        nargs="+",
        metavar="FILE",
        help="print sha256sum -c lines for the release artifacts",
    )
    parser.add_argument(
        "--release-flags",
        action="store_true",
        help=(
            "print the gh release flags for --version: a hyphenated version is a "
            "prerelease and never Latest; a final version is Latest"
        ),
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv or sys.argv[1:])
    if not VERSION_RE.match(args.version):
        raise ReleaseError(f"not a semantic version: {args.version}")
    if args.sha256sums:
        print(sha256sums([Path(item) for item in args.sha256sums]), end="")
        return 0
    if args.release_flags:
        # One implementation of the publish rule; release.yml only consumes it.
        print(
            "--prerelease --latest=false"
            if "-" in args.version
            else "--latest"
        )
        return 0
    if not DATE_RE.match(args.date):
        raise ReleaseError(f"not a YYYY-MM-DD date: {args.date}")
    root = Path(args.root).resolve()

    if args.notes:
        notes = extract_notes(
            (root / "CHANGELOG.md").read_text(encoding="utf-8"), args.version
        )
        print(notes, end="")
        return 0

    if args.write:
        fragments, changed = write(root, args.version, args.date)
        print(f"release {args.version}: folded {len(fragments)} fragment(s)")
        for path in changed:
            print(f"version: {path.relative_to(root)}")
        return 0

    fragments, section, _ = prepare(root, args.version, args.date)
    print(section, end="")
    print(f"check: {len(fragments)} fragment(s) ready; run with --write to apply")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except ReleaseError as error:
        print(f"release: {error}", file=sys.stderr)
        sys.exit(1)
