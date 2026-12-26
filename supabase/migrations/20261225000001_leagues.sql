-- Leagues that last (plan 2026-12-25, phase 1). A league is one lasting thing; each season has its own name and dates
-- (seasons may overlap), and each division of a season is a competition, so tables, fixtures, scoring and event-day
-- tools keep working unchanged. Also: registered squads per competition, corrections to a table, claiming a team that
-- an organiser listed, merging two records of the same team, and following a league with a choice of alerts.
-- New tables are read and written by the API only (RLS on, no policies) unless said otherwise. Re-runnable.

-- --- Leagues --------------------------------------------------------------------------------------------------------
create table if not exists leagues (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 80),
  sport_id uuid not null references sports (id),
  country_code text not null default 'ZM' check (country_code ~ '^[A-Z]{2}$'),
  area text check (area is null or char_length(area) <= 80),
  description text check (description is null or char_length(description) <= 2000),
  logo_url text,
  org_id uuid references organisations (id) on delete set null,
  visibility text not null default 'public' check (visibility in ('public', 'private')),
  created_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists leagues_sport_idx on leagues (sport_id);

-- organiser: everything. scorer: results only.
create table if not exists league_admins (
  league_id uuid not null references leagues (id) on delete cascade,
  user_id uuid not null references profiles (id) on delete cascade,
  role text not null check (role in ('organiser', 'scorer')),
  created_at timestamptz not null default now(),
  primary key (league_id, user_id)
);
create index if not exists league_admins_user_idx on league_admins (user_id);

create table if not exists league_invites (
  code text primary key,
  league_id uuid not null references leagues (id) on delete cascade,
  role text not null check (role in ('organiser', 'scorer')),
  invited_by uuid not null references profiles (id) on delete cascade,
  expires_at timestamptz not null,
  used_by uuid references profiles (id) on delete set null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists league_seasons (
  id uuid primary key default gen_random_uuid(),
  league_id uuid not null references leagues (id) on delete cascade,
  -- The organiser's own words: "2026", "2026/27", "Season 4".
  label text not null check (char_length(label) between 1 and 40),
  starts_on date not null,
  ends_on date,
  status text not null default 'open' check (status in ('open', 'finished')),
  -- Set when the season is closed. The name is kept as it was then.
  champion_team_id uuid references teams (id) on delete set null,
  champion_name text,
  created_at timestamptz not null default now(),
  check (ends_on is null or ends_on >= starts_on)
);
create unique index if not exists league_seasons_label on league_seasons (league_id, lower(label));

-- A division of a season is a competition.
alter table competitions add column if not exists league_id uuid references leagues (id) on delete set null;
alter table competitions add column if not exists league_season_id uuid references league_seasons (id) on delete set null;
alter table competitions add column if not exists division_name text;
alter table competitions add column if not exists division_rank integer;
create index if not exists competitions_league_idx on competitions (league_id) where league_id is not null;
create index if not exists competitions_league_season_idx on competitions (league_season_id) where league_season_id is not null;

-- A browser may create its own competition, but only the API attaches one to a league.
create or replace function competitions_league_guard() returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') = 'service_role' or current_user in ('postgres', 'supabase_admin') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.league_id is not null or new.league_season_id is not null then
      raise exception 'Leagues are changed through Chabuka only.';
    end if;
  elsif new.league_id is distinct from old.league_id or new.league_season_id is distinct from old.league_season_id then
    raise exception 'Leagues are changed through Chabuka only.';
  end if;
  return new;
end $$;
drop trigger if exists competitions_league_guard_trg on competitions;
create trigger competitions_league_guard_trg before insert or update on competitions
  for each row execute function competitions_league_guard();

-- Eligibility rules were meant to be structured, but the column already existed as text from the first tournaments
-- version, so saved rules came back as a string and were never applied.
do $$
begin
  if (select data_type from information_schema.columns where table_schema = 'public' and table_name = 'competitions' and column_name = 'rules') = 'text' then
    alter table competitions alter column rules type jsonb
      using (case when rules is null or btrim(rules) = '' then null when left(btrim(rules), 1) = '{' then rules::jsonb else null end);
  end if;
end $$;

-- --- Running a season -------------------------------------------------------------------------------------------------
alter table fixtures add column if not exists result_kind text not null default 'played';
alter table fixtures drop constraint if exists fixtures_result_kind_check;
alter table fixtures add constraint fixtures_result_kind_check check (result_kind in ('played', 'walkover', 'abandoned', 'awarded'));
alter table fixtures add column if not exists result_note text;
alter table fixtures drop constraint if exists fixtures_result_note_len;
alter table fixtures add constraint fixtures_result_note_len check (result_note is null or char_length(result_note) <= 200);

-- A team that left part-way: 'void' takes its games out of the table, 'walkover' gives its remaining games away.
alter table competition_entries add column if not exists left_at timestamptz;
alter table competition_entries add column if not exists left_mode text;
alter table competition_entries drop constraint if exists competition_entries_left_mode_check;
alter table competition_entries add constraint competition_entries_left_mode_check check (left_mode is null or left_mode in ('void', 'walkover'));

-- Added to a team's row in the table: totals carried over when a league joins part-way, or points given or taken.
create table if not exists table_adjustments (
  id uuid primary key default gen_random_uuid(),
  competition_id uuid not null references competitions (id) on delete cascade,
  team_id uuid not null references teams (id) on delete cascade,
  kind text not null check (kind in ('opening', 'points')),
  played integer not null default 0 check (played >= 0),
  won integer not null default 0 check (won >= 0),
  drawn integer not null default 0 check (drawn >= 0),
  lost integer not null default 0 check (lost >= 0),
  goals_for integer not null default 0 check (goals_for >= 0),
  goals_against integer not null default 0 check (goals_against >= 0),
  points integer not null default 0,
  reason text check (reason is null or char_length(reason) <= 200),
  created_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists table_adjustments_comp_idx on table_adjustments (competition_id);
create unique index if not exists table_adjustments_opening_one on table_adjustments (competition_id, team_id) where kind = 'opening';

-- Who is registered to play for a team in this competition. An unclaimed adult team can have plain names; a player
-- takes over their own name when they join the team.
create table if not exists competition_squads (
  id uuid primary key default gen_random_uuid(),
  competition_id uuid not null references competitions (id) on delete cascade,
  team_id uuid not null references teams (id) on delete cascade,
  user_id uuid references profiles (id) on delete set null,
  player_name text not null check (char_length(player_name) between 2 and 80),
  shirt_number integer check (shirt_number is null or shirt_number between 1 and 99),
  registered_by uuid references profiles (id) on delete set null,
  registered_at timestamptz not null default now(),
  released_at timestamptz
);
create index if not exists competition_squads_team_idx on competition_squads (competition_id, team_id);
create unique index if not exists competition_squads_player_once on competition_squads (competition_id, team_id, user_id)
  where user_id is not null and released_at is null;

-- --- Teams that are not on Chabuka yet ------------------------------------------------------------------------------
-- When an organiser listed the team (null: made by its own captain).
alter table teams add column if not exists listed_at timestamptz;
alter table teams add column if not exists claimed_at timestamptz;

create table if not exists team_claim_requests (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  user_id uuid not null references profiles (id) on delete cascade,
  message text check (message is null or char_length(message) <= 300),
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  decided_by uuid references profiles (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists team_claim_requests_one on team_claim_requests (team_id, user_id) where status = 'pending';

-- Two records of the same team: its captain asks, a Chabuka admin approves. Names are kept because the dropped record
-- is gone afterwards.
create table if not exists team_merges (
  id uuid primary key default gen_random_uuid(),
  keep_team_id uuid references teams (id) on delete set null,
  drop_team_id uuid references teams (id) on delete set null,
  keep_name text not null,
  drop_name text not null,
  requested_by uuid references profiles (id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'merged', 'declined')),
  decided_by uuid references profiles (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);

-- Moves every row that points at one team to the other, then removes the empty record. All or nothing.
create or replace function merge_teams(keep_id uuid, drop_id uuid) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  ref record;
  r record;
begin
  if keep_id is null or drop_id is null or keep_id = drop_id then
    raise exception 'Pick two different teams.';
  end if;
  if (select count(distinct sport_id) from teams where id in (keep_id, drop_id)) <> 1
     or (select count(*) from teams where id in (keep_id, drop_id)) <> 2 then
    raise exception 'Both teams must exist and play the same sport.';
  end if;
  if exists (select 1 from competition_entries a join competition_entries b on a.competition_id = b.competition_id
             where a.team_id = keep_id and b.team_id = drop_id) then
    raise exception 'Both teams are in the same competition, so they cannot be merged.';
  end if;
  -- The person in both keeps their place in the team that stays; its owner stays the owner.
  update team_members set role = 'captain' where team_id = drop_id and role = 'owner'
    and exists (select 1 from team_members k where k.team_id = keep_id and k.role = 'owner');
  -- One rating per team and sport: the kept team's stands.
  for ref in
    select c.conrelid::regclass as tbl, a.attname as col
    from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = 'public.teams'::regclass and c.conrelid <> 'public.team_merges'::regclass
  loop
    for r in execute format('select ctid as row_id from %s where %I = $1', ref.tbl, ref.col) using drop_id loop
      begin
        execute format('update %s set %I = $1 where ctid = $2', ref.tbl, ref.col) using keep_id, r.row_id;
      exception when unique_violation then
        -- The kept team already has this row (the same member, the same rating): drop the copy.
        execute format('delete from %s where ctid = $1', ref.tbl) using r.row_id;
      end;
    end loop;
  end loop;
  insert into user_follows (user_id, subject_type, subject_id, created_at)
    select user_id, 'team', keep_id, created_at from user_follows where subject_type = 'team' and subject_id = drop_id
    on conflict do nothing;
  delete from user_follows where subject_type = 'team' and subject_id = drop_id;
  -- Answered in the same step, so a merge can never be done and still look undecided.
  update team_merges set status = 'merged', decided_at = now() where keep_team_id = keep_id and drop_team_id = drop_id and status = 'pending';
  delete from teams where id = drop_id;
end $$;
revoke all on function merge_teams(uuid, uuid) from public, anon, authenticated;
grant execute on function merge_teams(uuid, uuid) to service_role;

-- --- Following --------------------------------------------------------------------------------------------------------
alter table user_follows drop constraint if exists user_follows_subject_type_check;
alter table user_follows add constraint user_follows_subject_type_check check (subject_type in ('creator', 'team', 'competition', 'venue', 'league'));
alter table user_follows add column if not exists alert_kickoff boolean not null default false;
alter table user_follows add column if not exists alert_final boolean not null default true;
alter table user_follows add column if not exists alert_weekly boolean not null default true;

-- Each alert goes out once: "kickoff:<fixture>", "weekly:<league>:<week>".
create table if not exists follow_alerts_sent (
  key text primary key,
  sent_at timestamptz not null default now()
);

-- --- A league outlives its organiser ------------------------------------------------------------------------------------
-- Deleting an account removes the competitions and teams it made. A league's seasons, and the teams it listed that
-- nobody has claimed, pass to another of its organisers first.
create or replace function hand_over_leagues() returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  heir uuid;
begin
  for c in select id, league_id from competitions where organiser_id = old.id and league_id is not null loop
    select a.user_id into heir from league_admins a
      where a.league_id = c.league_id and a.role = 'organiser' and a.user_id <> old.id order by a.created_at limit 1;
    if heir is not null then
      update competitions set organiser_id = heir where id = c.id;
      update teams t set created_by = heir where t.created_by = old.id and t.listed_at is not null and t.claimed_at is null
        and exists (select 1 from competition_entries e where e.team_id = t.id and e.competition_id = c.id);
    end if;
  end loop;
  return old;
end $$;
revoke all on function hand_over_leagues() from public, anon, authenticated;
drop trigger if exists hand_over_leagues_trg on profiles;
create trigger hand_over_leagues_trg before delete on profiles for each row execute function hand_over_leagues();

-- --- Joining a team is by invite ----------------------------------------------------------------------------------------
-- A browser could add itself to any team as a player. Only a team's creator adds themselves directly now (making a
-- team); everyone else goes through an invite, a request the captain accepts, or an open team, all in the API.
drop policy if exists team_members_insert_self on team_members;
create policy team_members_insert_self on team_members for insert with check (
  auth.uid() = user_id
  and exists (select 1 from teams t where t.id = team_id and t.created_by = auth.uid())
);

-- --- Access -----------------------------------------------------------------------------------------------------------
alter table leagues enable row level security;
alter table league_admins enable row level security;
alter table league_invites enable row level security;
alter table league_seasons enable row level security;
alter table table_adjustments enable row level security;
alter table competition_squads enable row level security;
alter table team_claim_requests enable row level security;
alter table team_merges enable row level security;
alter table follow_alerts_sent enable row level security;

-- The competition page works its table out in the browser, so it needs the adjustments.
drop policy if exists table_adjustments_read on table_adjustments;
create policy table_adjustments_read on table_adjustments for select using (auth.role() = 'authenticated');
