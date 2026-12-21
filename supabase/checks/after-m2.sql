-- Rollout check after M2: the recipe functions refuse a stale save. Changes nothing
-- (the attempt is inside a transaction that is rolled back, and it is expected to be refused anyway).
-- Any other error, including a refusal for another reason, stops the rollout.
begin;
select set_config('request.jwt.claims', (select json_build_object('sub', user_id, 'role', 'authenticated')::text
    from public.editors where is_agent), true);
set local role authenticated;
do $$
declare
    pick public.recipes;
    before_revision bigint;
    problem text;
begin
    select * into pick from public.recipes where archived_at is null order by id limit 1;
    before_revision := pick.revision;
    begin
        perform public.save_recipe(pick.id, pick.revision + 100, jsonb_build_object(
            'title', pick.title, 'chef', pick.chef, 'category', pick.category, 'yield', pick.yield, 'photo', pick.photo,
            'source_url', pick.source_url, 'notes', pick.notes, 'ingredient_groups', pick.ingredient_groups,
            'instructions', pick.instructions), 'rollout check');
        raise exception 'STOP: a save with a wrong revision was accepted';
    exception when sqlstate 'PT409' then
        get stacked diagnostics problem = pg_exception_hint;
        if problem <> 'revision_conflict' then raise exception 'STOP: refused for the wrong reason: %', problem; end if;
        if (select revision from public.recipes where id = pick.id) <> before_revision then
            raise exception 'STOP: the refused save changed the recipe';
        end if;
        raise notice 'ok: a save with a wrong revision was refused as a revision conflict, and % is unchanged at revision %', pick.id, before_revision;
    end;
end $$;
rollback;
