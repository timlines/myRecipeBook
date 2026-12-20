-- Checks the agent's rights in the real database: it can add and edit, but never delete.
-- Also checks that a person who could delete before still can.
-- Paste into the Supabase SQL Editor and run, after the agent's account has been added to "editors".
-- No error means it passed. A problem stops it with a message starting "FAIL".
-- It works on temporary rows, and everything is undone at the end, pass or fail.
begin;

insert into public.categories (name) values ('sql-check-in-use'), ('sql-check-unused');
insert into public.recipes (id, title, category, ingredient_groups, instructions)
values ('sql-check', 'SQL check', 'sql-check-in-use', '[]', '[]');
insert into storage.objects (bucket_id, name) values ('recipe-photos', 'sql-check.jpg');

-- Supabase blocks deleting photos with SQL. Lift that for this transaction only,
-- so the photo check tests our own rule and not that safeguard.
select set_config('storage.allow_delete_query', 'true', true);

do $$
declare
    agent uuid := (select user_id from public.editors where not can_delete limit 1);
    person uuid := (select user_id from public.editors where can_delete limit 1);
begin
    if agent is null then raise exception 'FAIL: no editor is marked as unable to delete'; end if;
    if person is null then raise exception 'FAIL: no editor can delete'; end if;
    perform set_config('check.person', person::text, true);
    perform set_config('request.jwt.claims', json_build_object('sub', agent, 'role', 'authenticated')::text, true);
end $$;

-- ---------- The agent ----------

set local role authenticated;
do $$
declare
    changed integer;
    stamped timestamptz;
begin
    insert into public.recipes (id, title, category, ingredient_groups, instructions)
    values ('sql-check-2', 'SQL check', 'sql-check-in-use', '[]', '[]');
    insert into storage.objects (bucket_id, name) values ('recipe-photos', 'sql-check-2.jpg');

    update public.recipes set title = 'changed', updated_at = '2000-01-01' where id = 'sql-check' returning updated_at into stamped;
    if stamped is null then raise exception 'FAIL: the agent could not edit a recipe'; end if;
    if stamped < '2001-01-01' then raise exception 'FAIL: the agent could choose the time a recipe changed'; end if;

    delete from public.recipes where id in ('sql-check', 'sql-check-2');
    get diagnostics changed = row_count;
    if changed > 0 then raise exception 'FAIL: the agent could delete a recipe'; end if;

    delete from public.categories where name = 'sql-check-unused';
    get diagnostics changed = row_count;
    if changed > 0 then raise exception 'FAIL: the agent could delete a category'; end if;

    delete from storage.objects where bucket_id = 'recipe-photos' and name in ('sql-check.jpg', 'sql-check-2.jpg');
    get diagnostics changed = row_count;
    if changed > 0 then raise exception 'FAIL: the agent could delete a photo'; end if;

    begin
        update public.editors set can_delete = true;
        raise exception 'FAIL: the agent could give itself the right to delete';
    exception when insufficient_privilege then null; -- refused, as it should be
    end;
end $$;

-- ---------- A person who could delete before ----------

reset role;
select set_config('request.jwt.claims',
    json_build_object('sub', current_setting('check.person'), 'role', 'authenticated')::text, true);
set local role authenticated;
do $$
declare
    changed integer;
begin
    delete from public.recipes where id in ('sql-check', 'sql-check-2');
    get diagnostics changed = row_count;
    if changed <> 2 then raise exception 'FAIL: a person can no longer delete recipes'; end if;

    delete from public.categories where name = 'sql-check-unused';
    get diagnostics changed = row_count;
    if changed <> 1 then raise exception 'FAIL: a person can no longer delete categories'; end if;

    delete from storage.objects where bucket_id = 'recipe-photos' and name in ('sql-check.jpg', 'sql-check-2.jpg');
    get diagnostics changed = row_count;
    if changed <> 2 then raise exception 'FAIL: a person can no longer delete photos'; end if;
end $$;

reset role;
rollback;
