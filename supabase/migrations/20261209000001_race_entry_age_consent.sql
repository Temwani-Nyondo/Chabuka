-- Race entries no longer ask for a date of birth. Entrants confirm the distance's age limit (only when it has one)
-- and pick their age group (only when the race gives results by age group). Older entries keep their birth_date.
alter table race_entries alter column birth_date drop not null;
alter table race_entries add column if not exists age_confirmed_at timestamptz;
