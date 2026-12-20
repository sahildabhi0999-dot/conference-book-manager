#!/usr/bin/env bash
# Builds the production Docker stack as a separate, throwaway Compose project ("cbm-e2e"), runs the
# API and browser end-to-end tests against https://localhost, then removes that project and its
# volumes. It never touches another Compose project, so a real deployment (project "cbm-prod") and
# its data are left alone. Ports 80 and 443 must be free.
#
#   scripts/e2e-stack.sh           run and clean up
#   scripts/e2e-stack.sh --keep    leave the stack running afterwards (remove later with --down)
#   scripts/e2e-stack.sh --down    remove a stack left by --keep
#
# CBM_COMPOSE_OVERRIDE=path/to/extra.yml adds a Compose override (for example build settings
# for a corporate proxy).
#
# Needs Docker with Compose v2, Python with backend/requirements.txt (PYTHON, default python3)
# and Node.js (the e2e/ packages are installed on first use).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROJECT=cbm-e2e
WORK="$ROOT/e2e/out"
ENV_FILE="$WORK/stack.env"
PYTHON="${PYTHON:-python3}"
MODE="${1:-}"
mkdir -p "$WORK"
FILES=(-f "$ROOT/docker-compose.prod.yml")
[[ -n "${CBM_COMPOSE_OVERRIDE:-}" ]] && FILES+=(-f "$CBM_COMPOSE_OVERRIDE")
compose() { docker compose -p "$PROJECT" "${FILES[@]}" --env-file "$ENV_FILE" "$@"; }

if [[ "$MODE" == "--down" ]]; then
  [[ -f "$ENV_FILE" ]] && compose down -v --remove-orphans
  exit 0
fi

# Fresh random secrets for this run only (the file stays inside e2e/out, which Git ignores).
rand() { "$PYTHON" -c "import secrets; print(secrets.token_urlsafe($1))"; }
ADMIN_EMAIL="admin@e2e.example.org"
ADMIN_PASSWORD="E2e-Admin-$(rand 12)"
cat > "$ENV_FILE" <<ENV
SITE_ADDRESS=localhost
POSTGRES_DB=cbm_e2e
POSTGRES_USER=cbm_e2e
POSTGRES_PASSWORD=$(rand 24)
JWT_SECRET=$(rand 48)
ENV

cleanup() {
  if [[ "$MODE" != "--keep" ]]; then
    echo "--- removing the throwaway stack"
    compose down -v --remove-orphans >/dev/null 2>&1 || true
  else
    printf 'E2E_ADMIN_EMAIL=%s\nE2E_ADMIN_PASSWORD=%s\n' "$ADMIN_EMAIL" "$ADMIN_PASSWORD" > "$WORK/admin.env"
    echo "--- stack left running at https://localhost (admin sign-in in e2e/out/admin.env); remove with scripts/e2e-stack.sh --down"
  fi
}
trap cleanup EXIT

echo "--- building and starting the stack"
compose up -d --build
echo "--- waiting for readiness"
for _ in $(seq 1 90); do
  if curl -fsk --max-time 5 https://localhost/api/health/ready | grep -q '"status":"ready"'; then break; fi
  sleep 2
done
curl -fsk https://localhost/api/health/ready

echo; echo "--- creating the platform admin for this run"
compose exec -T -e E2E_ADMIN_EMAIL="$ADMIN_EMAIL" -e E2E_ADMIN_PASSWORD="$ADMIN_PASSWORD" api python -c "
import os
from app.database import SessionLocal
from app.bootstrap_platform_admin import create_first_platform_admin
create_first_platform_admin(SessionLocal(), os.environ['E2E_ADMIN_EMAIL'], os.environ['E2E_ADMIN_PASSWORD'])
print('admin created')"

export E2E_BASE=https://localhost E2E_API=https://localhost/api E2E_ADMIN_EMAIL="$ADMIN_EMAIL" E2E_ADMIN_PASSWORD="$ADMIN_PASSWORD" E2E_OUT="$WORK"
STATUS=0
echo; echo "--- API end-to-end"
"$PYTHON" "$ROOT/e2e/api_e2e.py" || STATUS=1
echo; echo "--- browser end-to-end"
if [[ ! -d "$ROOT/e2e/node_modules" ]]; then (cd "$ROOT/e2e" && npm install --no-audit --no-fund && npx playwright install chromium); fi
node "$ROOT/e2e/browser_e2e.js" || STATUS=1
echo; echo "--- API log excerpt (errors only)"
compose logs api 2>/dev/null | grep -E '"level": "(error|critical)"' | tail -n 20 || true
exit $STATUS
