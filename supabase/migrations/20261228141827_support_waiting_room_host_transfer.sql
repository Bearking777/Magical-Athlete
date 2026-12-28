create or replace function public.persist_room_state(
  p_room_id uuid,
  p_room_code text,
  p_host_user_id uuid,
  p_status text,
  p_room_state jsonb,
  p_state_version bigint,
  p_members jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare member_count integer;
begin
  if p_room_id is null or p_host_user_id is null
     or p_room_code !~ '^[A-HJ-NP-Z2-9]{6}$'
     or p_status not in ('waiting','playing','finished','closed','aborted')
     or p_state_version is null or p_state_version < 1
     or jsonb_typeof(p_room_state) is distinct from 'object'
     or jsonb_typeof(p_members) is distinct from 'array'
     or p_room_state->>'hostPlayerId' is distinct from p_host_user_id::text
     or (p_room_state->>'stateVersion')::bigint is distinct from p_state_version then
    raise exception 'Invalid room persistence payload' using errcode='22023';
  end if;
  select count(*) into member_count from pg_catalog.jsonb_array_elements(p_members);
  if member_count > 4 then
    raise exception 'A room cannot contain more than four members' using errcode='22023';
  end if;
  if p_status <> 'closed' and not exists (
    select 1 from pg_catalog.jsonb_to_recordset(p_members) as m(user_id uuid)
    where m.user_id = p_host_user_id
  ) then
    raise exception 'Active room host must be a seated member' using errcode='22023';
  end if;

  insert into game_private.rooms(id,room_code,host_user_id,status,room_state,state_version,updated_at)
  values(p_room_id,p_room_code,p_host_user_id,p_status,p_room_state,p_state_version,pg_catalog.now())
  on conflict(id) do update
    set host_user_id=excluded.host_user_id,
        status=excluded.status,
        room_state=excluded.room_state,
        state_version=excluded.state_version,
        updated_at=pg_catalog.now()
  where game_private.rooms.room_code=excluded.room_code
    and (
      game_private.rooms.state_version=excluded.state_version-1
      or (game_private.rooms.state_version=excluded.state_version
          and game_private.rooms.room_state=excluded.room_state
          and game_private.rooms.host_user_id=excluded.host_user_id)
    );
  if not found then
    raise exception 'Room identity or state version conflict' using errcode='40001';
  end if;

  delete from game_private.room_members where room_id=p_room_id;
  insert into game_private.room_members(
    room_id,user_id,display_name,seat,ready,connected,
    disconnected_at,reconnect_expires_at,joined_at
  )
  select p_room_id,m.user_id,m.display_name,m.seat,
         coalesce(m.ready,false),coalesce(m.connected,false),
         m.disconnected_at,m.reconnect_expires_at,
         coalesce(m.joined_at,pg_catalog.now())
  from pg_catalog.jsonb_to_recordset(p_members) as m(
    user_id uuid,display_name text,seat smallint,ready boolean,connected boolean,
    disconnected_at timestamptz,reconnect_expires_at timestamptz,joined_at timestamptz
  );
  return pg_catalog.jsonb_build_object(
    'ok',true,'room_id',p_room_id,'member_count',member_count,'state_version',p_state_version
  );
end;
$$;