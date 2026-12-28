create or replace function public.start_match_record_atomic(
  p_room_id uuid,
  p_room_code text,
  p_host_user_id uuid,
  p_room_state jsonb,
  p_state_version bigint,
  p_members jsonb,
  p_engine_state_version integer default 1
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare new_match_id uuid;
begin
  if p_room_id is null or p_host_user_id is null or p_room_code !~ '^[A-HJ-NP-Z2-9]{6}$'
     or jsonb_typeof(p_room_state) is distinct from 'object'
     or jsonb_typeof(p_members) is distinct from 'array'
     or p_state_version is null or p_state_version < 2
     or p_engine_state_version is null or p_engine_state_version < 1 then
    raise exception 'Invalid atomic match start payload' using errcode='22023';
  end if;

  perform public.persist_room_state(
    p_room_id, p_room_code, p_host_user_id, 'playing',
    p_room_state, p_state_version, p_members
  );

  insert into game_private.matches(room_id, engine_state_version, status)
  values (p_room_id, p_engine_state_version, 'running')
  returning id into new_match_id;

  update game_private.rooms
  set started_at = coalesce(started_at, pg_catalog.now()),
      updated_at = pg_catalog.now()
  where id = p_room_id;

  return new_match_id;
end;
$$;

create or replace function public.finish_match_record_atomic(
  p_match_id uuid,
  p_room_state jsonb,
  p_state_version bigint,
  p_standings jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare target_room_id uuid; result_count integer;
begin
  if p_match_id is null or jsonb_typeof(p_room_state) is distinct from 'object'
     or jsonb_typeof(p_standings) is distinct from 'array'
     or p_state_version is null or p_state_version < 2 then
    raise exception 'Invalid match completion payload' using errcode='22023';
  end if;

  select room_id into target_room_id
  from game_private.matches
  where id = p_match_id and status = 'running'
  for update;
  if not found then
    raise exception 'Running match not found' using errcode='P0002';
  end if;

  update game_private.rooms
  set status = 'finished',
      room_state = p_room_state,
      state_version = p_state_version,
      updated_at = pg_catalog.now(),
      finished_at = pg_catalog.now()
  where id = target_room_id
    and state_version = p_state_version - 1
    and status = 'playing';
  if not found then
    raise exception 'Room state version conflict during match completion' using errcode='40001';
  end if;

  update game_private.matches
  set status = 'completed',
      standings = p_standings,
      completed_at = pg_catalog.now(),
      updated_at = pg_catalog.now()
  where id = p_match_id;

  insert into game_private.match_results(match_id, user_id, seat, rank, points)
  select p_match_id, rm.user_id, rm.seat,
         standing.ordinality::smallint,
         greatest(0, coalesce((standing.value->>'score')::integer, 0))
  from pg_catalog.jsonb_array_elements(p_standings) with ordinality as standing(value, ordinality)
  join game_private.room_members rm
    on rm.room_id = target_room_id
   and rm.seat = (standing.value->>'player')::smallint
  where standing.ordinality <= 4
  on conflict (match_id, user_id) do update
    set seat = excluded.seat, rank = excluded.rank, points = excluded.points;

  get diagnostics result_count = row_count;
  return pg_catalog.jsonb_build_object('ok', true, 'match_id', p_match_id, 'result_count', result_count);
end;
$$;

revoke all on function public.start_match_record_atomic(uuid,text,uuid,jsonb,bigint,jsonb,integer) from public, anon, authenticated;
revoke all on function public.finish_match_record_atomic(uuid,jsonb,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.start_match_record_atomic(uuid,text,uuid,jsonb,bigint,jsonb,integer) to service_role;
grant execute on function public.finish_match_record_atomic(uuid,jsonb,bigint,jsonb) to service_role;
