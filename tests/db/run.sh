#!/bin/bash
# Runs every database test against a fresh local database. Never touches production.
# Ports: PGPORT (Postgres, default 54329) and RESTPORT (PostgREST, default 54330), e.g.
#   PGPORT=57486 RESTPORT=57487 tests/db/run.sh seed.sql
# Every script, PostgREST included (via postgrest.sh), uses the same PGPORT, so all checks hit one database.
# Prints each check, then counts what actually ran, by suite. Any failure ends it with a non-zero exit.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
seed="${1:-}"
PSQL="psql -h localhost -p ${PGPORT:-54329} -U postgres -d cookbook -q"
log=$(mktemp)
pid=
summary() {
    local code=$?
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
    echo "# counted from the checks that ran:"
    for suite in sql concurrency http preflight rollout; do
        echo "#   $suite: $(grep -c "^ok .*\[$suite\]$" "$log" || true)"
    done
    local failed
    failed=$(grep -cE '^(FAIL|not ok)|ERROR|Error' "$log" || true)
    echo "#   total: $(grep -c '^ok ' "$log" || true) passed, $failed failed"
    if [ "$failed" != 0 ] || [ "$code" != 0 ]; then echo "# STOPPED (exit $code)"; exit 1; fi
}
trap summary EXIT
# Runs one suite, keeping its checks (tagged with the suite's name) and any failure in the log.
suite() {
    local name=$1; shift
    # The SQL checks report through NOTICE lines, so the check is taken from wherever it appears in a line.
    { "$@" 2>&1 || echo "FAIL: $name exited with an error"; } | { grep -oE "(ok [0-9A-Z]+[a-z]? .*|FAIL.*|not ok.*|ERROR.*|[A-Za-z]*Error.*)" || true; } \
        | sed -u "s/^\(ok .*\)$/\1 [$name]/" | tee -a "$log"
}
waitForRest() { for i in $(seq 1 30); do curl -sf localhost:${RESTPORT:-54330} >/dev/null && return; sleep 0.3; done; echo "FAIL: PostgREST did not start" | tee -a "$log"; return 1; }

"$here/reset.sh" $seed
PGOPTIONS="-c client_min_messages=notice" suite sql $PSQL -f "$here/database.test.sql"
"$here/reset.sh" $seed
suite concurrency "$here/concurrency.test.sh"
"$here/reset.sh" $seed
$PSQL -c "
  insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000d');
  insert into public.editors (user_id) values ('00000000-0000-0000-0000-00000000000a');
  insert into public.recipes (id, title, category, ingredient_groups, instructions)
  select 'pancakes', 'Pancakes', 'Breakfast', '[]', '[]' where not exists (select 1 from public.recipes where id = 'pancakes');"
"$here/postgrest.sh" >/tmp/postgrest.log 2>&1 & pid=$!
waitForRest
suite http node "$here/rest.test.mjs"
kill $pid; wait $pid 2>/dev/null || true; pid=
suite preflight "$here/preflight.test.sh" $seed
suite rollout "$here/rollout.test.sh" $seed
