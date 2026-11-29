-- Pool money games (youth plan, phase 6): built, but SWITCHED OFF.
-- Two adult players put the same stake on a casual match; the pot is held until the result is confirmed, then the winner
-- is paid the pot minus Chabuka's cut. Nothing moves real money until POOL_STAKES_ENABLED is on AND a payment provider
-- is connected, which waits for a legal opinion, any licence needed, and the payment provider's written approval.
-- Every movement is a ledger row; money in always equals payouts + Chabuka's cut + refunds.

-- Identity check for money games (18+, a real person): set by an admin or a future verification step.
alter table profiles add column if not exists stakes_verified_at timestamptz;

create table if not exists pool_stakes (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null unique references pool_matches (id) on delete restrict,
  amount numeric not null check (amount > 0),
  currency text not null default 'ZMW',
  -- Chabuka's cut, fixed when the stake is offered (percent of the pot).
  rake_pct numeric not null check (rake_pct >= 0 and rake_pct <= 50),
  status text not null default 'offered'
    check (status in ('offered', 'funding', 'locked', 'settled', 'refunded', 'cancelled', 'held')),
  offered_by uuid not null references profiles (id) on delete restrict,
  accepted_at timestamptz,
  locked_at timestamptz,
  settled_at timestamptz,
  -- Why a stake is held for review (unusual pattern), if it is.
  hold_reason text,
  created_at timestamptz not null default now()
);

create table if not exists pool_stake_ledger (
  id uuid primary key default gen_random_uuid(),
  stake_id uuid not null references pool_stakes (id) on delete restrict,
  -- Null for Chabuka's cut.
  user_id uuid references profiles (id) on delete restrict,
  kind text not null check (kind in ('deposit', 'payout', 'rake', 'refund')),
  amount numeric not null check (amount > 0),
  provider_ref text,
  created_at timestamptz not null default now(),
  unique (stake_id, user_id, kind)
);
create index if not exists pool_stake_ledger_stake_idx on pool_stake_ledger (stake_id);

alter table pool_stakes enable row level security;
alter table pool_stake_ledger enable row level security;
-- API only. No policies: nobody reads or writes money rows directly.
