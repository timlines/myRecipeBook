-- Undoes 20261224090000_suggested_photos: back to the family migration's suggestions (no photos).
-- Roll the website back first, then run this. Run only with Tim's approval. If any step fails, nothing is applied.
-- Nothing is deleted: the private bucket, its files, and the suggestions' photo columns stay. With its rules gone,
-- nobody but the database itself can read or add files in the private bucket, and both buckets stay never-delete.
begin;

drop policy if exists "Editors add suggested photos" on storage.objects;
drop policy if exists "Deciders see suggested photos" on storage.objects;
drop function public.begin_photo_publish(bigint, bigint);
drop function public.can_see_suggested_photo(text, text);
drop function private.uploaded_by(text, uuid);

-- The family migration's versions, exactly.
create or replace function public.suggest_change(id text, expected_revision bigint, recipe jsonb, note text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c record := private.caller();
    cur public.recipes;
    s public.suggestions;
begin
    cur := private.locked_recipe(id, expected_revision);
    if cur.archived_at is not null then
        raise exception 'This recipe is archived.' using errcode = 'PT422', hint = 'recipe_archived';
    end if;
    -- Photos go straight to public storage, so a suggested photo would be public before anyone approved it.
    -- Leaving the photo out keeps the recipe's photo.
    if recipe ? 'photo' and private.field(recipe, 'photo') <> cur.photo then
        raise exception 'A suggestion cannot change the photo yet.' using errcode = 'PT422', hint = 'suggestion_photo';
    end if;
    recipe := recipe || jsonb_build_object('photo', cur.photo);
    -- Check the suggestion would make a valid recipe, without changing anything.
    begin
        perform private.apply_recipe(cur, recipe);
        raise exception using errcode = 'P0001', message = 'probe';
    exception when sqlstate 'P0001' then
        if sqlerrm <> 'probe' then raise; end if;
    end;
    if private.recipe_content(cur) = private.recipe_content(jsonb_populate_record(cur, jsonb_build_object(
            'title', recipe ->> 'title', 'chef', private.field(recipe, 'chef'), 'category', recipe ->> 'category',
            'yield', private.field(recipe, 'yield'), 'photo', private.field(recipe, 'photo'),
            'source_url', private.field(recipe, 'source_url'), 'notes', private.field(recipe, 'notes'),
            'ingredient_groups', recipe -> 'ingredient_groups', 'instructions', recipe -> 'instructions'))) then
        perform private.invalid('the suggestion changes nothing');
    end if;
    insert into public.suggestions (recipe_id, author_id, author_name, base_revision, proposed, note)
    values (cur.id, c.person, c.name, cur.revision,
            jsonb_build_object('title', recipe ->> 'title', 'chef', private.field(recipe, 'chef'),
                'category', recipe ->> 'category', 'yield', private.field(recipe, 'yield'),
                'photo', private.field(recipe, 'photo'), 'source_url', private.field(recipe, 'source_url'),
                'notes', private.field(recipe, 'notes'), 'ingredient_groups', recipe -> 'ingredient_groups',
                'instructions', recipe -> 'instructions'),
            left(coalesce(note, ''), 2000))
    returning * into s;
    return to_jsonb(s);
end $$;

create or replace function public.accept_suggestion(suggestion_id bigint, expected_revision bigint, note text default null,
                                         over_newer_changes boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c record := private.caller();
    s public.suggestions := private.open_suggestion(suggestion_id);
    cur public.recipes;
    saved public.recipes;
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
    perform set_config('cookbook.note', coalesce(nullif(accept_suggestion.note, ''), 'Accepted a suggestion from ' || s.author_name), true);
    perform set_config('cookbook.suggestion', s.id::text, true);
    saved := private.apply_recipe(cur, s.proposed);
    -- If the recipe already said exactly this, nothing changes and no version is recorded: the suggestion is
    -- accepted at the current revision. Either way the settings are cleared here, so they reach nothing else.
    perform set_config('cookbook.note', '', true);
    perform set_config('cookbook.suggestion', '', true);
    update public.suggestions set status = 'accepted', decided_by = c.person, decided_by_name = c.name,
        decided_at = clock_timestamp(), decision_note = left(coalesce(accept_suggestion.note, ''), 2000), accepted_revision = saved.revision
    where id = s.id;
    return jsonb_build_object('recipe', to_jsonb(saved), 'suggestion_id', s.id);
end $$;

revoke all on all functions in schema private from public, anon, authenticated;

commit;
