-- Reach and impact (Chabuka for Organisations, phase 5).
-- Impact counters the organiser records (people reached, tests done, girls enrolled: their own words and numbers), and a
-- count of who opened the public event page (one per visitor per day, kept as a one-way hash, never an address). Both feed
-- the impact report organisers give funders and sponsors.
alter table competitions add column if not exists impact_metrics jsonb not null default '[]'::jsonb;

create table if not exists competition_page_views (
  competition_id uuid not null references competitions (id) on delete cascade,
  day date not null,
  visitor text not null,
  primary key (competition_id, day, visitor)
);
alter table competition_page_views enable row level security;
-- No policies: only the server writes and counts them.
