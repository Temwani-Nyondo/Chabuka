-- Closes what a browser could reach around the API: every invite code, joining or leaving a circle directly (which
-- also undid a ban), private circles' posts and members, and the list of children.

-- A code is looked up by the API when someone presents it. Nobody can list them; a person still sees their own.
drop policy if exists invite_links_claim on invite_links;

-- Joining and leaving go through the API, which knows the circle's privacy, its bans and who was invited.
drop policy if exists circle_members_write_self on circle_members;
drop policy if exists circle_members_delete_self on circle_members;

create or replace function can_read_circle(p_circle uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from circles c where c.id = p_circle and c.privacy = 'public')
    or exists (select 1 from circle_members m where m.circle_id = p_circle and m.user_id = auth.uid() and m.removed_at is null)
    or exists (select 1 from circle_admins a where a.circle_id = p_circle and a.user_id = auth.uid())
    or exists (select 1 from circle_moderators o where o.circle_id = p_circle and o.user_id = auth.uid());
$$;
revoke all on function can_read_circle(uuid) from public, anon;
grant execute on function can_read_circle(uuid) to authenticated, service_role;

drop policy if exists circle_posts_read on circle_posts;
create policy circle_posts_read on circle_posts for select
  using (auth.role() = 'authenticated' and deleted_at is null and can_read_circle(circle_id));

-- Your own row stays readable, so someone removed from a private circle is still told so.
drop policy if exists circle_members_read on circle_members;
create policy circle_members_read on circle_members for select
  using (auth.role() = 'authenticated' and (user_id = auth.uid() or can_read_circle(circle_id)));

-- How many are in a circle is not private, even when who is in it is.
create or replace function circle_member_counts(p_circles uuid[])
returns table (circle_id uuid, members bigint) language sql stable security definer set search_path = public as $$
  select m.circle_id, count(*) from circle_members m where m.circle_id = any (p_circles) and m.removed_at is null group by m.circle_id;
$$;
revoke all on function circle_member_counts(uuid[]) from public, anon;
grant execute on function circle_member_counts(uuid[]) to authenticated, service_role;

-- A child is listed only to themself, their guardians, their team mates and the staff of their team's organisation.
create or replace function knows_child(p_child uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from guardianships g where g.child_id = p_child and g.guardian_id = auth.uid())
    or exists (select 1 from team_members c join team_members me on me.team_id = c.team_id where c.user_id = p_child and me.user_id = auth.uid())
    or exists (select 1 from team_members c join teams t on t.id = c.team_id join org_staff s on s.org_id = t.org_id where c.user_id = p_child and s.user_id = auth.uid());
$$;
revoke all on function knows_child(uuid) from public, anon;
grant execute on function knows_child(uuid) to authenticated, service_role;

create or replace view public_profiles as
  select
    p.id,
    case
      when not is_minor(p.id) or p.consent_public_name or p.id = auth.uid()
        or exists (select 1 from guardianships g where g.child_id = p.id and g.guardian_id = auth.uid())
      then p.name
      else nullif(trim(split_part(coalesce(p.name, ''), ' ', 1) || ' ' ||
        coalesce(left(nullif(split_part(coalesce(p.name, ''), ' ', 2), ''), 1) || '.', '')), '')
    end as name,
    case when not is_minor(p.id) or p.consent_photos then p.photo_url end as photo_url,
    case when not is_minor(p.id) or p.consent_photos then p.cover_url end as cover_url,
    case when is_minor(p.id) then 'private' else p.visibility end as visibility
  from profiles p
  -- The API reads with the service role and applies its own rules.
  where auth.role() = 'service_role' or p.id = auth.uid() or not is_minor(p.id) or knows_child(p.id);
revoke all on public_profiles from anon;
grant select on public_profiles to authenticated;

-- Only the database's own rules ask this.
revoke all on function gender_of(uuid) from public, anon, authenticated;
grant execute on function gender_of(uuid) to service_role;
