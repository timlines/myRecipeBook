-- Lets an AI agent add and edit recipes safely, through its own editor account.
-- 1. Records when each recipe last changed, so a bulk edit can tell that someone else changed it first.
-- 2. Lets an editor be marked "cannot delete". Everyone who is already an editor keeps deleting as before.
-- If any step fails, nothing is applied.
begin;

-- The database sets the time itself. No app or person can choose it.
alter table public.recipes add column updated_at timestamptz not null default now();

create function public.stamp_recipe() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.updated_at := clock_timestamp();
    return new;
end $$;

create trigger stamp_recipe before insert or update on public.recipes
    for each row execute function public.stamp_recipe();

alter table public.editors add column can_delete boolean not null default true;

alter policy "Editors delete recipes" on public.recipes
    using (exists (select 1 from public.editors where user_id = (select auth.uid()) and can_delete));
alter policy "Editors delete categories" on public.categories
    using (exists (select 1 from public.editors where user_id = (select auth.uid()) and can_delete));
alter policy "Editors delete recipe photos" on storage.objects
    using (bucket_id = 'recipe-photos'
        and exists (select 1 from public.editors where user_id = (select auth.uid()) and can_delete));

commit;
