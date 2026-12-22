-- Family editing for Christmas: roles, stewards and suggestions.
--
-- After this migration:
--   * Owners (Tim, Kaylee) can still do everything. Kaylee decides conflicts.
--   * Family editors can add new recipes. A new recipe goes live right away, and its author becomes its steward.
--   * A recipe's steward (or an owner) edits it directly, archives or restores it, and accepts or declines
--     suggestions on it. Recipes from before this migration have no steward: the owners look after them.
--   * Any editor can suggest a change to any live recipe. Suggestions are seen by signed-in editors only,
--     never by visitors, and are never deleted: they are accepted, declined or withdrawn.
--   * Accepting never silently overwrites newer changes: if the recipe changed after the suggestion was made,
--     the steward must look again and accept on purpose (over_newer_changes => true).
--   * The agent has the rights of the person it acts for (editors.acts_for). Its own row is never an owner;
--     history still records its changes as made by the agent.
--   * Bulk import and category changes are for owners (and an agent acting for an owner).
--   * A new recipe shows who added it ("Added by Jess", from their account name), apart from the editable
--     "Recipe from" credit. Visitors never see account ids: steward_id is for signed-in people only.
--   * Suggestions cannot change the photo yet (a suggested photo would be public before anyone approved it).
--
-- If any step fails, nothing is applied.
begin;

-- ---------- People ----------

-- "if not exists" throughout: after a rollback (which keeps all data) this migration can be applied again.
alter table public.editors add column if not exists display_name text not null default '';
alter table public.editors add column if not exists acts_for uuid references public.editors (user_id) on delete set null;
alter table public.editors drop constraint if exists editors_only_agents_act_for;
alter table public.editors add constraint editors_only_agents_act_for check (acts_for is null or is_agent);
alter table public.editors drop constraint if exists editors_display_name_short;
alter table public.editors add constraint editors_display_name_short check (char_length(display_name) <= 60);

-- Who is calling, and with whose rights. person = the human whose rights apply (the agent's acts_for).
create function private.caller(out caller uuid, out person uuid, out owner boolean, out agent boolean, out name text)
language plpgsql stable security definer set search_path = '' as $$
declare
    me public.editors;
    them public.editors;
begin
    caller := auth.uid();
    select * into me from public.editors e where e.user_id = caller;
    if caller is null or not found then
        raise exception 'Only editors can change the cookbook.' using errcode = 'PT403', hint = 'not_editor';
    end if;
    agent := me.is_agent;
    person := coalesce(me.acts_for, me.user_id);
    if me.acts_for is not null then
        select * into them from public.editors e where e.user_id = me.acts_for;
    end if;
    owner := me.is_owner or coalesce(them.is_owner, false);
    name := case when me.acts_for is not null and coalesce(them.display_name, '') <> ''
                 then them.display_name || ' (agent)' else nullif(me.display_name, '') end;
    name := coalesce(name, case when me.is_agent then 'Agent' else 'Family member' end);
end $$;

-- Owners, the recipe's steward, or an agent acting for either.
create function private.require_manager(r public.recipes) returns void
language plpgsql stable security definer set search_path = '' as $$
declare
    c record := private.caller();
begin
    if not (c.owner or coalesce(r.steward_id = c.person, false)) then  -- no steward: owners only
        raise exception 'Only this recipe''s steward or an owner can change it. Suggest a change instead.'
            using errcode = 'PT403', hint = 'not_steward';
    end if;
end $$;

create function private.require_owner() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
    if not (private.caller()).owner then
        raise exception 'Only an owner can do that.' using errcode = 'PT403', hint = 'not_owner';
    end if;
end $$;

-- ---------- Stewards ----------

alter table public.recipes add column if not exists steward_id uuid references public.editors (user_id) on delete set null;
-- Who added the recipe, as their name read then. Shown publicly; not part of the recipe's content or history.
alter table public.recipes add column if not exists added_by text not null default '';

-- Visitors read every column except steward_id (an account id). A column added later must be granted here too.
revoke select on public.recipes from anon;
grant select (id, title, chef, category, yield, photo, source_url, notes, ingredient_groups, instructions,
              created_at, updated_at, revision, current_version_id, archived_at, added_by)
    on public.recipes to anon;

-- ---------- Suggestions ----------

create table if not exists public.suggestions (
    id bigint generated always as identity primary key,
    -- No foreign keys to people on purpose: a suggestion outlives anything that happens to an account.
    recipe_id text not null references public.recipes (id),
    author_id uuid not null,
    author_name text not null,
    base_revision bigint not null,
    proposed jsonb not null,
    note text not null default '',
    status text not null default 'open' check (status in ('open', 'accepted', 'declined', 'withdrawn')),
    decided_by uuid,
    decided_by_name text,
    decided_at timestamptz,
    decision_note text,
    accepted_revision bigint,
    created_at timestamptz not null default clock_timestamp()
);
create index if not exists suggestions_open on public.suggestions (recipe_id) where status = 'open';

create or replace function private.suggestions_are_permanent() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'Suggestions are never deleted. Decline or withdraw instead.'
        using errcode = 'PT403', hint = 'never_deleted';
end $$;
drop trigger if exists suggestions_are_never_deleted on public.suggestions;
drop trigger if exists suggestions_are_never_truncated on public.suggestions;
create trigger suggestions_are_never_deleted before delete on public.suggestions
    for each row execute function private.suggestions_are_permanent();
create trigger suggestions_are_never_truncated before truncate on public.suggestions
    for each statement execute function private.suggestions_are_permanent();

revoke all on public.suggestions from public, anon, authenticated, service_role;
grant select on public.suggestions to authenticated;
alter table public.suggestions enable row level security;
drop policy if exists "Editors read suggestions" on public.suggestions;
create policy "Editors read suggestions" on public.suggestions
    for select to authenticated
    using (exists (select 1 from public.editors where user_id = (select auth.uid())));

-- ---------- Applying a recipe's fields (shared by save, accept and the suggestion check) ----------

create function private.apply_recipe(cur public.recipes, recipe jsonb) returns public.recipes
language plpgsql security definer set search_path = '' as $$
declare
    saved public.recipes;
begin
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
    return saved;
end $$;

-- History notes which suggestion a change came from (recipe_versions.approval_id).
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
        new.created_at := old.created_at;
        new.current_version_id := old.current_version_id;
        new.revision := old.revision;
        if private.recipe_content(new) = private.recipe_content(old) then
            new.updated_at := old.updated_at;
            new.archived_at := old.archived_at;
            -- Nothing changed, so nothing is recorded: the note and suggestion meant for this change must not
            -- carry over to another write later in the same transaction.
            perform set_config('cookbook.note', '', true);
            perform set_config('cookbook.suggestion', '', true);
            return new;
        end if;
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

    insert into public.recipe_versions (recipe_id, revision, parent_version_id, content, note, origin, actor, via, approval_id)
    values (new.id, new.revision, case when tg_op = 'UPDATE' then old.current_version_id end,
            private.recipe_content(new), nullif(current_setting('cookbook.note', true), ''), origin, actor, via,
            nullif(current_setting('cookbook.suggestion', true), '')::bigint)
    returning id into new.current_version_id;
    new.updated_at := clock_timestamp();
    perform set_config('cookbook.note', '', true);
    perform set_config('cookbook.suggestion', '', true);
    return new;
end $$;
revoke all on function public.stamp_recipe() from public, anon, authenticated;

-- ---------- The recipe functions, with the new rights ----------

create or replace function private.require_editor() returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
    return (private.caller()).caller;
end $$;

create or replace function public.create_recipe(recipe jsonb, note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c record := private.caller();
    r public.recipes;
begin
    perform set_config('cookbook.note', coalesce(note, ''), true);
    r := private.insert_recipe(recipe);
    -- The author looks after their own recipe. An owner's recipe is theirs too (owners can change any recipe anyway).
    -- added_by is the person's own name, also when their agent adds it.
    update public.recipes set steward_id = c.person,
        added_by = coalesce((select e.display_name from public.editors e where e.user_id = c.person), '')
    where id = r.id returning * into r;
    return to_jsonb(r);
end $$;

create or replace function public.save_recipe(id text, expected_revision bigint, recipe jsonb, note text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    cur public.recipes;
begin
    perform private.require_editor();
    cur := private.locked_recipe(id, expected_revision);
    perform private.require_manager(cur);
    if cur.archived_at is not null then
        raise exception 'This recipe is archived. Restore it to edit.' using errcode = 'PT422', hint = 'recipe_archived';
    end if;
    perform set_config('cookbook.note', coalesce(note, ''), true);
    return to_jsonb(private.apply_recipe(cur, recipe));
end $$;

create or replace function public.archive_recipe(id text, expected_revision bigint, note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    cur public.recipes;
    saved public.recipes;
begin
    perform private.require_editor();
    cur := private.locked_recipe(id, expected_revision);
    perform private.require_manager(cur);
    if cur.archived_at is not null then return to_jsonb(cur); end if;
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
    perform private.require_manager(cur);
    if cur.archived_at is null then return to_jsonb(cur); end if;
    perform set_config('cookbook.note', coalesce(note, ''), true);
    update public.recipes r set archived_at = null where r.id = cur.id returning * into saved;
    return to_jsonb(saved);
end $$;

-- Bulk import is for owners (and the agent acting for an owner). Imported recipes are looked after by the owners.
create or replace function public.import_recipes(recipes jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    recipe jsonb;
    added text[] := '{}';
    skipped jsonb := '[]';
    existing public.recipes;
begin
    perform private.require_owner();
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

-- ---------- Suggestion functions ----------

create function public.suggest_change(id text, expected_revision bigint, recipe jsonb, note text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c record := private.caller();
    cur public.recipes;
    s public.suggestions;
begin
    cur := private.locked_recipe(id, expected_revision);
    if cur.archived_at is not null then
        raise exception 'This recipe is archived.' using errcode = 'PT422', hint = 'recipe_archived';
    end if;
    -- Photos go straight to public storage, so a suggested photo would be public before anyone approved it.
    -- Leaving the photo out keeps the recipe's photo.
    if recipe ? 'photo' and private.field(recipe, 'photo') <> cur.photo then
        raise exception 'A suggestion cannot change the photo yet.' using errcode = 'PT422', hint = 'suggestion_photo';
    end if;
    recipe := recipe || jsonb_build_object('photo', cur.photo);
    -- Check the suggestion would make a valid recipe, without changing anything.
    begin
        perform private.apply_recipe(cur, recipe);
        raise exception using errcode = 'P0001', message = 'probe';
    exception when sqlstate 'P0001' then
        if sqlerrm <> 'probe' then raise; end if;
    end;
    if private.recipe_content(cur) = private.recipe_content(jsonb_populate_record(cur, jsonb_build_object(
            'title', recipe ->> 'title', 'chef', private.field(recipe, 'chef'), 'category', recipe ->> 'category',
            'yield', private.field(recipe, 'yield'), 'photo', private.field(recipe, 'photo'),
            'source_url', private.field(recipe, 'source_url'), 'notes', private.field(recipe, 'notes'),
            'ingredient_groups', recipe -> 'ingredient_groups', 'instructions', recipe -> 'instructions'))) then
        perform private.invalid('the suggestion changes nothing');
    end if;
    insert into public.suggestions (recipe_id, author_id, author_name, base_revision, proposed, note)
    values (cur.id, c.person, c.name, cur.revision,
            jsonb_build_object('title', recipe ->> 'title', 'chef', private.field(recipe, 'chef'),
                'category', recipe ->> 'category', 'yield', private.field(recipe, 'yield'),
                'photo', private.field(recipe, 'photo'), 'source_url', private.field(recipe, 'source_url'),
                'notes', private.field(recipe, 'notes'), 'ingredient_groups', recipe -> 'ingredient_groups',
                'instructions', recipe -> 'instructions'),
            left(coalesce(note, ''), 2000))
    returning * into s;
    return to_jsonb(s);
end $$;

create function private.open_suggestion(suggestion_id bigint) returns public.suggestions
language plpgsql security definer set search_path = '' as $$
declare
    s public.suggestions;
begin
    select * into s from public.suggestions where id = suggestion_id for update;
    if not found then
        raise exception 'This suggestion was not found.' using errcode = 'PT404', hint = 'suggestion_missing';
    end if;
    if s.status <> 'open' then
        raise exception 'This suggestion was already %.', s.status using errcode = 'PT409', hint = 'suggestion_closed',
            detail = json_build_object('status', s.status)::text;
    end if;
    return s;
end $$;

-- expected_revision: the recipe revision the steward was looking at when they decided.
create function public.accept_suggestion(suggestion_id bigint, expected_revision bigint, note text default null,
                                         over_newer_changes boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c record := private.caller();
    s public.suggestions := private.open_suggestion(suggestion_id);
    cur public.recipes;
    saved public.recipes;
begin
    cur := private.locked_recipe(s.recipe_id, expected_revision);
    perform private.require_manager(cur);
    if cur.archived_at is not null then
        raise exception 'This recipe is archived. Restore it first.' using errcode = 'PT422', hint = 'recipe_archived';
    end if;
    if cur.revision <> s.base_revision and over_newer_changes is not true then  -- null is not a yes
        raise exception 'The recipe changed after this suggestion was made.' using errcode = 'PT409',
            hint = 'suggestion_outdated',
            detail = json_build_object('base_revision', s.base_revision, 'current_revision', cur.revision)::text;
    end if;
    perform set_config('cookbook.note', coalesce(nullif(accept_suggestion.note, ''), 'Accepted a suggestion from ' || s.author_name), true);
    perform set_config('cookbook.suggestion', s.id::text, true);
    -- Suggestions cannot change the photo, so accepting keeps the recipe's photo as it is now, even if it
    -- was added, replaced or removed after the suggestion was made (Codex review 2, HIGH-01).
    saved := private.apply_recipe(cur, s.proposed || jsonb_build_object('photo', cur.photo));
    -- If the recipe already said exactly this, nothing changes and no version is recorded: the suggestion is
    -- accepted at the current revision. Either way the settings are cleared here, so they reach nothing else.
    perform set_config('cookbook.note', '', true);
    perform set_config('cookbook.suggestion', '', true);
    update public.suggestions set status = 'accepted', decided_by = c.person, decided_by_name = c.name,
        decided_at = clock_timestamp(), decision_note = left(coalesce(accept_suggestion.note, ''), 2000), accepted_revision = saved.revision
    where id = s.id;
    return jsonb_build_object('recipe', to_jsonb(saved), 'suggestion_id', s.id);
end $$;

create function public.decline_suggestion(suggestion_id bigint, note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c record := private.caller();
    s public.suggestions := private.open_suggestion(suggestion_id);
    cur public.recipes;
begin
    select * into cur from public.recipes where id = s.recipe_id;
    perform private.require_manager(cur);
    update public.suggestions set status = 'declined', decided_by = c.person, decided_by_name = c.name,
        decided_at = clock_timestamp(), decision_note = left(coalesce(decline_suggestion.note, ''), 2000)
    where id = s.id returning * into s;
    return to_jsonb(s);
end $$;

create function public.withdraw_suggestion(suggestion_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c record := private.caller();
    s public.suggestions := private.open_suggestion(suggestion_id);
begin
    if s.author_id <> c.person then
        raise exception 'Only the person who made a suggestion can withdraw it.' using errcode = 'PT403', hint = 'not_author';
    end if;
    update public.suggestions set status = 'withdrawn', decided_by = c.person, decided_by_name = c.name,
        decided_at = clock_timestamp()
    where id = s.id returning * into s;
    return to_jsonb(s);
end $$;

-- What the signed-in person may do: their name, whether they are an owner, and whose rights apply.
create function public.my_rights() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c record;
begin
    if auth.uid() is null or not exists (select 1 from public.editors where user_id = auth.uid()) then
        return jsonb_build_object('editor', false);
    end if;
    c := private.caller();
    return jsonb_build_object('editor', true, 'person', c.person, 'owner', c.owner, 'agent', c.agent, 'name', c.name);
end $$;

create function public.set_my_name(display_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c record := private.caller();
begin
    if c.agent then
        raise exception 'The agent''s name comes from the person it acts for.' using errcode = 'PT403', hint = 'not_for_agent';
    end if;
    update public.editors e set display_name = btrim(set_my_name.display_name) where e.user_id = c.caller;
    return public.my_rights();
exception when check_violation then
    perform private.invalid('names are at most 60 characters');
end $$;

-- For the recovery backup (owners and their agent only): who can edit, their names, and who the agent acts for.
create or replace function public.backup_people() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    perform private.require_owner();
    return (select coalesce(jsonb_agg(jsonb_build_object('user_id', e.user_id, 'is_owner', e.is_owner, 'is_agent', e.is_agent,
            'display_name', e.display_name, 'acts_for', e.acts_for) order by e.user_id), '[]') from public.editors e);
end $$;

-- Used by the category rules below. Says only whether the caller is an owner.
create function public.i_am_owner() returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select bool_or(me.is_owner or coalesce(them.is_owner, false))
                     from public.editors me left join public.editors them on them.user_id = me.acts_for
                     where me.user_id = auth.uid()), false)
$$;

revoke all on all functions in schema private from public, anon, authenticated;
revoke all on function public.suggest_change(text, bigint, jsonb, text),
    public.accept_suggestion(bigint, bigint, text, boolean), public.decline_suggestion(bigint, text),
    public.withdraw_suggestion(bigint), public.my_rights(), public.set_my_name(text), public.i_am_owner(),
    public.backup_people() from public, anon, authenticated;
grant execute on function public.suggest_change(text, bigint, jsonb, text),
    public.accept_suggestion(bigint, bigint, text, boolean), public.decline_suggestion(bigint, text),
    public.withdraw_suggestion(bigint), public.my_rights(), public.set_my_name(text), public.i_am_owner(),
    public.backup_people() to authenticated;

-- ---------- Categories: owners only ----------

alter policy "Editors add categories" on public.categories with check ((select public.i_am_owner()));
alter policy "Editors change categories" on public.categories
    using ((select public.i_am_owner())) with check ((select public.i_am_owner()));
alter policy "Editors delete categories" on public.categories using ((select public.i_am_owner()));

commit;
