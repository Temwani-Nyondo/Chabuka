-- Who a game is for, held by the database so no screen or script can step around it.
-- Under-18s are never in open pickup games or circles. Women's and men's games are for those who say so.
-- A team's own sessions (team_id set) are not open games: its squad is its own rule.

alter table matches add column if not exists crowd text not null default 'adults' check (crowd in ('adults', 'women', 'men'));
alter table match_series add column if not exists crowd text not null default 'adults' check (crowd in ('adults', 'women', 'men'));

-- Gender as people typed it, read the way races already read it.
create or replace function gender_of(p_id uuid)
returns text language sql stable security definer set search_path = public as $$
  select case
    when lower(trim(coalesce(gender, ''))) like 'f%' or lower(trim(coalesce(gender, ''))) like 'w%' then 'female'
    when lower(trim(coalesce(gender, ''))) like 'm%' then 'male'
  end from profiles where id = p_id;
$$;

create or replace function fits_crowd(p_crowd text, p_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select not is_minor(p_id) and (
    p_crowd = 'adults'
    or (p_crowd = 'women' and coalesce(gender_of(p_id), '') = 'female')
    or (p_crowd = 'men' and coalesce(gender_of(p_id), '') = 'male'));
$$;

create or replace function in_match(p_match uuid, p_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from match_participants where match_id = p_match and user_id = p_id);
$$;

create or replace function can_see_match(p_match uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from matches m where m.id = p_match
    and (m.kind <> 'players' or m.organiser_id = auth.uid() or in_match(m.id, auth.uid()) or fits_crowd(m.crowd, auth.uid())));
$$;

-- A game someone may not join is not shown to them, and nor is who is in it.
drop policy if exists matches_read on matches;
create policy matches_read on matches for select using (
  auth.role() = 'authenticated'
  and (kind <> 'players' or organiser_id = auth.uid() or in_match(id, auth.uid()) or fits_crowd(crowd, auth.uid())));
drop policy if exists participants_read on match_participants;
create policy participants_read on match_participants for select using (
  auth.role() = 'authenticated' and (user_id = auth.uid() or can_see_match(match_id)));

create or replace function matches_crowd_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    -- People joined on the strength of who it was for.
    if new.crowd is distinct from old.crowd then raise exception 'crowd: who a game is for cannot be changed'; end if;
  elsif new.kind = 'players' and new.team_id is null and not fits_crowd(new.crowd, new.organiser_id) then
    raise exception 'crowd: you cannot host this game';
  end if;
  return new;
end $$;
drop trigger if exists matches_crowd_guard_trg on matches;
create trigger matches_crowd_guard_trg before insert or update of crowd on matches for each row execute function matches_crowd_guard();

create or replace function participants_crowd_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare m record;
begin
  if new.status <> 'joined' or (tg_op = 'UPDATE' and old.status = 'joined') then return new; end if;
  select kind, crowd, team_id into m from matches where id = new.match_id;
  if m.kind = 'players' and m.team_id is null and not fits_crowd(m.crowd, new.user_id) then
    raise exception 'crowd: this game is not open to this person';
  end if;
  return new;
end $$;
drop trigger if exists participants_crowd_guard_trg on match_participants;
create trigger participants_crowd_guard_trg before insert or update on match_participants for each row execute function participants_crowd_guard();

-- Circles are adults only, and a women's or men's circle stays that way.
create or replace function circle_members_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare wanted text[]; mine text;
begin
  if is_minor(new.user_id) then raise exception 'crowd: circles are for adults'; end if;
  select array_agg(case when lower(g) like 'w%' or lower(g) like 'f%' then 'female' when lower(g) like 'm%' then 'male' end)
    into wanted from circles c, unnest(c.genders) g where c.id = new.circle_id;
  if wanted is not null and array_position(wanted, null) is null then
    mine := gender_of(new.user_id);
    if mine is null or not (mine = any (wanted)) then raise exception 'crowd: this circle is not open to this person'; end if;
  end if;
  return new;
end $$;
drop trigger if exists circle_members_guard_trg on circle_members;
create trigger circle_members_guard_trg before insert on circle_members for each row execute function circle_members_guard();

-- Someone under 18 cannot edit their own way out of it. A parent, or Chabuka, can correct a mistake.
create or replace function profiles_age_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() = old.id and is_minor(old.id)
     and (new.birth_date is distinct from old.birth_date or new.birth_year is distinct from old.birth_year or new.account_kind is distinct from old.account_kind) then
    raise exception 'crowd: ask a parent or Chabuka to correct your age';
  end if;
  return new;
end $$;
drop trigger if exists profiles_age_guard_trg on profiles;
create trigger profiles_age_guard_trg before update on profiles for each row execute function profiles_age_guard();
