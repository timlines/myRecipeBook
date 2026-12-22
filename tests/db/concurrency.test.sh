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

# Photo removal against a save of the same photo, both orders. Each takes the photo's lock, so one waits for the other.
owner='{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}'
as_owner() { echo "select set_config('request.jwt.claims', '$owner', true); set local role authenticated;"; }
rev() { $PSQL -c "select revision from public.recipes where id = 'pancakes'"; }
recipe_with() { echo "(select to_jsonb(r) - 'id' from public.recipes r where id = 'pancakes') || '{\"photo\":\"$1\"}'"; }
$PSQL -c "insert into storage.objects (bucket_id, name, metadata) values
            ('recipe-photos', 'pub-race1.jpg', '{\"size\":1,\"eTag\":\"\\\"r\\\"\"}'), ('recipe-photos', 'pub-race2.jpg', '{\"size\":1,\"eTag\":\"\\\"r\\\"\"}')"
# 1. A save starts using the photo and is slow to commit; the owner approves a cleanup meanwhile: approval waits, then refuses.
b1=$($PSQL -c "begin; $(as_owner) select public.prepare_photo_removal('[{\"bucket_id\":\"recipe-photos\",\"name\":\"pub-race1.jpg\"}]', 'cleanup', 'race test') ->> 'id'; commit;" | tail -1)
r=$(rev)
$PSQL -c "begin; $(as_owner) select public.save_recipe('pancakes', $r, $(recipe_with pub-race1.jpg)); select pg_sleep(2); commit;" >/dev/null & sleep 0.5
a1=$($PSQL -c "begin; $(as_owner) select public.approve_photo_removal($b1, 1); commit;" 2>&1 | grep -c "Now in use" || true)
wait
[ "$a1" = 1 ] && echo "ok 61 a save in progress makes a cleanup approval wait, then refuse" || { echo "FAIL 61: $a1"; exit 1; }
# 2. An approved removal is in progress; a save of the same photo waits, then is refused.
b2=$($PSQL -c "begin; $(as_owner) select public.prepare_photo_removal('[{\"bucket_id\":\"recipe-photos\",\"name\":\"pub-race2.jpg\"}]', 'cleanup', 'race test') ->> 'id'; commit;" | tail -1)
$PSQL -c "begin; $(as_owner) select public.approve_photo_removal($b2, 1); commit;" >/dev/null
$PSQL -c "begin; $(as_owner) delete from storage.objects where name = 'pub-race2.jpg'; select pg_sleep(2); commit;" >/dev/null & sleep 0.5
r=$(rev)
s2=$($PSQL -c "begin; $(as_owner) select public.save_recipe('pancakes', $r, $(recipe_with pub-race2.jpg)); commit;" 2>&1 | grep -c 'That photo was removed' || true)
wait
gone=$($PSQL -c "select count(*) from storage.objects where name = 'pub-race2.jpg'")
[ "$s2" = 1 ] && [ "$gone" = 0 ] && echo "ok 62 a removal in progress makes a save of that photo wait, then refuse" || { echo "FAIL 62: $s2 $gone"; exit 1; }
