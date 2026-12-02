-- Fundraising for a cause (Chabuka for Organisations, phase 3).
-- An event hosted by an organisation whose charity registration Chabuka has verified can take donations through
-- WaitApp: the giver chooses the amount, WaitApp pays the organisation, and Chabuka adds the gifts up toward the event's
-- goal. A gift can be credited to a team (teams raise for the cause and a leaderboard shows who raised most).
alter table competitions add column if not exists fundraising_goal numeric check (fundraising_goal is null or fundraising_goal > 0);
alter table competitions add column if not exists donation_sale_id uuid;
alter table competitions add column if not exists donation_event_id text;
alter table competitions add column if not exists donation_checkout_url text;
alter table competitions add column if not exists donation_currency text;
alter table competitions add column if not exists donation_min numeric;
alter table competitions add column if not exists donation_suggested jsonb not null default '[]'::jsonb;
create index if not exists competitions_donation_event_idx on competitions (donation_event_id) where donation_event_id is not null;

create table if not exists competition_donations (
  payment_id text primary key,
  competition_id uuid not null references competitions (id) on delete cascade,
  team_id uuid references teams (id) on delete set null,
  amount numeric not null check (amount > 0),
  currency text,
  ticket_ids text[] not null default '{}',
  refunded boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists competition_donations_comp_idx on competition_donations (competition_id);
alter table competition_donations enable row level security;
-- No policies: only the server reads or writes it. Givers' names and contacts stay on WaitApp.
