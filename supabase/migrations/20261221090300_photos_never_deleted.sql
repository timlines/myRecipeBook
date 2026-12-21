-- Recipe photos are never deleted: not through the website, the agent, the secret key or the Storage API.
-- Supabase's Storage API removes a file by deleting its row here first, so refusing the row keeps the file.
--
-- Needs checking on the real project: Supabase manages the storage schema, and may not allow this trigger.
-- If it refuses, this whole migration is undone (nothing half-applied), and the trust boundary in
-- 20261221090200_one_way_in_no_delete.sql plus the photo backups remain the protection.
begin;

create function private.photos_are_never_deleted() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'Recipe photos are never deleted.' using errcode = 'PT403', hint = 'never_deleted';
end $$;

create trigger recipe_photos_are_never_deleted before delete on storage.objects
    for each row when (old.bucket_id = 'recipe-photos')
    execute function private.photos_are_never_deleted();

commit;
