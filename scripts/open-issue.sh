#!/usr/bin/env bash
# Opens (or comments on the existing open) `health-fail` issue in this repo. Called only when the check failed.
# Needs: gh, GH_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SERVER_URL; optional OUT_DIR, HEALTH_TEST.
set -euo pipefail
OUT_DIR="${OUT_DIR:-out}"
RUN_URL="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
TEST_PREFIX=""; [ -n "${HEALTH_TEST:-}" ] && TEST_PREFIX="[TEST] "
if [ -f "$OUT_DIR/health-summary.md" ]; then
  FAILS=$(grep -c '^- FAIL' "$OUT_DIR/health-summary.md" || true)
  TITLE="${TEST_PREFIX}App health check failed: ${FAILS} problem(s)"
  BODY=$(printf '%s\n\n%s\n\nRun log: %s\n' "$( [ -n "$TEST_PREFIX" ] && echo 'This is a deliberate failure-path TEST (bad URL). Safe to ignore and close.' )" "$(cat "$OUT_DIR/health-summary.md")" "$RUN_URL")
else
  TITLE="${TEST_PREFIX}App health check could not run"
  BODY=$(printf 'The health check crashed before producing a report (workflow or browser setup problem).\n\nRun log: %s\n' "$RUN_URL")
fi
gh label create health-fail --color B60205 --description "Daily app health check failed" --force >/dev/null
# Only reuse an open issue of the same kind (a real failure never gets a test comment, and vice versa)
EXISTING=$(gh issue list --label health-fail --state open --json number,title --limit 50 \
  | TEST_PREFIX="$TEST_PREFIX" node -e '
const l=JSON.parse(require("fs").readFileSync(0,"utf8")), t=process.env.TEST_PREFIX;
const m=l.find(i=>t? i.title.startsWith(t) : !i.title.startsWith("[TEST]")); console.log(m?m.number:"")')
if [ -n "$EXISTING" ]; then
  gh issue comment "$EXISTING" --body "$BODY"
  echo "Commented on existing issue #$EXISTING"
else
  gh issue create --title "$TITLE" --label health-fail --body "$BODY"
fi
