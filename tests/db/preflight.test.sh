#!/bin/bash
# Runs preflight.test.mjs against a local database before and after M1. Never touches production.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
seed="${1:-}"
P="psql -h localhost -p ${PGPORT:-54329} -U postgres -d cookbook -q -v ON_ERROR_STOP=1"
STOP_BEFORE=20261221090000 "$here/reset.sh" $seed
$P -c "insert into auth.users (id) values ('00000000-0000-0000-0000-0000000000a1'), ('00000000-0000-0000-0000-0000000000a2'), ('00000000-0000-0000-0000-0000000000a3');
       insert into public.editors values ('00000000-0000-0000-0000-0000000000a1', true), ('00000000-0000-0000-0000-0000000000a2', true), ('00000000-0000-0000-0000-0000000000a3', false);"
start() { "${POSTGREST:-/home/claude/bed/postgrest}" "$here/postgrest.conf" >/tmp/postgrest.log 2>&1 & pid=$!
          for i in $(seq 1 30); do curl -sf localhost:54330 >/dev/null && break; sleep 0.3; done; }
start; trap 'kill $pid 2>/dev/null' EXIT
node "$here/preflight.test.mjs" before
kill $pid; wait $pid 2>/dev/null || true
$P -f "$here/../../supabase/migrations/20261221090000_revisions_versions_archive.sql" >/dev/null
start
node "$here/preflight.test.mjs" after
