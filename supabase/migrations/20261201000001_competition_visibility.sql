-- Public event pages (Chabuka for Organisations, phase 0).
-- A public competition can be opened by anyone with its link, without signing in, through the API's public endpoint
-- (/api/public/events/:id and the /e/:id page). The endpoint shows the event, cause, sponsors, fixtures, results and
-- tables, and team names only: never players, contacts or entry details. Row-level security is unchanged: clients still
-- need to be signed in to read competitions directly.
--
-- Competitions inside a season (school and association seasons, which may involve children) start private; everything
-- else starts public. Organisers can change it.
alter table competitions add column if not exists visibility text not null default 'public'
  check (visibility in ('public', 'private'));

update competitions set visibility = 'private' where season_id is not null;
