-- Consent first: a parent agrees and adds their child before a school or club holds anything about them.

create table if not exists public.org_parent_links (
  code text primary key,
  org_id uuid not null references public.organisations (id) on delete cascade,
  group_id uuid references public.org_groups (id) on delete set null,
  label text not null check (char_length(label) between 1 and 80),
  created_by uuid not null references public.profiles (id) on delete cascade,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.child_consents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations (id) on delete cascade,
  child_id uuid not null references public.profiles (id) on delete cascade,
  guardian_id uuid references public.profiles (id) on delete set null,
  group_id uuid references public.org_groups (id) on delete set null,
  route text not null check (route in ('link', 'paper')),
  paper_date date,
  paper_number text,
  notice_version text not null,
  public_name boolean not null default false,
  photos boolean not null default false,
  public_results boolean not null default false,
  live_stream boolean not null default false,
  status text not null check (status in ('waiting', 'confirmed', 'rejected')),
  recorded_by uuid references public.profiles (id) on delete set null,
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (org_id, child_id),
  check (route = 'link' or (paper_date is not null and paper_number is not null))
);

alter table public.org_parent_links enable row level security;
alter table public.child_consents enable row level security;
revoke all on public.org_parent_links, public.child_consents from anon, authenticated;

alter table public.profiles add column if not exists consent_live_stream boolean not null default false;
