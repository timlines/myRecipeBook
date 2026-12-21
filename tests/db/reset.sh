#!/bin/bash
# Rebuilds the local test database from scratch: the Supabase stand-in, then every migration in order.
# Optional: a seed file, loaded after the migrations that existed before Dec 21 (so the backfill is tested on it).
# Usage: [STOP_BEFORE=prefix] tests/db/reset.sh [seed.sql]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
export PGOPTIONS="-c client_min_messages=warning"
PSQL="psql -h localhost -p ${PGPORT:-54329} -U postgres -v ON_ERROR_STOP=1 -q"
$PSQL -d postgres -c "drop database if exists cookbook" -c "create database cookbook" 2>/dev/null
$PSQL -d cookbook -f "$here/supabase-shim.sql"
seeded=""
for f in "$here"/../../supabase/migrations/*.sql; do
    # STOP_BEFORE=<prefix> leaves that migration and later ones unapplied (for rollout tests).
    [ -n "${STOP_BEFORE:-}" ] && [[ "$(basename "$f")" > "$STOP_BEFORE" || "$(basename "$f")" == "$STOP_BEFORE"* ]] && break
    if [ -n "${1:-}" ] && [ -z "$seeded" ] && [[ "$(basename "$f")" > "20261221" ]]; then
        $PSQL -d cookbook -f "$1"; seeded=1
    fi
    $PSQL -d cookbook -f "$f"
done
if [ -n "${1:-}" ] && [ -z "$seeded" ]; then $PSQL -d cookbook -f "$1"; fi
