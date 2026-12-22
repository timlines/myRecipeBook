-- Database acceptance tests for revisions, history, archive and "never delete".
-- Runs against the LOCAL test database only (tests/db/run.sh). Never run against production.
-- Each test prints "ok <n> <name>". Any failure stops the run with "FAIL".
\set ON_ERROR_STOP 1
\set QUIET 1

-- ---------- Test people and a test recipe ----------
insert into auth.users (id) values
    ('00000000-0000-0000-0000-00000000000a'),  -- editor
    ('00000000-0000-0000-0000-00000000000b'),  -- agent
    ('00000000-0000-0000-0000-00000000000c'),  -- owner
    ('00000000-0000-0000-0000-00000000000d'),  -- signed in, not an editor
    ('00000000-0000-0000-0000-00000000000e'),  -- family editor
    ('00000000-0000-0000-0000-00000000000f');  -- another family editor
insert into public.editors (user_id, is_owner, is_agent) values
    ('00000000-0000-0000-0000-00000000000a', false, false),
    ('00000000-0000-0000-0000-00000000000b', false, true),
    ('00000000-0000-0000-0000-00000000000c', true, false);
insert into public.editors (user_id, display_name) values
    ('00000000-0000-0000-0000-00000000000e', 'Jess'), ('00000000-0000-0000-0000-00000000000f', 'Cody');
update public.editors set display_name = 'Kaylee' where user_id = '00000000-0000-0000-0000-00000000000c';
-- The agent works for the owner (as live: the agent acts for Tim).
update public.editors set acts_for = '00000000-0000-0000-0000-00000000000c' where is_agent;

-- Runs a statement and checks it fails with the expected hint (or SQLSTATE when no hint is set).
create function pg_temp.expect_error(statement text, expected text) returns void language plpgsql as $$
declare
    got_hint text; got_state text;
begin
    begin
        execute statement;
    exception when others then
        get stacked diagnostics got_hint = pg_exception_hint, got_state = returned_sqlstate;
        if coalesce(nullif(got_hint, ''), got_state) <> expected then
            raise exception 'FAIL: % gave % (%), expected %', statement, got_state, got_hint, expected;
        end if;
        return;
    end;
    raise exception 'FAIL: % succeeded, expected %', statement, expected;
end $$;
create function pg_temp.ok(n int, name text) returns void language plpgsql as $$
begin raise notice 'ok % %', n, name; end $$;
-- Acts as one of the test people for the rest of the transaction.
create function pg_temp.as_user(who text) returns void language sql as $$
    select set_config('request.jwt.claims', json_build_object('sub',
        case who when 'editor' then '00000000-0000-0000-0000-00000000000a'
                 when 'agent' then '00000000-0000-0000-0000-00000000000b'
                 when 'owner' then '00000000-0000-0000-0000-00000000000c'
                 when 'family' then '00000000-0000-0000-0000-00000000000e'
                 when 'family2' then '00000000-0000-0000-0000-00000000000f'
                 else '00000000-0000-0000-0000-00000000000d' end, 'role', 'authenticated')::text, true)
$$;
grant execute on all functions in schema pg_temp to public;

\set pie '{"id":"test-pie","title":"Test Pie","category":"Desserts","ingredient_groups":[{"name":"","ingredients":[{"amount":"1","unit":"cup","name":"flour"}]}],"instructions":["Bake."]}'

-- ---------- 9. Backfill: every recipe has a snapshot version 1 that matches it ----------
do $$
begin
    if exists (select 1 from public.recipes r left join public.recipe_versions v on v.id = r.current_version_id
               where v.id is null or v.content <> private.recipe_content(r) or r.revision <> 1) then
        raise exception 'FAIL 9: a recipe does not match its version 1';
    end if;
    if exists (select 1 from public.recipe_versions where origin <> 'snapshot' or parent_version_id is not null) then
        raise exception 'FAIL 9: unexpected starting versions';
    end if;
    perform pg_temp.ok(9, 'backfill: one snapshot version per recipe, matching it');
end $$;

-- ---------- 1, 2, 12. Revisions advance by exactly 1; callers cannot set them ----------
begin;
select pg_temp.as_user('editor');
set local role authenticated;
select public.create_recipe(:'pie'::jsonb || '{"revision":99,"current_version_id":5,"archived_at":"2020-01-01"}', 'first');
do $$
declare r public.recipes;
begin
    select * into r from public.recipes where id = 'test-pie';
    if r.revision <> 1 or r.archived_at is not null then raise exception 'FAIL 2: caller set revision or archived_at'; end if;
    perform pg_temp.ok(2, 'create ignores revision, version and archived_at sent by the caller');
end $$;
select public.save_recipe('test-pie', 1, :'pie'::jsonb || '{"title":"Test Pie 2","revision":50}', 'renamed');
select public.save_recipe('test-pie', 2, :'pie'::jsonb || '{"title":"Test Pie 2"}');  -- no change at all
select public.archive_recipe('test-pie', 2, 'not needed');
select public.restore_recipe('test-pie', 3);
do $$
declare
    revs bigint[]; origins text[]; notes text[]; parents_ok boolean; vias text[];
begin
    select array_agg(revision order by id), array_agg(origin order by id), array_agg(coalesce(note,'') order by id),
           array_agg(via order by id)
      into revs, origins, notes, vias
      from public.recipe_versions where recipe_id = 'test-pie';
    if revs <> '{1,2,3,4}' then raise exception 'FAIL 1: revisions were %', revs; end if;
    if origins <> '{create,edit,archive,restore}' then raise exception 'FAIL 1: origins were %', origins; end if;
    if notes <> '{first,renamed,"not needed",""}' then raise exception 'FAIL 1: notes were %', notes; end if;
    if vias <> '{web,web,web,web}' then raise exception 'FAIL 1: via was %', vias; end if;
    select bool_and(v.parent_version_id is not distinct from p.id) into parents_ok
      from public.recipe_versions v
      left join public.recipe_versions p on p.recipe_id = v.recipe_id and p.revision = v.revision - 1
     where v.recipe_id = 'test-pie';
    if not parents_ok then raise exception 'FAIL 1: parent versions do not chain'; end if;
    perform pg_temp.ok(1, 'create, edit, archive and restore each add exactly one revision and a chained version');
    perform pg_temp.ok(12, 'a save with no change adds no revision and no version');
end $$;
rollback;

-- ---------- 1 (import), 10. Import only adds; existing ids, archived included, are skipped ----------
begin;
select pg_temp.as_user('owner');
set local role authenticated;
select public.create_recipe(:'pie'::jsonb);
select public.archive_recipe('test-pie', 1);
do $$
declare result jsonb; before jsonb;
begin
    select to_jsonb(r) into before from public.recipes r where id = 'pancakes';
    result := public.import_recipes(jsonb_build_array(
        '{"id":"test-new","title":"New","category":"Desserts","ingredient_groups":[],"instructions":[]}'::jsonb,
        '{"id":"pancakes","title":"Overwrite attempt","category":"Desserts","ingredient_groups":[],"instructions":[]}'::jsonb,
        '{"id":"test-pie","title":"Overwrite archived","category":"Desserts","ingredient_groups":[],"instructions":[]}'::jsonb));
    if result -> 'added' <> '["test-new"]' then raise exception 'FAIL 10: added %', result; end if;
    if jsonb_array_length(result -> 'skipped') <> 2
       or not (result -> 'skipped' @> '[{"id":"test-pie","archived":true}]') then
        raise exception 'FAIL 10: skipped %', result;
    end if;
    if (select to_jsonb(r) from public.recipes r where id = 'pancakes') <> before then
        raise exception 'FAIL 10: import changed an existing recipe';
    end if;
    if (select title from public.recipes where id = 'test-pie') <> 'Test Pie' then
        raise exception 'FAIL 10: import changed an archived recipe';
    end if;
    if (select origin from public.recipe_versions where recipe_id = 'test-new') <> 'import' then
        raise exception 'FAIL 1: import version not marked import';
    end if;
    perform pg_temp.ok(10, 'import adds new recipes and skips existing ones, archived included');
end $$;
rollback;

-- ---------- 4, 14. Stale revisions are refused, nothing changes ----------
begin;
select pg_temp.as_user('agent');
set local role authenticated;
select public.create_recipe(:'pie'::jsonb);
select public.save_recipe('test-pie', 1, :'pie'::jsonb || '{"notes":"agent v2"}');
select pg_temp.expect_error($$select public.save_recipe('test-pie', 1, '{"title":"stale","category":"Desserts","ingredient_groups":[],"instructions":[]}')$$, 'revision_conflict');
select pg_temp.expect_error($$select public.archive_recipe('test-pie', 1)$$, 'revision_conflict');
select pg_temp.expect_error($$select public.restore_recipe('test-pie', 1)$$, 'revision_conflict');
select pg_temp.expect_error($$select public.save_recipe('test-pie', null, '{}')$$, 'revision_conflict');
do $$
begin
    if (select revision from public.recipes where id = 'test-pie') <> 2
       or (select notes from public.recipes where id = 'test-pie') <> 'agent v2' then
        raise exception 'FAIL 4: a stale write changed the recipe';
    end if;
    if (select bool_and(via = 'agent') from public.recipe_versions where recipe_id = 'test-pie') is not true then
        raise exception 'FAIL 4: agent changes not recorded as agent';
    end if;
    perform pg_temp.ok(4, 'a stale agent save is refused and agent changes are marked agent');
    perform pg_temp.ok(14, 'archive and restore with a stale revision are refused');
end $$;
rollback;

-- ---------- 5, 19. No direct writes; recipes are never deleted, by anyone ----------
begin;
select pg_temp.as_user('owner');
set local role authenticated;
select pg_temp.expect_error($$insert into public.recipes (id, title, category, ingredient_groups, instructions) values ('x', 'x', 'Desserts', '[]', '[]')$$, '42501');
select pg_temp.expect_error($$update public.recipes set title = 'x' where id = 'pancakes'$$, '42501');
select pg_temp.expect_error($$delete from public.recipes where id = 'pancakes'$$, '42501');
reset role;
set local role anon;
select pg_temp.expect_error($$update public.recipes set title = 'x' where id = 'pancakes'$$, '42501');
select pg_temp.expect_error($$delete from public.recipes where id = 'pancakes'$$, '42501');
reset role;
-- The secret key has no delete right on recipes any more; the never-delete rule stands behind that.
set local role service_role;
select pg_temp.expect_error($$delete from public.recipes where id = 'pancakes'$$, '42501');
reset role;
-- Even the database owner cannot delete or truncate.
select pg_temp.expect_error($$delete from public.recipes where id = 'pancakes'$$, 'never_deleted');
select pg_temp.expect_error($$truncate public.recipes cascade$$, 'never_deleted');
select pg_temp.ok(5, 'nobody can add, change or delete recipe rows directly');
select pg_temp.ok(19, 'recipes cannot be deleted by owners, the agent, the service role or the database owner');
rollback;

-- ---------- 6. Non-editors and visitors cannot use the functions ----------
begin;
select pg_temp.as_user('stranger');
set local role authenticated;
select pg_temp.expect_error($$select public.create_recipe('{"id":"x","title":"x","category":"Desserts","ingredient_groups":[],"instructions":[]}')$$, 'not_editor');
select pg_temp.expect_error($$select public.save_recipe('pancakes', 1, '{}')$$, 'not_editor');
select pg_temp.expect_error($$select public.archive_recipe('pancakes', 1)$$, 'not_editor');
select pg_temp.expect_error($$select public.import_recipes('[]')$$, 'not_editor');
reset role;
set local role anon;
select pg_temp.expect_error($$select public.create_recipe('{}')$$, '42501');
select pg_temp.expect_error($$select public.archive_recipe('pancakes', 1)$$, '42501');
select pg_temp.expect_error($$select private.require_editor()$$, '42501');
select pg_temp.ok(6, 'non-editors are refused; visitors cannot call the functions at all');
rollback;

-- ---------- 7, 21. Category rename reaches recipes safely; categories in use cannot be deleted ----------
begin;
select pg_temp.as_user('owner');
set local role authenticated;
select public.create_recipe(:'pie'::jsonb);
select public.archive_recipe('test-pie', 1);
update public.categories set name = 'Sweets' where name = 'Desserts';
do $$
begin
    if (select category from public.recipes where id = 'test-pie') <> 'Sweets'
       or (select revision from public.recipes where id = 'test-pie') <> 3 then
        raise exception 'FAIL 7: rename did not reach the archived recipe as a new revision';
    end if;
    if (select origin from public.recipe_versions where recipe_id = 'test-pie' and revision = 3) <> 'category-rename' then
        raise exception 'FAIL 7: rename version not marked category-rename';
    end if;
    perform pg_temp.ok(7, 'a category rename reaches live and archived recipes as a recorded revision');
end $$;
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
-- The archived recipe still uses the category, so even an owner cannot delete it.
select pg_temp.expect_error($$delete from public.categories where name = 'Sweets'$$, '23503');
select pg_temp.ok(21, 'a category used only by an archived recipe cannot be deleted');
rollback;

-- The cascade guard: only the category may change when a change arrives through the foreign key.
begin;
create function pg_temp.sneaky() returns trigger language plpgsql as $$
begin
    update public.recipes set title = 'hijacked' where id = 'pancakes';
    return new;
end $$;
create trigger sneaky after update on public.categories for each row execute function pg_temp.sneaky();
select pg_temp.expect_error($$update public.categories set position = position where name = 'Breakfast'$$, 'cascade_guard');
select pg_temp.ok(24, 'a change arriving through another trigger may only change the category');
rollback;

-- ---------- 8. History cannot be changed or deleted, by anyone ----------
begin;
select pg_temp.expect_error($$update public.recipe_versions set note = 'x'$$, 'history_permanent');
select pg_temp.expect_error($$delete from public.recipe_versions$$, 'history_permanent');
select pg_temp.expect_error($$truncate public.recipe_versions cascade$$, 'history_permanent');
select pg_temp.as_user('owner');
set local role authenticated;
select pg_temp.expect_error($$update public.recipe_versions set note = 'x'$$, '42501');
select pg_temp.expect_error($$insert into public.recipe_versions (recipe_id, revision, content, origin, via) values ('x', 1, '{}', 'edit', 'web')$$, '42501');
select pg_temp.ok(8, 'versions cannot be changed or deleted, even by the database owner');
rollback;

-- ---------- 11. Functions cannot be hijacked through the search path ----------
do $$
begin
    if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
               where n.nspname in ('public', 'private') and p.prosecdef
                 and not coalesce(p.proconfig @> array['search_path=""'], false)) then
        raise exception 'FAIL 11: a security definer function has no fixed search_path';
    end if;
end $$;
begin;
-- A planted lookalike in public must not be used by the functions.
create function public.field(recipe jsonb, key text) returns text language sql as $$ select 'HIJACKED' $$;
select pg_temp.as_user('editor');
set local role authenticated;
select public.create_recipe(:'pie'::jsonb);
do $$
begin
    if (select chef from public.recipes where id = 'test-pie') = 'HIJACKED' then raise exception 'FAIL 11: hijacked'; end if;
    perform pg_temp.ok(11, 'security definer functions use a fixed, empty search path');
end $$;
rollback;

-- ---------- 13, 15, 16, 17, 18. Archive, restore, visibility, reserved ids ----------
begin;
select pg_temp.as_user('editor');
set local role authenticated;
select public.create_recipe(:'pie'::jsonb || '{"chef":"Grandma","photo":"test-pie.jpg"}');
select public.archive_recipe('test-pie', 1, 'duplicate');
do $$
declare r public.recipes;
begin
    select * into r from public.recipes where id = 'test-pie';
    if r.archived_at is null or r.chef <> 'Grandma' or r.photo <> 'test-pie.jpg' then
        raise exception 'FAIL 13: archive changed content or did not archive';
    end if;
    if (select actor from public.recipe_versions where recipe_id = 'test-pie' and origin = 'archive')
       <> '00000000-0000-0000-0000-00000000000a' then
        raise exception 'FAIL 13: archive not attributed';
    end if;
    perform pg_temp.ok(13, 'archive keeps content, chef and photo, and records who archived');
end $$;
select pg_temp.expect_error($$select public.create_recipe('{"id":"test-pie","title":"Again","category":"Desserts","ingredient_groups":[],"instructions":[]}')$$, 'id_taken');
select pg_temp.ok(17, 'an archived recipe''s id stays taken');
select pg_temp.expect_error($$select public.save_recipe('test-pie', 2, '{"title":"Edit archived","category":"Desserts","ingredient_groups":[],"instructions":[]}')$$, 'recipe_archived');
select pg_temp.ok(18, 'an archived recipe cannot be edited until restored');
-- Visitors cannot see it; signed-in people who are not editors cannot either; editors can.
reset role;
set local role anon;
do $$ begin
    if exists (select 1 from public.recipes where id = 'test-pie') then raise exception 'FAIL 16: visitor sees archived'; end if;
end $$;
reset role;
select pg_temp.as_user('stranger');
set local role authenticated;
do $$ begin
    if exists (select 1 from public.recipes where id = 'test-pie') then raise exception 'FAIL 16: non-editor sees archived'; end if;
    if exists (select 1 from public.recipe_versions) then raise exception 'FAIL 16: non-editor sees history'; end if;
end $$;
reset role;
select pg_temp.as_user('editor');
set local role authenticated;
do $$ begin
    if not exists (select 1 from public.recipes where id = 'test-pie') then raise exception 'FAIL 16: editor cannot see archived'; end if;
    perform pg_temp.ok(16, 'only editors see archived recipes and history');
end $$;
select public.restore_recipe('test-pie', 2);
do $$
declare r public.recipes;
begin
    select * into r from public.recipes where id = 'test-pie';
    if r.archived_at is not null or r.chef <> 'Grandma' or r.photo <> 'test-pie.jpg' or r.revision <> 3 then
        raise exception 'FAIL 15: restore did not bring the recipe back as it was';
    end if;
    perform pg_temp.ok(15, 'restore brings the recipe back with its content, chef and photo');
end $$;
rollback;

-- ---------- 20. Photos cannot be deleted through the API ----------
begin;
insert into storage.buckets (id, name, public) values ('recipe-photos', 'recipe-photos', true) on conflict do nothing;
insert into storage.objects (bucket_id, name) values ('recipe-photos', 'keep-me.jpg');
select pg_temp.as_user('owner');
set local role authenticated;
do $$
declare n int;
begin
    delete from storage.objects where name = 'keep-me.jpg';
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'FAIL 20: an owner deleted a photo'; end if;
end $$;
reset role;
select pg_temp.as_user('agent');
set local role authenticated;
do $$
declare n int;
begin
    delete from storage.objects where name = 'keep-me.jpg';
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'FAIL 20: the agent deleted a photo'; end if;
    perform pg_temp.ok(20, 'owners and the agent cannot delete photos');
end $$;
rollback;

-- ---------- Codex HIGH-01: new editors are ordinary editors; an agent is never an owner ----------
begin;
insert into auth.users (id) values ('00000000-0000-0000-0000-0000000000ee');
insert into public.editors (user_id) values ('00000000-0000-0000-0000-0000000000ee');
do $$ begin
    if (select is_owner or is_agent from public.editors where user_id = '00000000-0000-0000-0000-0000000000ee') then
        raise exception 'FAIL 22: a new editor without flags became an owner or the agent';
    end if;
end $$;
select pg_temp.expect_error($$update public.editors set is_owner = true where user_id = '00000000-0000-0000-0000-00000000000b'$$, '23514');
select pg_temp.ok(22, 'a new editor is an ordinary editor by default, and the agent can never be an owner');
rollback;

-- ---------- Codex HIGH-05: the secret key cannot change recipes or history; photos cannot be deleted ----------
begin;
set local role service_role;
select pg_temp.expect_error($$update public.recipes set notes = 'service' where id = 'pancakes'$$, '42501');
select pg_temp.expect_error($$insert into public.recipe_versions (recipe_id, revision, content, origin, via) values ('x', 1, '{}', 'edit', 'web')$$, '42501');
reset role;
insert into storage.buckets (id, name, public) values ('recipe-photos', 'recipe-photos', true) on conflict do nothing;
insert into storage.objects (bucket_id, name) values ('recipe-photos', 'keep-me.jpg');
set local role service_role;
select pg_temp.expect_error($$delete from storage.objects where name = 'keep-me.jpg'$$, 'never_deleted');
reset role;
select pg_temp.expect_error($$delete from storage.objects where name = 'keep-me.jpg'$$, 'never_deleted');
select pg_temp.ok(23, 'the secret key cannot change recipes or history, and no role can delete a recipe photo row');
rollback;

-- Invalid recipes give the 422 every caller understands.
begin;
select pg_temp.as_user('owner');
set local role authenticated;
select pg_temp.expect_error($$select public.create_recipe('{"id":"Bad Id","title":"x","category":"Desserts","ingredient_groups":[],"instructions":[]}')$$, 'invalid_recipe');
select pg_temp.expect_error($$select public.create_recipe('{"id":"no-category","title":"x","category":"Nope","ingredient_groups":[],"instructions":[]}')$$, 'invalid_recipe');
select pg_temp.expect_error($$select public.save_recipe('pancakes', 1, '{"title":"","category":"Breakfast","ingredient_groups":[],"instructions":[]}')$$, 'invalid_recipe');
select pg_temp.ok(0, 'invalid recipes are refused with invalid_recipe');
rollback;

-- =================== Family roles, stewards and suggestions ===================

\set jam '{"id":"test-jam","title":"Jess Jam","category":"Desserts","ingredient_groups":[{"name":"","ingredients":[{"amount":"2","unit":"cups","name":"berries"}]}],"instructions":["Cook."]}'
\set cakes '{"title":"Pancakes","category":"Breakfast","ingredient_groups":[{"name":"","ingredients":[{"amount":"1","unit":"cup","name":"flour"}]}],"instructions":["Mix.","Cook."]}'

-- ---------- 30, 31. A family member adds a recipe: live at once, theirs to edit; others' recipes are not ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
select public.create_recipe(:'jam'::jsonb);
do $$ begin
    if (select steward_id from public.recipes where id = 'test-jam') <> '00000000-0000-0000-0000-00000000000e'
       or (select archived_at from public.recipes where id = 'test-jam') is not null then
        raise exception 'FAIL 30: new family recipe not live or not theirs';
    end if;
    perform pg_temp.ok(30, 'a family member''s new recipe is live at once and they are its steward');
end $$;
reset role;
set local role anon;
do $$ begin
    if not exists (select 1 from public.recipes where id = 'test-jam') then raise exception 'FAIL 30: visitors cannot see it'; end if;
end $$;
reset role;
select pg_temp.as_user('family');
set local role authenticated;
select public.save_recipe('test-jam', 1, :'jam'::jsonb || '{"notes":"Less sugar."}');
select pg_temp.expect_error($$select public.save_recipe('pancakes', 1, '{"title":"Mine now","category":"Breakfast","ingredient_groups":[],"instructions":[]}')$$, 'not_steward');
select pg_temp.expect_error($$select public.archive_recipe('pancakes', 1)$$, 'not_steward');
select pg_temp.expect_error($$select public.import_recipes('[]')$$, 'not_owner');
reset role;
select pg_temp.as_user('family2');
set local role authenticated;
select pg_temp.expect_error($$select public.save_recipe('test-jam', 2, '{"title":"Cody Jam","category":"Desserts","ingredient_groups":[],"instructions":[]}')$$, 'not_steward');
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
select public.save_recipe('test-jam', 2, :'jam'::jsonb || '{"notes":"Kaylee was here."}');
do $$ begin
    if (select title from public.recipes where id = 'pancakes') <> 'Pancakes' then raise exception 'FAIL 31: pancakes changed'; end if;
    perform pg_temp.ok(31, 'stewards edit their own recipe; other family members cannot; owners can edit any');
end $$;
rollback;

-- ---------- 32, 33. Suggestions: anyone in the family can make one; visitors never see them ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
select public.suggest_change('pancakes', 1, :'cakes'::jsonb, 'Grandma adds a second step');
select pg_temp.expect_error($$select public.suggest_change('pancakes', 1, (select jsonb_build_object('title', title, 'chef', chef, 'category', category, 'yield', yield, 'photo', photo, 'source_url', source_url, 'notes', notes, 'ingredient_groups', ingredient_groups, 'instructions', instructions) from public.recipes where id = 'pancakes'))$$, 'invalid_recipe');
select pg_temp.expect_error($$select public.suggest_change('pancakes', 1, '{"title":"No category","ingredient_groups":[],"instructions":[]}')$$, 'invalid_recipe');
select pg_temp.expect_error($$select public.suggest_change('pancakes', 7, '{"title":"Old","category":"Breakfast","ingredient_groups":[],"instructions":[]}')$$, 'revision_conflict');
do $$
declare s public.suggestions;
begin
    select * into s from public.suggestions where recipe_id = 'pancakes';
    if s.status <> 'open' or s.author_name <> 'Jess' or s.base_revision <> 1 or s.proposed ->> 'title' <> 'Pancakes' then
        raise exception 'FAIL 32: suggestion stored wrong: %', to_jsonb(s);
    end if;
    if (select revision from public.recipes where id = 'pancakes') <> 1
       or (select count(*) from public.recipe_versions where recipe_id = 'pancakes') <> 1 then
        raise exception 'FAIL 33: checking a suggestion changed the recipe or its history';
    end if;
    perform pg_temp.ok(33, 'checking a suggestion changes nothing; empty, invalid and stale suggestions are refused');
end $$;
select pg_temp.expect_error($$insert into public.suggestions (recipe_id, author_id, author_name, base_revision, proposed) values ('pancakes', auth.uid(), 'x', 1, '{}')$$, '42501');
select pg_temp.expect_error($$update public.suggestions set status = 'accepted'$$, '42501');
reset role;
set local role anon;
select pg_temp.expect_error($$select * from public.suggestions$$, '42501');
select pg_temp.expect_error($$select public.suggest_change('pancakes', 1, '{}')$$, '42501');
reset role;
select pg_temp.as_user('stranger');
set local role authenticated;
do $$ begin
    if exists (select 1 from public.suggestions) then raise exception 'FAIL 32: a non-editor sees suggestions'; end if;
end $$;
select pg_temp.expect_error($$select public.suggest_change('pancakes', 1, '{}')$$, 'not_editor');
reset role;
select pg_temp.as_user('family2');
set local role authenticated;
do $$ begin
    if (select count(*) from public.suggestions) <> 1 then raise exception 'FAIL 32: family cannot see suggestions'; end if;
    perform pg_temp.ok(32, 'family can suggest and see suggestions; visitors and non-editors cannot');
end $$;
reset role;
select pg_temp.expect_error($$delete from public.suggestions$$, 'never_deleted');
select pg_temp.expect_error($$truncate public.suggestions$$, 'never_deleted');
select pg_temp.ok(34, 'suggestions cannot be written directly or deleted, even by the database owner');
rollback;

-- ---------- 35, 36. Accepting: only the steward or an owner; never silently over newer changes ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
select public.suggest_change('pancakes', 1, :'cakes'::jsonb, 'two steps');
select pg_temp.expect_error($$select public.accept_suggestion((select max(id) from public.suggestions), 1)$$, 'not_steward');
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
select pg_temp.expect_error($$select public.accept_suggestion((select max(id) from public.suggestions), 5)$$, 'revision_conflict');
select public.accept_suggestion((select max(id) from public.suggestions), 1);
do $$
declare s public.suggestions; v public.recipe_versions;
begin
    select * into s from public.suggestions order by id desc limit 1;
    select * into v from public.recipe_versions where recipe_id = 'pancakes' and revision = 2;
    if s.status <> 'accepted' or s.accepted_revision <> 2 or s.decided_by_name <> 'Kaylee'
       or v.approval_id <> s.id or v.content -> 'instructions' <> '["Mix.","Cook."]' or v.note <> 'Accepted a suggestion from Jess' then
        raise exception 'FAIL 35: accept wrong: % %', to_jsonb(s), to_jsonb(v);
    end if;
    perform pg_temp.ok(35, 'an owner accepts: the recipe changes and history names the suggestion');
end $$;
select pg_temp.expect_error($$select public.accept_suggestion((select max(id) from public.suggestions), 2)$$, 'suggestion_closed');
-- A suggestion made on revision 2, then the recipe changes to 3: accepting needs a deliberate second look.
reset role;
select pg_temp.as_user('family2');
set local role authenticated;
select public.suggest_change('pancakes', 2, :'cakes'::jsonb || '{"yield":"8 pancakes"}');
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
select public.save_recipe('pancakes', 2, :'cakes'::jsonb || '{"notes":"Kaylee: use buttermilk."}');
select pg_temp.expect_error($$select public.accept_suggestion((select max(id) from public.suggestions), 3)$$, 'suggestion_outdated');
do $$ begin
    if (select notes from public.recipes where id = 'pancakes') <> 'Kaylee: use buttermilk.' then raise exception 'FAIL 36: newer change lost'; end if;
end $$;
select public.accept_suggestion((select max(id) from public.suggestions), 3, 'Looked again, keep it', true);
do $$ begin
    if (select yield from public.recipes where id = 'pancakes') <> '8 pancakes' then raise exception 'FAIL 36: deliberate accept failed'; end if;
    perform pg_temp.ok(36, 'a suggestion older than the recipe is refused unless accepted on purpose');
end $$;
rollback;

-- ---------- 37, 38. Stewards decide on their recipes; only the author can withdraw ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
select public.create_recipe(:'jam'::jsonb);
reset role;
select pg_temp.as_user('family2');
set local role authenticated;
select public.suggest_change('test-jam', 1, :'jam'::jsonb || '{"notes":"Add lemon."}');
select public.suggest_change('test-jam', 1, :'jam'::jsonb || '{"notes":"Add mint."}');
select pg_temp.expect_error($$select public.decline_suggestion((select min(id) from public.suggestions))$$, 'not_steward');
reset role;
select pg_temp.as_user('family');
set local role authenticated;
select pg_temp.expect_error($$select public.withdraw_suggestion((select max(id) from public.suggestions))$$, 'not_author');
select public.decline_suggestion((select min(id) from public.suggestions), 'We like it plain');
select public.accept_suggestion((select max(id) from public.suggestions), 1);
reset role;
select pg_temp.as_user('family2');
set local role authenticated;
select pg_temp.expect_error($$select public.withdraw_suggestion((select max(id) from public.suggestions))$$, 'suggestion_closed');
select public.suggest_change('test-jam', 2, :'jam'::jsonb || '{"notes":"Add basil."}');
select public.withdraw_suggestion((select max(id) from public.suggestions));
do $$ begin
    if (select array_agg(status order by id) from public.suggestions) <> '{declined,accepted,withdrawn}'
       or (select notes from public.recipes where id = 'test-jam') <> 'Add mint.' then
        raise exception 'FAIL 37: %', (select array_agg(status order by id) from public.suggestions);
    end if;
    perform pg_temp.ok(37, 'a steward declines and accepts on their recipe; only the author withdraws');
end $$;
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
select public.decline_suggestion(id) from (select public.suggest_change('test-jam', 2, :'jam'::jsonb || '{"notes":"Owner test."}') ->> 'id') x(id_text), lateral (select (x.id_text)::bigint as id) y;
select pg_temp.ok(38, 'owners can decide on any recipe''s suggestions');
rollback;

-- ---------- 39. The agent has the rights of the person it acts for ----------
begin;
select pg_temp.as_user('agent');
set local role authenticated;
select public.save_recipe('pancakes', 1, :'cakes'::jsonb);
select public.import_recipes('[]');
do $$ begin
    if (select via from public.recipe_versions where recipe_id = 'pancakes' and revision = 2) <> 'agent' then
        raise exception 'FAIL 39: agent change not marked as the agent';
    end if;
    if (public.my_rights() ->> 'owner')::boolean is not true or public.my_rights() ->> 'name' <> 'Kaylee (agent)' then
        raise exception 'FAIL 39: agent rights %', public.my_rights();
    end if;
end $$;
reset role;
update public.editors set acts_for = '00000000-0000-0000-0000-00000000000e' where is_agent;
select pg_temp.as_user('agent');
set local role authenticated;
select pg_temp.expect_error($$select public.save_recipe('pancakes', 2, '{"title":"x","category":"Breakfast","ingredient_groups":[],"instructions":[]}')$$, 'not_steward');
select pg_temp.expect_error($$select public.import_recipes('[]')$$, 'not_owner');
reset role;
select pg_temp.expect_error($$update public.editors set acts_for = '00000000-0000-0000-0000-00000000000c' where user_id = '00000000-0000-0000-0000-00000000000e'$$, '23514');
select pg_temp.ok(39, 'the agent has exactly the rights of the person it acts for; only agents act for someone');
rollback;

-- ---------- 40. Categories are for owners; names and rights ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
update public.categories set name = 'Sweets' where name = 'Desserts';
select pg_temp.expect_error($$insert into public.categories (name, position) values ('Drinks', 99)$$, '42501');
do $$ begin
    if not exists (select 1 from public.categories where name = 'Desserts') then raise exception 'FAIL 40: family renamed a category'; end if;
    if (public.my_rights() ->> 'owner')::boolean or public.my_rights() ->> 'name' <> 'Jess' then raise exception 'FAIL 40: rights %', public.my_rights(); end if;
end $$;
select public.set_my_name('Jessica');
select pg_temp.expect_error($$select public.set_my_name(repeat('x', 61))$$, 'invalid_recipe');
reset role;
select pg_temp.as_user('stranger');
set local role authenticated;
do $$ begin
    if (public.my_rights() ->> 'editor')::boolean then raise exception 'FAIL 40: stranger is an editor'; end if;
end $$;
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
update public.categories set name = 'Sweets' where name = 'Desserts';
do $$ begin
    if not exists (select 1 from public.categories where name = 'Sweets') then raise exception 'FAIL 40: owner could not rename'; end if;
    if (select display_name from public.editors where user_id = auth.uid()) <> 'Kaylee' then raise exception 'FAIL 40'; end if;
    perform pg_temp.ok(40, 'only owners change categories; people set their own name; my_rights says who you are');
end $$;
rollback;

-- =================== Codex review fixes ===================

-- ---------- 41. An outdated suggestion needs an explicit yes: null is not a yes (Codex HIGH-01) ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
select public.suggest_change('pancakes', 1, :'cakes'::jsonb, 'two steps');
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
select public.save_recipe('pancakes', 1, :'cakes'::jsonb || '{"notes":"Kaylee: newer"}');
select pg_temp.expect_error($$select public.accept_suggestion((select max(id) from public.suggestions), 2, null, null)$$, 'suggestion_outdated');
do $$ begin
    if (select notes from public.recipes where id = 'pancakes') <> 'Kaylee: newer' then raise exception 'FAIL 41: newer change replaced'; end if;
    perform pg_temp.ok(41, 'accepting an outdated suggestion with over_newer_changes = null is refused');
end $$;
rollback;

-- ---------- 42. Accepting a suggestion that matches the recipe records nothing, and labels nothing else (HIGH-02) ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
select public.suggest_change('pancakes', 1, :'cakes'::jsonb || jsonb_build_object('notes', 'Buttermilk', 'photo', (select photo from public.recipes where id = 'pancakes')));
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
select public.save_recipe('pancakes', 1, :'cakes'::jsonb || jsonb_build_object('notes', 'Buttermilk', 'photo', (select photo from public.recipes where id = 'pancakes')));  -- the same change, made directly
select public.accept_suggestion((select max(id) from public.suggestions), 2, 'same as mine', true);
select public.create_recipe('{"id":"test-later","title":"Later","category":"Desserts","ingredient_groups":[],"instructions":[]}');
do $$
declare v public.recipe_versions;
begin
    select * into v from public.recipe_versions where recipe_id = 'test-later';
    if v.approval_id is not null or v.note is not null then
        raise exception 'FAIL 42: an unrelated recipe inherited the suggestion: approval %, note %', v.approval_id, v.note;
    end if;
    if exists (select 1 from public.recipe_versions where recipe_id = 'pancakes' and revision > 2) then raise exception 'FAIL 42: extra version'; end if;
    if (select status || accepted_revision from public.suggestions order by id desc limit 1) <> 'accepted2' then raise exception 'FAIL 42: not accepted at the current revision'; end if;
end $$;
-- The same for a plain save that changes nothing, then another write.
select public.save_recipe('pancakes', 2, :'cakes'::jsonb || jsonb_build_object('notes', 'Buttermilk', 'photo', (select photo from public.recipes where id = 'pancakes')), 'a note for nothing');
select public.create_recipe('{"id":"test-later-2","title":"Later 2","category":"Desserts","ingredient_groups":[],"instructions":[]}');
do $$ begin
    if (select note from public.recipe_versions where recipe_id = 'test-later-2') is not null then raise exception 'FAIL 42: a note carried over'; end if;
    perform pg_temp.ok(42, 'a change that records nothing leaves no note or suggestion for the next write');
end $$;
rollback;

-- ---------- 43. Suggestions cannot change the photo (HIGH-03) ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
select pg_temp.expect_error($$select public.suggest_change('pancakes', 1, '{"title":"Pancakes","category":"Breakfast","photo":"upload-x.jpg","ingredient_groups":[],"instructions":[]}')$$, 'suggestion_photo');
select pg_temp.ok(43, 'a suggestion that changes the photo is refused');
rollback;

-- ---------- 44. "Added by" is the account's name; visitors never see steward ids (MEDIUM-01, MEDIUM-04) ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
select public.create_recipe(:'jam'::jsonb || '{"chef":"Grandma"}');
reset role;
select pg_temp.as_user('agent');
set local role authenticated;
select public.create_recipe('{"id":"test-agent","title":"Agent Pie","category":"Desserts","ingredient_groups":[],"instructions":[]}');
reset role;
set local role anon;
do $$ begin
    if (select chef || ' / ' || added_by from public.recipes where id = 'test-jam') <> 'Grandma / Jess' then raise exception 'FAIL 44: credit'; end if;
    if (select added_by from public.recipes where id = 'test-agent') <> 'Kaylee' then raise exception 'FAIL 44: agent adds as its person'; end if;
end $$;
select pg_temp.expect_error($$select steward_id from public.recipes limit 1$$, '42501');
select pg_temp.expect_error($$select * from public.recipes limit 1$$, '42501');
reset role;
select pg_temp.as_user('family');
set local role authenticated;
do $$ begin
    if (select steward_id from public.recipes where id = 'test-jam') <> '00000000-0000-0000-0000-00000000000e' then raise exception 'FAIL 44: signed in cannot see steward'; end if;
    perform pg_temp.ok(44, '"added by" is the account''s name (the agent adds as its person); visitors cannot read steward ids');
end $$;
rollback;

-- ---------- 45. The backup's list of people is for owners (and their agent) only (MEDIUM-03) ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
select pg_temp.expect_error($$select public.backup_people()$$, 'not_owner');
reset role;
select pg_temp.as_user('agent');
set local role authenticated;
do $$ begin
    if jsonb_array_length(public.backup_people()) <> 5
       or not public.backup_people() @> '[{"display_name":"Jess"}]' then raise exception 'FAIL 45: %', public.backup_people(); end if;
    perform pg_temp.ok(45, 'owners and their agent can read the people list for the backup; family cannot');
end $$;
rollback;

-- ---------- 46. Accepting keeps the recipe's current photo: added, replaced or removed after the suggestion (Codex review 2, HIGH-01) ----------
begin;
-- Three suggestions, all made while the recipe's photo is the first one.
update public.recipes set photo = 'first.jpg' where id = 'pancakes';
select pg_temp.as_user('family');
set local role authenticated;
select public.suggest_change('pancakes', (select revision from public.recipes where id = 'pancakes'), :'cakes'::jsonb || jsonb_build_object('notes', 'Suggested ' || n)) from generate_series(1, 3) n;
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
do $$
declare
    rev bigint;
    s bigint;
    step record;
begin
    for step in select * from (values (1, 'new.jpg'), (2, ''), (3, 'again.jpg')) as t(n, photo) loop
        -- The steward changes the photo (replaced, then removed, then added again), then accepts an older suggestion.
        rev := (select revision from public.recipes where id = 'pancakes');
        perform public.save_recipe('pancakes', rev, (select jsonb_build_object('title', title, 'category', category, 'notes', notes,
            'ingredient_groups', ingredient_groups, 'instructions', instructions, 'photo', step.photo) from public.recipes where id = 'pancakes'));
        s := (select id from public.suggestions where proposed ->> 'notes' = 'Suggested ' || step.n);
        perform public.accept_suggestion(s, rev + 1, null, true);
        if (select photo from public.recipes where id = 'pancakes') <> step.photo then
            raise exception 'FAIL 46: accepting suggestion % changed the photo to %, not %', step.n, (select photo from public.recipes where id = 'pancakes'), step.photo;
        end if;
        if (select notes from public.recipes where id = 'pancakes') <> 'Suggested ' || step.n then raise exception 'FAIL 46: text not applied'; end if;
    end loop;
    perform pg_temp.ok(46, 'accepting an older suggestion keeps the photo as it is now (replaced, removed, added)');
end $$;
reset role;
rollback;
