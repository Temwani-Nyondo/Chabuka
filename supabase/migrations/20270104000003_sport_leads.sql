-- A school or club can give one person a sport: a sport lead runs that sport's teams, and only that sport's. Like a
-- coach, a lead never sees birth dates or parent links.
alter table org_staff drop constraint if exists org_staff_role_check;
alter table org_staff add constraint org_staff_role_check check (role in ('director', 'coach', 'admin', 'lead'));

create table if not exists org_staff_sports (
  org_id uuid not null,
  user_id uuid not null,
  sport_id uuid not null references sports (id) on delete cascade,
  primary key (org_id, user_id, sport_id),
  foreign key (org_id, user_id) references org_staff (org_id, user_id) on delete cascade
);
alter table org_staff_sports enable row level security;
revoke all on org_staff_sports from anon, authenticated;

-- As 20270102000001, except that a sport lead reads the line-ups of their own sports only.
create or replace function can_see_roster(p_team uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (
      select 1 from teams t join organisations o on o.id = t.org_id
      where t.id = p_team and o.kind in ('school', 'club', 'academy')
        and exists (select 1 from team_members m where m.team_id = t.id and is_minor(m.user_id)))
    or exists (select 1 from team_members m where m.team_id = p_team and m.user_id = auth.uid())
    or exists (select 1 from teams t join org_staff s on s.org_id = t.org_id
      where t.id = p_team and s.user_id = auth.uid()
        and (s.role <> 'lead' or exists (select 1 from org_staff_sports ss where ss.org_id = s.org_id and ss.user_id = s.user_id and ss.sport_id = t.sport_id)))
    or exists (select 1 from team_members m join guardianships g on g.child_id = m.user_id where m.team_id = p_team and g.guardian_id = auth.uid())
    or exists (select 1 from platform_admins a where a.user_id = auth.uid());
$$;
