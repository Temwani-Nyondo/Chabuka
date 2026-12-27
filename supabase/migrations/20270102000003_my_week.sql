-- "My week": for each sport, the parts of each weekday someone can usually play. Replaces free_tonight, which only
-- covered the same evening (that table is left in place, no longer used). Only the API reads or writes these, so
-- organisers can be given a count and never a name.
create table if not exists play_times (
  user_id uuid not null references profiles (id) on delete cascade,
  sport_id uuid not null references sports (id) on delete cascade,
  day smallint not null check (day between 0 and 6),
  time_band text not null check (time_band in ('morning', 'afternoon', 'evening')),
  primary key (user_id, sport_id, day, time_band)
);
create index if not exists play_times_slot on play_times (sport_id, day, time_band);
alter table play_times enable row level security;

create table if not exists play_invites (
  user_id uuid primary key references profiles (id) on delete cascade,
  invite boolean not null default false,
  radius_km integer not null default 10 check (radius_km between 1 and 50),
  lat double precision,
  lng double precision,
  -- One invite a day at most.
  last_invited_on date
);
alter table play_invites enable row level security;
