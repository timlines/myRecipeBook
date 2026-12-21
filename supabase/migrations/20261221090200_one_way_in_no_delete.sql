-- One way in, and nothing is ever deleted.
--
-- Apply only after the website and the agent use the recipe functions (create_recipe, save_recipe,
-- archive_recipe, restore_recipe, import_recipes). After this migration:
--   * Nobody can add, change or delete recipe rows directly. The functions are the only way in.
--   * Recipes cannot be deleted at all, by anyone, including the database owner. Archive instead.
--   * Recipe photos cannot be deleted through the API, by anyone.
--   * editors.can_delete is renamed is_owner: owners are Tim and Kaylee. Owners may still delete a category
--     that no recipe uses (archived recipes count as using it).
-- If any step fails, nothing is applied.
begin;

revoke insert, update, delete, truncate on public.recipes from anon, authenticated;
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
alter policy "Editors delete categories" on public.categories
    using (exists (select 1 from public.editors where user_id = (select auth.uid()) and is_owner));

commit;
