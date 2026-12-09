-- Circles, teams and clubs each get one job. A club, school or academy can have an official circle for each sport it
-- plays (one per sport), and adults can ask to join clubs and academies.

alter table circles add column if not exists org_id uuid references organisations (id) on delete set null;
create unique index if not exists circles_org_sport_one on circles (org_id, sport_id) where org_id is not null;

-- Only the API (service role) makes a circle official: clients can't claim a club's name by setting org_id.
create or replace function circles_guard_org() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('request.jwt.claims', true)::json ->> 'role', '') <> 'service_role'
     and new.org_id is distinct from (case when tg_op = 'UPDATE' then old.org_id else null end) then
    raise exception 'Only Chabuka sets a circle''s organisation.';
  end if;
  return new;
end;
$$;
drop trigger if exists circles_guard_org on circles;
create trigger circles_guard_org before insert or update of org_id on circles
  for each row execute function circles_guard_org();

-- Adults asking to join a club or academy. Staff answer through the API; no client access.
create table if not exists org_join_requests (
  org_id uuid not null references organisations (id) on delete cascade,
  user_id uuid not null references profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index if not exists org_join_requests_user_idx on org_join_requests (user_id);
alter table org_join_requests enable row level security;
