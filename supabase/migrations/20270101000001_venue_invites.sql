-- A link that makes someone a manager of a venue, like the school staff link: the owner sends it, one adult uses it
-- once. Written and read by the API alone.

create table if not exists venue_invites (
  code text primary key,
  venue_id uuid not null references venues (id) on delete cascade,
  invited_by uuid not null references profiles (id) on delete cascade,
  expires_at timestamptz not null,
  used_by uuid references profiles (id) on delete set null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

alter table venue_invites enable row level security;
