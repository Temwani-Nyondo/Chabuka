-- Spectator tickets for tournaments and leagues (Chabuka for Organisations, phase 2).
-- The organiser sells day or event passes through WaitApp, in their own WaitApp account's currency, and WaitApp pays
-- them out. Chabuka keeps what it needs to show the sale and count the crowd: the WaitApp event, the tiers, and one row
-- per ticket (issued, used at the gate, refunded). Buyers' emails stay server-side.
alter table competitions add column if not exists spectator_sale_id uuid;
alter table competitions add column if not exists spectator_event_id text;
alter table competitions add column if not exists spectator_checkout_url text;
alter table competitions add column if not exists spectator_currency text;
alter table competitions add column if not exists spectator_tiers jsonb not null default '[]'::jsonb;
create index if not exists competitions_spectator_event_idx on competitions (spectator_event_id) where spectator_event_id is not null;

create table if not exists competition_tickets (
  ticket_id text primary key,
  competition_id uuid not null references competitions (id) on delete cascade,
  payment_id text,
  tier_name text,
  buyer_email text,
  status text not null default 'issued' check (status in ('issued', 'used', 'refunded')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists competition_tickets_comp_idx on competition_tickets (competition_id);
alter table competition_tickets enable row level security;
-- No policies: only the server reads or writes it.
