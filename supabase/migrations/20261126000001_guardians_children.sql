-- Guardians and children (youth plan, phase 1).
-- A child is an ordinary account with no way to sign in (an internal address nobody can receive mail at, no password,
-- no phone), so teams, competitions and records work for them unchanged. One or more guardians manage the child.
-- From 16 a guardian can give the child their own login (a real email); the link to the guardian stays until 18.

alter table profiles add column if not exists account_kind text not null default 'adult';
alter table profiles drop constraint if exists profiles_account_kind_check;
alter table profiles add constraint profiles_account_kind_check check (account_kind in ('adult', 'child'));
alter table profiles add column if not exists birth_date date;
alter table profiles add column if not exists own_login boolean not null default true;
-- What a guardian allows the public to see of a child. Off until a guardian turns it on.
alter table profiles add column if not exists consent_public_name boolean not null default false;
alter table profiles add column if not exists consent_photos boolean not null default false;
alter table profiles add column if not exists consent_public_results boolean not null default false;

create table if not exists guardianships (
  guardian_id uuid not null references profiles (id) on delete cascade,
  child_id uuid not null references profiles (id) on delete cascade,
  relationship text check (relationship is null or char_length(relationship) <= 40),
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (guardian_id, child_id),
  check (guardian_id <> child_id)
);
create index if not exists guardianships_child_idx on guardianships (child_id);

-- A link that lets a second parent or guardian join a child.
create table if not exists guardian_invites (
  code text primary key,
  child_id uuid not null references profiles (id) on delete cascade,
  invited_by uuid not null references profiles (id) on delete cascade,
  expires_at timestamptz not null,
  used_by uuid references profiles (id) on delete set null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

-- Every consent a guardian gives or takes back, kept as a record (data protection).
create table if not exists consent_events (
  id uuid primary key default gen_random_uuid(),
  child_id uuid not null references profiles (id) on delete cascade,
  given_by uuid references profiles (id) on delete set null,
  field text not null,
  value boolean not null,
  created_at timestamptz not null default now()
);
create index if not exists consent_events_child_idx on consent_events (child_id, created_at desc);

-- Under 16 a child has no login. A guardian can issue passes instead:
--   device:   a view-only link opened on the child's phone (schedule, game status, results, team news; and, if the
--             guardian allows, marking availability). Optional 4-digit PIN.
--   calendar: a private calendar-feed link the child's phone calendar subscribes to.
-- Only a hash of the secret is stored. A guardian sees and revokes passes; nothing else is possible with one.
create table if not exists child_passes (
  id uuid primary key default gen_random_uuid(),
  child_id uuid not null references profiles (id) on delete cascade,
  created_by uuid not null references profiles (id) on delete cascade,
  kind text not null check (kind in ('device', 'calendar')),
  label text check (label is null or char_length(label) <= 40),
  token_hash text not null unique,
  pin_hash text,
  can_set_availability boolean not null default false,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists child_passes_child_idx on child_passes (child_id);
alter table child_passes enable row level security;
-- child_passes: no policies; read and written only by the API.

alter table guardianships enable row level security;
alter table guardian_invites enable row level security;
alter table consent_events enable row level security;

-- A guardian sees their own links; a child with their own login sees who their guardians are. Writes go through the API.
drop policy if exists guardianships_read on guardianships;
create policy guardianships_read on guardianships for select using (guardian_id = auth.uid() or child_id = auth.uid());
drop policy if exists consent_events_read on consent_events;
create policy consent_events_read on consent_events for select using (
  exists (select 1 from guardianships g where g.child_id = consent_events.child_id and g.guardian_id = auth.uid())
);
-- guardian_invites: no policies, so only the API (service role) reads or writes them.

-- Under 18: a child account, or an adult account whose date of birth or birth year says so.
create or replace function is_minor(p_id uuid) returns boolean
language sql security definer set search_path = public stable as $$
  select coalesce((
    select p.account_kind = 'child'
        or (p.birth_date is not null and p.birth_date > (current_date - interval '18 years'))
        or (p.birth_date is null and p.birth_year is not null and p.birth_year > extract(year from current_date)::int - 18)
    from profiles p where p.id = p_id
  ), false);
$$;
revoke all on function is_minor(uuid) from public;
grant execute on function is_minor(uuid) to authenticated;

-- What anyone may see of another player. For a minor: first name and initial, and no photo or cover, unless a guardian
-- has allowed more. Their guardians and the minor themself see the full name.
create or replace view public_profiles as
  select
    p.id,
    case
      when not is_minor(p.id) or p.consent_public_name or p.id = auth.uid()
        or exists (select 1 from guardianships g where g.child_id = p.id and g.guardian_id = auth.uid())
      then p.name
      else nullif(trim(split_part(coalesce(p.name, ''), ' ', 1) || ' ' ||
        coalesce(left(nullif(split_part(coalesce(p.name, ''), ' ', 2), ''), 1) || '.', '')), '')
    end as name,
    case when not is_minor(p.id) or p.consent_photos then p.photo_url end as photo_url,
    case when not is_minor(p.id) or p.consent_photos then p.cover_url end as cover_url,
    case when is_minor(p.id) then 'private' else p.visibility end as visibility
  from profiles p;
revoke all on public_profiles from anon;
grant select on public_profiles to authenticated;
