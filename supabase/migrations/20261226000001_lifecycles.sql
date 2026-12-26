-- One game, one truth. Every status in Chabuka moves only along the listed steps, whoever asks; related changes are saved
-- together or not at all; and every accepted change leaves one row of history that drives what follows from it
-- (ratings, notifications, the next round of a draw).

-- --- The allowed moves (the same list as packages/shared/src/lifecycle.ts) ---------------------------------------------
create table if not exists lifecycle_moves (
  entity text not null,
  from_status text not null,
  to_status text not null,
  primary key (entity, from_status, to_status)
);
alter table lifecycle_moves enable row level security;
insert into lifecycle_moves (entity, from_status, to_status) values
  ('matches', 'open', 'full'), ('matches', 'open', 'game_on'), ('matches', 'open', 'finished'), ('matches', 'open', 'postponed'), ('matches', 'open', 'cancelled'), ('matches', 'open', 'no_result'), ('matches', 'full', 'open'), ('matches', 'full', 'game_on'), ('matches', 'full', 'finished'), ('matches', 'full', 'postponed'), ('matches', 'full', 'cancelled'), ('matches', 'full', 'no_result'), ('matches', 'game_on', 'open'), ('matches', 'game_on', 'full'), ('matches', 'game_on', 'finished'), ('matches', 'game_on', 'postponed'), ('matches', 'game_on', 'cancelled'), ('matches', 'game_on', 'no_result'), ('matches', 'postponed', 'open'), ('matches', 'postponed', 'full'), ('matches', 'postponed', 'finished'), ('matches', 'postponed', 'cancelled'), ('matches', 'no_result', 'open'), ('matches', 'no_result', 'full'), ('matches', 'no_result', 'finished'), ('matches', 'no_result', 'postponed'), ('matches', 'finished', 'open'), ('matches', 'finished', 'full'), ('matches', 'finished', 'no_result'),
  ('fixtures', 'scheduled', 'finished'), ('fixtures', 'scheduled', 'postponed'), ('fixtures', 'scheduled', 'disputed'), ('fixtures', 'scheduled', 'cancelled'), ('fixtures', 'postponed', 'scheduled'), ('fixtures', 'postponed', 'finished'), ('fixtures', 'postponed', 'disputed'), ('fixtures', 'postponed', 'cancelled'), ('fixtures', 'disputed', 'scheduled'), ('fixtures', 'disputed', 'finished'), ('fixtures', 'disputed', 'cancelled'), ('fixtures', 'finished', 'scheduled'), ('fixtures', 'finished', 'cancelled'), ('fixtures', 'cancelled', 'scheduled'), ('fixtures', 'cancelled', 'finished'),
  ('fixture_games', 'scheduled', 'live'), ('fixture_games', 'scheduled', 'finished'), ('fixture_games', 'scheduled', 'cancelled'), ('fixture_games', 'live', 'scheduled'), ('fixture_games', 'live', 'finished'), ('fixture_games', 'live', 'cancelled'), ('fixture_games', 'finished', 'scheduled'), ('fixture_games', 'finished', 'cancelled'), ('fixture_games', 'cancelled', 'scheduled'),
  ('pool_matches', 'proposed', 'scheduled'), ('pool_matches', 'proposed', 'declined'), ('pool_matches', 'proposed', 'cancelled'), ('pool_matches', 'scheduled', 'awaiting_confirmation'), ('pool_matches', 'scheduled', 'finished'), ('pool_matches', 'scheduled', 'cancelled'), ('pool_matches', 'awaiting_confirmation', 'scheduled'), ('pool_matches', 'awaiting_confirmation', 'finished'), ('pool_matches', 'awaiting_confirmation', 'disputed'), ('pool_matches', 'awaiting_confirmation', 'cancelled'), ('pool_matches', 'disputed', 'scheduled'), ('pool_matches', 'disputed', 'awaiting_confirmation'), ('pool_matches', 'disputed', 'finished'), ('pool_matches', 'disputed', 'cancelled'), ('pool_matches', 'finished', 'scheduled'),
  ('scoreboards', 'setup', 'live'), ('scoreboards', 'setup', 'paused'), ('scoreboards', 'setup', 'break'), ('scoreboards', 'setup', 'ended'), ('scoreboards', 'live', 'setup'), ('scoreboards', 'live', 'paused'), ('scoreboards', 'live', 'break'), ('scoreboards', 'live', 'ended'), ('scoreboards', 'paused', 'setup'), ('scoreboards', 'paused', 'live'), ('scoreboards', 'paused', 'break'), ('scoreboards', 'paused', 'ended'), ('scoreboards', 'break', 'setup'), ('scoreboards', 'break', 'live'), ('scoreboards', 'break', 'paused'), ('scoreboards', 'break', 'ended'), ('scoreboards', 'ended', 'setup'), ('scoreboards', 'ended', 'live'), ('scoreboards', 'ended', 'paused'), ('scoreboards', 'ended', 'break'),
  ('match_series', 'active', 'ended'),
  ('competitions', 'registration', 'live'), ('competitions', 'registration', 'finished'), ('competitions', 'registration', 'cancelled'), ('competitions', 'live', 'finished'), ('competitions', 'live', 'cancelled'), ('competitions', 'finished', 'live'),
  ('competition_entries', 'pending', 'approved'), ('competition_entries', 'pending', 'rejected'), ('competition_entries', 'pending', 'withdrawn'), ('competition_entries', 'approved', 'rejected'), ('competition_entries', 'approved', 'withdrawn'), ('competition_entries', 'rejected', 'pending'), ('competition_entries', 'rejected', 'approved'), ('competition_entries', 'withdrawn', 'pending'), ('competition_entries', 'withdrawn', 'approved'),
  ('challenges', 'open', 'reschedule_proposed'), ('challenges', 'open', 'accepted'), ('challenges', 'open', 'declined'), ('challenges', 'open', 'expired'), ('challenges', 'reschedule_proposed', 'open'), ('challenges', 'reschedule_proposed', 'accepted'), ('challenges', 'reschedule_proposed', 'declined'), ('challenges', 'reschedule_proposed', 'expired'),
  ('bookings', 'requested', 'confirmed'), ('bookings', 'requested', 'declined'), ('bookings', 'requested', 'cancelled'), ('bookings', 'confirmed', 'cancelled'),
  ('tickets', 'issued', 'used'), ('tickets', 'issued', 'cancelled'),
  ('ticket_orders', 'valid', 'used'), ('ticket_orders', 'valid', 'refunded'), ('ticket_orders', 'valid', 'cancelled'), ('ticket_orders', 'used', 'refunded'), ('ticket_orders', 'used', 'cancelled'),
  ('waitapp_bookings', 'pending', 'accepted'), ('waitapp_bookings', 'pending', 'paid'), ('waitapp_bookings', 'pending', 'declined'), ('waitapp_bookings', 'pending', 'cancelled'), ('waitapp_bookings', 'accepted', 'paid'), ('waitapp_bookings', 'accepted', 'declined'), ('waitapp_bookings', 'accepted', 'cancelled'), ('waitapp_bookings', 'paid', 'cancelled'),
  ('race_entries', 'pending_payment', 'confirmed'), ('race_entries', 'pending_payment', 'cancelled'), ('race_entries', 'pending_payment', 'refunded'), ('race_entries', 'confirmed', 'cancelled'), ('race_entries', 'confirmed', 'refunded'), ('race_entries', 'cancelled', 'confirmed'), ('race_entries', 'cancelled', 'refunded'),
  ('golf_entries', 'pending_payment', 'confirmed'), ('golf_entries', 'pending_payment', 'cancelled'), ('golf_entries', 'pending_payment', 'refunded'), ('golf_entries', 'confirmed', 'cancelled'), ('golf_entries', 'confirmed', 'refunded'), ('golf_entries', 'cancelled', 'confirmed'), ('golf_entries', 'cancelled', 'refunded'),
  ('pool_entries', 'pending_payment', 'confirmed'), ('pool_entries', 'pending_payment', 'cancelled'), ('pool_entries', 'pending_payment', 'refunded'), ('pool_entries', 'confirmed', 'cancelled'), ('pool_entries', 'confirmed', 'refunded'), ('pool_entries', 'cancelled', 'confirmed'), ('pool_entries', 'cancelled', 'refunded'),
  ('pool_stakes', 'offered', 'funding'), ('pool_stakes', 'offered', 'locked'), ('pool_stakes', 'offered', 'held'), ('pool_stakes', 'offered', 'cancelled'), ('pool_stakes', 'offered', 'refunded'), ('pool_stakes', 'held', 'offered'), ('pool_stakes', 'held', 'cancelled'), ('pool_stakes', 'held', 'refunded'), ('pool_stakes', 'funding', 'locked'), ('pool_stakes', 'funding', 'held'), ('pool_stakes', 'funding', 'cancelled'), ('pool_stakes', 'funding', 'refunded'), ('pool_stakes', 'locked', 'settled'), ('pool_stakes', 'locked', 'refunded'),
  ('team_join_requests', 'pending', 'accepted'), ('team_join_requests', 'pending', 'declined'), ('team_join_requests', 'pending', 'withdrawn'),
  ('polls', 'open', 'closed'),
  ('seasons', 'draft', 'open'), ('seasons', 'draft', 'closed'), ('seasons', 'open', 'closed'), ('seasons', 'closed', 'open')
on conflict do nothing;

-- --- History, and the work still to do because of it --------------------------------------------------------------------
create table if not exists lifecycle_events (
  id uuid primary key default gen_random_uuid(),
  entity text not null,
  entity_id uuid not null,
  type text not null,
  actor_id uuid references profiles (id) on delete set null,
  data jsonb not null default '{}'::jsonb,
  -- The same request sent twice carries the same key and changes nothing the second time.
  request_key text unique,
  created_at timestamptz not null default now(),
  -- What follows from the change: each step is ticked off once, and retried until it is.
  steps_done text[] not null default '{}',
  settled_at timestamptz,
  lease_until timestamptz,
  attempts integer not null default 0,
  last_error text
);
create index if not exists lifecycle_events_entity_idx on lifecycle_events (entity, entity_id, created_at desc);
create index if not exists lifecycle_events_waiting_idx on lifecycle_events (created_at) where settled_at is null;
alter table lifecycle_events enable row level security;

-- A notification belongs to the change that caused it, so a retry never tells anyone twice.
alter table notifications add column if not exists dedupe_key text;
create unique index if not exists notifications_once on notifications (user_id, dedupe_key);

-- --- New facts ----------------------------------------------------------------------------------------------------------
alter table matches drop constraint if exists matches_status_check;
alter table matches add constraint matches_status_check
  check (status in ('open', 'full', 'game_on', 'postponed', 'cancelled', 'finished', 'no_result'));
-- Where the result came from, and whether a person has stood by it.
alter table matches add column if not exists result_source text check (result_source in ('manual', 'scoreboard', 'auto'));
alter table matches add column if not exists result_confirmed boolean not null default true;
-- Which week of its series this game is, whatever day it ends up being played.
alter table matches add column if not exists series_date date;
update matches set series_date = (starts_at at time zone 'Africa/Lusaka')::date where series_id is not null and series_date is null;
create unique index if not exists matches_series_week on matches (series_id, series_date) where series_id is not null;

alter table scoreboards add column if not exists last_event_at timestamptz;
alter table scoreboards add column if not exists closed_reason text
  check (closed_reason in ('result', 'manual_result', 'cancelled', 'postponed', 'no_result', 'awarded'));
update scoreboards b set last_event_at = (select max(e.created_at) from scoreboard_events e where e.scoreboard_id = b.id)
  where last_event_at is null;
update scoreboards set closed_reason = 'result' where result_posted and closed_reason is null;
-- Boards left running on games that are already settled close with them, keeping the game's own result.
update scoreboards b set status = 'ended', ended_at = coalesce(b.ended_at, now()), closed_reason = case m.status when 'finished' then 'manual_result' else m.status end
  from matches m where m.id = b.match_id and b.closed_reason is null and m.status in ('finished', 'cancelled', 'postponed');
update scoreboards b set status = 'ended', ended_at = coalesce(b.ended_at, now()), closed_reason = case f.status when 'finished' then 'manual_result' else f.status end
  from fixtures f where f.id = b.fixture_id and b.closed_reason is null and f.status in ('finished', 'cancelled', 'postponed');
update scoreboards b set status = 'ended', ended_at = coalesce(b.ended_at, now()), closed_reason = case p.status when 'finished' then 'manual_result' else 'cancelled' end
  from pool_matches p where p.id = b.pool_match_id and b.closed_reason is null and p.status in ('finished', 'cancelled', 'declined');
create index if not exists scoreboards_untended_idx on scoreboards (last_event_at) where closed_reason is null;

-- Two confirmed bookings can never hold the same pitch, court or table at once. (A tee time is shared, so it is counted instead.)
create extension if not exists btree_gist with schema extensions;
alter table bookings drop constraint if exists bookings_no_overlap;
alter table bookings add constraint bookings_no_overlap exclude using gist (
  space_id extensions.gist_uuid_ops with =, unit_no extensions.gist_int4_ops with =, tstzrange(starts_at, ends_at) with &&
) where (status = 'confirmed' and players is null and space_id is not null and unit_no is not null and starts_at < ends_at);

-- What each pool result did to the two ratings, so it counts once and a correction can take it back.
create table if not exists pool_rating_events (
  match_id uuid primary key references pool_matches (id) on delete cascade,
  winner_id uuid not null references profiles (id) on delete cascade,
  loser_id uuid not null references profiles (id) on delete cascade,
  winner_change integer not null,
  loser_change integer not null,
  created_at timestamptz not null default now()
);
alter table pool_rating_events enable row level security;

-- --- Versions: a change says what it read, and is refused if that has moved on --------------------------------------------
create or replace function bump_version() returns trigger language plpgsql set search_path = public as $$
begin
  new.version := old.version + 1;
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['matches', 'fixtures', 'fixture_games', 'pool_matches', 'scoreboards', 'match_series', 'competitions',
    'challenges', 'bookings', 'waitapp_bookings', 'venues', 'venue_spaces', 'venue_slots', 'race_distances', 'race_entries',
    'golf_entries', 'pool_entries', 'pool_stakes', 'teams', 'seasons', 'polls'] loop
    execute format('alter table %I add column if not exists version integer not null default 0', t);
    execute format('drop trigger if exists bump_version_trg on %I', t);
    execute format('create trigger bump_version_trg before update on %I for each row execute function bump_version()', t);
  end loop;
end $$;

-- --- The guard --------------------------------------------------------------------------------------------------------------
-- 1. A status only moves along the list, for everyone.
-- 2. The columns named in the trigger change only through the API, never straight from someone's browser. The first
--    argument is the status a browser may create a row in ('' for none).
create or replace function lifecycle_guard() returns trigger language plpgsql set search_path = public as $$
declare
  is_api boolean := coalesce(auth.role(), '') = 'service_role' or current_user in ('postgres', 'supabase_admin', 'service_role');
  n jsonb := to_jsonb(new);
  o jsonb;
  i integer;
begin
  if tg_op = 'INSERT' then
    if not is_api then
      if tg_argv[0] = '' or n ->> 'status' is distinct from tg_argv[0] then
        raise exception 'That change is made through Chabuka, not directly.' using errcode = '42501';
      end if;
      for i in 1 .. tg_nargs - 1 loop
        if tg_argv[i] <> 'status' and n -> tg_argv[i] is distinct from 'null'::jsonb then
          raise exception 'That change is made through Chabuka, not directly.' using errcode = '42501';
        end if;
      end loop;
    end if;
    return new;
  end if;
  o := to_jsonb(old);
  if not is_api then
    for i in 1 .. tg_nargs - 1 loop
      if n -> tg_argv[i] is distinct from o -> tg_argv[i] then
        raise exception 'That change is made through Chabuka, not directly.' using errcode = '42501';
      end if;
    end loop;
  end if;
  if n ->> 'status' is distinct from o ->> 'status'
     and coalesce(current_setting('chabuka.repair', true), '') <> 'on'
     and exists (select 1 from lifecycle_moves m where m.entity = tg_table_name)
     and not exists (select 1 from lifecycle_moves m where m.entity = tg_table_name and m.from_status = o ->> 'status' and m.to_status = n ->> 'status') then
    raise exception '% cannot go from % to %', tg_table_name, o ->> 'status', n ->> 'status' using errcode = 'LC001';
  end if;
  return new;
end;
$$;

do $$
declare
  g text[];
  guards text[][] := array[
    ['matches', '''open'', ''status'', ''home_score'', ''away_score'', ''result_source'', ''series_date'''],
    ['fixtures', ''''', ''status'', ''home_score'', ''away_score'', ''winner_team_id'', ''reported_side'', ''reported_home'', ''reported_away'', ''result_kind'''],
    ['fixture_games', ''''', ''status'', ''home_score'', ''away_score'', ''winner_side'''],
    ['pool_matches', ''''', ''status'', ''frames_a'', ''frames_b'', ''winner_side'''],
    ['scoreboards', ''''', ''status'', ''home_score'', ''away_score'', ''result_posted'', ''closed_reason'''],
    ['match_series', ''''', ''status'''],
    ['match_participants', ''''', ''status'''],
    ['competitions', ''''', ''status'''],
    ['competition_entries', ''''', ''status'', ''fee_status'''],
    ['challenges', '''open'', ''status'', ''match_id'', ''opponent_team_id'''],
    ['race_entries', ''''', ''status'''],
    ['golf_entries', ''''', ''status'''],
    ['pool_entries', ''''', ''status'''],
    ['pool_stakes', ''''', ''status'''],
    ['ticket_orders', ''''', ''status'''],
    ['waitapp_bookings', ''''', ''status'''],
    ['team_join_requests', ''''', ''status'''],
    ['seasons', ''''', ''status'''],
    ['polls', '''open'', ''status'''],
    ['bookings', ''''', ''status'', ''unit_no'''],
    ['tickets', ''''', ''status''']
  ];
begin
  foreach g slice 1 in array guards loop
    execute format('drop trigger if exists lifecycle_guard_trg on %I', g[1]);
    execute format('create trigger lifecycle_guard_trg before insert or update on %I for each row execute function lifecycle_guard(%s)', g[1], g[2]);
  end loop;
end $$;

-- A game's status is not something a player can leave behind: withdrawing goes through the API too.
create or replace function participants_delete_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if coalesce(auth.role(), '') = 'service_role' or current_user in ('postgres', 'supabase_admin', 'service_role') then
    return old;
  end if;
  raise exception 'That change is made through Chabuka, not directly.' using errcode = '42501';
end;
$$;
drop trigger if exists participants_delete_guard_trg on match_participants;
create trigger participants_delete_guard_trg before delete on match_participants for each row execute function participants_delete_guard();

-- --- One change set, all or nothing -------------------------------------------------------------------------------------------
-- p = {
--   checks: [{ table, id, version?, touch? }]   locked in a fixed order; refused if the version has moved on
--   event:  { entity, entity_id, type, actor_id?, data?, key? }   recorded first: a repeated key changes nothing
--   writes: [{ op: 'update'|'insert'|'delete', table, where?, set?, row?, rows?, expect?, onConflict? }]
-- }
create or replace function apply_change(p jsonb) returns jsonb language plpgsql set search_path = public as $$
declare
  allowed constant text[] := array['matches', 'match_participants', 'match_series', 'series_regulars', 'match_ticketing',
    'fixtures', 'fixture_games', 'pool_matches', 'pool_ratings', 'pool_rating_events', 'scoreboards', 'scoreboard_events', 'scoreboard_players',
    'competitions', 'competition_entries', 'competition_entry_details', 'league_seasons', 'challenges', 'bookings', 'tickets', 'ticket_orders', 'waitapp_bookings',
    'venues', 'venue_spaces', 'venue_slots', 'venue_closures', 'booking_groups', 'race_entry_private', 'race_results', 'race_distances', 'race_entries', 'golf_entries', 'golf_flights', 'pool_entries', 'pool_stakes',
    'pool_stake_ledger', 'team_join_requests', 'teams', 'team_members', 'seasons', 'season_members', 'polls',
    'player_stats', 'team_ratings', 'rating_events', 'competition_sponsors', 'competition_sponsor_orders', 'team_claim_requests',
    'venue_claims', 'invite_links', 'org_staff'];
  c jsonb;
  w jsonb;
  t text;
  cols text;
  conds text;
  ver integer;
  n integer;
  ev uuid;
begin
  for c in
    select x from jsonb_array_elements(coalesce(p -> 'checks', '[]'::jsonb)) x
    order by x ->> 'table', x ->> 'id'
  loop
    t := c ->> 'table';
    if not t = any (allowed) then raise exception 'Unknown table %', t using errcode = 'LC003'; end if;
    execute format('select version from %I where id = $1 for update', t) into ver using (c ->> 'id')::uuid;
    if ver is null or (c ->> 'version' is not null and ver <> (c ->> 'version')::integer) then
      raise exception 'Someone changed this first (% %)', t, c ->> 'id' using errcode = 'LC002';
    end if;
    if coalesce((c ->> 'touch')::boolean, false) then
      execute format('update %I set version = version where id = $1', t) using (c ->> 'id')::uuid;
    end if;
  end loop;

  if p -> 'event' is not null and p -> 'event' <> 'null'::jsonb then
    insert into lifecycle_events (entity, entity_id, type, actor_id, data, request_key)
    values (p -> 'event' ->> 'entity', (p -> 'event' ->> 'entity_id')::uuid, p -> 'event' ->> 'type',
      nullif(p -> 'event' ->> 'actor_id', '')::uuid, coalesce(p -> 'event' -> 'data', '{}'::jsonb), p -> 'event' ->> 'key')
    on conflict (request_key) do nothing
    returning id into ev;
    if ev is null then
      select id into ev from lifecycle_events where request_key = p -> 'event' ->> 'key';
      return jsonb_build_object('event_id', ev, 'duplicate', true);
    end if;
  end if;

  for w in select x from jsonb_array_elements(coalesce(p -> 'writes', '[]'::jsonb)) x loop
    t := w ->> 'table';
    if not t = any (allowed) then raise exception 'Unknown table %', t using errcode = 'LC003'; end if;
    if w ->> 'op' = 'insert' then
      select string_agg(quote_ident(k), ', ') into cols
        from jsonb_object_keys(coalesce(w -> 'row', w -> 'rows' -> 0)) k;
      if cols is null then continue; end if;
      execute format('insert into %1$I (%2$s) select %2$s from jsonb_populate_recordset(null::%1$I, $1) %3$s', t, cols,
        case when w ->> 'onConflict' = 'nothing' then 'on conflict do nothing' else '' end)
        using coalesce(w -> 'rows', jsonb_build_array(w -> 'row'));
    else
      if w -> 'where' is null or w -> 'where' = '{}'::jsonb then raise exception 'A write needs a target' using errcode = 'LC003'; end if;
      -- An array of values matches any of them; null matches null.
      select string_agg(case jsonb_typeof(value)
          when 'array' then format('t.%I::text in (select jsonb_array_elements_text($1 -> %L))', key, key)
          when 'null' then format('t.%I is null', key)
          else format('t.%1$I = (jsonb_populate_record(null::%2$I, jsonb_build_object(%1$L::text, $1 -> %1$L))).%1$I', key, t) end, ' and ')
        into conds from jsonb_each(w -> 'where');
      if w ->> 'op' = 'delete' then
        execute format('delete from %I t where %s', t, conds) using w -> 'where';
      else
        select string_agg(format('%1$I = (jsonb_populate_record(null::%2$I, $2)).%1$I', k, t), ', ') into cols from jsonb_object_keys(w -> 'set') k;
        execute format('update %I t set %s where %s', t, cols, conds) using w -> 'where', w -> 'set';
      end if;
      get diagnostics n = row_count;
      if w ->> 'expect' is not null and n <> (w ->> 'expect')::integer then
        raise exception 'Someone changed this first (%)', t using errcode = 'LC002';
      end if;
    end if;
  end loop;
  return jsonb_build_object('event_id', ev, 'duplicate', false);
end;
$$;
revoke all on function apply_change(jsonb) from public, anon, authenticated;
grant execute on function apply_change(jsonb) to service_role;

-- Take a waiting event to work on. Two workers never hold the same one.
create or replace function claim_event(p_id uuid, p_seconds integer default 60) returns setof lifecycle_events language sql set search_path = public as $$
  update lifecycle_events set lease_until = now() + make_interval(secs => p_seconds), attempts = attempts + 1
  where id = p_id and settled_at is null and (lease_until is null or lease_until < now())
  returning *;
$$;
revoke all on function claim_event(uuid, integer) from public, anon, authenticated;
grant execute on function claim_event(uuid, integer) to service_role;

-- --- Money stakes (switched off) and team membership ---------------------------------------------------------------------------
-- One pot, one winner, one cut, whatever is retried.
create unique index if not exists pool_stake_one_payout_idx on pool_stake_ledger (stake_id) where kind = 'payout';
create unique index if not exists pool_stake_one_rake_idx on pool_stake_ledger (stake_id) where kind = 'rake';

-- Leaving, removing and roles go through the API, which makes sure a team always has an owner.
drop policy if exists team_members_delete_self on team_members;
drop policy if exists team_members_delete_owner on team_members;
create or replace function team_members_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if coalesce(auth.role(), '') = 'service_role' or current_user in ('postgres', 'supabase_admin', 'service_role') then
    return new;
  end if;
  if new.role is distinct from old.role or new.team_id is distinct from old.team_id or new.user_id is distinct from old.user_id then
    raise exception 'That change is made through Chabuka, not directly.' using errcode = '42501';
  end if;
  return new;
end;
$$;
