alter table game_private.player_leaderboard_map
  alter column leaderboard_id set default gen_random_uuid();

alter table game_private.player_leaderboard_map
  drop constraint if exists player_leaderboard_map_leaderboard_id_fkey;

alter table game_private.player_leaderboard_map
  add constraint player_leaderboard_map_leaderboard_id_fkey
  foreign key (leaderboard_id)
  references public.leaderboard_entries(leaderboard_id)
  on delete cascade
  deferrable initially deferred;
