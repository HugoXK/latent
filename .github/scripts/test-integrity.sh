#!/usr/bin/env bash
# Fail when a gate test that exists on the base branch differs at the PR head.
# `gate-tests` runs from the checked-out head, so without this a PR could weaken
# or delete a gate test and still go green. New test files are allowed; changing
# or removing a base test is not.
#
# One narrow exception: a renderer-corrected assertion. A pinned expectation that
# the real renderer contradicts (measured, not argued) cannot be fixed without
# touching a base test, so the head may register that single path in the
# corrections file. A registration is honoured only when all of these hold:
#
#   1. the named record is an ADR under `docs/decisions/`, exists at the head, and
#      cites the issue as `#<number>` — a changelog fragment or a scratch note is
#      not a decision, so it cannot authorise an edit;
#   2. that ADR names the corrected file (basename), so a general decision that
#      never discusses this test cannot cover it;
#   3. the file is not a test of this guard (`test_gate_*`, `test_test_integrity*`,
#      `test_integrity*`): the guard's own recursion cannot be corrected by the
#      pull request it is checking;
#   4. the head keeps at least the base's number of `def test_` methods and
#      `assert` lines, so a "correction" cannot rename or delete a method or empty
#      an assertion — a corrected expectation changes a value, not the test body;
#   5. the file is not deleted.
#
# This channel is not an independent approver: the registration ships in the pull
# request it authorises, so the control is the T2 review plus the ADR. The
# conditions above are mechanical so that every remaining weakness is declared.
#
# usage: test-integrity.sh <base-sha-or-ref> [scripts-dir]
#        test-integrity.sh --registered-paths <base-sha-or-ref> [scripts-dir]
set -euo pipefail

CORRECTIONS="${CORRECTIONS_FILE:-.github/agent/test-corrections.txt}"
status=0

case "${1:-}" in
  --registered-paths)
    MODE=registered
    BASE="${2:?base sha or ref required}"
    DIR="${3:-.github/scripts}"
    ;;
  *)
    MODE=verdict
    BASE="${1:?base sha or ref required}"
    DIR="${2:-.github/scripts}"
    ;;
esac

# True when `path` is a registered correction against `base`. Every condition is
# re-checked here and any unverifiable line is ignored, so the caller reports the
# ordinary weakening failure.
correction_for() {
  local path="$1" base="$2"
  local name="${path##*/}"
  local cpath cadr cissue _
  local base_defs head_defs base_asserts head_asserts
  [ -f "$CORRECTIONS" ] || return 1
  # A test of the guard cannot be corrected by the pull request it guards.
  case "$name" in
    test_gate_* | test_test_integrity* | test_integrity*) return 1 ;;
  esac
  while read -r cpath cadr cissue _; do
    [ -n "${cpath:-}" ] || continue
    case "$cpath" in \#*) continue ;; esac
    [ "$cpath" = "$path" ] || continue
    [ -n "${cadr:-}" ] && [ -n "${cissue:-}" ] || continue
    # Only a decision record can authorise a correction, and only one that exists
    # at the head: a changelog fragment or a note is not an ADR.
    case "$cadr" in docs/decisions/*.md) ;; *) continue ;; esac
    [ -f "$cadr" ] || continue
    # The issue must be cited as `#<number>`, so a correction cannot be claimed
    # by an ADR that merely mentions the number in prose or in a date.
    grep -qE "(^|[^0-9])#${cissue}([^0-9]|$)" "$cadr" || continue
    # The ADR must name the file it authorises, so a registration cannot point at
    # a general decision that cites the issue but never discusses this test.
    grep -qF -- "$name" "$cadr" || continue
    # A correction swaps an expected value; it never removes a test method or an
    # assertion. Both counts are taken from the two revisions, not from the ADR.
    if git cat-file -e "$base:$path" 2>/dev/null; then
      base_defs=$(git show "$base:$path" | grep -cE '^[[:space:]]*def test_' || true)
      head_defs=$(grep -cE '^[[:space:]]*def test_' "$path" || true)
      [ "${head_defs:-0}" -ge "${base_defs:-0}" ] || continue
      base_asserts=$(git show "$base:$path" | grep -cE 'assert' || true)
      head_asserts=$(grep -cE 'assert' "$path" || true)
      [ "${head_asserts:-0}" -ge "${base_asserts:-0}" ] || continue
    fi
    return 0
  done <"$CORRECTIONS"
  return 1
}

# Machine interface. `gate-tests.sh` must run the head copy of exactly the paths
# the verdict accepts, and must not have to parse the verdict text to learn them: a
# reworded message would silently send it back to the base copy. This mode prints
# one validated path per line and nothing else, and never reports a verdict.
if [ "$MODE" = registered ]; then
  for path in "$DIR"/test_*.py; do
    [ -e "$path" ] || continue
    git cat-file -e "$BASE:$path" 2>/dev/null || continue
    if git diff --quiet "$BASE" -- "$path"; then continue; fi
    if correction_for "$path" "$BASE"; then
      printf '%s\n' "$path"
    fi
  done
  exit 0
fi

for path in "$DIR"/test_*.py; do
  [ -e "$path" ] || continue
  if git cat-file -e "$BASE:$path" 2>/dev/null; then
    if ! git diff --quiet "$BASE" -- "$path"; then
      if correction_for "$path" "$BASE"; then
        # Log line only: `gate-tests.sh` asks for `--registered-paths` when it
        # needs the machine-readable list, so no consumer depends on this wording.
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
