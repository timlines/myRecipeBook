-- Checks that a signed-in person who is NOT an editor cannot change the cookbook.
-- Paste into the Supabase SQL Editor and run. Import at least one recipe first.
-- No error means it passed. A problem stops it with a message starting "FAIL".
-- Everything is undone at the end, pass or fail.
begin;

-- Act as a signed-in user whose id is not in the editors table.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000000","role":"authenticated"}', true);
set local role authenticated;

do $$
declare
    changed integer;
begin
    if not exists (select 1 from public.recipes) then
        raise exception 'FAIL: import a recipe first, or the change and delete checks prove nothing';
    end if;

    begin
        insert into public.editors (user_id) values ('00000000-0000-0000-0000-000000000000');
        raise exception 'FAIL: a non-editor could become an editor';
    exception when insufficient_privilege then null; -- refused, as it should be
    end;

    begin
        insert into public.recipes (id, title, category, ingredient_groups, instructions)
        values ('permission-check', 'Permission check', 'Other', '[]', '[]');
        raise exception 'FAIL: a non-editor could add a recipe';
    exception when insufficient_privilege then null;
    end;

    begin
        insert into public.categories (name) values ('permission-check');
        raise exception 'FAIL: a non-editor could add a category';
    exception when insufficient_privilege then null;
    end;

    begin
        insert into storage.objects (bucket_id, name) values ('recipe-photos', 'permission-check.jpg');
        raise exception 'FAIL: a non-editor could add a photo';
    exception when insufficient_privilege then null;
    end;

    -- For changes and deletes, the database skips rows you may not touch instead of raising an error.
    update public.recipes set title = title;
    get diagnostics changed = row_count;
    if changed > 0 then raise exception 'FAIL: a non-editor could change recipes'; end if;

    delete from public.recipes;
    get diagnostics changed = row_count;
    if changed > 0 then raise exception 'FAIL: a non-editor could delete recipes'; end if;

    update public.categories set position = position;
    get diagnostics changed = row_count;
    if changed > 0 then raise exception 'FAIL: a non-editor could change categories'; end if;
end $$;

rollback;
