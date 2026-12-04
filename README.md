# app-health

Daily health check for **Medibrisa Fee Desk** (`jfdelara/delara-medbilling`) and **Medibrisa MedBilling Logs** (`jfdelara/medbilling-logs`) web apps.
A plain Playwright/Node script. No AI model. It is quiet on pass and opens a `health-fail` issue on any failure.

- Workflow: `.github/workflows/daily-health.yml` (06:00 America/Edmonton daily, plus manual "Run workflow")
- Script: `scripts/health-check.mjs`; issue opener: `scripts/open-issue.sh`

## What it checks (desktop 1280x800 and iPhone-size touch 390x844)
- Fee Desk landing + `/web/` app and Logs landing + `/web/` app: HTTP 200, no console errors, load under 2 s (one fresh recheck if slow)
- Fee Desk: code search ("03.04A") and text search ("consult") each under 200 ms on the full fee list (specialty limit off), with real results
- Logs: first-run passcode setup, then the Today screen and its grid render
- Newest `main` of both app repos (read-only checkout, public): Fee Desk `tests/pipeline` + `tests/mobile/test_zoom_and_taps.py`; Logs `scripts/ci/run-tests.sh unit`. If a repo becomes private and the checkout fails, tests are skipped with a note (browser checks still run).

## Failure path
Any failed check fails the run and opens an issue labelled `health-fail` (or comments on the existing open one). A manual run with **test_failure = true** points Fee Desk at a bad URL and opens a `[TEST]` issue; close it afterwards.

## Undo
- Pause: Actions tab > "Daily app health" > "..." > Disable workflow (or `gh workflow disable daily-health.yml -R jfdelara/app-health`)
- Remove: Settings > Danger Zone > Archive repository (or `gh repo archive jfdelara/app-health`)

## Run locally
`npm ci && node scripts/health-check.mjs` (set `LOG_DIR=/some/dir` for a dated copy of the summary; `RUN_TESTS=1 FEEDESK_REPO_DIR=... LOGS_REPO_DIR=...` to run repo tests).
