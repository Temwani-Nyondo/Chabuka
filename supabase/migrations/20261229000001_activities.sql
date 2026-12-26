-- School activities, points and shared houses (plan Part B, phase 4). An activity is a season with a kind. Points are
-- not stored: they are worked out from the recorded places and match results, so a correction replaces them by itself.
-- All of it goes through the API, so row security is on with no policies.

alter table seasons add column if not exists kind text check (kind is null or kind in ('inter_house', 'sports_day', 'inter_school', 'term_league', 'shared_cup'));
-- Who competes: one school's houses, whole schools, or houses shared between schools.
alter table seasons add column if not exists between_units text check (between_units is null or between_units in ('houses', 'schools', 'shared'));
alter table seasons add column if not exists set_id uuid references org_group_sets (id) on delete set null;
alter table seasons add column if not exists points jsonb;
-- Off until the organiser switches it on: the tables, events and scores (never pupils) for anyone with the link.
alter table seasons add column if not exists is_public boolean not null default false;

create table if not exists shared_groups (
  id uuid primary key default gen_random_uuid(),
  season_id uuid not null references seasons (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  colour text check (colour is null or colour ~ '^#[0-9a-fA-F]{6}$'),
  created_at timestamptz not null default now()
);
create unique index if not exists shared_groups_name on shared_groups (season_id, lower(name));

-- A school's house inside a shared house. It counts once that school has confirmed it.
create table if not exists shared_group_members (
  season_id uuid not null references seasons (id) on delete cascade,
  shared_group_id uuid not null references shared_groups (id) on delete cascade,
  org_id uuid not null references organisations (id) on delete cascade,
  group_id uuid not null references org_groups (id) on delete cascade,
  confirmed_at timestamptz,
  confirmed_by uuid references profiles (id) on delete set null,
  primary key (season_id, group_id)
);
create index if not exists shared_group_members_group on shared_group_members (shared_group_id);

alter table teams add column if not exists shared_group_id uuid references shared_groups (id) on delete set null;

create table if not exists activity_events (
  id uuid primary key default gen_random_uuid(),
  season_id uuid not null references seasons (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  relay boolean not null default false,
  born_from integer check (born_from is null or born_from between 1990 and 2100),
  born_to integer check (born_to is null or born_to between 1990 and 2100),
  sex text check (sex is null or sex in ('male', 'female', 'mixed')),
  sort integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists activity_events_season on activity_events (season_id);

-- Where each house or school came. Bib or lane numbers only: there is no name column, on purpose.
create table if not exists activity_event_places (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references activity_events (id) on delete cascade,
  place integer not null check (place between 1 and 50),
  unit_id uuid not null,
  bib text check (bib is null or bib ~ '^[0-9]{1,6}$')
);
create index if not exists activity_event_places_event on activity_event_places (event_id);

alter table shared_groups enable row level security;
alter table shared_group_members enable row level security;
alter table activity_events enable row level security;
alter table activity_event_places enable row level security;
