#!/bin/bash
# Runs every database test against a fresh local database. Never touches production.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
seed="${1:-}"
"$here/reset.sh" $seed
psql -h localhost -p ${PGPORT:-54329} -U postgres -d cookbook -q -f "$here/database.test.sql" 2>&1 | grep -oE "(ok [0-9]+ .*|FAIL.*|ERROR.*)"
"$here/reset.sh" $seed
"$here/concurrency.test.sh" | grep -E "^(ok|FAIL)"
"$here/reset.sh" $seed
psql -h localhost -p ${PGPORT:-54329} -U postgres -d cookbook -q -c "
  insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000d');
  insert into public.editors (user_id) values ('00000000-0000-0000-0000-00000000000a');
  insert into public.recipes (id, title, category, ingredient_groups, instructions)
  select 'pancakes', 'Pancakes', 'Breakfast', '[]', '[]' where not exists (select 1 from public.recipes where id = 'pancakes');"
"${POSTGREST:-/home/claude/bed/postgrest}" "$here/postgrest.conf" >/tmp/postgrest.log 2>&1 & pid=$!
trap 'kill $pid 2>/dev/null' EXIT
for i in $(seq 1 30); do curl -s localhost:54330 >/dev/null && break; sleep 0.3; done
node "$here/rest.test.mjs"
kill $pid 2>/dev/null; trap - EXIT
"$here/rollout.test.sh" $seed
