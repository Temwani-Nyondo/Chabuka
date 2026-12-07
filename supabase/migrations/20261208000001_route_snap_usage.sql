-- Road-following for course drawing goes through the API (Google Routes and Roads with a server key), so every
-- request is counted here and capped per race, per user and app-wide each day (Africa/Lusaka days). Additive only.

create table if not exists route_snap_usage (
  day date not null,
  race_id uuid not null references competitions(id) on delete cascade,
  user_id uuid not null,
  routes_calls integer not null default 0 check (routes_calls >= 0),
  roads_calls integer not null default 0 check (roads_calls >= 0),
  primary key (day, race_id, user_id)
);

create index if not exists route_snap_usage_user_day on route_snap_usage (user_id, day);

alter table route_snap_usage enable row level security;
-- No policies: only the API (service role) reads and writes it.
