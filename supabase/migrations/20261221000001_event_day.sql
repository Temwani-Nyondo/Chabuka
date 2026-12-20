-- Event-day tools, for every sport: one draw plan (double elimination, second chance, third place), seeding, courts and
-- tables with scoring codes, a frames scoreboard for cue sports, team fixtures made of individual games, and sport-aware
-- tie-breaks. Everything here is read and written by the API only (RLS on, no policies), like the scoreboard tables.
-- Re-runnable.

-- --- Formats and draw settings on competitions ------------------------------------------------------------------------
alter table competitions drop constraint if exists competitions_format_check;
alter table competitions add constraint competitions_format_check check (format in (
  'round_robin', 'double_round_robin', 'knockout', 'groups_knockout', 'double_elimination', 'second_chance', 'race', 'golf'
));

alter table competitions add column if not exists seeding_method text not null default 'random';
alter table competitions drop constraint if exists competitions_seeding_method_check;
alter table competitions add constraint competitions_seeding_method_check check (seeding_method in ('random', 'rating', 'manual'));
-- Top seeds kept apart when the rest of the draw is random (0 = none).
alter table competitions add column if not exists protected_seeds integer not null default 0;
alter table competitions add column if not exists third_place boolean not null default false;
-- Second chance: players left when the event turns into a straight knockout (8 = quarter-finals).
alter table competitions add column if not exists second_chance_until integer;
-- Ordered tie-break keys for the standings, e.g. ["points","head_to_head","goal_difference","goals_for"].
alter table competitions add column if not exists tiebreak_order jsonb;
-- Team fixtures made of individual games (pool, tennis, padel): [{label, game, raceTo, bestOf, players}], plus how the
-- fixture is scored ({scoreBy: 'games' | 'frames'}).
alter table competitions add column if not exists ties jsonb;

-- --- Courts, tables and pitches ---------------------------------------------------------------------------------------
create table if not exists competition_courts (
  id uuid primary key default gen_random_uuid(),
  competition_id uuid not null references competitions (id) on delete cascade,
  label text not null check (char_length(label) between 1 and 30),
  kind text not null default 'court' check (kind in ('court', 'table', 'pitch')),
  -- Short code the scorer at this court types or scans. Unique across Chabuka; codes can be changed and switched off.
  code text not null unique check (char_length(code) between 4 and 12),
  code_active boolean not null default true,
  sort integer not null default 0,
  venue_space_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists competition_courts_comp on competition_courts (competition_id, sort);

-- Who scored through a court code: a device, never an account. Kept for the audit trail and rate limits.
create table if not exists court_sessions (
  id uuid primary key default gen_random_uuid(),
  court_id uuid not null references competition_courts (id) on delete cascade,
  token_hash text not null unique,
  device_id text,
  ip_hash text,
  expires_at timestamptz not null,
  revoked boolean not null default false,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index if not exists court_sessions_court on court_sessions (court_id);

-- --- The draw plan on team fixtures and pool matches -------------------------------------------------------------------
-- match_no: number in playing order; bracket: main | losers | final | third; winner_to / loser_to: {matchNo, side}.
alter table fixtures add column if not exists match_no integer;
alter table fixtures add column if not exists bracket text;
alter table fixtures add column if not exists round_label text;
alter table fixtures add column if not exists winner_to jsonb;
alter table fixtures add column if not exists loser_to jsonb;
alter table fixtures add column if not exists court_id uuid references competition_courts (id) on delete set null;
alter table fixtures add column if not exists called_at timestamptz;
alter table fixtures add column if not exists started_at timestamptz;
alter table fixtures drop constraint if exists fixtures_bracket_check;
alter table fixtures add constraint fixtures_bracket_check check (bracket is null or bracket in ('main', 'losers', 'final', 'third'));
create index if not exists fixtures_comp_match_no on fixtures (competition_id, match_no);

alter table pool_matches add column if not exists match_no integer;
alter table pool_matches add column if not exists bracket text;
alter table pool_matches add column if not exists round_label text;
alter table pool_matches add column if not exists winner_to jsonb;
alter table pool_matches add column if not exists loser_to jsonb;
alter table pool_matches add column if not exists court_id uuid references competition_courts (id) on delete set null;
alter table pool_matches add column if not exists called_at timestamptz;
alter table pool_matches add column if not exists started_at timestamptz;
alter table pool_matches drop constraint if exists pool_matches_bracket_check;
alter table pool_matches add constraint pool_matches_bracket_check check (bracket is null or bracket in ('main', 'losers', 'final', 'third'));
create index if not exists pool_matches_comp_match_no on pool_matches (competition_id, match_no);

-- Free-text table labels become courts (kind 'table') with a fresh code.
insert into competition_courts (competition_id, label, kind, code, sort)
select t.competition_id, t.table_label, 'table', upper(substr(md5(random()::text || t.competition_id::text || t.table_label), 1, 6)), row_number() over (partition by t.competition_id order by t.table_label)
from (select distinct competition_id, table_label from pool_matches where competition_id is not null and table_label is not null and table_label <> '') t
where not exists (select 1 from competition_courts c where c.competition_id = t.competition_id and c.label = t.table_label);
update pool_matches m set court_id = c.id
from competition_courts c
where m.court_id is null and m.table_label is not null and c.competition_id = m.competition_id and c.label = m.table_label;

-- --- Team fixtures made of individual games ------------------------------------------------------------------------
create table if not exists fixture_games (
  id uuid primary key default gen_random_uuid(),
  fixture_id uuid not null references fixtures (id) on delete cascade,
  game_no integer not null,
  label text not null check (char_length(label) between 1 and 40),
  game text,
  race_to integer check (race_to is null or race_to between 1 and 25),
  best_of integer check (best_of is null or best_of between 1 and 7),
  players integer not null default 1 check (players in (1, 2)),
  home_players uuid[] not null default '{}',
  away_players uuid[] not null default '{}',
  home_score integer not null default 0 check (home_score >= 0),
  away_score integer not null default 0 check (away_score >= 0),
  winner_side text check (winner_side is null or winner_side in ('home', 'away')),
  status text not null default 'scheduled' check (status in ('scheduled', 'live', 'finished', 'cancelled')),
  court_id uuid references competition_courts (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (fixture_id, game_no)
);

-- --- Scoreboards: cue sports (frames) and the new targets --------------------------------------------------------------
alter table scoreboards drop constraint if exists scoreboards_sport_check;
alter table scoreboards add constraint scoreboards_sport_check check (sport in (
  'football', 'futsal', 'basketball', 'netball', 'tennis', 'padel', 'pool'
));
alter table scoreboards add column if not exists pool_match_id uuid unique references pool_matches (id) on delete cascade;
alter table scoreboards add column if not exists fixture_game_id uuid unique references fixture_games (id) on delete cascade;
alter table scoreboards add column if not exists court_id uuid references competition_courts (id) on delete set null;
-- Exactly one thing is being scored.
alter table scoreboards drop constraint if exists scoreboards_check;
alter table scoreboards drop constraint if exists scoreboards_one_target;
alter table scoreboards add constraint scoreboards_one_target check (
  (fixture_id is not null)::int + (match_id is not null)::int + (pool_match_id is not null)::int + (fixture_game_id is not null)::int = 1
);
-- Events scored through a court code carry the court session instead of an account.
alter table scoreboard_events add column if not exists court_session_id uuid references court_sessions (id) on delete set null;

alter table competition_courts enable row level security;
alter table court_sessions enable row level security;
alter table fixture_games enable row level security;
