-- Competitive pool (youth plan, phase 3).
-- Pool tournaments are competitions with kind 'pool' and their settings in pool_settings (the game, singles or doubles,
-- format, race-to, entry fee and the prizes declared up front). Entries are individual (a doubles entry names the
-- partner). Matches are races to N frames, in a tournament or a casual challenge between two players. Paid entries are
-- checked out on WaitApp with ref "pool:<entryId>", exactly like golf days. Stakes (phase 6) are not part of this.

insert into sports (name, formats) values ('pool', array['8-ball', '9-ball', '10-ball', 'blackball', 'snooker', 'billiards'])
on conflict (name) do update set formats = excluded.formats;

alter table competitions drop constraint if exists competitions_kind_check;
alter table competitions add constraint competitions_kind_check check (kind in ('tournament', 'league', 'race', 'golf_day', 'pool'));
alter table competitions add column if not exists pool_settings jsonb;

create table if not exists pool_entries (
  id uuid primary key default gen_random_uuid(),
  competition_id uuid not null references competitions (id) on delete cascade,
  user_id uuid references profiles (id) on delete set null,
  guest_email text,
  source text not null default 'chabuka' check (source in ('chabuka', 'waitapp')),
  player_name text not null check (char_length(player_name) between 2 and 80),
  partner_name text check (partner_name is null or char_length(partner_name) between 2 and 80),
  status text not null default 'confirmed' check (status in ('pending_payment', 'confirmed', 'cancelled', 'refunded')),
  seed integer,
  paid_ref text,
  ticket_ids text[] not null default '{}',
  created_at timestamptz not null default now(),
  check (user_id is not null or guest_email is not null)
);
create index if not exists pool_entries_competition_idx on pool_entries (competition_id);
create index if not exists pool_entries_user_idx on pool_entries (user_id);

create table if not exists pool_matches (
  id uuid primary key default gen_random_uuid(),
  -- A tournament match (entry_a v entry_b) or, with no competition, a casual challenge (player_a v player_b).
  competition_id uuid references competitions (id) on delete cascade,
  stage text not null default 'knockout' check (stage in ('knockout', 'league', 'group', 'casual')),
  round integer not null default 1,
  slot integer not null default 1,
  group_label text,
  entry_a uuid references pool_entries (id) on delete set null,
  entry_b uuid references pool_entries (id) on delete set null,
  player_a uuid references profiles (id) on delete set null,
  player_b uuid references profiles (id) on delete set null,
  game text not null default '8-ball',
  race_to integer not null default 3 check (race_to between 1 and 25),
  frames_a integer not null default 0 check (frames_a >= 0),
  frames_b integer not null default 0 check (frames_b >= 0),
  winner_side text check (winner_side in ('a', 'b')),
  status text not null default 'scheduled'
    check (status in ('proposed', 'scheduled', 'awaiting_confirmation', 'finished', 'disputed', 'declined', 'cancelled')),
  reported_by uuid references profiles (id) on delete set null,
  reported_at timestamptz,
  confirmed_by uuid references profiles (id) on delete set null,
  table_label text check (table_label is null or char_length(table_label) <= 30),
  venue_id uuid references venues (id) on delete set null,
  starts_at timestamptz,
  created_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists pool_matches_competition_idx on pool_matches (competition_id, stage, round, slot);
create index if not exists pool_matches_player_a_idx on pool_matches (player_a);
create index if not exists pool_matches_player_b_idx on pool_matches (player_b);

-- A pool rating per player (results-based, starts at 1200), from finished singles matches with Chabuka accounts.
create table if not exists pool_ratings (
  user_id uuid primary key references profiles (id) on delete cascade,
  rating integer not null default 1200,
  played integer not null default 0,
  won integer not null default 0,
  updated_at timestamptz not null default now()
);

alter table pool_entries enable row level security;
alter table pool_matches enable row level security;
alter table pool_ratings enable row level security;
-- Read and written through the API (which hides guest emails and applies every rule).
