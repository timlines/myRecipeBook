-- Rollout check: who is an owner and who is the agent. Read-only; changes nothing.
-- Expected after M1: exactly 2 owners (Tim, Kaylee), exactly 1 agent, and the agent is not an owner.
-- Works before and after M3 (can_delete is renamed is_owner there).
do $$
declare
    owner_column text := case when exists (select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'editors' and column_name = 'is_owner') then 'is_owner' else 'can_delete' end;
    owners int; agents int; agent_owners int; others int;
begin
    execute format('select count(*) filter (where %1$I), count(*) filter (where is_agent), count(*) filter (where %1$I and is_agent),
                    count(*) filter (where not %1$I and not is_agent) from public.editors', owner_column)
        into owners, agents, agent_owners, others;
    raise notice 'owners: %, agent: %, ordinary editors: %', owners, agents, others;
    if owners <> 2 then raise exception 'STOP: expected 2 owners (Tim and Kaylee), found %', owners; end if;
    if agents <> 1 then raise exception 'STOP: expected exactly 1 agent, found %. Mark it by hand (see the rollout plan).', agents; end if;
    if agent_owners <> 0 then raise exception 'STOP: an agent is also an owner'; end if;
end $$;
