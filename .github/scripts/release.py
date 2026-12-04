"""Fold changelog fragments, bump workspace versions and extract release notes.

The release is intentionally two-phase: `--write` prepares a reviewable release
pull request, and `--notes` supplies the tag/release notes after that PR merges.
No network, no git, no hidden side effects.
"""

from __future__ import annotations

import argparse
import datetime as dt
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
# A released bullet: `- **#186** — cli: one JSON envelope ...` (em dash U+2014).
# Only that shape is compared; every bullet in CHANGELOG.md uses it, and a bullet
# in another shape has no title to compare against.
CHANGELOG_BULLET_RE = re.compile(r"^- \*\*#\d+\*\* — (?P<title>.+)$")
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
            lines.append(f"- **#{fragment['issue']}** — {body_lines[0]}")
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


def bullet_title(text: str) -> str:
    """The title a folded bullet carries, as the comparison sees it.

    The fold prints the fragment body's first line after the `- **#N** —`
    marker, so the two sides of a duplicate comparison are that line and the
    text a released bullet already carries. Whitespace is collapsed because a
    reflowed line is the same sentence; a leading list marker is dropped because
    a fragment body may keep the `- ` its author typed, and the fold does not
    strip it (the emitted bullet then carries it too).
    """
    title = " ".join(text.split())
    if title.startswith("- "):
        title = title[2:].strip()
    return title


def released_bullets(changelog: str) -> dict[str, int]:
    """Map each released bullet's title to the first `CHANGELOG.md` line holding it."""
    bullets: dict[str, int] = {}
    for number, line in enumerate(changelog.splitlines(), start=1):
        match = CHANGELOG_BULLET_RE.match(line)
        if not match:
            continue
        bullets.setdefault(bullet_title(match.group("title")), number)
    return bullets


def find_duplicate_bullets(
    fragments: list[dict], changelog: str
) -> list[str]:
    """Every fragment bullet that a released bullet or an earlier fragment repeats.

    #331 was the live case: its fragment's first line was byte-identical to the
    `#186` bullet already released at `CHANGELOG.md:514`, so the fold would have
    published that bullet twice. The fold and `write()` both go through
    `prepare()`, so refusing here refuses before `CHANGELOG.md`, the versions or
    the fragments are touched.
    """
    released = released_bullets(changelog)
    seen: dict[str, str] = {}
    problems: list[str] = []
    for fragment in fragments:
        first = normalize_fragment_links(fragment["body"]).splitlines()[0]
        title = bullet_title(first)
        if not title:
            continue
        name = fragment["path"].name
        if title in released:
            problems.append(
                f'duplicate changelog bullet in changelog.d/{name}: "{title}" '
                f"already at CHANGELOG.md:{released[title]}"
            )
        elif title in seen:
            problems.append(
                f'duplicate changelog bullet in changelog.d/{name}: "{title}" '
                f"is also in changelog.d/{seen[title]}"
            )
        else:
            seen[title] = name
    return problems


def prepare(root: Path, version: str, date: str) -> tuple[list[dict], str, str]:
    fragments = read_fragments(root / "changelog.d")
    if not fragments:
        raise ReleaseError("no changelog fragments to release")
    changelog_path = root / "CHANGELOG.md"
    changelog = changelog_path.read_text(encoding="utf-8")
    duplicates = find_duplicate_bullets(fragments, changelog)
    if duplicates:
        raise ReleaseError("\n".join(duplicates))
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
