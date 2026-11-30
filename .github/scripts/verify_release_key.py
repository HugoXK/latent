#!/usr/bin/env python3
"""Verify the release signing-key asset before it is published.

`release.yml` exports the public half of the release key and uploads it as a
release asset. Non-emptiness is not an assertion: `test -s` passes on the
literal string "this is not a key". This guard checks what a consumer needs:

* exactly one armored PUBLIC KEY BLOCK, with no ``PRIVATE KEY`` marker;
* the primary fingerprint reported by gpg equals the fingerprint from the
  same run (``RELEASE_GPG_FINGERPRINT``);
* exactly one UID is present, so a multi-UID export cannot ship.

Every refusal is named so the workflow log says why, not just "exit 1".
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys

HEADER = "-----BEGIN PGP PUBLIC KEY BLOCK-----"
FOOTER = "-----END PGP PUBLIC KEY BLOCK-----"


def refuse(code: str, detail: str) -> "NoReturn":
    print(f"release refused: {code} ({detail})")
    raise SystemExit(1)


def main(argv: list[str]) -> None:
    if len(argv) != 3:
        refuse("KEY-EXPORT-USAGE", "usage: verify_release_key.py <asset.asc> <fingerprint>")

    asset, expected_raw = argv[1], argv[2]
    expected = re.sub(r"[^0-9A-Fa-f]", "", expected_raw).upper()
    if len(expected) not in (40, 64):
        refuse("KEY-EXPORT-FINGERPRINT", f"{expected_raw!r} is not a full fingerprint")

    if not os.path.isfile(asset) or os.path.getsize(asset) == 0:
        refuse("KEY-EXPORT-EMPTY", f"{asset} is missing or empty; the fingerprint must name an imported key")

    with open(asset, encoding="utf-8", errors="replace") as handle:
        text = handle.read()

    if "PRIVATE KEY" in text:
        refuse("KEY-EXPORT-PRIVATE", "the asset contains a PRIVATE KEY block")

    if text.count(HEADER) != 1 or FOOTER not in text:
        refuse("KEY-EXPORT-NOT-A-KEY", f"{asset} is not exactly one armored public key block")

    gpg = shutil.which("gpg")
    if not gpg:
        refuse("KEY-EXPORT-GPG-MISSING", "gpg is required to read the exported key")

    listing = subprocess.run(
        [gpg, "--batch", "--show-keys", "--with-colons", asset],
        capture_output=True,
        text=True,
    )
    if listing.returncode != 0:
        refuse("KEY-EXPORT-NOT-A-KEY", "gpg could not parse the asset as a public key")

    primary = None
    uids = 0
    in_public = False
    for line in listing.stdout.splitlines():
        fields = line.split(":")
        record = fields[0]
        if record == "pub":
            in_public = True
        elif record == "sub":
            in_public = False
        elif record == "fpr" and in_public and primary is None and len(fields) > 9:
            primary = fields[9].upper()
        elif record == "uid":
            uids += 1

    if primary is None:
        refuse("KEY-EXPORT-NOT-A-KEY", "gpg found no public key packet in the asset")
    if primary != expected:
        refuse(
            "KEY-EXPORT-FINGERPRINT",
            f"asset fingerprint {primary} does not equal RELEASE_GPG_FINGERPRINT {expected}",
        )
    if uids != 1:
        code = "KEY-EXPORT-MULTI-UID" if uids > 1 else "KEY-EXPORT-NO-UID"
        refuse(code, f"the asset carries {uids} UID(s); exactly one release UID may ship")

    print(f"release key verified: {primary} with 1 UID")


if __name__ == "__main__":
    main(sys.argv)
