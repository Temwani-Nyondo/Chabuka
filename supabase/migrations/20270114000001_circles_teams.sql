-- Circles and teams: challenges made inside a circle, teams joining and leaving an organisation.

-- A challenge made in a circle is for that circle's teams; the game it becomes belongs to the circle.
alter table public.challenges add column if not exists circle_id uuid references public.circles (id) on delete set null;
create index if not exists challenges_circle_idx on public.challenges (circle_id) where circle_id is not null;

-- left_org_at: the team left its organisation; it has 30 days before its own fee is due.
alter table public.teams add column if not exists left_org_at timestamptz;

-- A join needs both sides: whoever asks first leaves a row, the other side answers it.
create table if not exists public.org_team_requests (
  org_id uuid not null references public.organisations (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete cascade,
  asked_by text not null check (asked_by in ('team', 'organisation')),
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (org_id, team_id)
);
alter table public.org_team_requests enable row level security;
revoke all on public.org_team_requests from anon, authenticated;

-- The limits (a paid team to challenge, five circles each) are checked by the API, so it is the only writer.
drop policy if exists challenges_insert_own on public.challenges;
drop policy if exists circles_insert_own on public.circles;
