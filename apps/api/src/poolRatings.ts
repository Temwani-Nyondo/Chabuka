import type { SupabaseClient } from '@supabase/supabase-js';
import { POOL_GAMES, poolRatingChange, tieRulesOf } from '@chabuka/shared';
import { DbError, StaleError, applyChange, change, follows } from './lifecycle.js';
import type { LifecycleEvent, Write } from './lifecycle.js';

// A pool rating for each game a person plays (8-ball, blackball, snooker...), starting at 1200. A result moves it once,
// and is taken back when the result changes: what it did is written down beside it. Pool matches count (pool.ts), and so
// do singles games in team matches when the organiser says they do.

export interface Rating {
  rating: number;
  played: number;
  won: number;
}
export const NEW_RATING: Rating = { rating: 1200, played: 0, won: 0 };

/** These people's ratings in one game. */
export async function ratingsOf(svc: SupabaseClient, ids: string[], game: string): Promise<Map<string, Rating>> {
  if (!ids.length) return new Map();
  const { data } = await svc.from('pool_ratings').select('user_id,rating,played,won').eq('game', game).in('user_id', ids);
  return new Map(((data ?? []) as (Rating & { user_id: string })[]).map((r) => [r.user_id, r]));
}

/** What a result should have done to two ratings, and doing only what is still missing. No winner: it should have done nothing. */
interface Counted {
  source: { match_id: string } | { fixture_game_id: string };
  game: string;
  winner: string | null;
  loser: string | null;
}

/** Keeps the ratings in step with one result. `read` looks at the result as it is now, again on every try. */
export async function keepRating(svc: SupabaseClient, read: () => Promise<Counted | null>): Promise<void> {
  await change(async () => {
    const now = await read();
    if (!now) return;
    const [column, id] = Object.entries(now.source)[0] as [string, string];
    const { data } = await svc.from('pool_rating_events').select('*').eq(column, id).maybeSingle();
    const old = data as { winner_id: string; loser_id: string; winner_change: number; loser_change: number; game?: string | null } | null;
    const counts = !!now.winner && !!now.loser && now.winner !== now.loser;
    if (old ? counts && old.winner_id === now.winner && old.loser_id === now.loser : !counts) return;
    // Both the old result and the new one are about the same game: a match does not change what it is played as.
    const game = old?.game ?? now.game;
    const people = [...new Set([old?.winner_id, old?.loser_id, now.winner, now.loser].filter((x): x is string => !!x))];
    const had = await ratingsOf(svc, people, game);
    const next = new Map(people.map((u) => [u, { ...NEW_RATING, ...pick(had.get(u)) }]));
    const writes: Write[] = [];
    if (old) {
      const w = next.get(old.winner_id)!;
      const l = next.get(old.loser_id)!;
      Object.assign(w, { rating: w.rating - old.winner_change, played: Math.max(0, w.played - 1), won: Math.max(0, w.won - 1) });
      Object.assign(l, { rating: l.rating - old.loser_change, played: Math.max(0, l.played - 1) });
      writes.push({ op: 'delete', table: 'pool_rating_events', where: { [column]: id }, expect: 1 });
    }
    if (counts) {
      const w = next.get(now.winner!)!;
      const l = next.get(now.loser!)!;
      const moved = poolRatingChange(w, l);
      Object.assign(w, { rating: w.rating + moved.winner, played: w.played + 1, won: w.won + 1 });
      Object.assign(l, { rating: l.rating + moved.loser, played: l.played + 1 });
      writes.push({ op: 'insert', table: 'pool_rating_events', row: { [column]: id, game, winner_id: now.winner, loser_id: now.loser, winner_change: moved.winner, loser_change: moved.loser } });
    }
    const at = new Date().toISOString();
    for (const u of people) {
      const was = had.get(u);
      writes.push(
        was
          ? { op: 'update', table: 'pool_ratings', where: { user_id: u, game, rating: was.rating, played: was.played }, set: { ...next.get(u)!, updated_at: at }, expect: 1 }
          : { op: 'insert', table: 'pool_ratings', row: { user_id: u, game, ...next.get(u)!, updated_at: at } },
      );
    }
    try {
      await applyChange(svc, { writes });
    } catch (err) {
      // Two first matches of the same player at once: both tried to start their rating.
      if (err instanceof DbError && err.code === '23505') throw new StaleError();
      throw err;
    }
  });
}
const pick = (r: Rating | undefined) => (r ? { rating: r.rating, played: r.played, won: r.won } : {});

// --- Games in team matches ------------------------------------------------------------------------------------------------

interface TeamGame {
  id: string;
  fixture_id: string;
  game_no: number;
  game: string | null;
  players: number;
  home_squad?: string[] | null;
  away_squad?: string[] | null;
  winner_side: 'home' | 'away' | null;
  status: string;
  forfeit?: boolean;
}

/** Every singles game of a team match, once its result is final. Nothing counts while two captains still disagree. */
export async function rateFixture(svc: SupabaseClient, fixtureId: string): Promise<void> {
  const { data: rows } = await svc.from('fixture_games').select('*').eq('fixture_id', fixtureId).order('game_no');
  const games = ((rows ?? []) as TeamGame[]).filter((g) => g.players === 1 && (POOL_GAMES as readonly string[]).includes(g.game ?? ''));
  if (!games.length) return;
  for (const { id } of games) {
    await keepRating(svc, async () => {
      const [{ data: gd }, { data: fd }] = await Promise.all([
        svc.from('fixture_games').select('*').eq('id', id).maybeSingle(),
        svc.from('fixtures').select('status,competition_id').eq('id', fixtureId).maybeSingle(),
      ]);
      const g = gd as TeamGame | null;
      const f = fd as { status: string; competition_id: string } | null;
      if (!g || !f) return null;
      const { data: cd } = await svc.from('competitions').select('tie_rules').eq('id', f.competition_id).maybeSingle();
      const counts = tieRulesOf((cd as { tie_rules?: unknown } | null)?.tie_rules).rated && f.status === 'finished' && g.status === 'finished' && !g.forfeit && !!g.winner_side;
      const places = [g.home_squad?.[0], g.away_squad?.[0]];
      if (!counts || !places[0] || !places[1]) return { source: { fixture_game_id: id }, game: g.game!, winner: null, loser: null };
      const { data: sd } = await svc.from('competition_squads').select('id,user_id').in('id', places as string[]);
      const person = new Map(((sd ?? []) as { id: string; user_id: string | null }[]).map((s) => [s.id, s.user_id]));
      const [home, away] = [person.get(places[0]) ?? null, person.get(places[1]) ?? null];
      const [winner, loser] = g.winner_side === 'home' ? [home, away] : [away, home];
      return { source: { fixture_game_id: id }, game: g.game!, winner: loser ? winner : null, loser: winner ? loser : null };
    });
  }
}

/** A name on a squad list turned out to be someone with an account: the games they already played count for them. */
export async function rateSquadPlaces(svc: SupabaseClient, squadIds: string[]): Promise<void> {
  if (!squadIds.length) return;
  const [{ data: h }, { data: a }] = await Promise.all([
    svc.from('fixture_games').select('fixture_id').overlaps('home_squad', squadIds).eq('status', 'finished'),
    svc.from('fixture_games').select('fixture_id').overlaps('away_squad', squadIds).eq('status', 'finished'),
  ]);
  for (const id of new Set([...((h ?? []) as { fixture_id: string }[]), ...((a ?? []) as { fixture_id: string }[])].map((g) => g.fixture_id))) await rateFixture(svc, id);
}

follows(['fixtures:finish', 'fixtures:correct', 'fixtures:reopen', 'fixtures:cancel'], [{ name: 'pool-ratings', run: (svc: SupabaseClient, e: LifecycleEvent) => rateFixture(svc, e.entity_id) }]);
