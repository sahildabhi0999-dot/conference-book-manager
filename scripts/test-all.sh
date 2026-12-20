#!/usr/bin/env bash
# One command for the whole automated test pipeline.
#
#   scripts/test-all.sh            static checks + unit/integration tests + production build
#   scripts/test-all.sh --e2e      the above, then API + browser end-to-end tests against a
#                                  throwaway Docker stack (scripts/e2e-stack.sh)
#
# Optional: CBM_TEST_POSTGRES_URL=postgresql+psycopg://user@host/empty_test_db also runs the
# PostgreSQL migration test (use a disposable database: the test creates and drops tables).
# PYTHON selects the interpreter with backend/requirements.txt installed (default: python3).
# Prints a summary and exits non-zero if any stage failed. Nothing is skipped silently.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PYTHON="${PYTHON:-python3}"
RUN_E2E=0
[[ "${1:-}" == "--e2e" ]] && RUN_E2E=1
declare -a SUMMARY=()
FAILED=0

stage() {
  local name="$1"; shift
  echo; echo "=== $name"
  local started=$SECONDS
  if "$@"; then
    SUMMARY+=("PASS  $name ($((SECONDS - started))s)")
  else
    SUMMARY+=("FAIL  $name ($((SECONDS - started))s)"); FAILED=1
  fi
}
skip() { SUMMARY+=("SKIP  $1 — $2"); echo; echo "=== $1: skipped ($2)"; }

cd "$ROOT/backend"
stage "backend: dependency consistency (pip check)" "$PYTHON" -m pip check
if "$PYTHON" -m pip_audit --version >/dev/null 2>&1; then
  stage "backend: known vulnerabilities (pip-audit)" "$PYTHON" -m pip_audit -r requirements.txt --progress-spinner off
else
  skip "backend: known vulnerabilities (pip-audit)" "install with: $PYTHON -m pip install pip-audit"
fi
stage "backend: compile all modules" "$PYTHON" -m compileall -q app
stage "backend: tests (pytest)" env JOB_WORKER_ENABLED=false "$PYTHON" -m pytest -q
if [[ -n "${CBM_TEST_POSTGRES_URL:-}" ]]; then
  stage "backend: PostgreSQL migration test" "$PYTHON" -m pytest -q tests/test_migrations.py
else
  skip "backend: PostgreSQL migration test" "set CBM_TEST_POSTGRES_URL to a disposable database"
fi

cd "$ROOT/frontend"
if [[ ! -d node_modules ]]; then stage "frontend: install (npm ci)" npm ci --no-audit --no-fund; fi
stage "frontend: known vulnerabilities (npm audit, production deps)" npm audit --omit=dev --audit-level=high
stage "frontend: typecheck (tsc)" npx tsc --noEmit
stage "frontend: unit tests (vitest)" npx vitest run
stage "frontend: production build (next build)" env NEXT_TELEMETRY_DISABLED=1 npx next build
git -C "$ROOT" checkout -- frontend/next-env.d.ts frontend/tsconfig.tsbuildinfo 2>/dev/null || true

if [[ $RUN_E2E == 1 ]]; then
  stage "end-to-end: API + browser on a throwaway Docker stack" "$ROOT/scripts/e2e-stack.sh"
else
  skip "end-to-end tests" "run with --e2e (needs Docker)"
fi

echo; echo "================ summary"
printf '%s\n' "${SUMMARY[@]}"
exit $FAILED
