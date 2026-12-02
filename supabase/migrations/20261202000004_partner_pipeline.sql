-- Partner pipeline (Chabuka for Organisations, phase 7): the organisations Chabuka is talking to (Grassroot Soccer, World
-- Vision, schools associations, corporate CSR teams), where each stands, the kind of agreement, and the next step.
-- Admin-only; kept by the server.
create table if not exists partner_pipeline (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 120),
  org_id uuid references organisations (id) on delete set null,
  kind text check (kind is null or char_length(kind) <= 40),
  stage text not null default 'lead' check (stage in ('lead', 'contacted', 'talking', 'pilot', 'active', 'paused', 'lost')),
  agreement text check (agreement is null or agreement in ('commission', 'funded', 'quoted')),
  contact text check (contact is null or char_length(contact) <= 200),
  next_step text check (next_step is null or char_length(next_step) <= 300),
  next_date date,
  value_note text check (value_note is null or char_length(value_note) <= 200),
  notes text check (notes is null or char_length(notes) <= 2000),
  updated_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table partner_pipeline enable row level security;
-- No policies: only the server (for platform admins) reads and writes it.
