-- Lets an editor be marked "cannot delete", for the AI agent's account.
-- Everyone who is already an editor keeps deleting as before.
-- If any step fails, nothing is applied.
begin;

alter table public.editors add column can_delete boolean not null default true;

alter policy "Editors delete recipes" on public.recipes
    using (exists (select 1 from public.editors where user_id = (select auth.uid()) and can_delete));
alter policy "Editors delete categories" on public.categories
    using (exists (select 1 from public.editors where user_id = (select auth.uid()) and can_delete));
alter policy "Editors delete recipe photos" on storage.objects
    using (bucket_id = 'recipe-photos'
        and exists (select 1 from public.editors where user_id = (select auth.uid()) and can_delete));

commit;
