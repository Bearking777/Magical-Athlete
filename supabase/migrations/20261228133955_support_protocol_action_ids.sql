alter table game_private.match_action_receipts
  alter column action_id type text using action_id::text;
alter table game_private.match_action_receipts
  add constraint match_action_receipts_action_id_length
  check (pg_catalog.char_length(action_id) between 1 and 128);

drop function public.commit_match_checkpoint(uuid,bigint,text,jsonb,jsonb,jsonb,uuid,uuid,text,jsonb);

create function public.commit_match_checkpoint(
 p_match_id uuid,p_expected_sequence bigint,p_event_type text,p_event_data jsonb,
 p_engine_snapshot jsonb,p_pending_prompt jsonb default null,p_action_id text default null,
 p_action_user_id uuid default null,p_request_hash text default null,p_action_outcome jsonb default null
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare current_sequence bigint; existing_receipt game_private.match_action_receipts%rowtype; next_sequence bigint;
begin
 if p_match_id is null or p_expected_sequence is null or p_expected_sequence < 0
    or p_event_type is null or pg_catalog.char_length(p_event_type) not between 1 and 64
    or jsonb_typeof(p_event_data) is distinct from 'object'
    or jsonb_typeof(p_engine_snapshot) is distinct from 'object' then
  raise exception 'Invalid match checkpoint payload' using errcode='22023';
 end if;
 if p_action_id is not null and (pg_catalog.char_length(p_action_id) not between 1 and 128
    or p_action_user_id is null or p_request_hash is null
    or p_request_hash !~ '^[a-f0-9]{64}$' or p_action_outcome is null) then
  raise exception 'Incomplete action receipt payload' using errcode='22023';
 end if;
 select action_sequence into current_sequence from game_private.matches
  where id=p_match_id and status='running' for update;
 if not found then raise exception 'Running match not found' using errcode='P0002'; end if;
 if p_action_id is not null then
  select * into existing_receipt from game_private.match_action_receipts
   where match_id=p_match_id and action_id=p_action_id;
  if found then
   if existing_receipt.request_hash<>p_request_hash or existing_receipt.user_id<>p_action_user_id then
    raise exception 'Action ID was reused with different content' using errcode='23505';
   end if;
   return pg_catalog.jsonb_build_object('ok',true,'duplicate',true,'sequence',existing_receipt.accepted_sequence,'outcome',existing_receipt.outcome);
  end if;
 end if;
 if current_sequence<>p_expected_sequence then
  return pg_catalog.jsonb_build_object('ok',false,'code','SEQUENCE_CONFLICT','current_sequence',current_sequence);
 end if;
 next_sequence:=current_sequence+1;
 insert into game_private.match_events(match_id,sequence,event_type,event_data)
  values(p_match_id,next_sequence,p_event_type,p_event_data);
 update game_private.matches set action_sequence=next_sequence,engine_snapshot=p_engine_snapshot,
  pending_prompt=p_pending_prompt,updated_at=pg_catalog.now() where id=p_match_id;
 if p_action_id is not null then
  insert into game_private.match_action_receipts(match_id,action_id,user_id,request_hash,accepted_sequence,outcome)
   values(p_match_id,p_action_id,p_action_user_id,p_request_hash,next_sequence,p_action_outcome);
 end if;
 return pg_catalog.jsonb_build_object('ok',true,'duplicate',false,'sequence',next_sequence);
end; $$;
revoke all on function public.commit_match_checkpoint(uuid,bigint,text,jsonb,jsonb,jsonb,text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.commit_match_checkpoint(uuid,bigint,text,jsonb,jsonb,jsonb,text,uuid,text,jsonb) to service_role;