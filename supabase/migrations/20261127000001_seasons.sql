-- Seasons, zones and progression (youth plan, phase 4), run by an association (or any organisation).
-- Nothing is fixed by the platform: a season has whatever periods the organiser defines (terms, halves, a single
-- block), zones form whatever levels they choose (zone, region, national, or one level), and each competition carries
-- the organiser's own rules. Every rule is off unless the organiser sets it.

create table if not exists seasons (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations (id) on delete cascade,
  name text not null check (char_length(name) between 2 and 120),
  starts_on date,
  ends_on date,
  status text not null default 'open' check (status in ('draft', 'open', 'closed')),
  -- Schools and clubs ask to take part; the association approves (or approval is automatic).
  requires_approval boolean not null default true,
  -- What taking part costs for the season (Kwacha, 0 = free). Billing comes in phase 5.
  registration_fee numeric not null default 0 check (registration_fee >= 0),
  -- Which kinds of organisation may take part (empty = any).
  member_kinds text[] not null default '{}',
  -- Season-wide rule on moving between organisations (null = no rule): { allowed: boolean, until?: date }.
  transfers jsonb,
  created_by uuid not null references profiles (id) on delete restrict,
  created_at timestamptz not null default now()
);
create index if not exists seasons_org_idx on seasons (org_id);

create table if not exists season_periods (
  id uuid primary key default gen_random_uuid(),
  season_id uuid not null references seasons (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  starts_on date,
  ends_on date,
  sort integer not null default 0
);
create index if not exists season_periods_season_idx on season_periods (season_id);

create table if not exists season_zones (
  id uuid primary key default gen_random_uuid(),
  season_id uuid not null references seasons (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  -- A zone can sit inside a bigger one (zone -> region -> national). Level labels are the organiser's words.
  parent_id uuid references season_zones (id) on delete set null,
  level_label text check (level_label is null or char_length(level_label) <= 40),
  sort integer not null default 0
);
create index if not exists season_zones_season_idx on season_zones (season_id);

create table if not exists season_members (
  season_id uuid not null references seasons (id) on delete cascade,
  org_id uuid not null references organisations (id) on delete cascade,
  zone_id uuid references season_zones (id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'withdrawn')),
  registered_by uuid references profiles (id) on delete set null,
  registered_at timestamptz not null default now(),
  decided_at timestamptz,
  primary key (season_id, org_id)
);
create index if not exists season_members_org_idx on season_members (org_id);

-- A competition can belong to a season, a period and a zone, carry the organiser's eligibility rules, and say where its
-- qualifiers go. rules: { bornOnOrAfter?, bornOnOrBefore?, sex?, seasonMembersOnly?, sameZone?, orgKinds?, grades?,
-- maxTeamsPerPlayer?, minSquad?, maxSquad?, squadLockAt? }  progression: { toCompetitionId, mode: 'top_n'|'manual', topN? }
alter table competitions add column if not exists season_id uuid references seasons (id) on delete set null;
alter table competitions add column if not exists period_id uuid references season_periods (id) on delete set null;
alter table competitions add column if not exists zone_id uuid references season_zones (id) on delete set null;
alter table competitions add column if not exists level_label text;
alter table competitions add column if not exists rules jsonb;
alter table competitions add column if not exists progression jsonb;
create index if not exists competitions_season_idx on competitions (season_id);

alter table seasons enable row level security;
alter table season_periods enable row level security;
alter table season_zones enable row level security;
alter table season_members enable row level security;

-- Seasons, their periods and zones are public (schools need to see what they can enter). Membership goes through the API.
drop policy if exists seasons_read on seasons;
create policy seasons_read on seasons for select using (status <> 'draft');
drop policy if exists season_periods_read on season_periods;
create policy season_periods_read on season_periods for select using (true);
drop policy if exists season_zones_read on season_zones;
create policy season_zones_read on season_zones for select using (true);
