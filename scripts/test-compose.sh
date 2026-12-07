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
recovered="$project-recovered"
rollback="$project-rollback"
candidate_image=${VOICEMATE_IMAGE:-voicemate/local:dev}
original=("${compose[@]}")
cleanup() {
  "${compose[@]}" down >/dev/null || true
  "${original[@]}" down -v >/dev/null || true
  docker image rm "blurt/recovery:$project" >/dev/null 2>&1 || true
  docker volume rm "$recovered" "$rollback" >/dev/null 2>&1 || true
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
legacy_data() {
  api "$base/api/personas/milo/profile" | jq -e '.persona.name=="Before upgrade" and (.memory.notes|index("练习讲故事")!=null)'
  api "$base/api/sessions/legacy-story" | jq -e '.messages[0].content=="I enjoy stories."'
  api "$base/api/settings" | jq -e '.review.hasKey'
}
if [[ -n ${BLURT_LEGACY_IMAGE:-} ]]; then
  export VOICEMATE_IMAGE="$BLURT_LEGACY_IMAGE"
  start
  api -X PATCH -d '{"persona":{"name":"Before upgrade"},"memory":{"notes":"练习讲故事","revision":0,"through":0}}' "$base/api/personas/milo/profile" >/dev/null
  api -X PATCH -d '{"review":{"apiKey":"test-only-transient-key"}}' "$base/api/settings" >/dev/null
  "${compose[@]}" stop app
  "${compose[@]}" run --rm -T --no-deps --entrypoint node app --input-type=module - <<'NODE'
import {createRequire} from 'node:module';
const {createClient}=createRequire('/app/packages/db/package.json')('@libsql/client');
const db=createClient({url:'file:/app/data/voicemate.db'});
try {
  await db.batch([
    "INSERT INTO sessions(id,persona,model,voice,started,ended,reason) VALUES('legacy-story','milo','fixture','marin',1,5001,'hangup')",
    "INSERT INTO messages(session,id,ordinal,role,content,status) VALUES('legacy-story','line',0,'user','I enjoy stories.','final')",
    "INSERT INTO jobs(session,kind,state) VALUES('legacy-story','summary','completed'),('legacy-story','review','completed')"
  ],'write');
} finally { db.close(); }
NODE
  start
  legacy_data
  "${compose[@]}" stop app
  bash "$root/scripts/data-volume.sh" backup "$("${compose[@]}" ps -a -q app)" "$tmp/before-upgrade"
  export VOICEMATE_IMAGE="$candidate_image"
  start --force-recreate
  legacy_data
else
  start
fi
curl -fsS "$base/contacts/iris" | grep -qi '<!DOCTYPE html>'
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/personas")" = 401
api -X PATCH -d '{"name":"Upgrade Check"}' "$base/api/personas/milo" >/dev/null
api -X PATCH -d '{"review":{"apiKey":"test-only-transient-key"}}' "$base/api/settings" >/dev/null
profile="$base/api/personas/milo"
rev=$(api "$profile/profile" | jq -er '.memory.revision')
body=$(jq -nc --argjson rev "$rev" '{action:"add",contentZh:"临时演练话题",kind:"stable",sensitivity:"normal",revision:$rev}')
memory=$(api -X POST -d "$body" "$profile/memories")
mute=$(jq -ec '{action:"mute",id:(.items[]|select(.contentZh=="临时演练话题")|.id),revision:.memory.revision}' <<< "$memory")
api -X POST -d "$mute" "$profile/memories" >/dev/null

# Seed one synthetic saved expression offline. No learning-provider request is needed.
"${compose[@]}" stop app
"${compose[@]}" run --rm -T --no-deps --entrypoint node app --input-type=module - <<'NODE'
import {createRequire} from 'node:module';
const {createClient}=createRequire('/app/packages/db/package.json')('@libsql/client');
const db=createClient({url:'file:/app/data/voicemate.db'});
try {
  await db.batch([
    {sql:'INSERT INTO expressions(id,phrase,normalized,zh,en,portable,status,saved) VALUES(?,?,?,?,?,?,?,?)',
     args:['backup-fixture','give up','give up','中途想放弃','considering whether to stop trying',1,'active',1]},
    'UPDATE expression_preferences SET unlocked=1 WHERE singleton=1'
  ],'write');
} finally { db.close(); }
NODE
verify_data() {
  api "$base/api/personas/milo/profile" | jq -e '.persona.name=="Upgrade Check" and any(.items[]; .contentZh=="临时演练话题" and .muted)'
  api "$base/api/expressions" | jq -e 'any(.items[]; .phrase=="give up" and .status=="active")'
  api "$base/api/settings" | jq -e '.review.hasKey'
}
start --force-recreate
verify_data
"${compose[@]}" stop app
bash "$root/scripts/data-volume.sh" backup "$("${compose[@]}" ps -a -q app)" "$tmp/snapshot"
bash "$root/scripts/data-volume.sh" restore "$tmp/snapshot" "$recovered"
saved_image=$(cat "$tmp/snapshot/image-id")
export BLURT_RESTORE_VOLUME="$recovered" VOICEMATE_IMAGE="blurt/recovery:$project"
docker image tag "$saved_image" "$VOICEMATE_IMAGE"
compose+=(-f "$root/compose.restore.yaml")
start --force-recreate
verify_data
if [[ -n ${BLURT_LEGACY_IMAGE:-} ]]; then
  "${compose[@]}" stop app
  bash "$root/scripts/data-volume.sh" restore "$tmp/before-upgrade" "$rollback"
  test "$(docker image inspect -f '{{.Id}}' "$BLURT_LEGACY_IMAGE")" = "$(cat "$tmp/before-upgrade/image-id")"
  export BLURT_RESTORE_VOLUME="$rollback" VOICEMATE_IMAGE="$BLURT_LEGACY_IMAGE"
  start --force-recreate
  legacy_data
fi
echo "Routing, authentication, recreation and image/volume recovery passed."
