#!/bin/bash
# The rollout order keeps the current website working, and every rollback script runs cleanly.
# Local test database only.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
PSQL="psql -h localhost -p ${PGPORT:-54329} -U postgres -d cookbook -v ON_ERROR_STOP=1 -qtA"
MIG="$here/../../supabase/migrations"; DOWN="$here/../../supabase/rollback"
editor="select set_config('request.jwt.claims', '{\"sub\":\"00000000-0000-0000-0000-00000000000a\",\"role\":\"authenticated\"}', true); set local role authenticated;"
STOP_BEFORE=20261221090200 "$here/reset.sh" "${1:-}"
$PSQL -c "insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000a');
          insert into public.editors (user_id) values ('00000000-0000-0000-0000-00000000000a');
          insert into public.recipes (id, title, category, ingredient_groups, instructions)
          select 'pancakes', 'Pancakes', 'Breakfast', '[]', '[]' where not exists (select 1 from public.recipes where id = 'pancakes')"
# Steps 2-3 applied, website not switched yet: today's direct save still works and is recorded.
r=$($PSQL -c "begin; $editor update public.recipes set notes = 'old website' where id = 'pancakes' returning revision; commit;" | grep -v "{")
o=$($PSQL -c "select origin || ' ' || via from public.recipe_versions where recipe_id = 'pancakes' order by id desc limit 1")
[ "$r" = "2" ] && [ "$o" = "edit web" ] && echo "ok R1 before the switch, the current website still saves, and history records it" || { echo "FAIL R1: $r $o"; exit 1; }
# Step 5, then roll everything back in reverse order.
$PSQL -f "$MIG/20261221090200_one_way_in_no_delete.sql"
versions_before=$($PSQL -c "select count(*) from public.recipe_versions")
for f in 20261221090200_one_way_in_no_delete 20261221090100_recipe_functions 20261221090000_revisions_versions_archive; do
    $PSQL -f "$DOWN/$f.down.sql"
done
r=$($PSQL -c "begin; $editor update public.recipes set notes = 'after rollback' where id = 'pancakes' returning notes; commit;" | grep -v "{")
d=$($PSQL -c "begin; $editor delete from public.recipes where id = 'pancakes' returning id; rollback;" | grep -v "{")
kept=$($PSQL -c "select count(*) from public.recipe_versions")
[ "$r" = "after rollback" ] && [ "$d" = "pancakes" ] && [ "$kept" = "$versions_before" ] \
    && echo "ok R2 every rollback runs; direct saves and owner deletes work as before; history ($kept versions) is kept" \
    || { echo "FAIL R2: save=$r delete=$d kept=$kept/$versions_before"; exit 1; }
