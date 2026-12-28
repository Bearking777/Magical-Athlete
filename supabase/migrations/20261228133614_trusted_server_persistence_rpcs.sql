create or replace function public.persist_room_state(p_room_id uuid,p_room_code text,p_host_user_id uuid,p_status text,p_room_state jsonb,p_state_version bigint,p_members jsonb) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare member_count integer;
begin
 if p_room_code !~ '^[A-HJ-NP-Z2-9]{6}$' or p_status not in ('waiting','playing','finished','closed','aborted') or p_state_version < 1 or jsonb_typeof(p_room_state) <> 'object' or jsonb_typeof(p_members) <> 'array' then raise exception 'Invalid room persistence payload' using errcode='22023'; end if;
 select count(*) into member_count from pg_catalog.jsonb_array_elements(p_members);
 if member_count > 4 then raise exception 'A room cannot contain more than four members' using errcode='22023'; end if;
 insert into game_private.rooms(id,room_code,host_user_id,status,room_state,state_version,updated_at) values(p_room_id,p_room_code,p_host_user_id,p_status,p_room_state,p_state_version,pg_catalog.now())
 on conflict(id) do update set status=excluded.status,room_state=excluded.room_state,state_version=excluded.state_version,updated_at=pg_catalog.now()
 where game_private.rooms.host_user_id=excluded.host_user_id and game_private.rooms.room_code=excluded.room_code;
 if not found then raise exception 'Room identity conflict' using errcode='23505'; end if;
 delete from game_private.room_members where room_id=p_room_id;
 insert into game_private.room_members(room_id,user_id,display_name,seat,ready,connected,disconnected_at,reconnect_expires_at,joined_at)
 select p_room_id,m.user_id,m.display_name,m.seat,coalesce(m.ready,false),coalesce(m.connected,false),m.disconnected_at,m.reconnect_expires_at,coalesce(m.joined_at,pg_catalog.now())
 from pg_catalog.jsonb_to_recordset(p_members) as m(user_id uuid,display_name text,seat smallint,ready boolean,connected boolean,disconnected_at timestamptz,reconnect_expires_at timestamptz,joined_at timestamptz);
 return pg_catalog.jsonb_build_object('ok',true,'room_id',p_room_id,'member_count',member_count);
end; $$;

create or replace function public.create_match_record(p_room_id uuid,p_engine_state_version integer default 1) returns uuid language plpgsql security invoker set search_path = '' as $$
declare new_match_id uuid;
begin
 if p_engine_state_version < 1 then raise exception 'Invalid engine state version' using errcode='22023'; end if;
 insert into game_private.matches(room_id,engine_state_version,status) values(p_room_id,p_engine_state_version,'running') returning id into new_match_id;
 update game_private.rooms set status='playing',started_at=coalesce(started_at,pg_catalog.now()),updated_at=pg_catalog.now() where id=p_room_id;
 return new_match_id;
end; $$;

create or replace function public.set_match_pending_prompt(p_match_id uuid,p_pending_prompt jsonb) returns boolean language plpgsql security invoker set search_path = '' as $$
begin
 update game_private.matches set pending_prompt=p_pending_prompt,updated_at=pg_catalog.now() where id=p_match_id and status='running';
 return found;
end; $$;

create or replace function public.commit_match_checkpoint(p_match_id uuid,p_expected_sequence bigint,p_event_type text,p_event_data jsonb,p_engine_snapshot jsonb,p_pending_prompt jsonb default null,p_action_id uuid default null,p_action_user_id uuid default null,p_request_hash text default null,p_action_outcome jsonb default null) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare current_sequence bigint; existing_receipt game_private.match_action_receipts%rowtype; next_sequence bigint;
begin
 if p_event_type is null or pg_catalog.char_length(p_event_type) not between 1 and 64 or jsonb_typeof(p_event_data) <> 'object' or jsonb_typeof(p_engine_snapshot) <> 'object' or p_expected_sequence < 0 then raise exception 'Invalid match checkpoint payload' using errcode='22023'; end if;
 if p_action_id is not null and (p_action_user_id is null or p_request_hash !~ '^[a-f0-9]{64}$' or p_action_outcome is null) then raise exception 'Incomplete action receipt payload' using errcode='22023'; end if;
 select action_sequence into current_sequence from game_private.matches where id=p_match_id and status='running' for update;
 if not found then raise exception 'Running match not found' using errcode='P0002'; end if;
 if p_action_id is not null then
  select * into existing_receipt from game_private.match_action_receipts where match_id=p_match_id and action_id=p_action_id;
  if found then
   if existing_receipt.request_hash<>p_request_hash or existing_receipt.user_id<>p_action_user_id then raise exception 'Action ID was reused with different content' using errcode='23505'; end if;
   return pg_catalog.jsonb_build_object('ok',true,'duplicate',true,'sequence',existing_receipt.accepted_sequence,'outcome',existing_receipt.outcome);
  end if;
 end if;
 if current_sequence<>p_expected_sequence then return pg_catalog.jsonb_build_object('ok',false,'code','SEQUENCE_CONFLICT','current_sequence',current_sequence); end if;
 next_sequence:=current_sequence+1;
 insert into game_private.match_events(match_id,sequence,event_type,event_data) values(p_match_id,next_sequence,p_event_type,p_event_data);
 update game_private.matches set action_sequence=next_sequence,engine_snapshot=p_engine_snapshot,pending_prompt=p_pending_prompt,updated_at=pg_catalog.now() where id=p_match_id;
 if p_action_id is not null then
  insert into game_private.match_action_receipts(match_id,action_id,user_id,request_hash,accepted_sequence,outcome) values(p_match_id,p_action_id,p_action_user_id,p_request_hash,next_sequence,p_action_outcome);
 end if;
 return pg_catalog.jsonb_build_object('ok',true,'duplicate',false,'sequence',next_sequence);
end; $$;

revoke all on function public.persist_room_state(uuid,text,uuid,text,jsonb,bigint,jsonb) from public,anon,authenticated;
revoke all on function public.create_match_record(uuid,integer) from public,anon,authenticated;
revoke all on function public.set_match_pending_prompt(uuid,jsonb) from public,anon,authenticated;
revoke all on function public.commit_match_checkpoint(uuid,bigint,text,jsonb,jsonb,jsonb,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.persist_room_state(uuid,text,uuid,text,jsonb,bigint,jsonb) to service_role;
grant execute on function public.create_match_record(uuid,integer) to service_role;
grant execute on function public.set_match_pending_prompt(uuid,jsonb) to service_role;
grant execute on function public.commit_match_checkpoint(uuid,bigint,text,jsonb,jsonb,jsonb,uuid,uuid,text,jsonb) to service_role;
