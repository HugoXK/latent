#!/usr/bin/env bash
# Run the gate unit tests, preferring the base branch's test files so a PR
# cannot weaken them, and against the head's gate scripts so the head code is
# what is exercised. On the first PR that introduces the tests there is nothing
# on the base yet; fall back to the head tests and say so.
#
# usage: gate-tests.sh <base-sha-or-ref>
set -euo pipefail

BASE="${1:?base sha or ref required}"
DIR=".github/scripts"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

integrity_out="$(bash "$DIR/test-integrity.sh" "$BASE" "$DIR")"
printf '%s\n' "$integrity_out"
# A registered correction is a base test whose pinned expectation the renderer
# contradicts; `test-integrity.sh` has already checked that the registration names a
# decision ADR that cites the issue, names the test, is not a test of the guard, and
# keeps the method/assert counts. Those paths run from the head copy below, because
# the base copy asserts the conclusion the correction exists to fix (#270). The list
# comes from the explicit mode, not from the verdict text, so rewording a message
# cannot quietly move a test back to its base copy.
corrections="$(bash "$DIR/test-integrity.sh" --registered-paths "$BASE" "$DIR")"

# Tests that read a repository file (release.yml, data/schemas/*) must not resolve
# it relative to __file__: in base mode they run from a flat temp dir.
export REPO_ROOT="$(pwd)"
# The base ref is exported so a test that must compare base and head trees (the
# release fold check) can `git show "$BASE_SHA:..."` without a network fetch.
export BASE_SHA="$BASE"

# The drift assertions read the workflow this PR ships. Anti-weakening lives in
# the base copies of the tests and in test-integrity.sh, not in which ci.yml the
# assertions read; feeding them the base workflow made them tautological.
export CI_YML_PATH="$(cd "$DIR/.." && pwd)/workflows/ci.yml"

found=0
while IFS= read -r path; do
  [ -n "$path" ] || continue
  git show "$BASE:$path" > "$TMP/$(basename "$path")"
  found=1
done < <(git ls-tree -r --name-only "$BASE" "$DIR" | grep -E '^.*/test_.*\.py$' || true)

for path in "$DIR"/*.py "$DIR"/*.sh; do
  [ -e "$path" ] || continue
  case "$(basename "$path")" in
    test_*) continue ;;
  esac
  cp "$path" "$TMP/"
done

if [ "$found" -eq 1 ]; then
  # Also run the PR's own new test files: base mode copies only files that exist
  # on base, so a PR adding test_new.py would otherwise never execute it.
  # Editing or deleting a base test is still caught by test-integrity.sh above.
  for path in "$DIR"/test_*.py; do
    [ -e "$path" ] || continue
    name="$(basename "$path")"
    if ! git cat-file -e "$BASE:$DIR/$name" 2>/dev/null; then
      cp "$path" "$TMP/"
    fi
  done
  # Registered corrections run from the head copy: the base copy pins an
  # expectation the renderer contradicts, and the registration is what justifies
  # the difference (validated by test-integrity.sh above, never assumed here).
  for path in $corrections; do
    [ -e "$path" ] || continue
    cp "$path" "$TMP/$(basename "$path")"
    echo "correction: running the head copy of $(basename "$path")"
  done
  # Base-branch test code against head scripts. Anti-weakening is the base copy
  # of the tests plus test-integrity.sh, not which ci.yml they read.
  echo "running base-branch gate tests against head scripts"
  (cd "$TMP" && python3 -m unittest discover -s . -p "test_*.py")
else
  # Bootstrap: no base tests exist yet, so run the head tests in place; they read
  # the head workflow through the same CI_YML_PATH.
  echo "no gate tests on $BASE yet; running head tests (bootstrap)"
  python3 -m unittest discover -s "$DIR" -p "test_*.py"
fi
