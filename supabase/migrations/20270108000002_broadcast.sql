-- What an organiser puts on their Chabuka TV broadcast, and timing points along a race course.
alter table competitions add column if not exists broadcast jsonb not null default '{}'::jsonb;
alter table race_distances add column if not exists split_points jsonb not null default '[]'::jsonb;

-- Kept apart from race_finish_marks so a checkpoint can never be read as a finish.
create table if not exists race_split_marks (
  id uuid primary key default gen_random_uuid(),
  distance_id uuid not null references race_distances (id) on delete cascade,
  km numeric not null check (km > 0),
  bib integer not null,
  recorded_at timestamptz not null,
  recorded_by uuid references profiles (id) on delete set null,
  client_id text not null,
  voided boolean not null default false,
  created_at timestamptz not null default now(),
  unique (distance_id, client_id)
);
create index if not exists race_split_marks_distance on race_split_marks (distance_id, km, recorded_at);
-- No policies: only the API reads or writes it.
alter table race_split_marks enable row level security;
