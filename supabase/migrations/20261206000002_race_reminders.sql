-- Race reminders (race kit, phase 5): each runner gets each reminder once (the evening before race-pack day, the evening
-- before the race, and an hour before the gates open). This records what was sent.
create table if not exists race_reminders_sent (
  entry_id uuid not null references race_entries (id) on delete cascade,
  kind text not null check (kind in ('pack_eve', 'race_eve', 'gates_soon')),
  sent_at timestamptz not null default now(),
  primary key (entry_id, kind)
);
alter table race_reminders_sent enable row level security;
-- No policies: only the server reads or writes it.
