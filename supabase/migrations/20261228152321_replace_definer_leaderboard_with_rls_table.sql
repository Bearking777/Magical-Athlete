drop view if exists public.player_leaderboard;

create table if not exists public.leaderboard_entries (
  leaderboard_id uuid primary key default gen_random_uuid(),
  display_name text not null check (pg_catalog.char_length(display_name) between 1 and 24),
  matches_played bigint not null default 0 check (matches_played >= 0),
  wins bigint not null default 0 check (wins >= 0 and wins <= matches_played),
  total_points bigint not null default 0 check (total_points >= 0),
  average_rank numeric(5,2) not null default 0 check (average_rank between 0 and 4),
  updated_at timestamptz not null default now()
);

create index if not exists leaderboard_entries_order_idx
  on public.leaderboard_entries(wins desc,total_points desc,matches_played desc,display_name asc);

alter table public.leaderboard_entries enable row level security;
drop policy if exists "Leaderboard is readable by signed-in players" on public.leaderboard_entries;
create policy "Leaderboard is readable by signed-in players"
  on public.leaderboard_entries for select to authenticated using (true);
revoke all on table public.leaderboard_entries from public, anon, authenticated;
grant select on table public.leaderboard_entries to authenticated;
grant select, insert, update on table public.leaderboard_entries to service_role;

create table if not exists game_private.player_leaderboard_map (
  user_id uuid primary key references auth.users(id) on delete cascade,
  leaderboard_id uuid not null unique references public.leaderboard_entries(leaderboard_id) on delete cascade,
  rank_total bigint not null default 0 check (rank_total >= 0)
);
alter table game_private.player_leaderboard_map enable row level security;
drop policy if exists "Deny direct API role access" on game_private.player_leaderboard_map;
create policy "Deny direct API role access"
  on game_private.player_leaderboard_map for all to anon, authenticated
  using (false) with check (false);
revoke all on table game_private.player_leaderboard_map from public, anon, authenticated;
grant select, insert, update on table game_private.player_leaderboard_map to service_role;

create or replace function game_private.sync_player_leaderboard_result()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  profile_name text;
  target_leaderboard_id uuid;
  updated_rank_total bigint;
begin
  select display_name into profile_name
  from public.player_profiles
  where user_id=new.user_id;
  if profile_name is null then
    return new;
  end if;

  insert into game_private.player_leaderboard_map(user_id)
    values(new.user_id)
    on conflict(user_id) do nothing;

  select leaderboard_id,rank_total
    into target_leaderboard_id,updated_rank_total
  from game_private.player_leaderboard_map
  where user_id=new.user_id
  for update;

  updated_rank_total:=updated_rank_total+new.rank;
  update game_private.player_leaderboard_map
    set rank_total=updated_rank_total
    where user_id=new.user_id;

  insert into public.leaderboard_entries(
    leaderboard_id,display_name,matches_played,wins,total_points,average_rank,updated_at
  ) values (
    target_leaderboard_id,profile_name,1,
    case when new.rank=1 then 1 else 0 end,
    new.points,updated_rank_total::numeric,pg_catalog.now()
  )
  on conflict(leaderboard_id) do update set
    display_name=excluded.display_name,
    matches_played=public.leaderboard_entries.matches_played+1,
    wins=public.leaderboard_entries.wins+excluded.wins,
    total_points=public.leaderboard_entries.total_points+excluded.total_points,
    average_rank=pg_catalog.round(
      updated_rank_total::numeric/(public.leaderboard_entries.matches_played+1),2
    ),
    updated_at=pg_catalog.now();

  return new;
end;
$$;

drop trigger if exists sync_player_leaderboard_result on game_private.match_results;
create trigger sync_player_leaderboard_result
  after insert on game_private.match_results
  for each row execute function game_private.sync_player_leaderboard_result();
revoke all on function game_private.sync_player_leaderboard_result() from public, anon, authenticated;
grant execute on function game_private.sync_player_leaderboard_result() to service_role;

drop function if exists public.get_player_leaderboard(integer);
