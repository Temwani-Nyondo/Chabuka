-- Schools and groupings (plan Part B, phase 3): the sports an organisation offers, its sets of groups (houses, grades,
-- classes or its own), who is in which group and when, teams that stand for one group, and asking to help run one.
-- All of it goes through the API, so row security is on with no policies.

insert into sports (name, formats) values
  ('athletics', array['athletics day', 'relay']),
  ('swimming', array['gala', 'relay']),
  ('volleyball', array['6-a-side', 'beach']),
  ('rugby', array['15s', '7s']),
  ('hockey', array['11-a-side', '7-a-side']),
  ('cricket', array['T20', '50 overs']),
  ('chess', array['rapid', 'classical']),
  ('table tennis', array['singles', 'doubles']),
  ('badminton', array['singles', 'doubles'])
on conflict (name) do nothing;

create table if not exists org_sports (
  org_id uuid not null references organisations (id) on delete cascade,
  sport_id uuid not null references sports (id) on delete cascade,
  primary key (org_id, sport_id)
);

create table if not exists org_group_sets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations (id) on delete cascade,
  name text not null check (char_length(name) between 2 and 40),
  kind text not null default 'other' check (kind in ('houses', 'grades', 'classes', 'other')),
  created_at timestamptz not null default now()
);
create index if not exists org_group_sets_org on org_group_sets (org_id);

create table if not exists org_groups (
  id uuid primary key default gen_random_uuid(),
  set_id uuid not null references org_group_sets (id) on delete cascade,
  org_id uuid not null references organisations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  colour text check (colour is null or colour ~ '^#[0-9a-fA-F]{6}$'),
  -- How many pupils, for schools that don't keep pupil names on Chabuka.
  head_count integer check (head_count is null or head_count between 0 and 5000),
  -- Order within the set: moving up a year goes to the next one.
  sort integer not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists org_groups_name on org_groups (set_id, lower(name));

-- A pupil has one group in each set at a time; earlier ones are kept with their dates.
create table if not exists org_member_groups (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations (id) on delete cascade,
  set_id uuid not null references org_group_sets (id) on delete cascade,
  group_id uuid not null references org_groups (id) on delete cascade,
  player_id uuid not null references profiles (id) on delete cascade,
  from_date date not null default current_date,
  to_date date
);
create unique index if not exists org_member_groups_one on org_member_groups (set_id, player_id) where to_date is null;
create index if not exists org_member_groups_group on org_member_groups (group_id);

alter table teams add column if not exists group_id uuid references org_groups (id) on delete set null;

create table if not exists org_staff_requests (
  org_id uuid not null references organisations (id) on delete cascade,
  user_id uuid not null references profiles (id) on delete cascade,
  message text check (message is null or char_length(message) <= 300),
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

alter table org_sports enable row level security;
alter table org_group_sets enable row level security;
alter table org_groups enable row level security;
alter table org_member_groups enable row level security;
alter table org_staff_requests enable row level security;

-- Grades already typed on rosters become a set of groups.
insert into org_group_sets (org_id, name, kind)
  select distinct m.org_id, 'Grades', 'grades' from org_members m
  where coalesce(trim(m.grade), '') <> '' and not exists (select 1 from org_group_sets s where s.org_id = m.org_id and s.kind = 'grades');
insert into org_groups (set_id, org_id, name, sort)
  select s.id, s.org_id, g.name, coalesce(nullif(regexp_replace(g.name, '\D', '', 'g'), '')::int, 0)
  from (select distinct on (org_id, lower(trim(grade))) org_id, left(trim(grade), 60) as name from org_members where coalesce(trim(grade), '') <> '') g
  join org_group_sets s on s.org_id = g.org_id and s.kind = 'grades'
  on conflict do nothing;
insert into org_member_groups (org_id, set_id, group_id, player_id)
  select m.org_id, s.id, g.id, m.player_id
  from org_members m
  join org_group_sets s on s.org_id = m.org_id and s.kind = 'grades'
  join org_groups g on g.set_id = s.id and lower(g.name) = lower(left(trim(m.grade), 60))
  where coalesce(trim(m.grade), '') <> '' and m.status = 'active'
  on conflict do nothing;
