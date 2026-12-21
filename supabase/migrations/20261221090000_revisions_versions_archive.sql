-- Revision numbers, an append-only history of every recipe, and an archived state.
--
-- After this migration:
--   * Every change to a recipe raises its revision by exactly 1. The database sets it; nobody else can.
--   * Every change is also saved as a version in recipe_versions, in the same transaction.
--     A recipe row always matches its current version. Versions can never be changed or deleted.
--   * A recipe can be archived. Visitors no longer see archived recipes; editors still do.
--   * Recipe ids can no longer change, so a recipe's history always stays with it.
-- The website keeps working exactly as before: nothing is archived yet, and saving works the same way.
-- If any step fails, nothing is applied.
begin;

-- ---------- Private helpers (not reachable through the API) ----------

create schema if not exists private;
revoke all on schema private from public;

-- ---------- New columns ----------

alter table public.editors add column is_agent boolean not null default false;

alter table public.recipes
    add column revision bigint not null default 1,
    add column current_version_id bigint,
    add column archived_at timestamptz;

-- ---------- History ----------

create table public.recipe_versions (
    id bigint generated always as identity primary key,
    -- No foreign key on purpose: history outlives anything that happens to the recipe.
    recipe_id text not null,
    revision bigint not null,
    parent_version_id bigint references public.recipe_versions (id),
    content jsonb not null,
    note text,
    origin text not null check (origin in
        ('snapshot', 'create', 'edit', 'import', 'archive', 'restore', 'category-rename', 'maintenance')),
    actor uuid,
    via text not null check (via in ('web', 'agent', 'maintenance')),
    approval_id bigint, -- reserved for approvals the database can check (later)
    schema_version integer not null default 1,
    created_at timestamptz not null default clock_timestamp()
);
create index recipe_versions_recipe_idx on public.recipe_versions (recipe_id, revision);

alter table public.recipes add constraint recipes_current_version_fk
    foreign key (current_version_id) references public.recipe_versions (id);

-- The recipe as people see it. This is what each version stores.
create function private.recipe_content(r public.recipes) returns jsonb
language sql immutable set search_path = '' as $$
    select jsonb_build_object(
        'title', r.title, 'chef', r.chef, 'category', r.category, 'yield', r.yield, 'photo', r.photo,
        'source_url', r.source_url, 'notes', r.notes, 'ingredient_groups', r.ingredient_groups,
        'instructions', r.instructions, 'archived', r.archived_at is not null)
$$;

-- Versions are permanent: no role may change or remove one, including the database owner.
create function private.versions_are_permanent() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'Recipe history is permanent and cannot be changed or deleted.'
        using errcode = 'PT403', hint = 'history_permanent';
end $$;
create trigger versions_are_permanent before update or delete on public.recipe_versions
    for each row execute function private.versions_are_permanent();
create trigger versions_are_never_truncated before truncate on public.recipe_versions
    for each statement execute function private.versions_are_permanent();

-- ---------- Starting point: version 1 of every recipe ----------
-- This is the book as it stands today, not the original handwritten cards.

alter table public.recipes disable trigger stamp_recipe;
insert into public.recipe_versions (recipe_id, revision, content, note, origin, via)
select r.id, 1, private.recipe_content(r),
       'As entered in the book, Dec 2026. Not the original handwritten card.', 'snapshot', 'maintenance'
from public.recipes r order by r.id;
update public.recipes r set current_version_id = v.id
from public.recipe_versions v where v.recipe_id = r.id;
alter table public.recipes enable trigger stamp_recipe;

-- ---------- Every change: new revision, new version, same transaction ----------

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

-- ---------- Who may read what ----------

revoke all on public.recipe_versions from anon, authenticated;
grant select on public.recipe_versions to authenticated;
alter table public.recipe_versions enable row level security;
create policy "Editors read history" on public.recipe_versions
    for select to authenticated
    using (exists (select 1 from public.editors where user_id = (select auth.uid())));

-- Visitors see live recipes only. Editors also see archived ones.
drop policy "Anyone can read recipes" on public.recipes;
create policy "Anyone can read live recipes" on public.recipes
    for select to anon, authenticated using (archived_at is null);
create policy "Editors read archived recipes" on public.recipes
    for select to authenticated
    using (exists (select 1 from public.editors where user_id = (select auth.uid())));

commit;
