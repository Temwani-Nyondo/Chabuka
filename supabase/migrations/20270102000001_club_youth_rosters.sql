-- Under-18 sides of clubs and academies get the same protection as school sides (20270101000002): their members are
-- readable only by the players, the organisation's staff, the players' guardians and Chabuka admins.
-- apps/api/src/roster.ts applies the same rule to what the API returns.
create or replace function can_see_roster(p_team uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (
      select 1 from teams t join organisations o on o.id = t.org_id
      where t.id = p_team and o.kind in ('school', 'club', 'academy')
        and exists (select 1 from team_members m where m.team_id = t.id and is_minor(m.user_id)))
    or exists (select 1 from team_members m where m.team_id = p_team and m.user_id = auth.uid())
    or exists (select 1 from teams t join org_staff s on s.org_id = t.org_id where t.id = p_team and s.user_id = auth.uid())
    or exists (select 1 from team_members m join guardianships g on g.child_id = m.user_id where m.team_id = p_team and g.guardian_id = auth.uid())
    or exists (select 1 from platform_admins a where a.user_id = auth.uid());
$$;
