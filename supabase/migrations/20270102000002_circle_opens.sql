-- How often Circles are opened, so it can be judged whether people find them: one row per person, day and screen
-- ('hub' is the Circles list, 'circle' one circle). Joins and posts are already dated in their own tables. Only the API
-- reads or writes it. supabase/reports/circles_review.sql reads the results.
create table if not exists circle_opens (
  user_id uuid not null references profiles (id) on delete cascade,
  day date not null,
  what text not null check (what in ('hub', 'circle')),
  primary key (user_id, day, what)
);
alter table circle_opens enable row level security;
