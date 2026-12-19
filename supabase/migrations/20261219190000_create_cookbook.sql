-- Kaylee's Recipes: tables, permissions and photo storage.
-- Anyone can read. Only accounts listed in "editors" can add, change or delete.
-- Everything runs in one transaction: if any step fails, nothing is applied.
begin;

-- ---------- Tables ----------

create table public.categories (
    name text primary key check (btrim(name) <> ''),
    position integer not null default 0
);

create table public.recipes (
    id text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    title text not null check (btrim(title) <> ''),
    chef text not null default '',
    -- Renaming a category updates its recipes. A category in use cannot be deleted.
    category text not null references public.categories (name) on update cascade on delete restrict,
    yield text not null default '',
    photo text not null default '',
    source_url text not null default '' check (source_url = '' or source_url ~* '^https?://'),
    notes text not null default '',
    ingredient_groups jsonb not null check (jsonb_typeof(ingredient_groups) = 'array'),
    instructions jsonb not null check (jsonb_typeof(instructions) = 'array'),
    created_at timestamptz not null default now()
);
create index recipes_category_idx on public.recipes (category);

-- The accounts allowed to edit. Rows are added by hand in the Supabase dashboard, never by the app.
create table public.editors (
    user_id uuid primary key references auth.users (id) on delete cascade
);

-- ---------- Grants: which actions each role may attempt ----------
-- anon = a visitor who is not signed in; authenticated = anyone signed in.

revoke all on public.categories, public.recipes, public.editors from anon, authenticated;
grant select on public.categories, public.recipes to anon, authenticated;
grant insert, update, delete on public.categories, public.recipes to authenticated;
grant select on public.editors to authenticated;

-- ---------- Row Level Security: which rows those actions may touch ----------

alter table public.categories enable row level security;
alter table public.recipes enable row level security;
alter table public.editors enable row level security;

-- A signed-in person can see only whether they are an editor themselves.
create policy "See own editor row" on public.editors
    for select to authenticated using (user_id = (select auth.uid()));

create policy "Anyone can read categories" on public.categories
    for select to anon, authenticated using (true);
create policy "Editors add categories" on public.categories
    for insert to authenticated with check (exists (select 1 from public.editors where user_id = (select auth.uid())));
create policy "Editors change categories" on public.categories
    for update to authenticated
    using (exists (select 1 from public.editors where user_id = (select auth.uid())))
    with check (exists (select 1 from public.editors where user_id = (select auth.uid())));
create policy "Editors delete categories" on public.categories
    for delete to authenticated using (exists (select 1 from public.editors where user_id = (select auth.uid())));

create policy "Anyone can read recipes" on public.recipes
    for select to anon, authenticated using (true);
create policy "Editors add recipes" on public.recipes
    for insert to authenticated with check (exists (select 1 from public.editors where user_id = (select auth.uid())));
create policy "Editors change recipes" on public.recipes
    for update to authenticated
    using (exists (select 1 from public.editors where user_id = (select auth.uid())))
    with check (exists (select 1 from public.editors where user_id = (select auth.uid())));
create policy "Editors delete recipes" on public.recipes
    for delete to authenticated using (exists (select 1 from public.editors where user_id = (select auth.uid())));

-- ---------- Photo storage ----------
-- The bucket is public, so photos can be viewed by anyone with the link.
-- Uploads are limited to JPEG files of 2 MB; the app shrinks photos well below that.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recipe-photos', 'recipe-photos', true, 2097152, array['image/jpeg']);

-- Deleting a photo through the API also needs permission to see it.
create policy "Editors see recipe photos" on storage.objects
    for select to authenticated
    using (bucket_id = 'recipe-photos' and exists (select 1 from public.editors where user_id = (select auth.uid())));
create policy "Editors add recipe photos" on storage.objects
    for insert to authenticated
    with check (bucket_id = 'recipe-photos' and exists (select 1 from public.editors where user_id = (select auth.uid())));
create policy "Editors delete recipe photos" on storage.objects
    for delete to authenticated
    using (bucket_id = 'recipe-photos' and exists (select 1 from public.editors where user_id = (select auth.uid())));

-- ---------- Starting categories (editable in the app) ----------

insert into public.categories (name, position) values
    ('Appetizers', 1), ('Breads', 2), ('Breakfast', 3), ('Main Dishes', 4),
    ('Soups & Salads', 5), ('Sides', 6), ('Desserts', 7), ('Other', 8);

commit;
