-- Undoes 20261221090300_photos_never_deleted. Run only with Tim's approval.
begin;
drop trigger recipe_photos_are_never_deleted on storage.objects;
drop function private.photos_are_never_deleted();
commit;
