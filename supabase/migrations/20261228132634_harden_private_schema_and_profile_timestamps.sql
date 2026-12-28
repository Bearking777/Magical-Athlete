create index if not exists match_results_user_idx
  on game_private.match_results (user_id, created_at desc);

create policy "Deny direct API role access"
  on game_private.rooms for all
  to anon, authenticated
  using (false)
  with check (false);
create policy "Deny direct API role access"
  on game_private.room_members for all
  to anon, authenticated
  using (false)
  with check (false);
create policy "Deny direct API role access"
  on game_private.matches for all
  to anon, authenticated
  using (false)
  with check (false);
create policy "Deny direct API role access"
  on game_private.match_events for all
  to anon, authenticated
  using (false)
  with check (false);
create policy "Deny direct API role access"
  on game_private.match_action_receipts for all
  to anon, authenticated
  using (false)
  with check (false);
create policy "Deny direct API role access"
  on game_private.match_results for all
  to anon, authenticated
  using (false)
  with check (false);

create or replace function public.set_player_profile_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

revoke all on function public.set_player_profile_updated_at() from public, anon, authenticated;

create trigger player_profiles_set_updated_at
before update on public.player_profiles
for each row execute function public.set_player_profile_updated_at();
