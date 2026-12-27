-- The school, college and university sport programme: P.E. timetable, duty rotas, awards, sports day run sheet and
-- entries, the school's own grounds (closed to outsiders unless it opens hours), former students, and college kinds.
-- Every new table is API only: row security on, no client access.

alter table organisations drop constraint if exists organisations_kind_check;
alter table organisations add constraint organisations_kind_check
  check (kind in ('school', 'club', 'academy', 'association', 'ngo', 'corporate', 'faith', 'community', 'college', 'university'));
-- A primary school's grounds can never be opened on weekdays.
alter table organisations add column if not exists level text check (level is null or level in ('primary', 'secondary'));

create table if not exists org_spaces (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  -- Outside hours. Empty: closed, and nobody outside is told the space exists.
  outside_days integer[] not null default '{}',
  outside_from time,
  outside_to time,
  audiences text[] not null default '{}' check (audiences <@ array['former_students', 'parents', 'clubs', 'anyone']),
  -- What an outsider pays for an hour. Null: free. Sold on WaitApp into the school's own account.
  price numeric(10, 2) check (price is null or price > 0),
  currency text,
  waitapp_event_id text,
  waitapp_checkout_url text,
  created_at timestamptz not null default now()
);

create table if not exists org_timetable (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations (id) on delete cascade,
  weekday integer not null check (weekday between 0 and 6),
  starts time not null,
  ends time not null check (ends > starts),
  class_name text not null check (char_length(class_name) between 1 and 40),
  space_id uuid references org_spaces (id) on delete set null,
  teacher text check (teacher is null or char_length(teacher) <= 60)
);

create table if not exists space_requests (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references org_spaces (id) on delete cascade,
  requester_id uuid not null references profiles (id) on delete cascade,
  on_date date not null,
  starts time not null,
  ends time not null check (ends > starts),
  responsible_name text not null check (char_length(responsible_name) between 2 and 80),
  note text check (note is null or char_length(note) <= 300),
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  decided_by uuid references profiles (id) on delete set null,
  -- The school's own team or class. These are never charged.
  team_id uuid references teams (id) on delete cascade,
  class_name text check (class_name is null or char_length(class_name) between 1 and 40),
  -- What an outsider owes, kept as it was when they asked. Null: nothing.
  amount numeric(10, 2) check (amount is null or amount > 0),
  hours integer check (hours is null or hours between 1 and 10),
  currency text,
  waitapp_event_id text,
  waitapp_checkout_url text,
  created_at timestamptz not null default now()
);

create table if not exists space_payments (
  payment_id text primary key,
  request_id uuid not null references space_requests (id) on delete cascade,
  amount numeric(10, 2) not null,
  ticket_ids text[] not null default '{}',
  refunded boolean not null default false,
  paid_at timestamptz not null default now()
);

create table if not exists org_duties (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations (id) on delete cascade,
  user_id uuid not null references profiles (id) on delete cascade,
  on_date date not null,
  starts time,
  what text not null check (char_length(what) between 2 and 100),
  place text check (place is null or char_length(place) <= 60),
  created_at timestamptz not null default now()
);

create table if not exists org_awards (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations (id) on delete cascade,
  name text not null check (char_length(name) between 2 and 80),
  sport_id uuid references sports (id) on delete set null,
  term text check (term is null or char_length(term) <= 40),
  player_id uuid references profiles (id) on delete cascade,
  team_id uuid references teams (id) on delete cascade,
  given_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

-- The run sheet: when and where each event is, and who is in charge of it.
alter table activity_events add column if not exists starts_at time;
alter table activity_events add column if not exists place text check (place is null or char_length(place) <= 60);
alter table activity_events add column if not exists in_charge text check (in_charge is null or char_length(in_charge) <= 60);

create table if not exists activity_entries (
  event_id uuid not null references activity_events (id) on delete cascade,
  player_id uuid not null references profiles (id) on delete cascade,
  org_id uuid not null references organisations (id) on delete cascade,
  entered_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (event_id, player_id)
);

-- A student club's staff patron: a member of staff who looks after it beside its captain.
alter table teams add column if not exists patron_id uuid references profiles (id) on delete set null;

create table if not exists org_alumni (
  org_id uuid not null references organisations (id) on delete cascade,
  user_id uuid not null references profiles (id) on delete cascade,
  name_at_school text not null check (char_length(name_at_school) between 2 and 80),
  year_left integer not null check (year_left between 1950 and 2100),
  note text check (note is null or char_length(note) <= 300),
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  decided_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

alter table org_spaces enable row level security;
alter table org_timetable enable row level security;
alter table space_requests enable row level security;
alter table space_payments enable row level security;
alter table org_duties enable row level security;
alter table org_awards enable row level security;
alter table activity_entries enable row level security;
alter table org_alumni enable row level security;
revoke all on org_spaces, org_timetable, space_requests, space_payments, org_duties, org_awards, activity_entries, org_alumni from anon, authenticated;

-- As 20270104000003, with colleges and universities protected like schools.
create or replace function can_see_roster(p_team uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (
      select 1 from teams t join organisations o on o.id = t.org_id
      where t.id = p_team and o.kind in ('school', 'club', 'academy', 'college', 'university')
        and exists (select 1 from team_members m where m.team_id = t.id and is_minor(m.user_id)))
    or exists (select 1 from team_members m where m.team_id = p_team and m.user_id = auth.uid())
    or exists (select 1 from teams t join org_staff s on s.org_id = t.org_id
      where t.id = p_team and s.user_id = auth.uid()
        and (s.role <> 'lead' or t.patron_id = s.user_id or exists (select 1 from org_staff_sports ss where ss.org_id = s.org_id and ss.user_id = s.user_id and ss.sport_id = t.sport_id)))
    or exists (select 1 from team_members m join guardianships g on g.child_id = m.user_id where m.team_id = p_team and g.guardian_id = auth.uid())
    or exists (select 1 from platform_admins a where a.user_id = auth.uid());
$$;

-- A circle may cover more than one sport (a run and walk group). sport_id stays the main one.
alter table circles add column if not exists also_sport_ids uuid[] not null default '{}';

-- The spot on the map an event happens at, and where a school's grounds are.
alter table competitions add column if not exists location_lat double precision check (location_lat is null or location_lat between -90 and 90);
alter table competitions add column if not exists location_lng double precision check (location_lng is null or location_lng between -180 and 180);
alter table organisations add column if not exists location text check (location is null or char_length(location) <= 160);
alter table organisations add column if not exists location_lat double precision check (location_lat is null or location_lat between -90 and 90);
alter table organisations add column if not exists location_lng double precision check (location_lng is null or location_lng between -180 and 180);
