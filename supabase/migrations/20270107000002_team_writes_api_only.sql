-- A team is changed and deleted through the API, which knows its captains and who holds it now. The database's own rule
-- went by whoever first made the team, so after a hand-over the old owner could still edit or delete it directly.
-- Apply after the API that saves teams with the service client is live.
drop policy if exists teams_update_owner on teams;
drop policy if exists teams_delete_owner on teams;
