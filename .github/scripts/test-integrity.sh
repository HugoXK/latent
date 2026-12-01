#!/usr/bin/env bash
# Fail when a gate test that exists on the base branch differs at the PR head.
# `gate-tests` runs from the checked-out head, so without this a PR could weaken
# or delete a gate test and still go green. New test files are allowed; changing
# or removing a base test is not.
#
# One narrow exception: a renderer-corrected assertion. A pinned expectation that
# the real renderer contradicts (measured, not argued) cannot be fixed without
# touching a base test, so the head may register that single path in the
# corrections file. The registration is only honoured when it also names an ADR
# that exists at the head, cites the issue as `#<number>`, and names the corrected
# file — the correction is then reviewable as a decision about this test, not as a
# silent weakening through a general ADR that never discusses it. A deletion is
# never a correction, and this channel is not an independent approver: the
# registration ships in the pull request it authorises, so the control is the T2
# review plus the ADR, which is exactly why the conditions are mechanical.
#
# usage: test-integrity.sh <base-sha-or-ref> [scripts-dir]
set -euo pipefail

BASE="${1:?base sha or ref required}"
DIR="${2:-.github/scripts}"
CORRECTIONS="${CORRECTIONS_FILE:-.github/agent/test-corrections.txt}"
status=0

# True when `path` is a registered correction: a matching line whose ADR exists,
# cites the issue number, and names this test file. Any malformed or unverifiable
# line is ignored, so the caller reports the ordinary weakening failure.
correction_for() {
  local path="$1" cpath cadr cissue _
  [ -f "$CORRECTIONS" ] || return 1
  while read -r cpath cadr cissue _; do
    [ -n "${cpath:-}" ] || continue
    case "$cpath" in \#*) continue ;; esac
    [ "$cpath" = "$path" ] || continue
    [ -n "${cadr:-}" ] && [ -n "${cissue:-}" ] || continue
    [ -f "$cadr" ] || continue
    # The issue must be cited as `#<number>`, so a correction cannot be claimed
    # by an ADR that merely mentions the number in prose or in a date.
    grep -qE "(^|[^0-9])#${cissue}([^0-9]|$)" "$cadr" || continue
    # The ADR must name the file it authorises, so a registration cannot point at
    # a general decision that cites the issue but never discusses this test.
    grep -qF -- "${path##*/}" "$cadr" || continue
    return 0
  done <"$CORRECTIONS"
  return 1
}

for path in "$DIR"/test_*.py; do
  [ -e "$path" ] || continue
  if git cat-file -e "$BASE:$path" 2>/dev/null; then
    if ! git diff --quiet "$BASE" -- "$path"; then
      if correction_for "$path"; then
        # Machine-readable first: `gate-tests.sh` runs the head copy of every
        # path named here instead of the base copy, so the corrected assertion is
        # the one exercised. The line is printed only after every condition held.
        echo "correction: $path"
        echo "ok: $path is a registered correction ($CORRECTIONS)"
      else
        echo "FAIL: $path differs from $BASE; gate tests must not be weakened in a PR" >&2
        status=1
      fi
    fi
  fi
done

for path in $(git ls-tree -r --name-only "$BASE" "$DIR" | grep -E '^.*/test_.*\.py$' || true); do
  if [ ! -e "$path" ]; then
    echo "FAIL: $path exists on $BASE but is deleted at the head" >&2
    status=1
  fi
done

if [ "$status" -eq 0 ]; then
  echo "ok: gate tests are not weakened against $BASE"
fi
exit "$status"
