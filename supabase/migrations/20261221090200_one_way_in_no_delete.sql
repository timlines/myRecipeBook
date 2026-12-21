-- One way in, and nothing is ever deleted.
--
-- Apply only after the website and the agent use the recipe functions (create_recipe, save_recipe,
-- archive_recipe, restore_recipe, import_recipes). After this migration:
--   * Nobody can add, change or delete recipe rows directly. The functions are the only way in.
--   * Recipes cannot be deleted at all, by anyone, including the database owner. Archive instead.
--   * Recipe photos cannot be deleted through the API, by anyone.
--   * editors.can_delete is renamed is_owner: owners are Tim and Kaylee, and new editors are never owners
--     by default. Owners may still delete a category that no recipe uses (archived recipes count as using it).
--   * The service role (the secret key) can no longer change recipes or history directly either.
--     Repairs by hand are done as the database owner in the SQL editor, and still go into the history.
--
-- Trust boundary, stated plainly: the database owner can change schema, so it could switch these rules off
-- on purpose. That is an approved schema change, never something the website, the agent or a key can do.
-- Independent backups (recipes as JSON, photos as files) are what protect against that.
-- If any step fails, nothing is applied.
begin;

revoke insert, update, delete, truncate on public.recipes from anon, authenticated, service_role;
revoke insert, update, delete, truncate on public.recipe_versions from anon, authenticated, service_role;
drop policy "Editors add recipes" on public.recipes;
drop policy "Editors change recipes" on public.recipes;
drop policy "Editors delete recipes" on public.recipes;

create function private.recipes_are_never_deleted() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'Recipes are never deleted. Archive the recipe instead.'
        using errcode = 'PT403', hint = 'never_deleted';
end $$;
create trigger recipes_are_never_deleted before delete on public.recipes
    for each row execute function private.recipes_are_never_deleted();
create trigger recipes_are_never_truncated before truncate on public.recipes
    for each statement execute function private.recipes_are_never_deleted();

drop policy "Editors delete recipe photos" on storage.objects;

-- The column keeps its meaning for categories; the policy follows the rename automatically.
alter table public.editors rename column can_delete to is_owner;
alter table public.editors alter column is_owner set default false;
alter policy "Editors delete categories" on public.categories
    using (exists (select 1 from public.editors where user_id = (select auth.uid()) and is_owner));

commit;
