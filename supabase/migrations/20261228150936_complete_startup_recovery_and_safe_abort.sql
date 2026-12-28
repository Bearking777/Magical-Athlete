create or replace function public.load_recoverable_matches()
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'room', r.room_state,
        'matchId', m.id,
        'engineSnapshot', m.engine_snapshot,
        'pendingPrompt', m.pending_prompt,
        'sequence', m.action_sequence,
        'status', m.status,
        'historyComplete', not exists (
          select 1
          from game_private.match_action_receipts missing
          where missing.match_id=m.id and missing.action_payload is null
        ),
        'actionHistory', pg_catalog.jsonb_build_object(
          'version', 1,
          'nextPromptNumber', coalesce((
            select max(((pg_catalog.regexp_match(receipt.action_payload->>'turnId', '^prompt-([0-9]+)$'))[1])::integer)
            from game_private.match_action_receipts receipt
            where receipt.match_id=m.id and receipt.action_payload is not null
          ), 0) + 1,
          'actions', coalesce((
            select pg_catalog.jsonb_agg(recent.action_payload order by recent.accepted_sequence)
            from (
              select receipt.action_payload, receipt.accepted_sequence
              from game_private.match_action_receipts receipt
              where receipt.match_id=m.id and receipt.action_payload is not null
              order by receipt.accepted_sequence desc
              limit 256
            ) recent
          ), '[]'::jsonb)
        )
      )
      order by m.created_at
    ),
    '[]'::jsonb
  )
  from game_private.matches m
  join game_private.rooms r on r.id=m.room_id
  where m.status='running' and r.status='playing';
$$;

create or replace function public.abort_unrecoverable_match(p_match_id uuid,p_reason text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  target_room_id uuid;
  now_ms bigint;
begin
  if p_match_id is null or p_reason is null or pg_catalog.char_length(p_reason) not between 1 and 160 then
    raise exception 'Invalid recovery abort payload' using errcode='22023';
  end if;
  select room_id into target_room_id
  from game_private.matches
  where id=p_match_id and status='running'
  for update;
  if not found then
    return pg_catalog.jsonb_build_object('ok',false,'code','MATCH_NOT_RUNNING');
  end if;
  now_ms := (extract(epoch from pg_catalog.now()) * 1000)::bigint;
  update game_private.matches
    set status='aborted', failure_code='recovery:' || p_reason,
        completed_at=pg_catalog.now(), updated_at=pg_catalog.now()
    where id=p_match_id and status='running';
  update game_private.rooms
    set status='aborted',
        state_version=state_version+1,
        room_state=pg_catalog.jsonb_set(
          pg_catalog.jsonb_set(
            pg_catalog.jsonb_set(room_state,'{status}','"aborted"'::jsonb),
            '{stateVersion}',pg_catalog.to_jsonb(state_version+1)
          ),
          '{updatedAt}',pg_catalog.to_jsonb(now_ms)
        ),
        updated_at=pg_catalog.now()
    where id=target_room_id and status='playing';
  return pg_catalog.jsonb_build_object('ok',true,'match_id',p_match_id,'reason',p_reason);
end;
$$;

revoke all on function public.abort_unrecoverable_match(uuid,text) from public,anon,authenticated;
grant execute on function public.abort_unrecoverable_match(uuid,text) to service_role;
