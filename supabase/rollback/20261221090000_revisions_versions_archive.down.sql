-- Undoes 20261221090000_revisions_versions_archive, except the history itself.
-- recipe_versions and its versions are KEPT on purpose: history is never thrown away.
-- Running the migration again afterwards picks the history up where it left off (tested in rollout.test.sh).
-- Archived recipes become visible to everyone again, so restore or review them first.
-- Run only with Tim's approval. If any step fails, nothing is applied.
begin;
drop policy "Editors read archived recipes" on public.recipes;
drop policy "Anyone can read live recipes" on public.recipes;
create policy "Anyone can read recipes" on public.recipes for select to anon, authenticated using (true);

create or replace function public.stamp_recipe() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.updated_at := clock_timestamp();
    return new;
end $$;

alter table public.recipes drop constraint recipes_current_version_fk;
alter table public.recipes drop column archived_at, drop column current_version_id, drop column revision;
alter table public.editors drop column is_agent; -- also drops the agent-is-not-owner rule
alter table public.editors alter column can_delete set default true; -- as before this migration
commit;
