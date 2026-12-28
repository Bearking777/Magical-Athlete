drop function if exists public.get_player_leaderboard(integer);

create or replace view public.player_leaderboard
with (security_barrier = true)
as
with totals as (
  select
    profile.user_id,
    profile.display_name,
    pg_catalog.count(result.match_id)::bigint as matches_played,
    pg_catalog.count(*) filter (where result.rank=1)::bigint as wins,
    coalesce(pg_catalog.sum(result.points),0)::bigint as total_points,
    coalesce(pg_catalog.round(pg_catalog.avg(result.rank),2),0)::numeric as average_rank
  from public.player_profiles profile
  join game_private.match_results result on result.user_id=profile.user_id
  group by profile.user_id, profile.display_name
),
ranked as (
  select
    pg_catalog.dense_rank() over (
      order by totals.wins desc, totals.total_points desc, totals.matches_played desc
    ) as leaderboard_rank,
    totals.display_name,
    totals.matches_played,
    totals.wins,
    totals.total_points,
    totals.average_rank
  from totals
)
select leaderboard_rank, display_name, matches_played, wins, total_points, average_rank
from ranked;

revoke all on public.player_leaderboard from public, anon;
grant select on public.player_leaderboard to authenticated;

drop policy if exists "Players can read their own match results" on game_private.match_results;
create policy "Players can read their own match results"
  on game_private.match_results
  for select to authenticated
  using ((select auth.uid()) = user_id);

grant usage on schema game_private to authenticated;
revoke all on table game_private.match_results from public, anon;
grant select on table game_private.match_results to authenticated;

create or replace function public.get_my_player_stats()
returns table(
  matches_played bigint,
  wins bigint,
  total_points bigint,
  average_rank numeric
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    pg_catalog.count(*)::bigint,
    pg_catalog.count(*) filter (where result.rank=1)::bigint,
    coalesce(pg_catalog.sum(result.points),0)::bigint,
    coalesce(pg_catalog.round(pg_catalog.avg(result.rank),2),0)::numeric
  from game_private.match_results result
  where result.user_id = (select auth.uid())
    and (select auth.uid()) is not null;
$$;

revoke all on function public.get_my_player_stats() from public, anon;
grant execute on function public.get_my_player_stats() to authenticated;
