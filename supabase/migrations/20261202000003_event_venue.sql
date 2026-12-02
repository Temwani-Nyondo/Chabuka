-- Venues in the event (Chabuka for Organisations, phase 6): the organiser books the venue's pitches or courts for the
-- whole event (several spaces, one or more days) in one go. Each booking remembers the event it is for.
alter table bookings add column if not exists competition_id uuid references competitions (id) on delete set null;
alter table waitapp_bookings add column if not exists competition_id uuid references competitions (id) on delete set null;
create index if not exists bookings_competition_idx on bookings (competition_id) where competition_id is not null;
create index if not exists waitapp_bookings_competition_idx on waitapp_bookings (competition_id) where competition_id is not null;
