create or replace function public.get_player_leaderboard(p_limit integer default 50)
returns table(
  leaderboard_rank bigint,
  display_name text,
  matches_played bigint,
  wins bigint,
  total_points bigint,
  average_rank numeric
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'Leaderboard limit must be between 1 and 100' using errcode='22023';
  end if;
  return query
    with totals as (
      select
        profile.user_id,
        profile.display_name,
        pg_catalog.count(result.match_id)::bigint as played,
        pg_catalog.count(*) filter (where result.rank=1)::bigint as won,
        coalesce(pg_catalog.sum(result.points),0)::bigint as points,
        coalesce(pg_catalog.round(pg_catalog.avg(result.rank),2),0)::numeric as avg_rank
      from public.player_profiles profile
      join game_private.match_results result on result.user_id=profile.user_id
      group by profile.user_id, profile.display_name
    ),
    ranked as (
      select
        pg_catalog.dense_rank() over (
          order by totals.won desc, totals.points desc, totals.played desc
        ) as position,
        totals.display_name,
        totals.played,
        totals.won,
        totals.points,
        totals.avg_rank
      from totals
    )
    select ranked.position, ranked.display_name, ranked.played,
           ranked.won, ranked.points, ranked.avg_rank
    from ranked
    order by ranked.position, ranked.display_name
    limit p_limit;
end;
$$;
