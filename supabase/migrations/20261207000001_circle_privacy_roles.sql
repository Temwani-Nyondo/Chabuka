-- Circles gain the same core rules as Angles: privacy (public / private / invite-only), rules and a welcome shown when
-- joining, a category for Discover, a moderator role, join requests, personal invites, and bans. Re-runnable; additive only.

alter table circles add column if not exists privacy text not null default 'public'
  check (privacy in ('public', 'private', 'invite_only'));
alter table circles add column if not exists rules text[] not null default '{}'
  check (coalesce(array_length(rules, 1), 0) <= 10);
alter table circles add column if not exists welcome text check (welcome is null or char_length(welcome) <= 500);
alter table circles add column if not exists category text check (category is null or char_length(category) <= 40);
create index if not exists circles_category_idx on circles (category) where category is not null;

-- Moderators remove posts and members, ban, and answer join requests; they do not change settings or admins.
-- Kept in their own table (circle_admins stays owner/admin), so this migration only adds and never drops.
create table if not exists circle_moderators (
  circle_id uuid not null references circles (id) on delete cascade,
  user_id uuid not null references profiles (id) on delete cascade,
  added_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (circle_id, user_id)
);
alter table circle_moderators enable row level security;

-- "Ask to join" for private circles: the owner, admins and moderators let people in or decline.
create table if not exists circle_join_requests (
  circle_id uuid not null references circles (id) on delete cascade,
  user_id uuid not null references profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (circle_id, user_id)
);

-- A personal invite from a member: the person accepts (joins, even a private or invite-only circle) or declines.
create table if not exists circle_invites (
  circle_id uuid not null references circles (id) on delete cascade,
  user_id uuid not null references profiles (id) on delete cascade,
  invited_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (circle_id, user_id)
);
create index if not exists circle_invites_user_idx on circle_invites (user_id);

-- Bans keep using circle_members.removed_at (a banned person cannot join again, even by link); "remove" now simply
-- takes the person out, and they may join again under the circle's privacy.
alter table circle_members add column if not exists banned_reason text check (banned_reason is null or char_length(banned_reason) <= 200);

alter table circle_join_requests enable row level security;
alter table circle_invites enable row level security;
-- No policies: the API (service role) reads and writes both after its own checks.
