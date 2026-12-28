create table if not exists game_private.host_lease (
  id smallint primary key check (id=1),
  lease_owner text,
  lease_expires_at timestamptz,
  lease_generation bigint not null default 0 check (lease_generation>=0)
);
insert into game_private.host_lease(id) values(1) on conflict(id) do nothing;
alter table game_private.host_lease enable row level security;
drop policy if exists "Deny direct API role access" on game_private.host_lease;
create policy "Deny direct API role access" on game_private.host_lease
  for all to anon,authenticated using(false) with check(false);
revoke all on table game_private.host_lease from public,anon,authenticated;
grant select,insert,update on table game_private.host_lease to service_role;

create or replace function public.acquire_host_lease(p_lease_owner text,p_ttl_seconds integer default 30)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare generation bigint; expires_at timestamptz;
begin
  if p_lease_owner is null or pg_catalog.char_length(p_lease_owner) not between 1 and 128
     or p_ttl_seconds is null or p_ttl_seconds not between 10 and 120 then
    raise exception 'Invalid host lease request' using errcode='22023';
  end if;
  update game_private.host_lease
    set lease_generation=case
          when lease_owner=p_lease_owner and lease_expires_at>pg_catalog.now()
            then lease_generation
          else lease_generation+1
        end,
        lease_owner=p_lease_owner,
        lease_expires_at=pg_catalog.now()+pg_catalog.make_interval(secs=>p_ttl_seconds)
    where id=1
      and (lease_owner is null or lease_expires_at<=pg_catalog.now() or lease_owner=p_lease_owner)
    returning lease_generation,lease_expires_at into generation,expires_at;
  if not found then return pg_catalog.jsonb_build_object('ok',false,'code','HOST_LEASE_HELD'); end if;
  return pg_catalog.jsonb_build_object('ok',true,'leaseGeneration',generation,'expiresAt',expires_at);
end;
$$;
revoke all on function public.acquire_host_lease(text,integer) from public,anon,authenticated;
grant execute on function public.acquire_host_lease(text,integer) to service_role;

create or replace function public.renew_host_lease(p_lease_owner text,p_lease_generation bigint,p_ttl_seconds integer default 30)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
  if p_lease_owner is null or p_lease_generation is null or p_lease_generation<1
     or p_ttl_seconds is null or p_ttl_seconds not between 10 and 120 then
    raise exception 'Invalid host lease renewal' using errcode='22023';
  end if;
  update game_private.host_lease
    set lease_expires_at=pg_catalog.now()+pg_catalog.make_interval(secs=>p_ttl_seconds)
    where id=1 and lease_owner=p_lease_owner and lease_generation=p_lease_generation
      and lease_expires_at>pg_catalog.now();
  return found;
end;
$$;
revoke all on function public.renew_host_lease(text,bigint,integer) from public,anon,authenticated;
grant execute on function public.renew_host_lease(text,bigint,integer) to service_role;

create or replace function public.release_host_lease(p_lease_owner text,p_lease_generation bigint)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
  if p_lease_owner is null or p_lease_generation is null or p_lease_generation<1 then
    raise exception 'Invalid host lease release' using errcode='22023';
  end if;
  update game_private.host_lease
    set lease_owner=null,lease_expires_at=pg_catalog.now()
    where id=1 and lease_owner=p_lease_owner and lease_generation=p_lease_generation;
  return found;
end;
$$;
revoke all on function public.release_host_lease(text,bigint) from public,anon,authenticated;
grant execute on function public.release_host_lease(text,bigint) to service_role;
