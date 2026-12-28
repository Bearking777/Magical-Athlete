create extension if not exists pgcrypto;

create table if not exists public.player_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 24),
  avatar_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.player_profiles enable row level security;

create policy "Profiles are readable by signed-in players"
  on public.player_profiles for select
  to authenticated
  using (true);

create policy "Players can create their own profile"
  on public.player_profiles for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Players can update their own profile"
  on public.player_profiles for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select on public.player_profiles to authenticated;
grant insert (user_id, display_name, avatar_path)
  on public.player_profiles to authenticated;
grant update (display_name, avatar_path)
  on public.player_profiles to authenticated;

create schema if not exists game_private;
revoke all on schema game_private from public, anon, authenticated;
grant usage on schema game_private to service_role;

create table game_private.rooms (
  id uuid primary key default gen_random_uuid(),
  room_code varchar(6) not null unique
    check (room_code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  host_user_id uuid not null references auth.users(id),
  status text not null default 'waiting'
    check (status in ('waiting', 'playing', 'finished', 'closed', 'aborted')),
  room_state jsonb not null,
  state_version bigint not null default 1 check (state_version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create index rooms_status_updated_idx
  on game_private.rooms (status, updated_at desc);
create index rooms_host_user_idx
  on game_private.rooms (host_user_id, created_at desc);

create table game_private.room_members (
  room_id uuid not null references game_private.rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 24),
  seat smallint not null check (seat between 0 and 3),
  ready boolean not null default false,
  connected boolean not null default false,
  disconnected_at timestamptz,
  reconnect_expires_at timestamptz,
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id),
  unique (room_id, seat)
);

create index room_members_user_idx
  on game_private.room_members (user_id, joined_at desc);

create table game_private.matches (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null unique references game_private.rooms(id) on delete restrict,
  status text not null default 'created'
    check (status in ('created', 'running', 'completed', 'failed', 'aborted')),
  engine_state_version integer not null default 1 check (engine_state_version > 0),
  engine_snapshot jsonb,
  pending_prompt jsonb,
  action_sequence bigint not null default 0 check (action_sequence >= 0),
  standings jsonb,
  failure_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

create index matches_status_updated_idx
  on game_private.matches (status, updated_at desc);

create table game_private.match_events (
  match_id uuid not null references game_private.matches(id) on delete cascade,
  sequence bigint not null check (sequence > 0),
  event_type text not null check (char_length(event_type) between 1 and 64),
  event_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (match_id, sequence)
);

create table game_private.match_action_receipts (
  match_id uuid not null references game_private.matches(id) on delete cascade,
  action_id uuid not null,
  user_id uuid not null references auth.users(id),
  request_hash text not null check (request_hash ~ '^[a-f0-9]{64}$'),
  accepted_sequence bigint,
  outcome jsonb not null,
  created_at timestamptz not null default now(),
  primary key (match_id, action_id)
);

create index match_action_receipts_user_idx
  on game_private.match_action_receipts (user_id, created_at desc);

create table game_private.match_results (
  match_id uuid not null references game_private.matches(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  seat smallint not null check (seat between 0 and 3),
  rank smallint not null check (rank between 1 and 4),
  points integer not null check (points >= 0),
  created_at timestamptz not null default now(),
  primary key (match_id, user_id),
  unique (match_id, seat)
);

alter table game_private.rooms enable row level security;
alter table game_private.room_members enable row level security;
alter table game_private.matches enable row level security;
alter table game_private.match_events enable row level security;
alter table game_private.match_action_receipts enable row level security;
alter table game_private.match_results enable row level security;

revoke all on all tables in schema game_private from public, anon, authenticated;
grant all on all tables in schema game_private to service_role;
alter default privileges in schema game_private
  grant all on tables to service_role;
