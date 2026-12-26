-- Venue pages and booking: named slot types on a space (length, price, days and hours), how short and how far ahead
-- it can be booked, and what each booking is for. Additive only.

alter table public.venue_spaces
  add column if not exists sessions jsonb not null default '[]'::jsonb,
  add column if not exists min_notice_min integer not null default 0 check (min_notice_min between 0 and 10080),
  add column if not exists max_days_ahead integer check (max_days_ahead between 1 and 365);

-- purpose: who it is for (team, open, private). plan: the game to create once the venue confirms.
alter table public.bookings
  add column if not exists purpose text check (purpose in ('team', 'open', 'private')),
  add column if not exists session_name text,
  add column if not exists plan jsonb;

alter table public.waitapp_bookings
  add column if not exists purpose text check (purpose in ('team', 'open', 'private')),
  add column if not exists session_name text,
  add column if not exists plan jsonb;

alter table public.matches
  add column if not exists team_id uuid references public.teams (id) on delete set null;

-- A challenge from a booked match is for one named team: only the two teams see it and only that team can take it up.
alter table public.challenges
  add column if not exists target_team_id uuid references public.teams (id) on delete cascade;

drop policy if exists challenges_read on public.challenges;
create policy challenges_read on public.challenges for select using (
  auth.role() = 'authenticated'
  and (
    target_team_id is null
    or status = 'accepted'
    or exists (select 1 from public.team_members m where m.user_id = auth.uid() and m.team_id in (challenges.team_id, challenges.target_team_id))
  )
);

-- Who cancelled, when Chabuka asked WaitApp to: that path tells its own people.
alter table public.waitapp_bookings add column if not exists cancelled_by text check (cancelled_by in ('guest', 'venue'));
