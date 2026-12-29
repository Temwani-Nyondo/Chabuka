-- School activity days get a broadcast too.
alter table seasons add column if not exists broadcast jsonb not null default '{}'::jsonb;

-- A link for one named person to keep score for one event, with no account.
create table if not exists score_links (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null,
  event_kind text not null check (event_kind in ('race', 'golf', 'matches', 'activity')),
  -- Only a hash is kept: the link itself is shown once, to whoever made it.
  token_hash text not null unique,
  for_name text not null check (char_length(for_name) between 2 and 80),
  for_phone text,
  created_by uuid not null references profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  -- What the person typed when they opened it. Not verified.
  claimed_name text,
  claimed_phone text,
  claimed_at timestamptz,
  device_hash text,
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists score_links_event on score_links (event_id, created_at);

create table if not exists score_link_log (
  id uuid primary key default gen_random_uuid(),
  link_id uuid not null references score_links (id) on delete cascade,
  at timestamptz not null default now(),
  what text not null
);
create index if not exists score_link_log_link on score_link_log (link_id, at);

-- No policies: only the API reads or writes these.
alter table score_links enable row level security;
alter table score_link_log enable row level security;
