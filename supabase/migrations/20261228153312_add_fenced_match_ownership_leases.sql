alter table game_private.matches
  add column if not exists lease_owner text,
  add column if not exists lease_expires_at timestamptz,
  add column if not exists lease_generation bigint not null default 0;
alter table game_private.matches
  drop constraint if exists matches_lease_generation_nonnegative;
alter table game_private.matches
  add constraint matches_lease_generation_nonnegative check (lease_generation >= 0);

drop function if exists public.start_match_record_atomic(uuid,text,uuid,jsonb,bigint,jsonb,integer);
drop function if exists public.set_match_pending_prompt(uuid,jsonb);
drop function if exists public.commit_match_checkpoint(uuid,bigint,text,jsonb,jsonb,jsonb,text,uuid,text,jsonb,jsonb);
drop function if exists public.finish_match_record_atomic(uuid,jsonb,bigint,jsonb);
drop function if exists public.abort_unrecoverable_match(uuid,text);

CREATE OR REPLACE FUNCTION public.acquire_match_lease(p_match_id uuid, p_lease_owner text, p_ttl_seconds integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare acquired_generation bigint; acquired_expiry timestamptz;
begin
  if p_match_id is null or p_lease_owner is null
     or pg_catalog.char_length(p_lease_owner) not between 1 and 128
     or p_ttl_seconds is null or p_ttl_seconds not between 10 and 120 then
    raise exception 'Invalid match lease request' using errcode='22023';
  end if;
  update game_private.matches
    set lease_generation=case
          when lease_owner=p_lease_owner and lease_expires_at>pg_catalog.now()
            then lease_generation
          else lease_generation+1
        end,
        lease_owner=p_lease_owner,
        lease_expires_at=pg_catalog.now()+pg_catalog.make_interval(secs=>p_ttl_seconds),
        updated_at=pg_catalog.now()
    where id=p_match_id and status='running'
      and (lease_owner is null or lease_expires_at<=pg_catalog.now() or lease_owner=p_lease_owner)
    returning lease_generation,lease_expires_at
      into acquired_generation,acquired_expiry;
  if not found then
    return pg_catalog.jsonb_build_object('ok',false,'code','LEASE_HELD');
  end if;
  return pg_catalog.jsonb_build_object(
    'ok',true,'leaseGeneration',acquired_generation,'expiresAt',acquired_expiry
  );
end;
$function$


CREATE OR REPLACE FUNCTION public.renew_match_lease(p_match_id uuid, p_lease_owner text, p_lease_generation bigint, p_ttl_seconds integer DEFAULT 30)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if p_match_id is null or p_lease_owner is null or p_lease_generation is null
     or p_lease_generation < 1 or p_ttl_seconds is null or p_ttl_seconds not between 10 and 120 then
    raise exception 'Invalid match lease renewal' using errcode='22023';
  end if;
  update game_private.matches
    set lease_expires_at=pg_catalog.now()+pg_catalog.make_interval(secs=>p_ttl_seconds),
        updated_at=pg_catalog.now()
    where id=p_match_id and status='running'
      and lease_owner=p_lease_owner and lease_generation=p_lease_generation
      and lease_expires_at>pg_catalog.now();
  return found;
end;
$function$


CREATE OR REPLACE FUNCTION public.release_match_lease(p_match_id uuid, p_lease_owner text, p_lease_generation bigint)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if p_match_id is null or p_lease_owner is null or p_lease_generation is null or p_lease_generation < 1 then
    raise exception 'Invalid match lease release' using errcode='22023';
  end if;
  update game_private.matches
    set lease_owner=null,lease_expires_at=pg_catalog.now(),updated_at=pg_catalog.now()
    where id=p_match_id and status='running'
      and lease_owner=p_lease_owner and lease_generation=p_lease_generation;
  return found;
end;
$function$


CREATE OR REPLACE FUNCTION public.start_match_record_atomic(p_room_id uuid, p_room_code text, p_host_user_id uuid, p_room_state jsonb, p_state_version bigint, p_members jsonb, p_engine_state_version integer DEFAULT 1, p_lease_owner text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare new_match_id uuid;
begin
  if p_room_id is null or p_host_user_id is null
     or p_room_code !~ '^[A-HJ-NP-Z2-9]{6}$'
     or jsonb_typeof(p_room_state) is distinct from 'object'
     or jsonb_typeof(p_members) is distinct from 'array'
     or p_state_version is null or p_state_version < 2
     or p_engine_state_version is null or p_engine_state_version < 1
     or p_lease_owner is null or pg_catalog.char_length(p_lease_owner) not between 1 and 128 then
    raise exception 'Invalid atomic match start payload' using errcode='22023';
  end if;
  perform public.persist_room_state(
    p_room_id,p_room_code,p_host_user_id,'playing',p_room_state,p_state_version,p_members
  );
  insert into game_private.matches(
    room_id,engine_state_version,status,lease_owner,lease_expires_at,lease_generation
  ) values (
    p_room_id,p_engine_state_version,'running',p_lease_owner,
    pg_catalog.now()+interval '30 seconds',1
  ) returning id into new_match_id;
  update game_private.rooms
    set started_at=coalesce(started_at,pg_catalog.now()),updated_at=pg_catalog.now()
    where id=p_room_id;
  return new_match_id;
end;
$function$


CREATE OR REPLACE FUNCTION public.set_match_pending_prompt(p_match_id uuid, p_pending_prompt jsonb, p_lease_owner text, p_lease_generation bigint)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if p_match_id is null or p_lease_owner is null or p_lease_generation is null or p_lease_generation < 1 then
    raise exception 'Invalid pending prompt lease' using errcode='22023';
  end if;
  update game_private.matches
    set pending_prompt=p_pending_prompt,updated_at=pg_catalog.now()
    where id=p_match_id and status='running' and lease_owner=p_lease_owner
      and lease_generation=p_lease_generation and lease_expires_at>pg_catalog.now();
  return found;
end;
$function$


CREATE OR REPLACE FUNCTION public.commit_match_checkpoint(p_match_id uuid, p_expected_sequence bigint, p_event_type text, p_event_data jsonb, p_engine_snapshot jsonb, p_pending_prompt jsonb DEFAULT NULL::jsonb, p_action_id text DEFAULT NULL::text, p_action_user_id uuid DEFAULT NULL::uuid, p_request_hash text DEFAULT NULL::text, p_action_outcome jsonb DEFAULT NULL::jsonb, p_action_payload jsonb DEFAULT NULL::jsonb, p_lease_owner text DEFAULT NULL::text, p_lease_generation bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 current_sequence bigint; existing_receipt game_private.match_action_receipts%rowtype;
 next_sequence bigint; current_owner text; current_generation bigint; current_expiry timestamptz;
begin
 if p_match_id is null or p_expected_sequence is null or p_expected_sequence < 0
    or p_event_type is null or pg_catalog.char_length(p_event_type) not between 1 and 64
    or jsonb_typeof(p_event_data) is distinct from 'object'
    or jsonb_typeof(p_engine_snapshot) is distinct from 'object'
    or p_lease_owner is null or p_lease_generation is null or p_lease_generation < 1 then
  raise exception 'Invalid match checkpoint payload' using errcode='22023';
 end if;
 if p_action_id is not null and (
    pg_catalog.char_length(p_action_id) not between 1 and 128
    or p_action_user_id is null or p_request_hash is null
    or p_request_hash !~ '^[a-f0-9]{64}$' or p_action_outcome is null
    or jsonb_typeof(p_action_payload) is distinct from 'object'
    or p_action_payload->>'actionId' is distinct from p_action_id
    or p_action_payload->>'playerId' is distinct from p_action_user_id::text
 ) then
  raise exception 'Incomplete action receipt payload' using errcode='22023';
 end if;
 select action_sequence,lease_owner,lease_generation,lease_expires_at
   into current_sequence,current_owner,current_generation,current_expiry
 from game_private.matches where id=p_match_id and status='running' for update;
 if not found then raise exception 'Running match not found' using errcode='P0002'; end if;
 if current_owner is distinct from p_lease_owner or current_generation is distinct from p_lease_generation
    or current_expiry is null or current_expiry<=pg_catalog.now() then
  return pg_catalog.jsonb_build_object('ok',false,'code','LEASE_LOST');
 end if;
 if p_action_id is not null then
  select * into existing_receipt from game_private.match_action_receipts
   where match_id=p_match_id and action_id=p_action_id;
  if found then
   if existing_receipt.request_hash<>p_request_hash or existing_receipt.user_id<>p_action_user_id then
    raise exception 'Action ID was reused with different content' using errcode='23505';
   end if;
   return pg_catalog.jsonb_build_object('ok',true,'duplicate',true,
    'sequence',existing_receipt.accepted_sequence,'outcome',existing_receipt.outcome);
  end if;
 end if;
 if current_sequence<>p_expected_sequence then
  return pg_catalog.jsonb_build_object('ok',false,'code','SEQUENCE_CONFLICT','current_sequence',current_sequence);
 end if;
 next_sequence:=current_sequence+1;
 insert into game_private.match_events(match_id,sequence,event_type,event_data)
  values(p_match_id,next_sequence,p_event_type,p_event_data);
 update game_private.matches set action_sequence=next_sequence,
  engine_snapshot=p_engine_snapshot,pending_prompt=p_pending_prompt,updated_at=pg_catalog.now()
  where id=p_match_id;
 if p_action_id is not null then
  insert into game_private.match_action_receipts(
   match_id,action_id,user_id,request_hash,accepted_sequence,outcome,action_payload
  ) values(p_match_id,p_action_id,p_action_user_id,p_request_hash,next_sequence,p_action_outcome,p_action_payload);
 end if;
 return pg_catalog.jsonb_build_object('ok',true,'duplicate',false,'sequence',next_sequence);
end;
$function$


CREATE OR REPLACE FUNCTION public.finish_match_record_atomic(p_match_id uuid, p_room_state jsonb, p_state_version bigint, p_standings jsonb, p_lease_owner text, p_lease_generation bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare target_room_id uuid; result_count integer;
begin
 if p_match_id is null or jsonb_typeof(p_room_state) is distinct from 'object'
    or jsonb_typeof(p_standings) is distinct from 'array'
    or p_state_version is null or p_state_version < 2
    or p_lease_owner is null or p_lease_generation is null or p_lease_generation < 1 then
  raise exception 'Invalid match completion payload' using errcode='22023';
 end if;
 select room_id into target_room_id from game_private.matches
  where id=p_match_id and status='running' and lease_owner=p_lease_owner
   and lease_generation=p_lease_generation and lease_expires_at>pg_catalog.now()
  for update;
 if not found then raise exception 'Match lease lost before completion' using errcode='40001'; end if;
 update game_private.rooms set status='finished',room_state=p_room_state,state_version=p_state_version,
  updated_at=pg_catalog.now(),finished_at=pg_catalog.now()
  where id=target_room_id and state_version=p_state_version-1 and status='playing';
 if not found then raise exception 'Room state version conflict during match completion' using errcode='40001'; end if;
 update game_private.matches set status='completed',standings=p_standings,
  completed_at=pg_catalog.now(),updated_at=pg_catalog.now(),lease_owner=null,lease_expires_at=pg_catalog.now()
  where id=p_match_id;
 insert into game_private.match_results(match_id,user_id,seat,rank,points)
 select p_match_id,rm.user_id,rm.seat,standing.ordinality::smallint,
  greatest(0,coalesce((standing.value->>'score')::integer,0))
 from pg_catalog.jsonb_array_elements(p_standings) with ordinality as standing(value,ordinality)
 join game_private.room_members rm on rm.room_id=target_room_id and rm.seat=(standing.value->>'player')::smallint
 where standing.ordinality<=4
 on conflict(match_id,user_id) do update set seat=excluded.seat,rank=excluded.rank,points=excluded.points;
 get diagnostics result_count=row_count;
 return pg_catalog.jsonb_build_object('ok',true,'match_id',p_match_id,'result_count',result_count);
end;
$function$


CREATE OR REPLACE FUNCTION public.load_recoverable_matches()
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select coalesce(pg_catalog.jsonb_agg(
  pg_catalog.jsonb_build_object(
   'room',r.room_state,'matchId',m.id,'engineSnapshot',m.engine_snapshot,
   'pendingPrompt',m.pending_prompt,'sequence',m.action_sequence,'status',m.status,
   'leaseOwner',m.lease_owner,'leaseExpiresAt',m.lease_expires_at,'leaseGeneration',m.lease_generation,
   'historyComplete',not exists(
    select 1 from game_private.match_action_receipts missing
    where missing.match_id=m.id and missing.action_payload is null
   ),
   'actionHistory',pg_catalog.jsonb_build_object(
    'version',1,
    'nextPromptNumber',coalesce((
     select max(((pg_catalog.regexp_match(receipt.action_payload->>'turnId','^prompt-([0-9]+)$'))[1])::integer)
     from game_private.match_action_receipts receipt
     where receipt.match_id=m.id and receipt.action_payload is not null
    ),0)+1,
    'actions',coalesce((
     select pg_catalog.jsonb_agg(recent.action_payload order by recent.accepted_sequence)
     from (
      select receipt.action_payload,receipt.accepted_sequence
      from game_private.match_action_receipts receipt
      where receipt.match_id=m.id and receipt.action_payload is not null
      order by receipt.accepted_sequence desc limit 256
     ) recent
    ),'[]'::jsonb)
   )
  ) order by m.created_at
 ),'[]'::jsonb)
 from game_private.matches m join game_private.rooms r on r.id=m.room_id
 where m.status='running' and r.status='playing';
$function$


CREATE OR REPLACE FUNCTION public.abort_unrecoverable_match(p_match_id uuid, p_reason text, p_lease_owner text, p_lease_generation bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare target_room_id uuid; now_ms bigint;
begin
 if p_match_id is null or p_reason is null or pg_catalog.char_length(p_reason) not between 1 and 160
    or p_lease_owner is null or p_lease_generation is null or p_lease_generation < 1 then
  raise exception 'Invalid recovery abort payload' using errcode='22023';
 end if;
 select room_id into target_room_id from game_private.matches
  where id=p_match_id and status='running' and lease_owner=p_lease_owner
   and lease_generation=p_lease_generation and lease_expires_at>pg_catalog.now()
  for update;
 if not found then return pg_catalog.jsonb_build_object('ok',false,'code','LEASE_LOST'); end if;
 now_ms:=(extract(epoch from pg_catalog.now())*1000)::bigint;
 update game_private.matches set status='aborted',failure_code='recovery:'||p_reason,
  completed_at=pg_catalog.now(),updated_at=pg_catalog.now(),lease_owner=null,lease_expires_at=pg_catalog.now()
  where id=p_match_id;
 update game_private.rooms set status='aborted',state_version=state_version+1,
  room_state=pg_catalog.jsonb_set(
   pg_catalog.jsonb_set(pg_catalog.jsonb_set(room_state,'{status}','"aborted"'::jsonb),
    '{stateVersion}',pg_catalog.to_jsonb(state_version+1)),
   '{updatedAt}',pg_catalog.to_jsonb(now_ms)
  ),updated_at=pg_catalog.now()
  where id=target_room_id and status='playing';
 return pg_catalog.jsonb_build_object('ok',true,'match_id',p_match_id,'reason',p_reason);
end;
$function$


revoke all on function public.start_match_record_atomic(uuid,text,uuid,jsonb,bigint,jsonb,integer,text) from public,anon,authenticated;
grant execute on function public.start_match_record_atomic(uuid,text,uuid,jsonb,bigint,jsonb,integer,text) to service_role;
revoke all on function public.acquire_match_lease(uuid,text,integer) from public,anon,authenticated;
grant execute on function public.acquire_match_lease(uuid,text,integer) to service_role;
revoke all on function public.renew_match_lease(uuid,text,bigint,integer) from public,anon,authenticated;
grant execute on function public.renew_match_lease(uuid,text,bigint,integer) to service_role;
revoke all on function public.release_match_lease(uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.release_match_lease(uuid,text,bigint) to service_role;
revoke all on function public.set_match_pending_prompt(uuid,jsonb,text,bigint) from public,anon,authenticated;
grant execute on function public.set_match_pending_prompt(uuid,jsonb,text,bigint) to service_role;
revoke all on function public.commit_match_checkpoint(uuid,bigint,text,jsonb,jsonb,jsonb,text,uuid,text,jsonb,jsonb,text,bigint) from public,anon,authenticated;
grant execute on function public.commit_match_checkpoint(uuid,bigint,text,jsonb,jsonb,jsonb,text,uuid,text,jsonb,jsonb,text,bigint) to service_role;
revoke all on function public.finish_match_record_atomic(uuid,jsonb,bigint,jsonb,text,bigint) from public,anon,authenticated;
grant execute on function public.finish_match_record_atomic(uuid,jsonb,bigint,jsonb,text,bigint) to service_role;
revoke all on function public.load_recoverable_matches() from public,anon,authenticated;
grant execute on function public.load_recoverable_matches() to service_role;
revoke all on function public.abort_unrecoverable_match(uuid,text,text,bigint) from public,anon,authenticated;
grant execute on function public.abort_unrecoverable_match(uuid,text,text,bigint) to service_role;
