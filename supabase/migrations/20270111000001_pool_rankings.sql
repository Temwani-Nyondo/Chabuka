-- Pool rankings: a rating for each game (8-ball and blackball no longer share one number), games in team matches that can
-- count towards it, and rankings an organiser builds from several tournaments. No result, rating or player is lost.

-- --- A rating per game ---------------------------------------------------------------------------------------------------
-- What moved a rating: a pool match, or one game of a team match.
alter table pool_rating_events add column if not exists id uuid not null default gen_random_uuid();
alter table pool_rating_events add column if not exists game text;
alter table pool_rating_events add column if not exists fixture_game_id uuid references fixture_games (id) on delete cascade;
do $$
begin
  if exists (select 1 from pg_constraint where conname = 'pool_rating_events_pkey' and conkey = (select array_agg(attnum) from pg_attribute where attrelid = 'pool_rating_events'::regclass and attname = 'match_id')) then
    alter table pool_rating_events drop constraint pool_rating_events_pkey;
    alter table pool_rating_events add constraint pool_rating_events_pkey primary key (id);
    alter table pool_rating_events alter column match_id drop not null;
  end if;
end $$;
create unique index if not exists pool_rating_events_match_idx on pool_rating_events (match_id);
create unique index if not exists pool_rating_events_game_idx on pool_rating_events (fixture_game_id);
alter table pool_rating_events drop constraint if exists pool_rating_events_one_source;
alter table pool_rating_events add constraint pool_rating_events_one_source check (num_nonnulls(match_id, fixture_game_id) = 1);
update pool_rating_events e set game = m.game from pool_matches m where m.id = e.match_id and e.game is null;

do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'pool_ratings' and column_name = 'game') then
    return;
  end if;
  alter table pool_ratings add column game text not null default '8-ball';
  alter table pool_ratings drop constraint pool_ratings_pkey;
  alter table pool_ratings add constraint pool_ratings_pkey primary key (user_id, game);

  -- What each person's matches did, game by game.
  create temporary table by_game as
    select user_id, game, sum(ch)::integer as ch, count(*)::integer as played, sum(w)::integer as won
    from (
      select winner_id as user_id, coalesce(game, '8-ball') as game, winner_change as ch, 1 as w from pool_rating_events
      union all
      select loser_id, coalesce(game, '8-ball'), loser_change, 0 from pool_rating_events
    ) x
    group by user_id, game;
  -- The row they have becomes the game they play most, and keeps anything from before changes were written down.
  update pool_ratings r set game = g.game
    from (select distinct on (user_id) user_id, game from by_game order by user_id, played desc, game) g
    where g.user_id = r.user_id;
  update pool_ratings r set rating = r.rating - o.ch, played = greatest(0, r.played - o.played), won = greatest(0, r.won - o.won)
    from (
      select b.user_id, sum(b.ch)::integer as ch, sum(b.played)::integer as played, sum(b.won)::integer as won
      from by_game b join pool_ratings x on x.user_id = b.user_id and x.game <> b.game
      group by b.user_id
    ) o
    where o.user_id = r.user_id;
  insert into pool_ratings (user_id, game, rating, played, won)
    select user_id, game, 1200 + ch, played, won from by_game
    on conflict (user_id, game) do nothing;
  drop table by_game;
end $$;
create index if not exists pool_ratings_game_idx on pool_ratings (game, rating desc);

-- --- Rankings across tournaments -------------------------------------------------------------------------------------------
create table if not exists pool_rankings (
  id uuid primary key default gen_random_uuid(),
  organiser_id uuid not null references profiles (id) on delete cascade,
  name text not null check (char_length(name) between 3 and 80),
  -- Points for each finishing place, best first: [{"place": 1, "points": 100}, {"place": 5, "points": 25}]. A place takes
  -- the last line at or above it, so 5 covers 5th to the next line.
  points jsonb not null default '[]'::jsonb,
  -- Only each player's best few results count. Empty: all of them.
  best integer check (best between 1 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists pool_rankings_organiser_idx on pool_rankings (organiser_id);
create table if not exists pool_ranking_events (
  ranking_id uuid not null references pool_rankings (id) on delete cascade,
  competition_id uuid not null references competitions (id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (ranking_id, competition_id)
);
create index if not exists pool_ranking_events_competition_idx on pool_ranking_events (competition_id);
alter table pool_rankings enable row level security;
alter table pool_ranking_events enable row level security;
-- Read and written through the API.
