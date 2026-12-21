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
    ('00000000-0000-0000-0000-00000000000d');  -- signed in, not an editor
insert into public.editors (user_id, is_owner, is_agent) values
    ('00000000-0000-0000-0000-00000000000a', false, false),
    ('00000000-0000-0000-0000-00000000000b', false, true),
    ('00000000-0000-0000-0000-00000000000c', true, false);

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
select pg_temp.as_user('editor');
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
select pg_temp.as_user('editor');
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
select pg_temp.as_user('editor');
set local role authenticated;
select pg_temp.expect_error($$select public.create_recipe('{"id":"Bad Id","title":"x","category":"Desserts","ingredient_groups":[],"instructions":[]}')$$, 'invalid_recipe');
select pg_temp.expect_error($$select public.create_recipe('{"id":"no-category","title":"x","category":"Nope","ingredient_groups":[],"instructions":[]}')$$, 'invalid_recipe');
select pg_temp.expect_error($$select public.save_recipe('pancakes', 1, '{"title":"","category":"Breakfast","ingredient_groups":[],"instructions":[]}')$$, 'invalid_recipe');
select pg_temp.ok(0, 'invalid recipes are refused with invalid_recipe');
rollback;
