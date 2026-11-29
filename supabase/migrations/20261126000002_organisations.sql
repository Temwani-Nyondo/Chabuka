-- Organisations (youth plan, phase 2): schools, clubs and academies (and, for phase 4, associations).
-- An organisation has staff (director, coach, admin), a roster of players (pupils or members) and teams.
-- Pupils on a school roster are child accounts (see 20261126000001); each gets a claim link their parent or guardian
-- uses to link to them and give consent. Nothing here fixes how competitions run: categories on teams are free text
-- the organisation chooses (for example "U14 Girls"), and a player may belong to any number of organisations and teams.

create table if not exists organisations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('school', 'club', 'academy', 'association')),
  name text not null check (char_length(name) between 2 and 120),
  area text,
  city text default 'Lusaka',
  logo_url text,
  created_by uuid not null references profiles (id) on delete restrict,
  verified boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists org_staff (
  org_id uuid not null references organisations (id) on delete cascade,
  user_id uuid not null references profiles (id) on delete cascade,
  role text not null check (role in ('director', 'coach', 'admin')),
  title text check (title is null or char_length(title) <= 60),
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

create table if not exists org_members (
  org_id uuid not null references organisations (id) on delete cascade,
  player_id uuid not null references profiles (id) on delete cascade,
  grade text check (grade is null or char_length(grade) <= 30),
  external_ref text check (external_ref is null or char_length(external_ref) <= 60),
  status text not null default 'active' check (status in ('active', 'left')),
  -- The organisation vouches for the date of birth it entered (schools from their own records).
  dob_vouched_by uuid references profiles (id) on delete set null,
  joined_at timestamptz not null default now(),
  primary key (org_id, player_id)
);
create index if not exists org_members_player_idx on org_members (player_id);

-- One link per pupil for their parent or guardian.
create table if not exists roster_claims (
  code text primary key,
  org_id uuid not null references organisations (id) on delete cascade,
  player_id uuid not null references profiles (id) on delete cascade,
  expires_at timestamptz not null,
  claimed_by uuid references profiles (id) on delete set null,
  claimed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists roster_claims_player_idx on roster_claims (player_id);

-- A link that adds someone to the organisation's staff with a given role.
create table if not exists staff_invites (
  code text primary key,
  org_id uuid not null references organisations (id) on delete cascade,
  role text not null check (role in ('director', 'coach', 'admin')),
  invited_by uuid not null references profiles (id) on delete cascade,
  expires_at timestamptz not null,
  used_by uuid references profiles (id) on delete set null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

-- Teams can belong to an organisation, with the organisation's own category label.
alter table teams add column if not exists org_id uuid references organisations (id) on delete set null;
alter table teams add column if not exists category_label text;
alter table teams drop constraint if exists teams_category_label_len;
alter table teams add constraint teams_category_label_len check (category_label is null or char_length(category_label) <= 60);
create index if not exists teams_org_idx on teams (org_id);

alter table organisations enable row level security;
alter table org_staff enable row level security;
alter table org_members enable row level security;
alter table roster_claims enable row level security;
alter table staff_invites enable row level security;

-- An organisation's name and kind are public (a school's teams show which school they are). Everything else goes
-- through the API, which checks staff roles.
drop policy if exists organisations_read on organisations;
create policy organisations_read on organisations for select using (true);
drop policy if exists org_staff_read on org_staff;
create policy org_staff_read on org_staff for select using (user_id = auth.uid());
-- org_members, roster_claims, staff_invites: no policies (API only).
