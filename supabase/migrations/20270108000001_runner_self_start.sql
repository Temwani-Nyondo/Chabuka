-- A runner may say they have set off, so the race TV can show how long they have been running. Opt-in, no location.
alter table race_entries add column if not exists self_started_at timestamptz;
