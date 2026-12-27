-- Who is in a school's youth side is not for strangers. Before this, any signed-in account could read every team's
-- members. A side is protected when its team belongs to a school and anyone in it is under 18. Its players, the school's
-- staff, the players' guardians and Chabuka admins still see it. The team itself, its fixtures and table place stay
-- readable. apps/api/src/roster.ts applies the same rule to what the API returns.
create or replace function can_see_roster(p_team uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (
      select 1 from teams t join organisations o on o.id = t.org_id
      where t.id = p_team and o.kind = 'school'
        and exists (select 1 from team_members m where m.team_id = t.id and is_minor(m.user_id)))
    or exists (select 1 from team_members m where m.team_id = p_team and m.user_id = auth.uid())
    or exists (select 1 from teams t join org_staff s on s.org_id = t.org_id where t.id = p_team and s.user_id = auth.uid())
    or exists (select 1 from team_members m join guardianships g on g.child_id = m.user_id where m.team_id = p_team and g.guardian_id = auth.uid())
    or exists (select 1 from platform_admins a where a.user_id = auth.uid());
$$;
revoke all on function can_see_roster(uuid) from public, anon;
grant execute on function can_see_roster(uuid) to authenticated;

drop policy if exists team_members_read on team_members;
create policy team_members_read on team_members for select using (
  auth.role() = 'authenticated' and (user_id = auth.uid() or can_see_roster(team_id))
);
