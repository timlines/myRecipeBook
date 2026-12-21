-- Undoes 20261221090200_one_way_in_no_delete: direct writes and deletes come back exactly as before.
-- Run only with Tim's approval. If any step fails, nothing is applied.
begin;
alter table public.editors rename column is_owner to can_delete;
alter policy "Editors delete categories" on public.categories
    using (exists (select 1 from public.editors where user_id = (select auth.uid()) and can_delete));
create policy "Editors delete recipe photos" on storage.objects
    for delete to authenticated
    using (bucket_id = 'recipe-photos'
        and exists (select 1 from public.editors where user_id = (select auth.uid()) and can_delete));
drop trigger recipes_are_never_truncated on public.recipes;
drop trigger recipes_are_never_deleted on public.recipes;
drop function private.recipes_are_never_deleted();
grant insert, update, delete on public.recipes to authenticated;
-- The secret key gets back exactly what it had before (checked on live, Dec 21, 2026): no add, change or delete,
-- only the empty-the-table right that Supabase's default settings gave every table. (Rehearsal finding.)
grant truncate on public.recipes, public.recipe_versions to service_role;
create policy "Editors add recipes" on public.recipes
    for insert to authenticated with check (exists (select 1 from public.editors where user_id = (select auth.uid())));
create policy "Editors change recipes" on public.recipes
    for update to authenticated
    using (exists (select 1 from public.editors where user_id = (select auth.uid())))
    with check (exists (select 1 from public.editors where user_id = (select auth.uid())));
create policy "Editors delete recipes" on public.recipes
    for delete to authenticated
    using (exists (select 1 from public.editors where user_id = (select auth.uid()) and can_delete));
commit;
