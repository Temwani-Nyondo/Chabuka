-- Circles: invite links, archiving, the WhatsApp community link, teams as members; and clearable reminders.

-- A circle invite link (shared on WhatsApp): anyone with it sees the circle and can join, under the circle's own rules.
alter table invite_links add column if not exists circle_id uuid references circles (id) on delete cascade;
create index if not exists invite_links_circle_idx on invite_links (circle_id) where circle_id is not null;

-- Archived: hidden from lists and Discover, read-only, history kept; the owner can bring it back.
alter table circles add column if not exists archived_at timestamptz;
-- Where the circle's conversation happens. Shown to members only.
alter table circles add column if not exists whatsapp_url text
  check (whatsapp_url is null or whatsapp_url ~ '^https://(chat\.whatsapp\.com|wa\.me|whatsapp\.com/channel)/');

-- A team in a circle: its players join the circle (those the circle's rules allow), and so do players who join later.
create table if not exists circle_teams (
  circle_id uuid not null references circles (id) on delete cascade,
  team_id uuid not null references teams (id) on delete cascade,
  added_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (circle_id, team_id)
);
create index if not exists circle_teams_team_idx on circle_teams (team_id);
alter table circle_teams enable row level security;
drop policy if exists circle_teams_read on circle_teams;
create policy circle_teams_read on circle_teams for select using (auth.role() = 'authenticated');

-- Reminders a person has cleared or snoozed ("add the result" for a game): kept on the server so every device agrees.
create table if not exists prompt_dismissals (
  user_id uuid not null references profiles (id) on delete cascade,
  kind text not null check (char_length(kind) between 1 and 40),
  target_id text not null check (char_length(target_id) between 1 and 80),
  until timestamptz,
  created_at timestamptz not null default now(),
  primary key (user_id, kind, target_id)
);
alter table prompt_dismissals enable row level security;
drop policy if exists prompt_dismissals_own on prompt_dismissals;
create policy prompt_dismissals_own on prompt_dismissals for select using (auth.uid() = user_id);
