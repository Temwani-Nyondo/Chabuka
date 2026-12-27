-- Membership fees and fundraisers for a team, a club or school, or a circle. Paid on WaitApp into the account of the adult
-- the team, club or circle named; Chabuka keeps who has paid. API only: no client reads or writes these tables.
create table if not exists money_items (
  id uuid primary key default gen_random_uuid(),
  owner_kind text not null check (owner_kind in ('team', 'org', 'circle')),
  owner_id uuid not null,
  kind text not null check (kind in ('membership', 'fundraiser')),
  title text not null check (char_length(title) between 2 and 100),
  -- A membership's price; a fundraiser's smallest gift.
  amount numeric(12, 2) not null check (amount > 0),
  goal numeric(12, 2) check (goal is null or goal > 0),
  due_on date,
  currency text,
  waitapp_event_id text unique,
  waitapp_checkout_url text,
  closed_at timestamptz,
  created_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists money_items_owner on money_items (owner_kind, owner_id, created_at desc);
alter table money_items enable row level security;
revoke all on money_items from anon, authenticated;

create table if not exists money_payments (
  -- WaitApp's payment id, or "manual:<item>:<member>" for money a manager says they were handed.
  payment_id text primary key,
  item_id uuid not null references money_items (id) on delete cascade,
  -- Who it pays for. Null for a gift to a fundraiser.
  member_id uuid references profiles (id) on delete set null,
  amount numeric(12, 2) not null check (amount >= 0),
  ticket_ids text[] not null default '{}',
  refunded boolean not null default false,
  recorded_by uuid references profiles (id) on delete set null,
  paid_at timestamptz not null default now()
);
create index if not exists money_payments_item on money_payments (item_id);
alter table money_payments enable row level security;
revoke all on money_payments from anon, authenticated;
