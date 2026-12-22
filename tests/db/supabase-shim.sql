-- A small stand-in for the parts of Supabase the migrations rely on, for local tests only.
-- Never run against the real database.
-- Roles belong to the whole server, so they are created only once.
do $$ begin
    if not exists (select from pg_roles where rolname = 'anon') then
        create role anon nologin noinherit;
        create role authenticated nologin noinherit;
        create role service_role nologin noinherit bypassrls;
        create role authenticator login noinherit;
        grant anon, authenticated, service_role to authenticator;
    end if;
end $$;

create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$
    select nullif(coalesce(current_setting('request.jwt.claim.sub', true),
        (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')), '')::uuid
$$;
create function auth.role() returns text language sql stable as $$
    select nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
$$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on all functions in schema auth to anon, authenticated, service_role;

create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
    name text, owner uuid default auth.uid(), created_at timestamptz default now(),
    -- As hosted (read Dec 22): who uploaded it (text) and the file's size and checksum (metadata->>'eTag', MD5).
    owner_id text default auth.uid()::text, metadata jsonb, unique (bucket_id, name));
-- Hosted Supabase's helper: the folders of an object's name ('a/b/c.jpg' -> {a,b}).
create function storage.foldername(name text) returns text[] language sql immutable as $$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]
$$;
grant execute on function storage.foldername(text) to anon, authenticated, service_role;
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated, service_role;
grant all on storage.objects, storage.buckets to anon, authenticated, service_role;

-- Supabase's defaults for the public schema, as the live project has them (read Dec 21, 2026, in the rehearsal):
-- new tables give the website roles and the secret key no read or write rights, only truncate, references,
-- trigger and maintain; new functions and sequences give them nothing. Each migration grants what it needs.
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant truncate, references, trigger on tables to anon, authenticated, service_role; -- (live also grants maintain, which Postgres 16 lacks)
