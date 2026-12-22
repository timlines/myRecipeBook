-- Undoes 20261226090000_photo_removal: photos are never deleted again, by anyone.
-- Roll the website back first, then run this. Run only with Tim's approval. If any step fails, nothing is applied.
-- Nothing is deleted: the removal records and the list of removed names stay (readable by the database only).
-- Photos already removed stay removed: a removal cannot be undone (the backups are the way back).
begin;

drop policy if exists "Owners remove approved photos" on storage.objects;
drop trigger if exists photo_removal_recorded on storage.objects;
drop trigger if exists recipe_photo_not_being_removed on public.recipes;
drop trigger if exists suggestion_photo_not_being_removed on public.suggestions;

-- The never-delete guard as it was, for both buckets.
create or replace function private.photos_are_never_deleted() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'Recipe photos are never deleted.' using errcode = 'PT403', hint = 'never_deleted';
end $$;

drop function public.photo_inventory();
drop function public.prepare_photo_removal(jsonb, text, text);
drop function public.approve_photo_removal(bigint, int);
drop function public.cancel_photo_removal(bigint);
drop function public.finish_photo_removal(bigint);
drop function public.may_remove_photo(text, text);
drop function private.record_photo_removal();
drop function private.recipe_photo_not_being_removed();
drop function private.suggestion_photo_not_being_removed();
drop function private.photo_not_being_removed(text, text);
drop function private.photo_uses(text, text);
drop function private.lock_photo(text, text);

drop policy if exists "Owners read removals" on public.photo_removals;
drop policy if exists "Owners read removed files" on public.photo_removal_items;
drop policy if exists "Everyone sees which photos are removed" on public.removed_photos;
revoke all on public.photo_removals, public.photo_removal_items, public.removed_photos from anon, authenticated;

commit;
