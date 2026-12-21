-- Rollout check after M3: the one-way-in rules are really in force. Read-only; changes nothing
-- (every attempt below is inside a transaction that is rolled back, and is expected to be refused).
begin;
select set_config('request.jwt.claims', (select json_build_object('sub', user_id, 'role', 'authenticated')::text
    from public.editors where is_owner limit 1), true);
set local role authenticated;
do $$
begin
    begin
        update public.recipes set notes = notes where id = (select id from public.recipes limit 1);
        raise exception 'STOP: an owner could still update a recipe directly';
    exception when insufficient_privilege then null; end;
    begin
        delete from public.recipes where id = (select id from public.recipes limit 1);
        raise exception 'STOP: an owner could still delete a recipe';
    exception when insufficient_privilege then null; end;
    raise notice 'ok: direct updates and deletes are refused, even for an owner';
end $$;
rollback;
select count(*) as recipes, count(*) filter (where current_version_id is null) as without_history,
       count(*) filter (where archived_at is not null) as archived from public.recipes;
