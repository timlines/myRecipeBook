-- Owners can permanently remove unwanted photos, without touching recipes or their history.
-- Policy and risks: docs/photo-removal.md. Needs the suggested-photos migration.
--
-- After this migration:
--   * Photos are still never deleted, except a file in a removal batch that a signed-in owner approved.
--     That holds for the website, the agent, the secret key and the Storage API alike (the trigger checks it).
--   * A batch is prepared (by an owner, or an agent acting for one), shown, then approved by a signed-in owner
--     (never an agent). One approval covers the whole batch, for 24 hours, and exactly the files listed:
--     a file that changed since it was prepared is not removed.
--   * Two kinds of batch:
--       cleanup  - only photos nothing needs. A photo used by any recipe (live or archived), any version in
--                  history, or an open suggestion is refused when preparing, when approving, and again at
--                  the moment of removal, under a lock that a save of the same photo also takes.
--       privacy  - for a personal photo uploaded by mistake. Needs a written reason, and removes the file even
--                  if recipes or history use it. Nothing in recipes or history is rewritten: they keep the
--                  photo's name, and the website shows "Photo removed" for any name in removed_photos.
--   * Declined, withdrawn and accepted suggestions are kept for ever, but do not hold on to their photos.
--   * Every batch and every file in it is kept for ever: who prepared it, who approved it, when, why, and
--     what happened to each file. Only owners can read them.
--   * A save cannot start using a photo that is in an approved batch or was removed (it is refused, and says why).
--     A recipe whose photo was removed for privacy keeps the name, and can still be edited.
--   * Recipes are still never deleted.
--
-- If any step fails, nothing is applied. Undo: supabase/rollback/20261226090000_photo_removal.down.sql.
begin;

-- ---------- Records, kept for ever ----------

create table if not exists public.photo_removals (
    id bigint generated always as identity primary key,
    kind text not null check (kind in ('cleanup', 'privacy')),
    reason text not null check (char_length(btrim(reason)) between 3 and 500),
    status text not null default 'prepared' check (status in ('prepared', 'approved', 'finished', 'cancelled')),
    prepared_by uuid not null,
    prepared_by_name text not null,
    prepared_at timestamptz not null default now(),
    approved_by uuid,
    approved_by_name text,
    approved_at timestamptz,
    expires_at timestamptz,
    finished_at timestamptz,
    cancelled_by_name text
);

create table if not exists public.photo_removal_items (
    removal_id bigint not null references public.photo_removals (id),
    bucket_id text not null check (bucket_id in ('recipe-photos', 'suggested-photos')),
    name text not null,
    size bigint,          -- the file as it was when prepared; a different file under the name is not removed
    checksum text,
    uses jsonb not null,  -- what used it when prepared (for the record)
    status text not null default 'waiting' check (status in ('waiting', 'removed', 'not removed', 'cancelled')),
    note text,
    removed_at timestamptz,
    removed_by uuid,
    primary key (removal_id, bucket_id, name)
);
create index if not exists photo_removal_items_by_file on public.photo_removal_items (bucket_id, name);

-- Names of removed photos, so pages can show a placeholder. Public: names are random and say nothing.
create table if not exists public.removed_photos (
    bucket_id text not null,
    name text not null,
    removed_at timestamptz not null default now(),
    removal_id bigint not null references public.photo_removals (id),
    primary key (bucket_id, name)
);

create or replace function private.removal_records_are_permanent() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'Photo removal records are never deleted.' using errcode = 'PT403', hint = 'never_deleted';
end $$;
drop trigger if exists photo_removals_are_permanent on public.photo_removals;
create trigger photo_removals_are_permanent before delete on public.photo_removals
    for each row execute function private.removal_records_are_permanent();
drop trigger if exists photo_removal_items_are_permanent on public.photo_removal_items;
create trigger photo_removal_items_are_permanent before delete on public.photo_removal_items
    for each row execute function private.removal_records_are_permanent();
drop trigger if exists removed_photos_are_permanent on public.removed_photos;
create trigger removed_photos_are_permanent before delete on public.removed_photos
    for each row execute function private.removal_records_are_permanent();
do $$ declare t text; begin
    foreach t in array array['photo_removals', 'photo_removal_items', 'removed_photos'] loop
        execute format('drop trigger if exists %I on public.%I', t || '_never_truncated', t);
        execute format('create trigger %I before truncate on public.%I for each statement execute function private.removal_records_are_permanent()', t || '_never_truncated', t);
    end loop;
end $$;

-- No direct writes for anyone; owners read the records; everyone reads the removed names.
alter table public.photo_removals enable row level security;
alter table public.photo_removal_items enable row level security;
alter table public.removed_photos enable row level security;
revoke all on public.photo_removals, public.photo_removal_items, public.removed_photos from public, anon, authenticated, service_role;
grant select on public.photo_removals, public.photo_removal_items to authenticated;
grant select (bucket_id, name, removed_at) on public.removed_photos to anon, authenticated;
drop policy if exists "Owners read removals" on public.photo_removals;
create policy "Owners read removals" on public.photo_removals for select to authenticated using ((select public.i_am_owner()));
drop policy if exists "Owners read removed files" on public.photo_removal_items;
create policy "Owners read removed files" on public.photo_removal_items for select to authenticated using ((select public.i_am_owner()));
drop policy if exists "Everyone sees which photos are removed" on public.removed_photos;
create policy "Everyone sees which photos are removed" on public.removed_photos for select to anon, authenticated using (true);

-- ---------- What uses a photo ----------

-- One lock per file, taken by removal and by any save that starts using the file, so one waits for the other.
create or replace function private.lock_photo(bucket text, object_name text) returns void
language sql volatile set search_path = '' as $$
    select pg_advisory_xact_lock(hashtextextended('photo:' || bucket || '/' || object_name, 0))
$$;

-- Everything that mentions a file. blocking = something needs it: a recipe (live or archived), a version in
-- history, or an open suggestion. Closed suggestions are listed but do not block.
create or replace function private.photo_uses(bucket text, object_name text) returns jsonb
language sql stable security definer set search_path = '' as $$
    with recipes as (
        select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'archived', r.archived_at is not null) order by r.id), '[]') as list
        from public.recipes r where bucket = 'recipe-photos' and r.photo = object_name),
    versions as (
        select coalesce(jsonb_agg(jsonb_build_object('recipe_id', v.recipe_id, 'revision', v.revision) order by v.recipe_id, v.revision), '[]') as list
        from public.recipe_versions v where bucket = 'recipe-photos' and v.content ->> 'photo' = object_name),
    suggestions as (
        select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'recipe_id', s.recipe_id, 'status', s.status,
                   'as', case when s.photo = object_name then 'suggested photo' when s.publish_name = object_name then 'published copy' else 'recipe photo' end) order by s.id), '[]') as list,
               coalesce(bool_or(s.status = 'open'), false) as open
        from public.suggestions s
        where (bucket = 'suggested-photos' and s.photo = object_name)
           or (bucket = 'recipe-photos' and (s.publish_name = object_name or s.proposed ->> 'photo' = object_name)))
    select jsonb_build_object('recipes', recipes.list, 'versions', versions.list, 'suggestions', suggestions.list,
        'blocking', jsonb_array_length(recipes.list) > 0 or jsonb_array_length(versions.list) > 0 or suggestions.open)
    from recipes, versions, suggestions
$$;

-- ---------- Seeing every photo (owners, and an agent acting for one) ----------

create or replace function public.photo_inventory()
returns table (bucket_id text, name text, size bigint, checksum text, uploaded_at timestamptz,
               uses jsonb, labels text[], waiting_removal bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
    perform private.require_owner();
    return query
    with files as (
        select o.bucket_id, o.name, (o.metadata ->> 'size')::bigint as size, o.metadata ->> 'eTag' as checksum,
               o.created_at, private.photo_uses(o.bucket_id, o.name) as uses
        from storage.objects o where o.bucket_id in ('recipe-photos', 'suggested-photos'))
    select f.bucket_id, f.name, f.size, f.checksum, f.created_at, f.uses,
        array_remove(array[
            case when (f.uses ->> 'blocking')::boolean then 'in use' end,
            case when f.bucket_id = 'recipe-photos' and not (f.uses ->> 'blocking')::boolean
                      and jsonb_array_length(f.uses -> 'suggestions') = 0 then 'unused' end,
            case when f.bucket_id = 'recipe-photos' and not (f.uses ->> 'blocking')::boolean
                      and jsonb_array_length(f.uses -> 'suggestions') > 0 then 'stray copy' end,
            case when f.bucket_id = 'suggested-photos' and jsonb_array_length(f.uses -> 'suggestions') = 0 then 'abandoned upload' end,
            case when f.bucket_id = 'suggested-photos' and f.uses @> '{"suggestions":[{"status":"declined"}]}' then 'declined' end,
            case when f.bucket_id = 'suggested-photos' and f.uses @> '{"suggestions":[{"status":"withdrawn"}]}' then 'withdrawn' end,
            case when f.bucket_id = 'suggested-photos' and f.uses @> '{"suggestions":[{"status":"accepted"}]}' then 'private original' end,
            case when f.checksum is not null and exists (select 1 from files d where d.checksum = f.checksum
                      and (d.bucket_id, d.name) <> (f.bucket_id, f.name)) then 'duplicate' end
        ], null),
        (select i.removal_id from public.photo_removal_items i join public.photo_removals r on r.id = i.removal_id
         where i.bucket_id = f.bucket_id and i.name = f.name and i.status = 'waiting' and r.status in ('prepared', 'approved')
         order by i.removal_id desc limit 1)
    from files f
    order by f.created_at desc;
end $$;

-- ---------- Preparing, approving, cancelling, finishing ----------

-- photos: [{"bucket_id": "...", "name": "..."}, ...]. Owners, or an agent acting for one.
create or replace function public.prepare_photo_removal(photos jsonb, kind text, reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    c record := private.caller();
    batch public.photo_removals;
    p jsonb;
    file storage.objects;
    used jsonb;
    refused text[] := '{}';
    n int := 0;
begin
    perform private.require_owner();
    if kind not in ('cleanup', 'privacy') then
        raise exception 'A removal is either cleanup or privacy.' using errcode = 'PT422', hint = 'removal_kind';
    end if;
    if char_length(btrim(coalesce(reason, ''))) < (case when kind = 'privacy' then 10 else 3 end) then
        raise exception 'Say why these photos are being removed.' using errcode = 'PT422', hint = 'removal_reason';
    end if;
    if jsonb_typeof(photos) <> 'array' or jsonb_array_length(photos) = 0 or jsonb_array_length(photos) > 200 then
        raise exception 'Choose between 1 and 200 photos.' using errcode = 'PT422', hint = 'removal_photos';
    end if;
    insert into public.photo_removals (kind, reason, prepared_by, prepared_by_name)
    values (kind, btrim(reason), c.caller, c.name) returning * into batch;
    for p in select * from jsonb_array_elements(photos) loop
        select * into file from storage.objects o
        where o.bucket_id = p ->> 'bucket_id' and o.name = p ->> 'name' and o.bucket_id in ('recipe-photos', 'suggested-photos');
        if not found then
            raise exception 'There is no photo %.', p ->> 'name' using errcode = 'PT404', hint = 'removal_no_photo';
        end if;
        if exists (select 1 from public.photo_removal_items i where i.removal_id = batch.id and i.bucket_id = file.bucket_id and i.name = file.name) then
            raise exception '% is listed twice.', file.name using errcode = 'PT422', hint = 'removal_photos';
        end if;
        used := private.photo_uses(file.bucket_id, file.name);
        if kind = 'cleanup' and (used ->> 'blocking')::boolean then refused := refused || file.name; end if;
        insert into public.photo_removal_items (removal_id, bucket_id, name, size, checksum, uses)
        values (batch.id, file.bucket_id, file.name, (file.metadata ->> 'size')::bigint, file.metadata ->> 'eTag', used);
        n := n + 1;
    end loop;
    if cardinality(refused) > 0 then
        raise exception 'Still in use, so cleanup cannot remove: %. Use a privacy removal for a personal photo.', array_to_string(refused, ', ')
            using errcode = 'PT409', hint = 'photo_in_use';
    end if;
    return jsonb_build_object('id', batch.id, 'kind', kind, 'reason', batch.reason, 'count', n,
        'photos', (select jsonb_agg(jsonb_build_object('bucket_id', i.bucket_id, 'name', i.name, 'size', i.size, 'uses', i.uses) order by i.name)
                   from public.photo_removal_items i where i.removal_id = batch.id));
end $$;

-- A signed-in owner, never an agent. count must match the batch, so the approval is for what was shown.
create or replace function public.approve_photo_removal(removal_id bigint, photo_count int) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    c record := private.caller();
    batch public.photo_removals;
    item record;
    stale text[] := '{}';
    in_use text[] := '{}';
begin
    if c.agent or not c.owner then
        raise exception 'Only a signed-in owner can approve removing photos. An agent can prepare a removal, not approve it.'
            using errcode = 'PT403', hint = 'owner_must_approve';
    end if;
    select * into batch from public.photo_removals r where r.id = approve_photo_removal.removal_id for update;
    if not found then raise exception 'No such removal.' using errcode = 'PT404', hint = 'removal_not_found'; end if;
    if batch.status <> 'prepared' then
        raise exception 'This removal is %.', batch.status using errcode = 'PT409', hint = 'removal_not_prepared';
    end if;
    if photo_count is distinct from (select count(*) from public.photo_removal_items i where i.removal_id = batch.id) then
        raise exception 'The removal has changed since you looked at it.' using errcode = 'PT409', hint = 'removal_changed';
    end if;
    for item in select * from public.photo_removal_items i where i.removal_id = batch.id loop
        perform private.lock_photo(item.bucket_id, item.name);
        if not exists (select 1 from storage.objects o where o.bucket_id = item.bucket_id and o.name = item.name
                       and (o.metadata ->> 'size')::bigint is not distinct from item.size and o.metadata ->> 'eTag' is not distinct from item.checksum) then
            stale := stale || item.name;
        elsif batch.kind = 'cleanup' and (private.photo_uses(item.bucket_id, item.name) ->> 'blocking')::boolean then
            in_use := in_use || item.name;
        end if;
    end loop;
    if cardinality(stale) > 0 then
        raise exception 'Changed or gone since this removal was prepared: %. Prepare it again.', array_to_string(stale, ', ')
            using errcode = 'PT409', hint = 'removal_changed';
    end if;
    if cardinality(in_use) > 0 then
        raise exception 'Now in use, so cleanup cannot remove: %.', array_to_string(in_use, ', ') using errcode = 'PT409', hint = 'photo_in_use';
    end if;
    update public.photo_removals r set status = 'approved', approved_by = c.caller, approved_by_name = c.name,
        approved_at = now(), expires_at = now() + interval '24 hours'
    where r.id = batch.id;
    return jsonb_build_object('id', batch.id, 'status', 'approved', 'expires_at', now() + interval '24 hours',
        'photos', (select jsonb_agg(jsonb_build_object('bucket_id', i.bucket_id, 'name', i.name) order by i.name)
                   from public.photo_removal_items i where i.removal_id = batch.id));
end $$;

create or replace function public.cancel_photo_removal(removal_id bigint) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
    c record := private.caller();
begin
    perform private.require_owner();
    update public.photo_removals r set status = 'cancelled', cancelled_by_name = c.name, finished_at = now()
    where r.id = cancel_photo_removal.removal_id and r.status in ('prepared', 'approved');
    if not found then raise exception 'Only a removal that is not finished can be cancelled.' using errcode = 'PT409', hint = 'removal_not_open'; end if;
    update public.photo_removal_items i set status = 'cancelled' where i.removal_id = cancel_photo_removal.removal_id and i.status = 'waiting';
end $$;

-- Reports each file. Safe to call any time, and again: a file still waiting stays waiting until the approval
-- runs out; then the batch is finished and anything left is "not removed".
create or replace function public.finish_photo_removal(removal_id bigint) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    batch public.photo_removals;
begin
    perform private.require_owner();
    select * into batch from public.photo_removals r where r.id = finish_photo_removal.removal_id for update;
    if not found then raise exception 'No such removal.' using errcode = 'PT404', hint = 'removal_not_found'; end if;
    if batch.status = 'approved' and (batch.expires_at < now()
       or not exists (select 1 from public.photo_removal_items i where i.removal_id = batch.id and i.status = 'waiting')) then
        update public.photo_removal_items i set status = 'not removed', note = coalesce(i.note, 'the approval ran out')
        where i.removal_id = batch.id and i.status = 'waiting';
        update public.photo_removals r set status = 'finished', finished_at = now() where r.id = batch.id;
        batch.status := 'finished';
    end if;
    return jsonb_build_object('id', batch.id, 'status', batch.status,
        'removed', (select coalesce(jsonb_agg(i.name order by i.name), '[]') from public.photo_removal_items i where i.removal_id = batch.id and i.status = 'removed'),
        'waiting', (select coalesce(jsonb_agg(i.name order by i.name), '[]') from public.photo_removal_items i where i.removal_id = batch.id and i.status = 'waiting'),
        'not_removed', (select coalesce(jsonb_agg(jsonb_build_object('name', i.name, 'why', i.note) order by i.name), '[]')
                        from public.photo_removal_items i where i.removal_id = batch.id and i.status in ('not removed', 'cancelled')));
end $$;

-- ---------- The moment of removal ----------

-- May this file be removed right now? Takes the file's lock, then checks with fresh data: an approved batch
-- that has not run out lists exactly this file, the caller is an owner (or their agent), and for cleanup
-- nothing uses it. Never raises, so the Storage API simply skips a file that may not be removed.
create or replace function public.may_remove_photo(bucket text, object_name text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
    item record;
    file storage.objects;
begin
    if not public.i_am_owner() then return false; end if;
    perform private.lock_photo(bucket, object_name);
    select i.*, r.kind into item from public.photo_removal_items i join public.photo_removals r on r.id = i.removal_id
    where i.bucket_id = bucket and i.name = object_name and i.status = 'waiting' and r.status = 'approved' and r.expires_at > now()
    order by i.removal_id limit 1;
    if not found then return false; end if;
    select * into file from storage.objects o where o.bucket_id = bucket and o.name = object_name;
    if (file.metadata ->> 'size')::bigint is distinct from item.size or file.metadata ->> 'eTag' is distinct from item.checksum then
        return false;
    end if;
    if item.kind = 'cleanup' and (private.photo_uses(bucket, object_name) ->> 'blocking')::boolean then
        update public.photo_removal_items i set note = 'in use again before it was removed'
        where i.removal_id = item.removal_id and i.bucket_id = bucket and i.name = object_name;
        return false;
    end if;
    return true;
end $$;
revoke all on function public.may_remove_photo(text, text) from public, anon, authenticated;
grant execute on function public.may_remove_photo(text, text) to authenticated;

drop policy if exists "Owners remove approved photos" on storage.objects;
create policy "Owners remove approved photos" on storage.objects for delete to authenticated
    using (bucket_id in ('recipe-photos', 'suggested-photos') and public.may_remove_photo(bucket_id, name));

-- The guard for every role, the secret key included: no approved batch, no removal.
create or replace function private.photos_are_never_deleted() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if public.may_remove_photo(old.bucket_id, old.name) then return old; end if;
    raise exception 'Photos are only removed in a removal an owner approved.' using errcode = 'PT403', hint = 'never_deleted';
end $$;

-- After a removal: record it on the file and in the public list of removed names.
create or replace function private.record_photo_removal() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    which bigint;
begin
    update public.photo_removal_items i set status = 'removed', removed_at = now(), removed_by = auth.uid()
    from public.photo_removals r
    where r.id = i.removal_id and r.status = 'approved' and i.bucket_id = old.bucket_id and i.name = old.name and i.status = 'waiting'
    returning i.removal_id into which;
    insert into public.removed_photos (bucket_id, name, removal_id) values (old.bucket_id, old.name, which)
    on conflict (bucket_id, name) do nothing;
    update public.photo_removals r set status = 'finished', finished_at = now()
    where r.id = which and not exists (select 1 from public.photo_removal_items i where i.removal_id = which and i.status = 'waiting');
    return old;
end $$;
drop trigger if exists photo_removal_recorded on storage.objects;
create trigger photo_removal_recorded after delete on storage.objects
    for each row when (old.bucket_id in ('recipe-photos', 'suggested-photos'))
    execute function private.record_photo_removal();

-- ---------- A save cannot start using a photo that is being removed ----------

create or replace function private.photo_not_being_removed(bucket text, object_name text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
    if object_name is null or object_name = '' then return; end if;
    perform private.lock_photo(bucket, object_name);
    if exists (select 1 from public.photo_removal_items i join public.photo_removals r on r.id = i.removal_id
               where i.bucket_id = bucket and i.name = object_name and i.status = 'waiting' and r.status = 'approved' and r.expires_at > now()) then
        raise exception 'That photo is being removed. Choose another photo.' using errcode = 'PT409', hint = 'photo_being_removed';
    end if;
    if exists (select 1 from public.removed_photos x where x.bucket_id = bucket and x.name = object_name) then
        raise exception 'That photo was removed. Choose another photo.' using errcode = 'PT409', hint = 'photo_being_removed';
    end if;
end $$;

create or replace function private.recipe_photo_not_being_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'INSERT' or new.photo is distinct from old.photo then
        perform private.photo_not_being_removed('recipe-photos', new.photo);
    end if;
    return new;
end $$;
drop trigger if exists recipe_photo_not_being_removed on public.recipes;
create trigger recipe_photo_not_being_removed before insert or update of photo on public.recipes
    for each row execute function private.recipe_photo_not_being_removed();

create or replace function private.suggestion_photo_not_being_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'INSERT' or new.photo is distinct from old.photo then
        perform private.photo_not_being_removed('suggested-photos', new.photo);
    end if;
    if tg_op = 'INSERT' or new.publish_name is distinct from old.publish_name then
        perform private.photo_not_being_removed('recipe-photos', new.publish_name);
    end if;
    if tg_op = 'INSERT' then perform private.photo_not_being_removed('recipe-photos', new.proposed ->> 'photo'); end if;
    return new;
end $$;
drop trigger if exists suggestion_photo_not_being_removed on public.suggestions;
create trigger suggestion_photo_not_being_removed before insert or update of photo, publish_name on public.suggestions
    for each row execute function private.suggestion_photo_not_being_removed();

-- ---------- Who can call what ----------

revoke all on all functions in schema private from public, anon, authenticated;
revoke all on function public.photo_inventory(), public.prepare_photo_removal(jsonb, text, text),
    public.approve_photo_removal(bigint, int), public.cancel_photo_removal(bigint), public.finish_photo_removal(bigint)
    from public, anon, authenticated;
grant execute on function public.photo_inventory(), public.prepare_photo_removal(jsonb, text, text),
    public.approve_photo_removal(bigint, int), public.cancel_photo_removal(bigint), public.finish_photo_removal(bigint)
    to authenticated;

commit;
