#!/usr/bin/env bash
# Run the gate unit tests, preferring the base branch's test files so a PR
# cannot weaken them, and against the head's gate scripts so the head code is
# what is exercised. On the first PR that introduces the tests there is nothing
# on the base yet; fall back to the head tests and say so.
#
# usage: gate-tests.sh <base-sha-or-ref>
set -euo pipefail

BASE="${1-}"
if [ -z "$BASE" ]; then
  # `#632`: CI passes an empty BASE_SHA on `workflow_dispatch`, because the step's
  # env reads `pull_request.base.sha || event.before` and a dispatch has neither.
  # The resolution cannot live in ci.yml: ADR 0015 section 3 publishes
  # `ci-ok-published` red for any pull request whose head ci.yml differs from the
  # default branch. So resolve here from the event payload CI already exports, and
  # only when the argument was passed but empty — no argument is still an error,
  # so nothing gets an implicit base by forgetting to ask for one.
  if [ "$#" -eq 0 ]; then
    echo "gate-tests.sh: base sha or ref required (usage: gate-tests.sh <base-sha-or-ref>)" >&2
    exit 1
  fi
  resolved=""
  from_source="event payload"
  if [ -n "${GITHUB_EVENT_PATH:-}" ] && [ -f "${GITHUB_EVENT_PATH}" ]; then
    resolved="$(python3 - "${GITHUB_EVENT_PATH}" <<'PY'
import json
import sys

try:
    with open(sys.argv[1], encoding="utf-8") as handle:
        event = json.load(handle)
except (OSError, ValueError):
    event = {}
if not isinstance(event, dict):
    event = {}
pull_request = event.get("pull_request") or {}
base = pull_request.get("base") if isinstance(pull_request, dict) else None
sha = (base or {}).get("sha") if isinstance(base, dict) else ""
before = event.get("before") or ""
if sha:
    print(sha)
elif before and before.strip("0"):
    print(before)
PY
)"
  fi
  if [ -z "$resolved" ]; then
    resolved="$(git merge-base origin/main HEAD 2>/dev/null || true)"
    from_source="merge-base origin/main HEAD"
  fi
  if [ -z "$resolved" ]; then
    echo "::error title=ci::gate-tests could not resolve a base sha (event=${GITHUB_EVENT_NAME:-unknown}, head=$(git rev-parse HEAD 2>/dev/null || echo unknown))" >&2
    exit 1
  fi
  printf 'gate-tests base: %s (from %s)\n' "$resolved" "$from_source"
  BASE="$resolved"
fi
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
