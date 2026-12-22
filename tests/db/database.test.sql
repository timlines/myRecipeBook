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
select public.suggest_change('pancakes', 1, :'cakes'::jsonb || '{"notes":"Buttermilk","photo":"pancakes.jpg"}');
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
select public.save_recipe('pancakes', 1, :'cakes'::jsonb || '{"notes":"Buttermilk","photo":"pancakes.jpg"}');  -- the same change, made directly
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
select public.save_recipe('pancakes', 2, :'cakes'::jsonb || '{"notes":"Buttermilk","photo":"pancakes.jpg"}', 'a note for nothing');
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

-- =================== Suggested photos (private until accepted) ===================
-- Uploads are simulated by adding rows to the storage stand-in as the person, with the size and checksum
-- hosted Storage records. The real upload and copy are tested in the hosted rehearsal.
\set jessfile '00000000-0000-0000-0000-00000000000e/11111111-1111-1111-1111-111111111111.jpg'
\set codyfile '00000000-0000-0000-0000-00000000000f/22222222-2222-2222-2222-222222222222.jpg'
create function pg_temp.upload(file text, bucket text default 'suggested-photos', size int default 1234, etag text default '"abc"')
returns text language sql as $$
    insert into storage.objects (bucket_id, name, metadata) values (bucket, file, jsonb_build_object('size', size, 'eTag', etag)) returning name
$$;
grant execute on function pg_temp.upload(text, text, int, text) to authenticated, anon;

-- ---------- 46. Storage rules for the private bucket ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
select pg_temp.upload(:'jessfile');
select pg_temp.expect_error($$select pg_temp.upload('00000000-0000-0000-0000-00000000000f/33333333-3333-3333-3333-333333333333.jpg')$$, '42501'); -- someone else's folder
select pg_temp.expect_error($$select pg_temp.upload('00000000-0000-0000-0000-00000000000e/../x.jpg')$$, '42501');
select pg_temp.expect_error($$select pg_temp.upload('00000000-0000-0000-0000-00000000000e/photo.png')$$, '42501');
do $$
declare n int;
begin
    with u as (update storage.objects set metadata = '{}' where bucket_id = 'suggested-photos' returning 1) select count(*) into n from u;
    if n <> 0 then raise exception 'FAIL 46: a suggested photo was replaced'; end if;
end $$;
reset role;
set local role anon;
select pg_temp.expect_error($$select pg_temp.upload('00000000-0000-0000-0000-00000000000e/44444444-4444-4444-4444-444444444444.jpg')$$, '42501');
reset role;
select pg_temp.expect_error($$delete from storage.objects where bucket_id = 'suggested-photos'$$, 'never_deleted');
select pg_temp.ok(46, 'family upload only into their own folder, as .jpg; nobody replaces or deletes; visitors cannot upload');
rollback;

-- ---------- 47, 48. Suggesting with a photo; who can see it ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
select pg_temp.upload(:'jessfile', 'suggested-photos', 2048, '"jess"');
select public.suggest_change('pancakes', 1, (select jsonb_build_object('title',title,'category',category,'ingredient_groups',ingredient_groups,'instructions',instructions,'notes',notes,'chef',chef,'yield',yield,'source_url',source_url) from public.recipes where id='pancakes') || jsonb_build_object('photo', :'jessfile'::text), 'Real pancakes!');
select pg_temp.expect_error($$select public.suggest_change('pancakes', 1, '{"title":"Pancakes","category":"Breakfast","photo":"upload-someone.jpg","ingredient_groups":[],"instructions":[]}')$$, 'suggestion_photo');
select pg_temp.expect_error($$select public.suggest_change('pancakes', 1, '{"title":"Pancakes","category":"Breakfast","photo":"00000000-0000-0000-0000-00000000000e/99999999-9999-9999-9999-999999999999.jpg","ingredient_groups":[],"instructions":[]}')$$, 'suggestion_photo');
select pg_temp.expect_error(format($$select public.suggest_change('pancakes', 1, '{"title":"Pancakes","category":"Breakfast","photo":"%s","ingredient_groups":[],"instructions":[]}')$$, :'jessfile'), 'suggestion_photo_used');
reset role;
select pg_temp.as_user('family2');
set local role authenticated;
select pg_temp.upload(:'codyfile', 'suggested-photos', 3000, '"cody"');
select pg_temp.expect_error(format($$select public.suggest_change('pancakes', 1, '{"title":"Pancakes","category":"Breakfast","photo":"%s","ingredient_groups":[],"instructions":[]}')$$, :'jessfile'), 'suggestion_photo');
do $$ begin
    if exists (select 1 from storage.objects where name like '00000000-0000-0000-0000-00000000000e/%') then raise exception 'FAIL 48: Cody sees Jess''s suggested photo'; end if;
    if not exists (select 1 from storage.objects where name like '00000000-0000-0000-0000-00000000000f/%') then raise exception 'FAIL 48: Cody cannot see his own'; end if;
end $$;
reset role;
select pg_temp.as_user('family');
set local role authenticated;
do $$
declare s public.suggestions;
begin
    select * into s from public.suggestions order by id desc limit 1;
    if s.photo <> '00000000-0000-0000-0000-00000000000e/11111111-1111-1111-1111-111111111111.jpg' or s.photo_size <> 2048
       or s.photo_checksum <> '"jess"' or s.proposed ->> 'photo' <> (select photo from public.recipes where id = 'pancakes')
       or s.publish_name is not null then
        raise exception 'FAIL 47: %', to_jsonb(s);
    end if;
    if (select revision from public.recipes where id = 'pancakes') <> 1 then raise exception 'FAIL 47: recipe changed'; end if;
    if not exists (select 1 from storage.objects where bucket_id = 'suggested-photos' and name like '00000000-0000-0000-0000-00000000000e/%') then
        raise exception 'FAIL 48: Jess cannot see her own';
    end if;
    perform pg_temp.ok(47, 'a suggestion carries a photo the suggester uploaded, with its size and checksum; others'' or public photos are refused');
end $$;
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
do $$ begin
    if (select count(*) from storage.objects where bucket_id = 'suggested-photos') <> 2 then raise exception 'FAIL 48: owner sees %', (select count(*) from storage.objects where bucket_id = 'suggested-photos'); end if;
end $$;
reset role;
select pg_temp.as_user('agent');
set local role authenticated;
do $$ begin
    if (select count(*) from storage.objects where bucket_id = 'suggested-photos') <> 2 then raise exception 'FAIL 48: agent (acting for an owner) sees too few'; end if;
end $$;
reset role;
set local role anon;
do $$ begin
    if exists (select 1 from storage.objects where bucket_id = 'suggested-photos') then raise exception 'FAIL 48: visitors see suggested photos'; end if;
    perform pg_temp.ok(48, 'a suggested photo is seen by its uploader, owners and their agent; not other family or visitors');
end $$;
rollback;

-- ---------- 49. The steward of a family recipe sees photos suggested for it ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
select public.create_recipe(:'jam'::jsonb);
reset role;
select pg_temp.as_user('family2');
set local role authenticated;
select pg_temp.upload(:'codyfile');
select public.suggest_change('test-jam', 1, :'jam'::jsonb || jsonb_build_object('photo', :'codyfile'::text));
reset role;
select pg_temp.as_user('family');
set local role authenticated;
do $$ begin
    if not exists (select 1 from storage.objects where name = '00000000-0000-0000-0000-00000000000f/22222222-2222-2222-2222-222222222222.jpg') then
        raise exception 'FAIL 49: the steward cannot see the photo suggested for her recipe';
    end if;
    perform pg_temp.ok(49, 'the steward sees photos suggested for her recipe');
end $$;
rollback;

-- ---------- 50, 51, 52. Accepting with a photo: publish first, then accept; every order of failure ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
select pg_temp.upload(:'jessfile', 'suggested-photos', 2048, '"jess"');
select public.suggest_change('pancakes', 1, '{"title":"Pancakes","category":"Breakfast","ingredient_groups":[],"instructions":[]}'::jsonb || jsonb_build_object('photo', :'jessfile'::text));
-- A family member cannot start publishing on someone else's recipe.
select pg_temp.expect_error($$select public.begin_photo_publish((select max(id) from public.suggestions), 1)$$, 'not_steward');
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
-- Step 3 before steps 1 and 2: refused, nothing changes.
select pg_temp.expect_error($$select public.accept_suggestion((select max(id) from public.suggestions), 1)$$, 'photo_not_published');
-- Step 1: a random public name, the same on every call.
create temp table pub as select public.begin_photo_publish((select max(id) from public.suggestions), 1) ->> 'to' as name;
do $$ begin
    if (select name from pub) !~ '^upload-[0-9a-f-]{36}\.jpg$'
       or (select name from pub) <> public.begin_photo_publish((select max(id) from public.suggestions), 1) ->> 'to' then
        raise exception 'FAIL 50: publish name %', (select name from pub);
    end if;
end $$;
-- Step 2 done wrong (a different file under that name): step 3 refuses.
select pg_temp.upload((select name from pub), 'recipe-photos', 2048, '"something else"');
select pg_temp.expect_error($$select public.accept_suggestion((select max(id) from public.suggestions), 1)$$, 'photo_not_published');
do $$ begin
    if (select photo from public.recipes where id = 'pancakes') = (select name from pub) then raise exception 'FAIL 51: recipe points at an unchecked photo'; end if;
    perform pg_temp.ok(51, 'accepting before the photo is published, or with a different file under its name, is refused and changes nothing');
end $$;
rollback;

begin;
select pg_temp.as_user('family');
set local role authenticated;
select pg_temp.upload(:'jessfile', 'suggested-photos', 2048, '"jess"');
select public.suggest_change('pancakes', 1, '{"title":"Pancakes","category":"Breakfast","ingredient_groups":[],"instructions":[]}'::jsonb || jsonb_build_object('photo', :'jessfile'::text));
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
create temp table pub as select public.begin_photo_publish((select max(id) from public.suggestions), 1) ->> 'to' as name;
select pg_temp.upload((select name from pub), 'recipe-photos', 2048, '"jess"');  -- step 2, as the copy does
-- The copy is there but the accept fails (someone else changed the recipe): recipe untouched, suggestion still open.
reset role;
select public.save_recipe('pancakes', 1, '{"title":"Pancakes","category":"Breakfast","notes":"meanwhile","ingredient_groups":[],"instructions":[]}') from (select pg_temp.as_user('owner')) x;
select pg_temp.as_user('owner');
set local role authenticated;
select pg_temp.expect_error($$select public.accept_suggestion((select max(id) from public.suggestions), 2)$$, 'suggestion_outdated');
do $$ begin
    if (select photo from public.recipes where id = 'pancakes') = (select name from pub)
       or (select status from public.suggestions order by id desc limit 1) <> 'open' then
        raise exception 'FAIL 52: a failed accept changed something';
    end if;
end $$;
-- Retrying on purpose works, and points the recipe at the checked public copy; the private file stays.
select public.accept_suggestion((select max(id) from public.suggestions), 2, 'Real photo', true);
do $$ begin
    if (select photo from public.recipes where id = 'pancakes') <> (select name from pub)
       or (select content ->> 'photo' from public.recipe_versions where recipe_id = 'pancakes' order by revision desc limit 1) <> (select name from pub)
       or (select notes from public.recipes where id = 'pancakes') <> '' then
        raise exception 'FAIL 50: accept did not publish the photo';
    end if;
    if not exists (select 1 from storage.objects where bucket_id = 'suggested-photos') then raise exception 'FAIL 50: private file gone'; end if;
    perform pg_temp.ok(50, 'accept points the recipe at the published copy only after checking it is the reviewed file');
    perform pg_temp.ok(52, 'copy done but accept failed: nothing changes, the suggestion stays open, and retrying works');
end $$;
rollback;

-- ---------- 53. A photo suggestion declined after publishing began stays unlinked; declining needs no copy ----------
begin;
select pg_temp.as_user('family');
set local role authenticated;
select pg_temp.upload(:'jessfile', 'suggested-photos', 2048, '"jess"');
select public.suggest_change('pancakes', 1, '{"title":"Pancakes","category":"Breakfast","ingredient_groups":[],"instructions":[]}'::jsonb || jsonb_build_object('photo', :'jessfile'::text));
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
select public.decline_suggestion((select max(id) from public.suggestions), 'not this one');
do $$ begin
    if exists (select 1 from storage.objects where bucket_id = 'recipe-photos' and name like 'upload-%') then raise exception 'FAIL 53: published on decline'; end if;
    if (select publish_name from public.suggestions order by id desc limit 1) is not null then raise exception 'FAIL 53'; end if;
end $$;
select pg_temp.expect_error($$select public.begin_photo_publish((select max(id) from public.suggestions), 1)$$, 'suggestion_closed');
reset role;
select pg_temp.as_user('family2');
set local role authenticated;
do $$ begin
    if exists (select 1 from storage.objects where bucket_id = 'suggested-photos') then raise exception 'FAIL 53: other family see a declined photo'; end if;
    perform pg_temp.ok(53, 'a declined photo is never published and stays private to its uploader, steward and owners');
end $$;
rollback;

-- ---------- Photo removal (docs/photo-removal.md) ----------
-- Helpers: a removal of the named files, and how many rows a delete as the current person removed.
create function pg_temp.removal(files text[], kind text default 'cleanup', reason text default 'tidying up') returns bigint language sql as $$
    select (public.prepare_photo_removal((select jsonb_agg(jsonb_build_object('bucket_id', case when f like 'upload-%' or f like 'pub-%' then 'recipe-photos' else 'suggested-photos' end, 'name', f)) from unnest(files) f), kind, reason) ->> 'id')::bigint
$$;
create function pg_temp.remove(file text) returns int language plpgsql as $$
declare n int;
begin
    with d as (delete from storage.objects where name = file returning 1) select count(*) into n from d;
    return n;
end $$;
create function pg_temp.pancakes_with(photo text) returns jsonb language sql as $$
    select jsonb_build_object('title', 'Pancakes', 'category', 'Breakfast', 'photo', photo, 'ingredient_groups', '[]'::jsonb, 'instructions', '[]'::jsonb)
$$;
grant execute on all functions in schema pg_temp to public;

-- ---------- 54. Only owners remove photos; an agent prepares but never approves; nobody edits the records ----------
begin;
select pg_temp.upload('pub-unused.jpg', 'recipe-photos', 100, '"u"');
select pg_temp.as_user('family');
set local role authenticated;
select pg_temp.expect_error($$select public.photo_inventory()$$, 'not_owner');
select pg_temp.expect_error($$select pg_temp.removal(array['pub-unused.jpg'])$$, 'not_owner');
do $$ begin
    if pg_temp.remove('pub-unused.jpg') <> 0 then raise exception 'FAIL 54: a family editor removed a photo'; end if;
    if exists (select 1 from public.photo_removals) then raise exception 'FAIL 54: family editor reads removals'; end if;
end $$;
reset role;
select pg_temp.as_user('agent');
set local role authenticated;
create temp table batch as select pg_temp.removal(array['pub-unused.jpg']) as id;
select pg_temp.expect_error($$select public.approve_photo_removal((select id from batch), 1)$$, 'owner_must_approve');
do $$ begin
    if pg_temp.remove('pub-unused.jpg') <> 0 then raise exception 'FAIL 54: the agent removed an unapproved photo'; end if;
end $$;
select pg_temp.expect_error($$update public.photo_removals set status = 'approved'$$, '42501');
select pg_temp.expect_error($$insert into public.removed_photos (bucket_id, name, removal_id) values ('recipe-photos', 'x', 1)$$, '42501');
reset role;
select pg_temp.as_user('editor');  -- an editor who is not an owner (and a steward of nothing)
set local role authenticated;
select pg_temp.expect_error($$select public.approve_photo_removal((select id from batch), 1)$$, 'owner_must_approve');
reset role;
set local role anon;
select pg_temp.expect_error($$select public.photo_inventory()$$, '42501');
do $$ begin if pg_temp.remove('pub-unused.jpg') <> 0 then raise exception 'FAIL 54: a visitor removed a photo'; end if; end $$;
reset role;
-- Not even the database owner (or the secret key) can remove a photo outside an approved removal, or edit the records.
select pg_temp.expect_error($$delete from storage.objects where name = 'pub-unused.jpg'$$, 'never_deleted');
select pg_temp.expect_error($$delete from public.photo_removals$$, 'never_deleted');
select pg_temp.expect_error($$truncate public.photo_removal_items$$, 'never_deleted');
set local role service_role;
select pg_temp.expect_error($$delete from storage.objects where name = 'pub-unused.jpg'$$, 'never_deleted');
reset role;
select pg_temp.ok(54, 'only a signed-in owner approves removals; editors, stewards, visitors, the agent and the secret key cannot remove photos; records are permanent');
rollback;

-- ---------- 55. Cleanup refuses photos that recipes, archived recipes, history or open suggestions use ----------
begin;
select pg_temp.upload(f, 'recipe-photos', 100, '"' || f || '"') from unnest(array['pub-live.jpg', 'pub-old.jpg', 'pub-archived.jpg', 'pub-dup.jpg', 'pub-unused.jpg']) f;
select pg_temp.upload('pub-copy.jpg', 'recipe-photos', 100, '"pub-dup.jpg"');  -- the same file twice
select pg_temp.as_user('owner');
set local role authenticated;
select public.save_recipe('pancakes', 1, pg_temp.pancakes_with('pub-old.jpg'));
select public.save_recipe('pancakes', 2, pg_temp.pancakes_with('pub-live.jpg'));  -- pub-old.jpg is now only in history
select public.create_recipe('{"id":"waffles","title":"Waffles","category":"Breakfast","photo":"pub-archived.jpg","ingredient_groups":[],"instructions":[]}');
select public.archive_recipe('waffles', 1);
reset role;
select pg_temp.as_user('family');
set local role authenticated;
select pg_temp.upload(:'jessfile', 'suggested-photos', 2048, '"jess"');
select public.suggest_change('pancakes', 3, pg_temp.pancakes_with('pub-live.jpg') || jsonb_build_object('photo', :'jessfile'::text));
select pg_temp.upload('00000000-0000-0000-0000-00000000000e/55555555-5555-5555-5555-555555555555.jpg', 'suggested-photos', 10, '"lost"'); -- never suggested
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
select pg_temp.expect_error(format($$select pg_temp.removal(array[%L])$$, f), 'photo_in_use')
from unnest(array['pub-live.jpg', 'pub-old.jpg', 'pub-archived.jpg', :'jessfile']) f;
do $$
declare labels jsonb;
begin
    select jsonb_object_agg(name, to_jsonb(i.labels)) into labels from public.photo_inventory() i;
    if labels -> 'pub-unused.jpg' <> '["unused"]' or labels -> 'pub-live.jpg' <> '["in use"]' or labels -> 'pub-old.jpg' <> '["in use"]'
       or labels -> 'pub-dup.jpg' <> '["unused", "duplicate"]'
       or labels -> '00000000-0000-0000-0000-00000000000e/55555555-5555-5555-5555-555555555555.jpg' <> '["abandoned upload"]'
       or labels -> '00000000-0000-0000-0000-00000000000e/11111111-1111-1111-1111-111111111111.jpg' <> '["in use"]' then
        raise exception 'FAIL 55: labels %', labels;
    end if;
    if not (select uses @> '{"versions":[{"recipe_id":"pancakes","revision":2}]}' from public.photo_inventory() where name = 'pub-old.jpg') then
        raise exception 'FAIL 55: history use not shown';
    end if;
end $$;
-- Once declined, the suggestion is kept but its photo can be cleaned up.
select public.decline_suggestion((select max(id) from public.suggestions), 'keep the old one');
select pg_temp.removal(array[:'jessfile', 'pub-unused.jpg', '00000000-0000-0000-0000-00000000000e/55555555-5555-5555-5555-555555555555.jpg']);
select pg_temp.ok(55, 'cleanup refuses photos used by live or archived recipes, history or open suggestions; labels unused, duplicates, abandoned uploads; a declined photo can go');
rollback;

-- ---------- 56, 57. One approval removes exactly the batch; records who, when, why; recipes and history untouched ----------
begin;
select pg_temp.upload(f, 'recipe-photos', 100, '"x"') from unnest(array['pub-a.jpg', 'pub-b.jpg', 'pub-keep.jpg']) f;
select pg_temp.as_user('agent');
set local role authenticated;
create temp table batch as select pg_temp.removal(array['pub-a.jpg', 'pub-b.jpg'], 'cleanup', 'test shots from the first day') as id;
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
select pg_temp.expect_error($$select public.approve_photo_removal((select id from batch), 3)$$, 'removal_changed'); -- not what was shown
select public.approve_photo_removal((select id from batch), 2);
create temp table history_before as select * from public.recipe_versions;
do $$ begin
    if pg_temp.remove('pub-keep.jpg') <> 0 then raise exception 'FAIL 56: removed a photo outside the batch'; end if;
    if pg_temp.remove('pub-a.jpg') <> 1 then raise exception 'FAIL 56: approved photo not removed'; end if;
end $$;
-- Partly done: the report says so, and the rest can still be removed.
do $$
declare r jsonb := public.finish_photo_removal((select id from batch));
begin
    if r -> 'removed' <> '["pub-a.jpg"]' or r -> 'waiting' <> '["pub-b.jpg"]' or r ->> 'status' <> 'approved' then raise exception 'FAIL 57: %', r; end if;
    if pg_temp.remove('pub-b.jpg') <> 1 then raise exception 'FAIL 57: rest not removed'; end if;
    r := public.finish_photo_removal((select id from batch));
    if r -> 'removed' <> '["pub-a.jpg", "pub-b.jpg"]' or r ->> 'status' <> 'finished' then raise exception 'FAIL 57: %', r; end if;
end $$;
do $$ begin
    if not exists (select 1 from public.photo_removals where id = (select id from batch) and prepared_by_name = 'Kaylee (agent)'
                   and approved_by_name = 'Kaylee' and approved_at is not null and reason = 'test shots from the first day') then
        raise exception 'FAIL 56: who and why not recorded';
    end if;
    if (select count(*) from public.photo_removal_items where removal_id = (select id from batch) and status = 'removed'
        and removed_by = '00000000-0000-0000-0000-00000000000c' and removed_at is not null) <> 2 then raise exception 'FAIL 56: files not recorded'; end if;
    if (select count(*) from public.removed_photos) <> 2 then raise exception 'FAIL 56: removed names'; end if;
    if exists (select * from public.recipe_versions except select * from history_before) then raise exception 'FAIL 56: history changed'; end if;
end $$;
-- A finished batch cannot be used again.
select pg_temp.upload('pub-a.jpg', 'recipe-photos', 100, '"x"');
do $$ begin if pg_temp.remove('pub-a.jpg') <> 0 then raise exception 'FAIL 56: a finished approval was reused'; end if; end $$;
select pg_temp.ok(56, 'one owner approval removes exactly the listed files; prepared by the agent, approved by the owner, reason and time kept; history untouched');
select pg_temp.ok(57, 'a partly finished removal reports what was removed and can be finished later');
rollback;

-- ---------- 58. Rechecked at the moment of removal: in use again, changed, or approval run out ----------
begin;
select pg_temp.upload(f, 'recipe-photos', 100, '"x"') from unnest(array['pub-a.jpg', 'pub-b.jpg', 'pub-c.jpg']) f;
select pg_temp.as_user('owner');
set local role authenticated;
create temp table batch as select pg_temp.removal(array['pub-a.jpg', 'pub-b.jpg', 'pub-c.jpg']) as id;
-- Used between preparing and approving: approval refused.
select public.save_recipe('pancakes', 1, pg_temp.pancakes_with('pub-a.jpg'));
select pg_temp.expect_error($$select public.approve_photo_removal((select id from batch), 3)$$, 'photo_in_use');
select public.save_recipe('pancakes', 2, pg_temp.pancakes_with(''));
select pg_temp.expect_error($$select public.approve_photo_removal((select id from batch), 3)$$, 'photo_in_use'); -- still in history
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
create temp table batch2 as select pg_temp.removal(array['pub-b.jpg', 'pub-c.jpg']) as id;
select public.approve_photo_removal((select id from batch2), 2);
-- Approved: nothing can start using these photos.
select pg_temp.expect_error($$select public.save_recipe('pancakes', 3, pg_temp.pancakes_with('pub-b.jpg'))$$, 'photo_being_removed');
reset role;
-- A different file under the same name is not removed.
update storage.objects set metadata = '{"size": 100, "eTag": "\"other\""}' where name = 'pub-c.jpg';
select pg_temp.as_user('owner');
set local role authenticated;
do $$ begin if pg_temp.remove('pub-c.jpg') <> 0 then raise exception 'FAIL 58: a changed file was removed'; end if; end $$;
reset role;
update public.photo_removals set expires_at = now() - interval '1 minute' where id = (select id from batch2);
select pg_temp.as_user('owner');
set local role authenticated;
do $$
declare r jsonb;
begin
    if pg_temp.remove('pub-b.jpg') <> 0 then raise exception 'FAIL 58: removed after the approval ran out'; end if;
    r := public.finish_photo_removal((select id from batch2));
    if r ->> 'status' <> 'finished' or jsonb_array_length(r -> 'not_removed') <> 2 then raise exception 'FAIL 58: %', r; end if;
end $$;
select public.save_recipe('pancakes', 3, pg_temp.pancakes_with('pub-b.jpg'));  -- free to use again
select pg_temp.ok(58, 'references, the file itself and the approval are checked again at removal; an approved photo cannot be newly used');
rollback;

-- ---------- 59. Privacy removal: removes a photo recipes use, history untouched, the site shows a placeholder ----------
begin;
select pg_temp.upload('pub-me.jpg', 'recipe-photos', 100, '"me"');
select pg_temp.as_user('owner');
set local role authenticated;
select public.save_recipe('pancakes', 1, pg_temp.pancakes_with('pub-me.jpg'));
select pg_temp.expect_error($$select pg_temp.removal(array['pub-me.jpg'], 'privacy', 'oops')$$, 'removal_reason');  -- a real reason is needed
select pg_temp.expect_error($$select pg_temp.removal(array['pub-me.jpg'], 'cleanup', 'oops')$$, 'photo_in_use');
create temp table batch as select pg_temp.removal(array['pub-me.jpg'], 'privacy', 'Photo of the kids uploaded by mistake') as id;
select public.approve_photo_removal((select id from batch), 1);
create temp table history_before as select * from public.recipe_versions;
do $$ begin if pg_temp.remove('pub-me.jpg') <> 1 then raise exception 'FAIL 59: not removed'; end if; end $$;
do $$ begin
    if (select photo from public.recipes where id = 'pancakes') <> 'pub-me.jpg' then raise exception 'FAIL 59: recipe rewritten'; end if;
    if exists (select * from public.recipe_versions except select * from history_before) or exists (select * from history_before except select * from public.recipe_versions) then
        raise exception 'FAIL 59: history changed';
    end if;
end $$;
-- The recipe can still be edited, keeping its (removed) photo.
select public.save_recipe('pancakes', 2, pg_temp.pancakes_with('pub-me.jpg') || '{"notes":"still editable"}');
reset role;
set local role anon;
do $$ begin
    if not exists (select 1 from public.removed_photos where name = 'pub-me.jpg') then raise exception 'FAIL 59: visitors cannot see it is removed'; end if;
end $$;
select pg_temp.expect_error($$select reason from public.photo_removals$$, '42501');
reset role;
select pg_temp.ok(59, 'privacy removal needs a reason, removes a photo in use, keeps recipes and history as they were, and lists the name for a placeholder');
rollback;

-- ---------- 60. Cancelling; stewards cannot remove photos on their own recipes ----------
begin;
select pg_temp.upload('pub-mine.jpg', 'recipe-photos', 100, '"m"');
select pg_temp.as_user('family');
set local role authenticated;
select public.create_recipe('{"id":"jess-pie","title":"Jess Pie","category":"Desserts","photo":"pub-mine.jpg","ingredient_groups":[],"instructions":[]}');
select pg_temp.expect_error($$select pg_temp.removal(array['pub-mine.jpg'], 'privacy', 'my own photo, please remove')$$, 'not_owner');
do $$ begin if pg_temp.remove('pub-mine.jpg') <> 0 then raise exception 'FAIL 60: a steward removed a photo'; end if; end $$;
reset role;
select pg_temp.as_user('owner');
set local role authenticated;
create temp table batch as select pg_temp.removal(array['pub-mine.jpg'], 'privacy', 'Jess asked for her photo to go') as id;
select public.approve_photo_removal((select id from batch), 1);
select public.cancel_photo_removal((select id from batch));
do $$ begin
    if pg_temp.remove('pub-mine.jpg') <> 0 then raise exception 'FAIL 60: removed after cancelling'; end if;
    if (select status from public.photo_removal_items where removal_id = (select id from batch)) <> 'cancelled' then raise exception 'FAIL 60'; end if;
end $$;
select pg_temp.expect_error($$select public.cancel_photo_removal((select id from batch))$$, 'removal_not_open');
select pg_temp.ok(60, 'stewards cannot remove photos, even their own; a cancelled removal removes nothing');
rollback;
