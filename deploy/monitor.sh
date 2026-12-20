#!/bin/sh
# Outage check for cron (every 5 minutes is typical):
#   */5 * * * * /opt/cbm/deploy/monitor.sh https://books.example.edu >> /var/log/cbm-monitor.log 2>&1
#
# Exits 0 when the site and /api/health/ready answer "ready", 1 otherwise. On failure it posts to
# ALERT_WEBHOOK_URL (read from the environment or from .env.production next to this folder) and
# repeats the alert at most once per hour while the problem lasts. It never prints secrets.
set -u
SITE="${1:-}"
if [ -z "$SITE" ]; then echo "usage: $0 https://your-site" >&2; exit 2; fi
HERE="$(cd "$(dirname "$0")" && pwd)"
if [ -z "${ALERT_WEBHOOK_URL:-}" ] && [ -f "$HERE/../.env.production" ]; then
  ALERT_WEBHOOK_URL="$(sed -n 's/^ALERT_WEBHOOK_URL=//p' "$HERE/../.env.production" | tail -n 1)"
fi
STATE="${TMPDIR:-/tmp}/cbm-monitor.last-alert"
NOW="$(date +%s)"

problem=""
body="$(curl -sS --max-time 15 "$SITE/api/health/ready" 2>&1)"
code=$?
if [ $code -ne 0 ]; then
  problem="API not reachable ($body)"
elif ! printf '%s' "$body" | grep -q '"status":"ready"'; then
  problem="API not ready: $body"
elif ! curl -fsS --max-time 15 -o /dev/null "$SITE/university/login"; then
  problem="web app not reachable"
fi

if [ -z "$problem" ]; then
  [ -f "$STATE" ] && rm -f "$STATE" && echo "$(date -u +%FT%TZ) recovered"
  exit 0
fi

echo "$(date -u +%FT%TZ) PROBLEM: $problem"
last=0; [ -f "$STATE" ] && last="$(cat "$STATE")"
if [ -n "${ALERT_WEBHOOK_URL:-}" ] && [ $((NOW - last)) -ge 3600 ]; then
  text="[ConferenceBookManager] $SITE: $problem"
  payload="$(printf '%s' "$text" | python3 -c 'import json,sys; print(json.dumps({"text": sys.stdin.read()[:1500]}))' 2>/dev/null || printf '{"text":"%s"}' "ConferenceBookManager at $SITE has a problem")"
  curl -sS --max-time 15 -H 'Content-Type: application/json' -d "$payload" "$ALERT_WEBHOOK_URL" >/dev/null && echo "$NOW" > "$STATE"
fi
exit 1
