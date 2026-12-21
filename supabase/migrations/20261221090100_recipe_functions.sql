-- The one way to change recipes: a small set of functions that the website, the agent and
-- any future tool all call. Each one checks who is calling and which revision they expect.
--
-- Errors use PostgREST's custom status codes so callers can tell them apart:
--   409 revision_conflict  someone else saved first (the current revision is in "details")
--   409 id_taken           that id is already used (possibly by an archived recipe)
--   404 recipe_missing     no recipe with that id
--   403 not_editor         the caller is not an editor
--   422 invalid_recipe     a required field is missing or wrong
--   422 recipe_archived    restore the recipe before editing it
--
-- Nothing changes for the current website until it switches to these functions.
-- If any step fails, nothing is applied.
begin;

-- ---------- Helpers (private: not reachable through the API) ----------

create function private.require_editor() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
    caller uuid := auth.uid();
begin
    if caller is null or not exists (select 1 from public.editors where user_id = caller) then
        raise exception 'Only editors can change the cookbook.' using errcode = 'PT403', hint = 'not_editor';
    end if;
    return caller;
end $$;

-- Locks the recipe and checks the caller's expected revision. Returns the locked row.
create function private.locked_recipe(recipe_id text, expected_revision bigint) returns public.recipes
language plpgsql security definer set search_path = '' as $$
declare
    r public.recipes;
begin
    select * into r from public.recipes where id = recipe_id for update;
    if not found then
        raise exception 'This recipe was not found.' using errcode = 'PT404', hint = 'recipe_missing';
    end if;
    if expected_revision is null or r.revision <> expected_revision then
        raise exception 'Someone else changed this recipe.' using errcode = 'PT409', hint = 'revision_conflict',
            detail = json_build_object('current_revision', r.revision)::text;
    end if;
    return r;
end $$;

-- Reads one text field from the caller's recipe. Missing optional fields become ''.
create function private.field(recipe jsonb, key text) returns text
language sql immutable set search_path = '' as $$
    select coalesce(recipe ->> key, '')
$$;

-- Turns constraint failures into the 422 every caller understands.
create function private.invalid(message text) returns void
language plpgsql set search_path = '' as $$
begin
    raise exception 'This recipe is not valid: %', message using errcode = 'PT422', hint = 'invalid_recipe';
end $$;

-- Inserts one recipe from the caller's fields. Only the listed fields are read; anything else is ignored.
create function private.insert_recipe(recipe jsonb) returns public.recipes
language plpgsql security definer set search_path = '' as $$
declare
    r public.recipes;
    taken_by_archived boolean;
begin
    select archived_at is not null into taken_by_archived from public.recipes where id = recipe ->> 'id';
    if found then
        raise exception 'That id is already used.' using errcode = 'PT409', hint = 'id_taken',
            detail = json_build_object('archived', taken_by_archived)::text;
    end if;
    begin
        insert into public.recipes (id, title, chef, category, yield, photo, source_url, notes,
                                    ingredient_groups, instructions)
        values (recipe ->> 'id', recipe ->> 'title', private.field(recipe, 'chef'), recipe ->> 'category',
                private.field(recipe, 'yield'), private.field(recipe, 'photo'), private.field(recipe, 'source_url'),
                private.field(recipe, 'notes'), recipe -> 'ingredient_groups', recipe -> 'instructions')
        returning * into r;
    exception
        when unique_violation then
            raise exception 'That id is already used.' using errcode = 'PT409', hint = 'id_taken';
        when not_null_violation or check_violation or foreign_key_violation or invalid_text_representation then
            perform private.invalid(sqlerrm);
    end;
    return r;
end $$;

revoke all on all functions in schema private from public, anon, authenticated;

-- ---------- The functions callers use ----------

create function public.create_recipe(recipe jsonb, note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    perform private.require_editor();
    perform set_config('cookbook.note', coalesce(note, ''), true);
    return to_jsonb(private.insert_recipe(recipe));
end $$;

create function public.save_recipe(id text, expected_revision bigint, recipe jsonb, note text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    cur public.recipes;
    saved public.recipes;
begin
    perform private.require_editor();
    cur := private.locked_recipe(id, expected_revision);
    if cur.archived_at is not null then
        raise exception 'This recipe is archived. Restore it to edit.' using errcode = 'PT422', hint = 'recipe_archived';
    end if;
    perform set_config('cookbook.note', coalesce(note, ''), true);
    begin
        update public.recipes r set
            title = recipe ->> 'title', chef = private.field(recipe, 'chef'), category = recipe ->> 'category',
            yield = private.field(recipe, 'yield'), photo = private.field(recipe, 'photo'),
            source_url = private.field(recipe, 'source_url'), notes = private.field(recipe, 'notes'),
            ingredient_groups = recipe -> 'ingredient_groups', instructions = recipe -> 'instructions'
        where r.id = cur.id
        returning * into saved;
    exception
        when not_null_violation or check_violation or foreign_key_violation then
            perform private.invalid(sqlerrm);
    end;
    return to_jsonb(saved);
end $$;

create function public.archive_recipe(id text, expected_revision bigint, note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    cur public.recipes;
    saved public.recipes;
begin
    perform private.require_editor();
    cur := private.locked_recipe(id, expected_revision);
    if cur.archived_at is not null then return to_jsonb(cur); end if; -- already archived
    perform set_config('cookbook.note', coalesce(note, ''), true);
    update public.recipes r set archived_at = clock_timestamp() where r.id = cur.id returning * into saved;
    return to_jsonb(saved);
end $$;

create function public.restore_recipe(id text, expected_revision bigint, note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    cur public.recipes;
    saved public.recipes;
begin
    perform private.require_editor();
    cur := private.locked_recipe(id, expected_revision);
    if cur.archived_at is null then return to_jsonb(cur); end if; -- already in the book
    perform set_config('cookbook.note', coalesce(note, ''), true);
    update public.recipes r set archived_at = null where r.id = cur.id returning * into saved;
    return to_jsonb(saved);
end $$;

-- Adds new recipes only. A recipe whose id already exists (archived ones included) is skipped and listed.
-- One invalid recipe stops the whole import, so nothing is half-done.
create function public.import_recipes(recipes jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    recipe jsonb;
    added text[] := '{}';
    skipped jsonb := '[]';
    existing public.recipes;
begin
    perform private.require_editor();
    if jsonb_typeof(recipes) is distinct from 'array' then
        perform private.invalid('expected a list of recipes');
    end if;
    perform set_config('cookbook.origin', 'import', true);
    for recipe in select value from jsonb_array_elements(recipes) loop
        select * into existing from public.recipes where id = recipe ->> 'id';
        if found then
            skipped := skipped || jsonb_build_object('id', existing.id, 'title', existing.title,
                'archived', existing.archived_at is not null);
            continue;
        end if;
        perform private.insert_recipe(recipe);
        added := added || (recipe ->> 'id');
    end loop;
    perform set_config('cookbook.origin', '', true);
    return jsonb_build_object('added', to_jsonb(added), 'skipped', skipped);
end $$;

-- Only signed-in people may call these; each function then checks that the caller is an editor.
revoke all on function public.create_recipe(jsonb, text), public.save_recipe(text, bigint, jsonb, text),
    public.archive_recipe(text, bigint, text), public.restore_recipe(text, bigint, text),
    public.import_recipes(jsonb) from public, anon, authenticated;
grant execute on function public.create_recipe(jsonb, text), public.save_recipe(text, bigint, jsonb, text),
    public.archive_recipe(text, bigint, text), public.restore_recipe(text, bigint, text),
    public.import_recipes(jsonb) to authenticated;

commit;
