-- A venue's own repeat bookings can run for up to a year. Players' requests stay at 12 weeks, which the API enforces.
alter table booking_groups drop constraint if exists booking_groups_weeks_check;
alter table booking_groups add constraint booking_groups_weeks_check check (weeks between 1 and 53);
