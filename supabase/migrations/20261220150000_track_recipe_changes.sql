-- Records when each recipe last changed, so a bulk edit can tell that someone else changed it first.
-- The database sets the time itself. No app or person can choose it. No permissions change.
begin;

alter table public.recipes add column updated_at timestamptz not null default now();

create function public.stamp_recipe() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.updated_at := clock_timestamp();
    return new;
end $$;

create trigger stamp_recipe before insert or update on public.recipes
    for each row execute function public.stamp_recipe();

commit;
