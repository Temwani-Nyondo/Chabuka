-- Team matches made of many games (a pool league night: race to 14, race to 25, everyone plays everyone).
-- Everything here is additive. Matches and tables made before it keep working exactly as they did.

-- How a match made of games is won and how line-ups work (ties.ts), and points beyond win, draw and loss.
alter table competitions add column if not exists tie_rules jsonb;
alter table competitions add column if not exists points_extra jsonb;

-- When each side handed in its line-up ({"home": time, "away": time}): times only, never names, because anyone signed in
-- can read a fixture. The names live in fixture_games, which only the API reads.
alter table fixtures add column if not exists lineups jsonb;
-- A new date one captain has asked the other for.
alter table fixtures add column if not exists move_request jsonb;

-- Players are squad places, so a name on a list can play before that person has an account; when they claim the name,
-- their games are already theirs. home_players and away_players (accounts) are only read for older matches.
alter table fixture_games add column if not exists home_squad uuid[] not null default '{}';
alter table fixture_games add column if not exists away_squad uuid[] not null default '{}';
-- Who won each frame, in order, when it was scored at the table: [{"side": "home", "runout": true}].
alter table fixture_games add column if not exists frames jsonb not null default '[]'::jsonb;
-- Given to one side without being played.
alter table fixture_games add column if not exists forfeit boolean not null default false;
-- When its score last changed, so the last tap can be taken back.
alter table fixture_games add column if not exists scored_at timestamptz;

create index if not exists fixture_games_home_squad_idx on fixture_games using gin (home_squad);
create index if not exists fixture_games_away_squad_idx on fixture_games using gin (away_squad);

-- Taking back the frame that finished a game puts it back in play.
insert into lifecycle_moves (entity, from_status, to_status) values ('fixture_games', 'finished', 'live') on conflict do nothing;
