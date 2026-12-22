-- Undoes 20261223090000_family_roles_and_suggestions: back to Phase A's functions and rules, with one difference:
-- in Phase A every editor could change every recipe, which was safe only because the editors were the two owners
-- and the agent. Family accounts may exist by now, so after this undo only owners and agents can change anything;
-- family members keep their accounts and their recipes' stewardship, and can edit again once the migration is
-- applied again.
-- Roll the website back first (it calls the suggestion functions), then run this. Run only with Tim's approval.
-- Nothing is deleted: suggestions, stewards, names, "added by" and acts_for stay stored, unused, so applying the
-- migration again picks them up. Suggestions are hidden from everyone again, and visitors still never see steward
-- ids. If any step fails, nothing is applied.
begin;

-- Categories: Phase A's rules for owners and agents (they add and rename; owners delete). Not family accounts.
alter policy "Editors add categories" on public.categories
    with check (exists (select 1 from public.editors where user_id = (select auth.uid()) and (is_owner or is_agent)));
alter policy "Editors change categories" on public.categories
    using (exists (select 1 from public.editors where user_id = (select auth.uid()) and (is_owner or is_agent)))
    with check (exists (select 1 from public.editors where user_id = (select auth.uid()) and (is_owner or is_agent)));
alter policy "Editors delete categories" on public.categories
    using (exists (select 1 from public.editors where user_id = (select auth.uid()) and is_owner));

drop function public.suggest_change(text, bigint, jsonb, text);
drop function public.accept_suggestion(bigint, bigint, text, boolean);
drop function public.decline_suggestion(bigint, text);
drop function public.withdraw_suggestion(bigint);
drop function public.my_rights();
drop function public.set_my_name(text);
drop function public.i_am_owner();
drop function public.backup_people();

-- The Phase A functions and history trigger, exactly as they were.
create or replace function private.require_editor() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
    caller uuid := auth.uid();
begin
    -- Owners and agents only (see the top of this file): family accounts cannot write after an undo.
    if caller is null or not exists (select 1 from public.editors where user_id = caller and (is_owner or is_agent)) then
        raise exception 'Only editors can change the cookbook.' using errcode = 'PT403', hint = 'not_editor';
    end if;
    return caller;
end $$;

create or replace function public.create_recipe(recipe jsonb, note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    perform private.require_editor();
    perform set_config('cookbook.note', coalesce(note, ''), true);
    return to_jsonb(private.insert_recipe(recipe));
end $$;

create or replace function public.save_recipe(id text, expected_revision bigint, recipe jsonb, note text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    cur public.recipes;
    saved public.recipes;
begin
    perform private.require_editor();
    cur := private.locked_recipe(id, expected_revision);
    if cur.archived_at is not null then
        raise exception 'This recipe is archived. Restore it to edit.' using errcode = 'PT422', hint = 'recipe_archived';
    end if;
    perform set_config('cookbook.note', coalesce(note, ''), true);
    begin
        update public.recipes r set
            title = recipe ->> 'title', chef = private.field(recipe, 'chef'), category = recipe ->> 'category',
            yield = private.field(recipe, 'yield'), photo = private.field(recipe, 'photo'),
            source_url = private.field(recipe, 'source_url'), notes = private.field(recipe, 'notes'),
            ingredient_groups = recipe -> 'ingredient_groups', instructions = recipe -> 'instructions'
        where r.id = cur.id
        returning * into saved;
    exception
        when not_null_violation or check_violation or foreign_key_violation then
            perform private.invalid(sqlerrm);
    end;
    return to_jsonb(saved);
end $$;

create or replace function public.archive_recipe(id text, expected_revision bigint, note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    cur public.recipes;
    saved public.recipes;
begin
    perform private.require_editor();
    cur := private.locked_recipe(id, expected_revision);
    if cur.archived_at is not null then return to_jsonb(cur); end if; -- already archived
    perform set_config('cookbook.note', coalesce(note, ''), true);
    update public.recipes r set archived_at = clock_timestamp() where r.id = cur.id returning * into saved;
    return to_jsonb(saved);
end $$;

create or replace function public.restore_recipe(id text, expected_revision bigint, note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    cur public.recipes;
    saved public.recipes;
begin
    perform private.require_editor();
    cur := private.locked_recipe(id, expected_revision);
    if cur.archived_at is null then return to_jsonb(cur); end if; -- already in the book
    perform set_config('cookbook.note', coalesce(note, ''), true);
    update public.recipes r set archived_at = null where r.id = cur.id returning * into saved;
    return to_jsonb(saved);
end $$;

create or replace function public.import_recipes(recipes jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    recipe jsonb;
    added text[] := '{}';
    skipped jsonb := '[]';
    existing public.recipes;
begin
    perform private.require_editor();
    if jsonb_typeof(recipes) is distinct from 'array' then
        perform private.invalid('expected a list of recipes');
    end if;
    perform set_config('cookbook.origin', 'import', true);
    for recipe in select value from jsonb_array_elements(recipes) loop
        select * into existing from public.recipes where id = recipe ->> 'id';
        if found then
            skipped := skipped || jsonb_build_object('id', existing.id, 'title', existing.title,
                'archived', existing.archived_at is not null);
            continue;
        end if;
        perform private.insert_recipe(recipe);
        added := added || (recipe ->> 'id');
    end loop;
    perform set_config('cookbook.origin', '', true);
    return jsonb_build_object('added', to_jsonb(added), 'skipped', skipped);
end $$;

create or replace function public.stamp_recipe() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    actor uuid := auth.uid();
    via text;
    origin text;
    cascade boolean := pg_trigger_depth() > 1;
begin
    if tg_op = 'UPDATE' then
        if new.id <> old.id then
            raise exception 'A recipe''s id never changes.' using errcode = 'PT422', hint = 'id_permanent';
        end if;
        -- Nobody but this trigger moves these.
        new.created_at := old.created_at;
        new.current_version_id := old.current_version_id;
        new.revision := old.revision;
        -- Nothing a reader would notice changed: no new revision, no new version.
        if private.recipe_content(new) = private.recipe_content(old) then
            new.updated_at := old.updated_at;
            new.archived_at := old.archived_at;
            perform set_config('cookbook.note', '', true); -- kept from the family migration: a note never carries over
            return new;
        end if;
        -- A category rename reaches recipes through the foreign key. It may change the category, nothing else.
        if cascade and (private.recipe_content(new) - 'category') <> (private.recipe_content(old) - 'category') then
            raise exception 'Only the category can change here.' using errcode = 'PT403', hint = 'cascade_guard';
        end if;
        new.revision := old.revision + 1;
    else
        new.revision := 1;
        new.created_at := clock_timestamp();
    end if;

    via := case
        when actor is null then 'maintenance'
        when exists (select 1 from public.editors e where e.user_id = actor and e.is_agent) then 'agent'
        else 'web' end;
    origin := case
        when tg_op = 'UPDATE' and cascade then 'category-rename'
        when via = 'maintenance' then 'maintenance'
        when tg_op = 'UPDATE' and old.archived_at is null and new.archived_at is not null then 'archive'
        when tg_op = 'UPDATE' and old.archived_at is not null and new.archived_at is null then 'restore'
        when nullif(current_setting('cookbook.origin', true), '') = 'import' then 'import'
        when tg_op = 'INSERT' then 'create'
        else 'edit' end;

    insert into public.recipe_versions (recipe_id, revision, parent_version_id, content, note, origin, actor, via)
    values (new.id, new.revision, case when tg_op = 'UPDATE' then old.current_version_id end,
            private.recipe_content(new), nullif(current_setting('cookbook.note', true), ''), origin, actor, via)
    returning id into new.current_version_id;
    new.updated_at := clock_timestamp();
    -- A note belongs to one change only.
    perform set_config('cookbook.note', '', true);
    return new;
end $$;
revoke all on function public.stamp_recipe() from public, anon, authenticated;

drop function private.open_suggestion(bigint);
drop function private.apply_recipe(public.recipes, jsonb);
drop function private.require_manager(public.recipes);
drop function private.require_owner();
drop function private.caller();
revoke all on all functions in schema private from public, anon, authenticated;

-- Kept, but no one can read suggestions until the migration is applied again.
revoke select on public.suggestions from authenticated;

commit;
