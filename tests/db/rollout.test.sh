#!/bin/bash
# The rollout order keeps the current website working, the agent is marked correctly, every rollback runs,
# and running the migrations again after a rollback picks the kept history up where it left off.
# Local test database only.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
export PGOPTIONS="-c client_min_messages=warning"
PSQL="psql -h localhost -p ${PGPORT:-54329} -U postgres -d cookbook -v ON_ERROR_STOP=1 -qtA"
MIG="$here/../../supabase/migrations"; DOWN="$here/../../supabase/rollback"
as() { echo "select set_config('request.jwt.claims', '{\"sub\":\"$1\",\"role\":\"authenticated\"}', true); set local role authenticated;"; }
TIM=00000000-0000-0000-0000-0000000000a1; KAYLEE=00000000-0000-0000-0000-0000000000a2; AGENT=00000000-0000-0000-0000-0000000000a3
fail() { echo "FAIL $*"; exit 1; }
up() { for f in 20261221090000_revisions_versions_archive 20261221090100_recipe_functions 20261221090200_one_way_in_no_delete 20261221090300_photos_never_deleted; do $PSQL -f "$MIG/$f.sql"; done; }
down() { for f in 20261221090300_photos_never_deleted 20261221090200_one_way_in_no_delete 20261221090100_recipe_functions 20261221090000_revisions_versions_archive; do $PSQL -f "$DOWN/$f.down.sql"; done; }

# Production today: Tim and Kaylee can delete, the agent cannot.
STOP_BEFORE=20261221090000 "$here/reset.sh" "${1:-}"
$PSQL -c "insert into auth.users (id) values ('$TIM'), ('$KAYLEE'), ('$AGENT');
          insert into public.editors (user_id, can_delete) values ('$TIM', true), ('$KAYLEE', true), ('$AGENT', false);
          insert into public.recipes (id, title, category, ingredient_groups, instructions)
          select 'pancakes', 'Pancakes', 'Breakfast', '[]', '[]' where not exists (select 1 from public.recipes where id = 'pancakes')"

# Step 2: M1 and M2.
$PSQL -f "$MIG/20261221090000_revisions_versions_archive.sql" -f "$MIG/20261221090100_recipe_functions.sql"
roles=$($PSQL -c "select string_agg(user_id::text || ':' || can_delete || ':' || is_agent, ' ' order by user_id) from public.editors")
[ "$roles" = "$TIM:true:false $KAYLEE:true:false $AGENT:false:true" ] || fail "R0 roles after M1: $roles"
echo "ok R0 the migration marks only the agent's account as the agent; Tim and Kaylee stay owners"

# Before the website switches, today's direct save still works and is recorded.
r=$($PSQL -c "begin; $(as $TIM) update public.recipes set notes = 'old website' where id = 'pancakes' returning revision; commit;" | grep -v "{")
o=$($PSQL -c "select origin || ' ' || via from public.recipe_versions where recipe_id = 'pancakes' order by id desc limit 1")
[ "$r" = "2" ] && [ "$o" = "edit web" ] || fail "R1: $r $o"
echo "ok R1 before the switch, the current website still saves, and history records it"

# Steps 3-5: the rest. Then the old website's direct writes are refused.
$PSQL -f "$MIG/20261221090200_one_way_in_no_delete.sql" -f "$MIG/20261221090300_photos_never_deleted.sql"
old=$($PSQL -c "begin; $(as $TIM) update public.recipes set notes = 'old tab' where id = 'pancakes'; commit;" 2>&1 || true)
[[ "$old" == *"permission denied"* ]] || fail "R2: an old tab could still save directly: $old"
echo "ok R2 after the last step, an old open tab can no longer save directly"

# Roll everything back. Direct saves and owner deletes work as before; history is kept.
versions_before=$($PSQL -c "select count(*) from public.recipe_versions")
down
r=$($PSQL -c "begin; $(as $TIM) update public.recipes set notes = 'while rolled back' where id = 'pancakes' returning notes; commit;" | grep -v "{")
d=$($PSQL -c "begin; $(as $TIM) delete from public.recipes where id = 'pancakes' returning id; rollback;" | grep -v "{")
kept=$($PSQL -c "select count(*) from public.recipe_versions")
[ "$r" = "while rolled back" ] && [ "$d" = "pancakes" ] && [ "$kept" = "$versions_before" ] || fail "R3: save=$r delete=$d kept=$kept/$versions_before"
key=$($PSQL -c "select string_agg(table_name || ':' || privilege_type, ',' order by 1) from information_schema.role_table_grants where table_schema = 'public' and grantee = 'service_role' and table_name in ('recipes', 'recipe_versions') and privilege_type in ('INSERT', 'UPDATE', 'DELETE')")
[ -z "$key" ] || fail "R3: after the rollback the secret key can write: $key (live never allowed that)"
echo "ok R3 every rollback runs; direct saves and owner deletes work as before; history ($kept versions) is kept; the secret key has no write rights, as on live"

# Forward again after the rollback: the history continues, nothing is renumbered or lost.
up
chain=$($PSQL -c "select string_agg(revision || ':' || origin, ' ' order by revision) from public.recipe_versions where recipe_id = 'pancakes'")
cur=$($PSQL -c "select r.revision || ' ' || (v.content ->> 'notes') from public.recipes r join public.recipe_versions v on v.id = r.current_version_id where r.id = 'pancakes'")
parents=$($PSQL -c "select bool_and(v.parent_version_id is not distinct from p.id) from public.recipe_versions v left join public.recipe_versions p on p.recipe_id = v.recipe_id and p.revision = v.revision - 1 where v.recipe_id = 'pancakes'")
[ "$chain" = "1:snapshot 2:edit 3:maintenance" ] && [ "$cur" = "3 while rolled back" ] && [ "$parents" = "t" ] || fail "R4: chain=$chain current=$cur parents=$parents"
s=$($PSQL -c "begin; $(as $TIM) select (public.save_recipe('pancakes', 3, '{\"title\":\"Pancakes\",\"category\":\"Breakfast\",\"ingredient_groups\":[],\"instructions\":[]}'))->>'revision'; commit;" | grep -v "{" | tail -1)
[ "$s" = "4" ] || fail "R4 save after forward: $s"
echo "ok R4 running the migrations again continues the kept history (1, 2, then 3 for the rolled-back change) and saving works"
history=$($PSQL -c "select json_build_object('recipes', (select json_agg(r) from public.recipes r), 'versions', (select json_agg(v) from public.recipe_versions v))" | node "$here/history-check.mjs") || fail "R4b: the backup's history check rejected real history"
echo "ok R4b the recovery backup's history check accepts the real database's history after rollback and forward ($history)"

# When it is no longer clear which account is the agent, nobody is marked: the agent must be set by hand.
STOP_BEFORE=20261221090000 "$here/reset.sh" "${1:-}"
$PSQL -c "insert into auth.users (id) values ('$TIM'), ('$AGENT'), ('00000000-0000-0000-0000-0000000000a4');
          insert into public.editors (user_id, can_delete) values ('$TIM', true), ('$AGENT', false), ('00000000-0000-0000-0000-0000000000a4', false)"
$PSQL -f "$MIG/20261221090000_revisions_versions_archive.sql"
agents=$($PSQL -c "select count(*) from public.editors where is_agent")
[ "$agents" = "0" ] || fail "R5: guessed an agent: $agents"
echo "ok R5 with two accounts that cannot delete, no one is guessed to be the agent"

# ---------- Family roles (20261223090000): undo keeps every suggestion and name; applying again picks them up ----------
FAM=20261223090000_family_roles_and_suggestions
JESS=00000000-0000-0000-0000-0000000000a4
STOP_BEFORE=20261224090000 "$here/reset.sh" "${1:-}"
$PSQL -c "insert into auth.users (id) values ('$TIM'), ('$JESS');
          insert into public.editors (user_id, is_owner, display_name) values ('$TIM', true, 'Tim'), ('$JESS', false, 'Jess');
          insert into public.recipes (id, title, category, ingredient_groups, instructions)
          select 'pancakes', 'Pancakes', 'Breakfast', '[]', '[]' where not exists (select 1 from public.recipes where id = 'pancakes')"
rev=$($PSQL -c "select revision from public.recipes where id = 'pancakes'")
$PSQL -c "begin; $(as $JESS) select public.suggest_change('pancakes', $rev, '{\"title\":\"Pancakes\",\"category\":\"Breakfast\",\"notes\":\"Buttermilk\",\"ingredient_groups\":[],\"instructions\":[]}'); commit;" >/dev/null
$PSQL -f "$DOWN/$FAM.down.sql"
# Phase A again, for owners and agents only: Tim saves; Jess (a family account) cannot; nobody reads suggestions;
# the suggestion, her name and nothing else is lost.
r=$($PSQL -c "begin; $(as $TIM) select public.save_recipe('pancakes', $rev, '{\"title\":\"Pancakes\",\"category\":\"Breakfast\",\"ingredient_groups\":[],\"instructions\":[\"Mix.\"]}') ->> 'revision'; commit;" | grep -v "{")
jess=$($PSQL -c "begin; $(as $JESS) select public.save_recipe('pancakes', $((rev + 1)), '{\"title\":\"x\",\"category\":\"Breakfast\",\"ingredient_groups\":[],\"instructions\":[]}'); commit;" 2>&1 || true)
hidden=$($PSQL -c "begin; $(as $JESS) select count(*) from public.suggestions; commit;" 2>&1 || true)
kept=$($PSQL -c "select count(*) || ':' || (select display_name from public.editors where user_id = '$JESS') from public.suggestions")
[ "$r" = "$((rev + 1))" ] && [[ "$jess" == *"Only editors"* ]] && [[ "$hidden" == *"permission denied"* ]] && [ "$kept" = "1:Jess" ] || fail "R6 after undo: $r | $jess | $hidden | $kept"
echo "ok R6 undoing family roles: owners save as in Phase A, family accounts cannot, suggestions hidden, everything kept"
$PSQL -f "$MIG/$FAM.sql"
seen=$($PSQL -c "begin; $(as $JESS) select count(*) from public.suggestions; commit;" | grep -v "{")
mine=$($PSQL -c "begin; $(as $JESS) select public.save_recipe('pancakes', $((rev + 1)), '{\"title\":\"x\",\"category\":\"Breakfast\",\"ingredient_groups\":[],\"instructions\":[]}'); commit;" 2>&1 || true)
[ "$seen" = "1" ] && [[ "$mine" == *"steward or an owner"* ]] || fail "R7 after re-apply: $seen | $mine"
echo "ok R7 applying family roles again brings the kept suggestion back and the steward rules with it"

# ---------- Suggested photos (20261224090000): undo keeps every file and suggestion; applying again restores access ----------
PHO=20261224090000_suggested_photos
FILE="$JESS/11111111-1111-1111-1111-111111111111.jpg"
STOP_BEFORE=20261226090000 "$here/reset.sh" "${1:-}"
$PSQL -c "insert into auth.users (id) values ('$TIM'), ('$JESS');
          insert into public.editors (user_id, is_owner, display_name) values ('$TIM', true, 'Tim'), ('$JESS', false, 'Jess');
          insert into public.recipes (id, title, category, ingredient_groups, instructions)
          select 'pancakes', 'Pancakes', 'Breakfast', '[]', '[]' where not exists (select 1 from public.recipes where id = 'pancakes')"
rev=$($PSQL -c "select revision from public.recipes where id = 'pancakes'")
$PSQL -c "begin; $(as $JESS) insert into storage.objects (bucket_id, name, metadata) values ('suggested-photos', '$FILE', '{\"size\":10,\"eTag\":\"x\"}');
          select public.suggest_change('pancakes', $rev, '{\"title\":\"Pancakes\",\"category\":\"Breakfast\",\"photo\":\"$FILE\",\"ingredient_groups\":[],\"instructions\":[]}'); commit;" >/dev/null
$PSQL -f "$DOWN/$PHO.down.sql"
seen=$($PSQL -c "begin; $(as $TIM) select count(*) from storage.objects where bucket_id = 'suggested-photos'; commit;" | grep -v "{")
photo=$($PSQL -c "begin; $(as $JESS) select public.suggest_change('pancakes', $rev, '{\"title\":\"Pancakes\",\"category\":\"Breakfast\",\"photo\":\"$FILE\",\"ingredient_groups\":[],\"instructions\":[]}'); commit;" 2>&1 || true)
kept=$($PSQL -c "select (select count(*) from storage.objects where bucket_id = 'suggested-photos') || ':' || (select photo from public.suggestions)")
[ "$seen" = "0" ] && [[ "$photo" == *"cannot change the photo"* ]] && [ "$kept" = "1:$FILE" ] || fail "R8 after undo: $seen | $photo | $kept"
echo "ok R8 undoing suggested photos: nobody can reach the private files, suggestions cannot carry photos, everything kept"
$PSQL -f "$MIG/$PHO.sql"
seen=$($PSQL -c "begin; $(as $TIM) select count(*) from storage.objects where bucket_id = 'suggested-photos'; commit;" | grep -v "{")
[ "$seen" = "1" ] || fail "R9 after re-apply: $seen"
echo "ok R9 applying suggested photos again: the kept file is visible to owners again"

# ---------- Photo removal (20261226090000): undo makes every photo never-delete again and keeps the records ----------
REM=20261226090000_photo_removal
"$here/reset.sh" "${1:-}"
$PSQL -c "insert into auth.users (id) values ('$TIM'); insert into public.editors (user_id, is_owner, display_name) values ('$TIM', true, 'Tim');
          insert into storage.objects (bucket_id, name, metadata) values ('recipe-photos', 'pub-1.jpg', '{\"size\":1,\"eTag\":\"a\"}'), ('recipe-photos', 'pub-2.jpg', '{\"size\":1,\"eTag\":\"b\"}')"
id=$($PSQL -c "begin; $(as $TIM) select public.prepare_photo_removal('[{\"bucket_id\":\"recipe-photos\",\"name\":\"pub-1.jpg\"},{\"bucket_id\":\"recipe-photos\",\"name\":\"pub-2.jpg\"}]', 'cleanup', 'rollout test') ->> 'id'; commit;" | grep -v "{")
$PSQL -c "begin; $(as $TIM) select public.approve_photo_removal($id, 2); delete from storage.objects where name = 'pub-1.jpg'; commit;" >/dev/null
$PSQL -f "$DOWN/$REM.down.sql"
$PSQL -c "begin; $(as $TIM) delete from storage.objects where name = 'pub-2.jpg'; commit;" >/dev/null 2>&1 || true  # as Tim: no rule lets it
left=$($PSQL -c "delete from storage.objects where name = 'pub-2.jpg'" 2>&1 || true)  # as the database owner: the guard refuses
kept=$($PSQL -c "select (select count(*) from public.photo_removal_items) || ':' || (select count(*) from public.removed_photos) || ':' || (select count(*) from storage.objects where name = 'pub-2.jpg')")
[[ "$left" == *"never deleted"* ]] && [ "$kept" = "2:1:1" ] || fail "R10 after undo: $left | $kept"
echo "ok R10 undoing photo removal: even an approved photo can no longer be removed; records kept"
$PSQL -f "$MIG/$REM.sql"
status=$($PSQL -c "begin; $(as $TIM) select public.finish_photo_removal($id) ->> 'waiting'; commit;" | grep -v "{")
[ "$status" = '["pub-2.jpg"]' ] || fail "R11 after re-apply: $status"
echo "ok R11 applying photo removal again picks up the kept records"
