-- Circles, six weeks after they joined the menu. Read only; run in the Supabase SQL editor.

-- Weekly: people who opened Circles, against everyone who signed in that week (last_sign_in_at only keeps the latest,
-- so older weeks are under-counted), joins, and circles where three or more different people posted.
with weeks as (select generate_series(date_trunc('week', now()) - interval '6 weeks', date_trunc('week', now()), interval '1 week')::date as week)
select w.week,
  (select count(distinct user_id) from circle_opens where day >= w.week and day < w.week + 7) as opened,
  (select count(*) from auth.users where last_sign_in_at >= w.week and last_sign_in_at < w.week + 7) as signed_in_about,
  (select count(*) from circle_members where created_at >= w.week and created_at < w.week + 7) as joins,
  (select count(*) from (select circle_id from circle_posts where deleted_at is null and created_at >= w.week and created_at < w.week + 7
     group by circle_id having count(distinct author_id) >= 3) a) as lively_circles
from weeks w order by w.week;
