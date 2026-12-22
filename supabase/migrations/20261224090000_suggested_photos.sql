-- Suggested photos, private until accepted (docs/proposal-suggested-photos.md). Needs the family migration.
--
-- After this migration:
--   * A suggestion can carry a new photo. It is uploaded to the private bucket "suggested-photos", into the
--     uploader's own folder (<account id>/<random>.jpg). Files there are never replaced or deleted.
--   * Only the uploader (or their agent), owners, and the steward of the recipe whose suggestion uses it can see
--     the file. Visitors never can. The check is in the database (public.can_see_suggested_photo).
--   * Accepting is three steps, because a file copy and a database change cannot share a transaction:
--       1. begin_photo_publish gives the photo a random public name (the same one if called again);
--       2. the browser copies the private file to the public bucket under that name;
--       3. accept_suggestion checks that public file exists AND has the size and checksum of the file that was
--          reviewed, and only then points the recipe at it, in one transaction.
--     So a recipe can never point at a missing or different photo. If step 3 fails after step 2, the copy is
--     public but linked from nothing, under a random name; retrying is safe. (Tim chose to keep such copies:
--     photos are never deleted.)
--   * Declined and withdrawn suggestions' photos stay private.
--
-- If any step fails, nothing is applied.
begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('suggested-photos', 'suggested-photos', false, 2097152, array['image/jpeg'])
on conflict (id) do nothing;

-- Never deleted, like the public photos.
drop trigger if exists recipe_photos_are_never_deleted on storage.objects;
create trigger recipe_photos_are_never_deleted before delete on storage.objects
    for each row when (old.bucket_id in ('recipe-photos', 'suggested-photos'))
    execute function private.photos_are_never_deleted();

alter table public.suggestions add column if not exists photo text;           -- the private file, if any
alter table public.suggestions add column if not exists photo_size bigint;    -- as Storage recorded it at suggestion time
alter table public.suggestions add column if not exists photo_checksum text;  -- Storage's eTag (MD5) at suggestion time
alter table public.suggestions add column if not exists publish_name text;    -- its public name, once publishing began
create unique index if not exists suggestions_one_photo on public.suggestions (photo) where photo is not null;
create unique index if not exists suggestions_one_publish_name on public.suggestions (publish_name) where publish_name is not null;

-- The people a file counts as uploaded by: an editor, or the person their agent acts for.
create or replace function private.uploaded_by(object_owner text, person uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.editors e
                   where e.user_id::text = object_owner and coalesce(e.acts_for, e.user_id) = person)
$$;

-- Whether the signed-in person may see a file in the private bucket. Used by the storage rule below.
create or replace function public.can_see_suggested_photo(object_name text, object_owner text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
    c record;
begin
    if auth.uid() is null or not exists (select 1 from public.editors where user_id = auth.uid()) then
        return false;
    end if;
    c := private.caller();
    return c.owner
        or private.uploaded_by(object_owner, c.person)
        or exists (select 1 from public.suggestions s join public.recipes r on r.id = s.recipe_id
                   where s.photo = object_name and coalesce(r.steward_id = c.person, false));
end $$;
revoke all on function public.can_see_suggested_photo(text, text) from public, anon, authenticated;
grant execute on function public.can_see_suggested_photo(text, text) to authenticated;
revoke all on all functions in schema private from public, anon, authenticated;

drop policy if exists "Editors add suggested photos" on storage.objects;
create policy "Editors add suggested photos" on storage.objects
    for insert to authenticated
    with check (bucket_id = 'suggested-photos'
        and exists (select 1 from public.editors where user_id = (select auth.uid()))
        and (storage.foldername(name))[1] = (select auth.uid())::text
        and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$');
drop policy if exists "Deciders see suggested photos" on storage.objects;
create policy "Deciders see suggested photos" on storage.objects
    for select to authenticated
    using (bucket_id = 'suggested-photos' and (select public.can_see_suggested_photo(name, owner_id)));
-- No update or delete rules: files in the private bucket can never be replaced or removed.

-- ---------- Suggesting, with or without a photo ----------

-- recipe.photo: leave it out (or the current photo) to keep the photo; or the name of a file the caller uploaded
-- to the private bucket. A public name other than the current photo is refused.
create or replace function public.suggest_change(id text, expected_revision bigint, recipe jsonb, note text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c record := private.caller();
    cur public.recipes;
    s public.suggestions;
    proposed_photo text := null;
    file storage.objects;
begin
    cur := private.locked_recipe(id, expected_revision);
    if cur.archived_at is not null then
        raise exception 'This recipe is archived.' using errcode = 'PT422', hint = 'recipe_archived';
    end if;
    if recipe ? 'photo' and private.field(recipe, 'photo') <> cur.photo then
        select * into file from storage.objects o
        where o.bucket_id = 'suggested-photos' and o.name = private.field(recipe, 'photo');
        if not found or not private.uploaded_by(file.owner_id, c.person) then
            raise exception 'A suggested photo must be one you uploaded for this suggestion.'
                using errcode = 'PT422', hint = 'suggestion_photo';
        end if;
        if exists (select 1 from public.suggestions x where x.photo = file.name) then
            raise exception 'That photo is already part of another suggestion.' using errcode = 'PT409', hint = 'suggestion_photo_used';
        end if;
        proposed_photo := file.name;
    end if;
    -- The suggested recipe keeps the current photo; a suggested photo is published only when accepted.
    recipe := recipe || jsonb_build_object('photo', cur.photo);
    begin
        perform private.apply_recipe(cur, recipe);
        raise exception using errcode = 'P0001', message = 'probe';
    exception when sqlstate 'P0001' then
        if sqlerrm <> 'probe' then raise; end if;
    end;
    if proposed_photo is null and private.recipe_content(cur) = private.recipe_content(jsonb_populate_record(cur, jsonb_build_object(
            'title', recipe ->> 'title', 'chef', private.field(recipe, 'chef'), 'category', recipe ->> 'category',
            'yield', private.field(recipe, 'yield'), 'photo', private.field(recipe, 'photo'),
            'source_url', private.field(recipe, 'source_url'), 'notes', private.field(recipe, 'notes'),
            'ingredient_groups', recipe -> 'ingredient_groups', 'instructions', recipe -> 'instructions'))) then
        perform private.invalid('the suggestion changes nothing');
    end if;
    insert into public.suggestions (recipe_id, author_id, author_name, base_revision, proposed, note,
                                    photo, photo_size, photo_checksum)
    values (cur.id, c.person, c.name, cur.revision,
            jsonb_build_object('title', recipe ->> 'title', 'chef', private.field(recipe, 'chef'),
                'category', recipe ->> 'category', 'yield', private.field(recipe, 'yield'),
                'photo', private.field(recipe, 'photo'), 'source_url', private.field(recipe, 'source_url'),
                'notes', private.field(recipe, 'notes'), 'ingredient_groups', recipe -> 'ingredient_groups',
                'instructions', recipe -> 'instructions'),
            left(coalesce(note, ''), 2000),
            proposed_photo, (file.metadata ->> 'size')::bigint, file.metadata ->> 'eTag')
    returning * into s;
    return to_jsonb(s);
end $$;

-- ---------- Accepting a suggestion with a photo: step 1 ----------

-- Gives the suggestion's photo its public name (the same one on every call), for the browser to copy the file to.
create or replace function public.begin_photo_publish(suggestion_id bigint, expected_revision bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    s public.suggestions := private.open_suggestion(suggestion_id);
    cur public.recipes;
begin
    cur := private.locked_recipe(s.recipe_id, expected_revision);
    perform private.require_manager(cur);
    if s.photo is null then
        raise exception 'This suggestion has no photo.' using errcode = 'PT422', hint = 'no_photo';
    end if;
    if s.publish_name is null then
        update public.suggestions x set publish_name = 'upload-' || gen_random_uuid() || '.jpg'
        where x.id = s.id returning * into s;
    end if;
    return jsonb_build_object('suggestion_id', s.id, 'from', s.photo, 'to', s.publish_name);
end $$;

-- ---------- Accepting: step 3 checks the published photo ----------

create or replace function public.accept_suggestion(suggestion_id bigint, expected_revision bigint, note text default null,
                                                    over_newer_changes boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c record := private.caller();
    s public.suggestions := private.open_suggestion(suggestion_id);
    cur public.recipes;
    saved public.recipes;
    proposed jsonb;
    published storage.objects;
begin
    cur := private.locked_recipe(s.recipe_id, expected_revision);
    perform private.require_manager(cur);
    if cur.archived_at is not null then
        raise exception 'This recipe is archived. Restore it first.' using errcode = 'PT422', hint = 'recipe_archived';
    end if;
    if cur.revision <> s.base_revision and over_newer_changes is not true then  -- null is not a yes
        raise exception 'The recipe changed after this suggestion was made.' using errcode = 'PT409',
            hint = 'suggestion_outdated',
            detail = json_build_object('base_revision', s.base_revision, 'current_revision', cur.revision)::text;
    end if;
    proposed := s.proposed || jsonb_build_object('photo', cur.photo); -- the photo as it is now, unless one was suggested
    if s.photo is not null then
        select * into published from storage.objects o where o.bucket_id = 'recipe-photos' and o.name = s.publish_name;
        if s.publish_name is null or not found
           or (published.metadata ->> 'size')::bigint is distinct from s.photo_size
           or published.metadata ->> 'eTag' is distinct from s.photo_checksum then
            raise exception 'The suggested photo has not been published yet.' using errcode = 'PT409',
                hint = 'photo_not_published', detail = json_build_object('publish_name', s.publish_name)::text;
        end if;
        proposed := proposed || jsonb_build_object('photo', s.publish_name);
    end if;
    perform set_config('cookbook.note', coalesce(nullif(accept_suggestion.note, ''), 'Accepted a suggestion from ' || s.author_name), true);
    perform set_config('cookbook.suggestion', s.id::text, true);
    saved := private.apply_recipe(cur, proposed);
    perform set_config('cookbook.note', '', true);
    perform set_config('cookbook.suggestion', '', true);
    update public.suggestions x set status = 'accepted', decided_by = c.person, decided_by_name = c.name,
        decided_at = clock_timestamp(), decision_note = left(coalesce(accept_suggestion.note, ''), 2000), accepted_revision = saved.revision
    where x.id = s.id;
    return jsonb_build_object('recipe', to_jsonb(saved), 'suggestion_id', s.id);
end $$;

revoke all on function public.begin_photo_publish(bigint, bigint) from public, anon, authenticated;
grant execute on function public.begin_photo_publish(bigint, bigint) to authenticated;
revoke all on all functions in schema private from public, anon, authenticated;

commit;
