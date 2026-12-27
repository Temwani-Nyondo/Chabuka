-- A WaitApp organiser account can belong to a team, a club or school, or a circle, not only to one person. API only:
-- the tokens are encrypted by the server and no client may read or write either table.

create table if not exists entity_waitapp_links (
  entity_kind text not null check (entity_kind in ('team', 'org', 'circle')),
  entity_id uuid not null,
  restaurant_id text not null,
  token_enc text not null,
  organiser_name text,
  currency text,
  payee_name text not null check (char_length(payee_name) between 2 and 80),
  linked_by uuid references profiles (id) on delete set null,
  linked_at timestamptz not null default now(),
  primary key (entity_kind, entity_id)
);
alter table entity_waitapp_links enable row level security;
revoke all on entity_waitapp_links from anon, authenticated;

-- Which account each thing on sale was opened under (keyed by the id sent to WaitApp), so changing a link never moves a
-- live sale to another account. No row: it was sold through the person's own link.
create table if not exists waitapp_sale_sellers (
  sale_id uuid primary key,
  entity_kind text not null check (entity_kind in ('team', 'org', 'circle')),
  entity_id uuid not null,
  created_at timestamptz not null default now()
);
alter table waitapp_sale_sellers enable row level security;
revoke all on waitapp_sale_sellers from anon, authenticated;
