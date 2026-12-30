-- Child protection and policy acceptance. Everything here is read and written by the API only.

create table if not exists public.safeguarding_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  about text not null check (char_length(about) between 10 and 4000),
  page text check (page is null or char_length(page) <= 300),
  status text not null default 'open' check (status in ('open', 'closed')),
  due_at timestamptz not null,
  outcome text,
  closed_by uuid references public.profiles (id) on delete set null,
  closed_at timestamptz,
  created_at timestamptz not null default now()
);

-- A school's director says a named member of staff has been checked before they see pupils.
create table if not exists public.staff_declarations (
  org_id uuid not null references public.organisations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  declared_by uuid references public.profiles (id) on delete set null,
  declared_by_name text not null,
  declared_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

-- Who opened a list of children, once a day per person and organisation.
create table if not exists public.pupil_access_log (
  org_id uuid not null references public.organisations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  day date not null,
  first_at timestamptz not null default now(),
  primary key (org_id, user_id, day)
);

alter table public.safeguarding_reports enable row level security;
alter table public.staff_declarations enable row level security;
alter table public.pupil_access_log enable row level security;
revoke all on public.safeguarding_reports, public.staff_declarations, public.pupil_access_log from anon, authenticated;

alter table public.profiles add column if not exists terms_version text;

-- Who accepted the safeguarding rules and the school data agreement for an organisation, and when.
alter table public.organisations add column if not exists safeguarding_accepted_at timestamptz;
alter table public.organisations add column if not exists safeguarding_accepted_by uuid references public.profiles (id) on delete set null;
