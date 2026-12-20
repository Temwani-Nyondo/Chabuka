-- Invite links for teams, clubs and competitions, and captain hand-over links.
-- * Teams get one reusable link per person per team (like circles); old single-use team links keep working.
-- * Clubs and academies get a join link (org_id, optionally straight into one of the club's teams: org_team_id).
-- * Competitions get an "enter your team" link for captains (competition_id).
-- * An organiser who adds a team to a competition sends its captain a single-use hand-over link (captain_claim).
-- Re-runnable.

alter table invite_links add column if not exists org_id uuid references organisations (id) on delete cascade;
alter table invite_links add column if not exists org_team_id uuid references teams (id) on delete set null;
alter table invite_links add column if not exists competition_id uuid references competitions (id) on delete cascade;
alter table invite_links add column if not exists captain_claim boolean not null default false;

-- The personal "join Chabuka" link is the one with nothing attached: narrow it again so club and competition
-- links don't count as someone's personal link.
create unique index if not exists invite_links_personal_one_v3 on invite_links (created_by)
  where multi_use and match_id is null and team_id is null and circle_id is null and org_id is null
    and competition_id is null and revoked_at is null;
drop index if exists invite_links_personal_one_v2;

-- One live reusable link per person per team, per club (and club team), per competition: sharing again reuses it.
create unique index if not exists invite_links_team_one on invite_links (created_by, team_id)
  where team_id is not null and multi_use and revoked_at is null;
create unique index if not exists invite_links_org_one on invite_links (created_by, org_id, coalesce(org_team_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where org_id is not null and multi_use and revoked_at is null;
create unique index if not exists invite_links_competition_one on invite_links (created_by, competition_id)
  where competition_id is not null and multi_use and revoked_at is null;

-- Find a team's open hand-over link quickly.
create index if not exists invite_links_captain_claim_idx on invite_links (team_id) where captain_claim and revoked_at is null;
