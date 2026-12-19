-- Checks that visitors and signed-in people who are NOT editors cannot change the cookbook.
-- Paste into the Supabase SQL Editor and run.
-- No error means it passed. A problem stops it with a message, usually starting "FAIL".
-- It works on temporary rows, and everything is undone at the end, pass or fail.
begin;

-- Temporary rows to attack, added with full permissions. The photo is a database entry only, with no file.
insert into public.categories (name) values ('sql-check-in-use'), ('sql-check-unused');
insert into public.recipes (id, title, category, ingredient_groups, instructions)
values ('sql-check', 'SQL check', 'sql-check-in-use', '[]', '[]');
insert into storage.objects (bucket_id, name) values ('recipe-photos', 'sql-check.jpg');

-- Supabase blocks deleting photos with SQL. Lift that for this transaction only,
-- so the photo check tests our own rule and not that safeguard.
select set_config('storage.allow_delete_query', 'true', true);

-- ---------- A signed-in person who is not an editor ----------

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000000","role":"authenticated"}', true);
set local role authenticated;

do $$
declare
    changed integer;
begin
    -- Adding is refused with an error.
    begin
        insert into public.editors (user_id) values ('00000000-0000-0000-0000-000000000000');
        raise exception 'FAIL: a non-editor could become an editor';
    exception when insufficient_privilege then null; -- refused, as it should be
    end;
    begin
        insert into public.recipes (id, title, category, ingredient_groups, instructions)
        values ('sql-check-2', 'SQL check', 'sql-check-in-use', '[]', '[]');
        raise exception 'FAIL: a non-editor could add a recipe';
    exception when insufficient_privilege then null;
    end;
    begin
        insert into public.categories (name) values ('sql-check-2');
        raise exception 'FAIL: a non-editor could add a category';
    exception when insufficient_privilege then null;
    end;
    begin
        insert into storage.objects (bucket_id, name) values ('recipe-photos', 'sql-check-2.jpg');
        raise exception 'FAIL: a non-editor could add a photo';
    exception when insufficient_privilege then null;
    end;

    -- Changing and deleting quietly skip rows you may not touch, so count what was affected.
    update public.recipes set title = 'changed' where id = 'sql-check';
    get diagnostics changed = row_count;
    if changed > 0 then raise exception 'FAIL: a non-editor could change a recipe'; end if;

    delete from public.recipes where id = 'sql-check';
    get diagnostics changed = row_count;
    if changed > 0 then raise exception 'FAIL: a non-editor could delete a recipe'; end if;

    update public.categories set position = 99 where name = 'sql-check-unused';
    get diagnostics changed = row_count;
    if changed > 0 then raise exception 'FAIL: a non-editor could change a category'; end if;

    delete from public.categories where name = 'sql-check-unused';
    get diagnostics changed = row_count;
    if changed > 0 then raise exception 'FAIL: a non-editor could delete a category'; end if;

    update storage.objects set metadata = '{}' where bucket_id = 'recipe-photos' and name = 'sql-check.jpg';
    get diagnostics changed = row_count;
    if changed > 0 then raise exception 'FAIL: a non-editor could overwrite a photo'; end if;

    delete from storage.objects where bucket_id = 'recipe-photos' and name = 'sql-check.jpg';
    get diagnostics changed = row_count;
    if changed > 0 then raise exception 'FAIL: a non-editor could delete a photo'; end if;
end $$;

-- ---------- A visitor who is not signed in ----------

reset role;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;

do $$
begin
    begin
        delete from public.recipes where id = 'sql-check';
        raise exception 'FAIL: a visitor was allowed to try deleting a recipe';
    exception when insufficient_privilege then null;
    end;
    begin
        delete from public.categories where name = 'sql-check-unused';
        raise exception 'FAIL: a visitor was allowed to try deleting a category';
    exception when insufficient_privilege then null;
    end;
end $$;

-- ---------- The temporary rows must still be there, unchanged ----------

reset role;
do $$
begin
    if not exists (select 1 from public.recipes where id = 'sql-check' and title = 'SQL check')
        or not exists (select 1 from public.categories where name = 'sql-check-unused' and position = 0)
        or not exists (select 1 from storage.objects where bucket_id = 'recipe-photos' and name = 'sql-check.jpg') then
        raise exception 'FAIL: a test row was changed or removed';
    end if;
end $$;

rollback;
