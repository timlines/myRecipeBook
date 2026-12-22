#!/bin/bash
# Test 3: two sessions save the same recipe at the same revision at the same moment.
# Exactly one wins; the other gets revision_conflict. Also checks maintenance SQL is recorded.
# Local test database only.
set -euo pipefail
PSQL="psql -h localhost -p ${PGPORT:-54329} -U postgres -d cookbook -v ON_ERROR_STOP=1 -qtA"
claims='{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}'
save() {  # $1 = notes text, $2 = seconds to hold the lock before committing
    $PSQL -c "begin;
      select set_config('request.jwt.claims', '$claims', true);
      set local role authenticated;
      select public.save_recipe('pancakes', 1, (select to_jsonb(r) - 'id' from public.recipes r where id = 'pancakes') || '{\"notes\":\"$1\"}');
      select pg_sleep($2);
      commit;" >/dev/null 2>"/tmp/save-$1.err" && echo "$1 saved" || echo "$1 refused: $(grep -o 'Someone else changed this recipe' /tmp/save-$1.err || cat /tmp/save-$1.err)"
}
$PSQL -c "insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000a') on conflict do nothing;
          insert into public.editors (user_id, is_owner) values ('00000000-0000-0000-0000-00000000000a', true) on conflict do nothing"
save first 2 & sleep 0.5
save second 0
wait
result=$($PSQL -c "select revision || ' ' || notes from public.recipes where id = 'pancakes'")
[ "$result" = "2 first" ] && echo "ok 3 two saves at the same revision: exactly one wins" || { echo "FAIL 3: $result"; exit 1; }

$PSQL -c "update public.recipes set notes = 'fixed by hand' where id = 'pancakes'"
m=$($PSQL -c "select revision || ' ' || origin || ' ' || via || ' ' || (actor is null) from public.recipe_versions where recipe_id = 'pancakes' order by id desc limit 1")
[ "$m" = "3 maintenance maintenance true" ] && echo "ok 1 maintenance SQL still adds a revision and a recorded version" || { echo "FAIL 1 maintenance: $m"; exit 1; }
