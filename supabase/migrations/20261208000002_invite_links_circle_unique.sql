-- Circle invite links (20261206000001) are multi-use links with circle_id set, but the older "one personal link per
-- person" unique index didn't exclude them, so anyone who already had a personal link got a 500 making a circle link.
-- Narrow the personal rule to links with no circle, and allow one live link per person per circle.

create unique index if not exists invite_links_personal_one_v2 on invite_links (created_by)
  where multi_use and match_id is null and team_id is null and circle_id is null and revoked_at is null;

create unique index if not exists invite_links_circle_one on invite_links (created_by, circle_id)
  where circle_id is not null and multi_use and revoked_at is null;

drop index if exists invite_links_personal_one;
