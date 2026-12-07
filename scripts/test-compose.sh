#!/usr/bin/env bash
# Run against an already-built local image. Only this temporary project's volume is removed.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
project="voicemate-test-$(date +%s)-$$"
export VOICEMATE_ENV_FILE="$tmp/settings.env" VOICEMATE_PORT=0
export VOICEMATE_ACCESS_TOKEN="$(openssl rand -hex 24)"
touch "$VOICEMATE_ENV_FILE"
compose=(docker compose --env-file "$VOICEMATE_ENV_FILE" -f "$root/compose.yaml" -p "$project")
cleanup() {
  "${compose[@]}" down -v >/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT
start() {
  "${compose[@]}" up --no-build --wait "$@" app
  base="http://$("${compose[@]}" port app 8787)"
}
api() {
  curl -fsS -H "Authorization: Bearer $VOICEMATE_ACCESS_TOKEN" -H 'Content-Type: application/json' "$@"
}
start
curl -fsS "$base/contacts/iris" | grep -qi '<!DOCTYPE html>'
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/personas")" = 401
api -X PATCH -d '{"name":"Upgrade Check"}' "$base/api/personas/milo" >/dev/null
api -X PATCH -d '{"review":{"apiKey":"test-only-transient-key"}}' "$base/api/settings" >/dev/null
start --force-recreate
api "$base/api/personas/milo" | node -e "const value = JSON.parse(require('node:fs').readFileSync(0)); process.exit(value.name === 'Upgrade Check' ? 0 : 1)"
curl -fsS "$base/api/health" >/dev/null
api "$base/api/settings" | node -e "const value = JSON.parse(require('node:fs').readFileSync(0)); process.exit(value.review.hasKey === true ? 0 : 1)"
echo "PWA routing, token protection, SQLite and encrypted settings passed."
