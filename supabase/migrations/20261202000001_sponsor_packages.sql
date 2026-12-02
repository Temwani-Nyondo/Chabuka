-- Sponsorship (Chabuka for Organisations, phase 4).
-- The organiser offers sponsor packages for an event (title, gold, partner, supporter: a price, what the sponsor gets,
-- how many are available). A company picks one on the public event page, fills in its name, logo and contact, and pays
-- on WaitApp (ref "sponsor:<orderId>"), or the organiser marks it paid when the money arrives another way (a bank
-- transfer against an invoice). Paid: the sponsor's logo goes up in the tier they bought.
create table if not exists competition_sponsor_packages (
  id uuid primary key default gen_random_uuid(),
  competition_id uuid not null references competitions (id) on delete cascade,
  tier text not null check (tier in ('title', 'gold', 'partner', 'supporter')),
  name text not null check (char_length(name) between 1 and 60),
  price numeric not null check (price > 0),
  benefits text check (benefits is null or char_length(benefits) <= 600),
  slots integer not null default 1 check (slots between 1 and 50),
  waitapp_tier_id text,
  sort integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists sponsor_packages_comp_idx on competition_sponsor_packages (competition_id);

create table if not exists competition_sponsor_orders (
  id uuid primary key default gen_random_uuid(),
  competition_id uuid not null references competitions (id) on delete cascade,
  package_id uuid not null references competition_sponsor_packages (id) on delete restrict,
  company text not null check (char_length(company) between 2 and 120),
  logo_url text,
  website text,
  contact_name text not null,
  contact_email text not null,
  contact_phone text,
  status text not null default 'pending' check (status in ('pending', 'paid', 'cancelled')),
  paid_via text check (paid_via is null or paid_via in ('waitapp', 'offline')),
  payment_id text,
  amount numeric,
  currency text,
  sponsor_id uuid references competition_sponsors (id) on delete set null,
  created_at timestamptz not null default now(),
  paid_at timestamptz
);
create index if not exists sponsor_orders_comp_idx on competition_sponsor_orders (competition_id);

alter table competitions add column if not exists sponsor_event_id text;
alter table competitions add column if not exists sponsor_checkout_url text;
alter table competitions add column if not exists sponsor_currency text;
alter table competitions add column if not exists sponsor_sale_id uuid;

alter table competition_sponsor_packages enable row level security;
alter table competition_sponsor_orders enable row level security;
-- No policies: the server reads and writes both (public pages get packages through the API; orders hold contacts).
