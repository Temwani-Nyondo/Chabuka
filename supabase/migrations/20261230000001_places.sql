-- Any country (plan Part B, phase 5): a country and time zone on people, organisations, venues, competitions, games and
-- leagues. Everything already stored is Zambia. A new row takes them from where it belongs (its venue, its school or
-- league, or else the person making it), so every way of creating one is covered.

do $$
declare t text;
begin
  foreach t in array array['profiles', 'organisations', 'venues', 'competitions', 'matches', 'leagues'] loop
    if t <> 'leagues' then
      execute format('alter table %I add column if not exists country_code text', t);
    end if;
    execute format('alter table %I add column if not exists time_zone text', t);
    execute format('update %I set country_code = coalesce(country_code, ''ZM''), time_zone = coalesce(time_zone, ''Africa/Lusaka'')', t);
  end loop;
end $$;

-- Leagues had a 'ZM' default, which would hide where they really are.
alter table leagues alter column country_code drop default;
alter table leagues alter column country_code drop not null;

create or replace function set_place() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  r jsonb := to_jsonb(new);
  c text;
  z text;
begin
  if tg_table_name in ('competitions', 'matches') and r ->> 'venue_id' is not null then
    select country_code, time_zone into c, z from venues where id = (r ->> 'venue_id')::uuid;
  end if;
  if c is null and tg_table_name = 'competitions' and r ->> 'league_id' is not null then
    select country_code, time_zone into c, z from leagues where id = (r ->> 'league_id')::uuid;
  end if;
  if c is null and tg_table_name in ('competitions', 'leagues') and r ->> 'org_id' is not null then
    select country_code, time_zone into c, z from organisations where id = (r ->> 'org_id')::uuid;
  end if;
  if c is null and tg_table_name <> 'profiles' then
    select country_code, time_zone into c, z from profiles
      where id = coalesce(r ->> 'owner_id', r ->> 'organiser_id', r ->> 'created_by')::uuid;
  end if;
  new.country_code := upper(coalesce(new.country_code, c, 'ZM'));
  -- A country named without a zone takes the zone of where it came from only when that is the same country.
  if new.time_zone is null then
    new.time_zone := case when c is null or c = new.country_code then coalesce(z, 'Africa/Lusaka') else z end;
  end if;
  new.time_zone := coalesce(new.time_zone, 'Africa/Lusaka');
  if new.country_code !~ '^[A-Z]{2}$' then raise exception 'country_code must be two letters'; end if;
  if not exists (select 1 from pg_timezone_names where name = new.time_zone) then new.time_zone := 'Africa/Lusaka'; end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['profiles', 'organisations', 'venues', 'competitions', 'matches', 'leagues'] loop
    execute format('drop trigger if exists %I on %I', t || '_place', t);
    execute format('create trigger %I before insert or update of country_code, time_zone on %I for each row execute function set_place()', t || '_place', t);
  end loop;
end $$;
