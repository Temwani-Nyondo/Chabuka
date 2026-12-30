import type { SupabaseClient } from '@supabase/supabase-js';
import { GAME_LENGTH_MS, RESULT_WAIT_MS, hasSides, poolWentBy, poolWinner } from '@chabuka/shared';
import { ActionError, expireBooking, expireChallenge, notifyUsers } from './actions.js';
import { loadCompetitionV2, organisersOf } from './competitions.js';
import { FROM_BOARD_NOTE, recordFixture } from './fixtures.js';
import { closeWithoutResult, finishUnscored, loadGame, recordMatchResult } from './games.js';
import type { GameBoard, GameRow, GameTable } from './games.js';
import { commit, follows, settleWaiting } from './lifecycle.js';
import { notes } from './notes.js';
import { phaseOf } from './needsYou.js';
import { recordFrames } from './pool.js';

// Nothing stays open for ever. Every hour: ask for the results that are missing, and after a week without an answer
// close the game with what is known. A scoreboard's score becomes the result, marked as not confirmed; a game nobody
// scored is closed with no result. Matches a draw or table depends on wait for the organiser unless a score decides them.

const DAY = 86_400_000;
const LIMIT = 200;

type Board = GameBoard & { match_id: string | null; fixture_id: string | null; pool_match_id: string | null };

/** One bad row must not stop the rest. Refusals are normal: someone answered in the meantime, or it needs a person. */
async function each<T>(rows: T[], what: string, run: (row: T) => Promise<boolean>): Promise<number> {
  let n = 0;
  for (const row of rows) {
    try {
      if (await run(row)) n += 1;
    } catch (err) {
      if (!(err instanceof ActionError)) console.error('closing failed', what, err instanceof Error ? err.message : 'unknown');
    }
  }
  return n;
}

async function closeBoard(svc: SupabaseClient, b: Board): Promise<boolean> {
  const score = { home: b.home_score, away: b.away_score };
  const level = score.home === score.away;
  const from = { source: 'auto' as const, boardVersion: b.version ?? null };
  if (b.match_id) {
    // Started and left at nil-nil says nothing about how it ended.
    const out = level && score.home === 0 && b.status !== 'ended' ? await closeWithoutResult(svc, null, b.match_id, 'auto') : await recordMatchResult(svc, null, b.match_id, { ...score, ...from });
    return out.changed;
  }
  if (b.fixture_id) {
    const f = await loadGame(svc, 'fixtures', b.fixture_id);
    // The captains have said something different, or a level score that settles nothing: the organiser decides.
    if (f.status === 'disputed' || f['reported_side'] || (level && (f['stage'] === 'knockout' || b.status !== 'ended'))) return false;
    return (await recordFixture(svc, null, b.fixture_id, { ...score, ...from, note: FROM_BOARD_NOTE })).changed;
  }
  if (b.pool_match_id) {
    const m = await loadGame(svc, 'pool_matches', b.pool_match_id);
    if (m.status !== 'scheduled' || !poolWinner(score.home, score.away, Number(m['race_to']))) return false;
    return (await recordFrames(svc, null, b.pool_match_id, { a: score.home, b: score.away, ...from })).changed;
  }
  return false;
}

const OPEN = ['open', 'full', 'game_on'];

export async function closeUntended(svc: SupabaseClient, now: Date = new Date()): Promise<{ scored: number; unscored: number }> {
  const weekAgo = new Date(now.getTime() - RESULT_WAIT_MS).toISOString();
  const { data: boards, error } = await svc.from('scoreboards').select('*').is('closed_reason', null).neq('status', 'setup').lt('last_event_at', weekAgo).order('last_event_at', { ascending: true }).limit(LIMIT);
  if (error) throw new ActionError(500, 'Could not load the scoreboards.');
  const scored = await each((boards ?? []) as Board[], 'scoreboard', (b) => closeBoard(svc, b));

  const { data: games, error: gamesError } = await svc.from('matches').select('id').in('status', OPEN).lt('starts_at', weekAgo).order('starts_at', { ascending: true }).limit(LIMIT);
  if (gamesError) throw new ActionError(500, 'Could not load the games.');
  const ids = ((games ?? []) as { id: string }[]).map((g) => g.id);
  // A game played late, with a scoreboard touched this week, still has time.
  const { data: busy } = ids.length ? await svc.from('scoreboards').select('match_id').in('match_id', ids).is('closed_reason', null).neq('status', 'setup') : { data: [] };
  const waiting = new Set(((busy ?? []) as { match_id: string }[]).map((b) => b.match_id));
  const unscored = await each(ids.filter((id) => !waiting.has(id)), 'game', async (id) => (await closeWithoutResult(svc, null, id, 'auto')).changed);
  return { scored, unscored };
}

/** Challenges and booking requests nobody answered lapse when their time comes. */
export async function expireOffers(svc: SupabaseClient, now: Date = new Date()): Promise<{ challenges: number; bookings: number }> {
  const at = now.toISOString();
  const [{ data: open }, { data: proposed }, { data: asked }] = await Promise.all([
    svc.from('challenges').select('id').eq('status', 'open').lt('window_end', at).limit(LIMIT),
    svc.from('challenges').select('id').eq('status', 'reschedule_proposed').lt('proposed_starts_at', at).limit(LIMIT),
    svc.from('bookings').select('id').eq('status', 'requested').lt('requested_starts_at', at).limit(LIMIT),
  ]);
  const ids = (rows: unknown) => ((rows ?? []) as { id: string }[]).map((r) => r.id);
  return {
    challenges: await each([...ids(open), ...ids(proposed)], 'challenge', (id) => expireChallenge(svc, id, now)),
    bookings: await each(ids(asked), 'booking', (id) => expireBooking(svc, id, now)),
  };
}

// --- Asking for a result ----------------------------------------------------------------------------------------------------------

/** Games from the last week whose time has passed (or whose scoreboard went quiet) with no result. */
async function needResult(svc: SupabaseClient, table: Extract<GameTable, 'matches' | 'fixtures'>, now: Date): Promise<{ g: GameRow; board: Board | null }[]> {
  const { data, error } = await svc
    .from(table)
    .select('*')
    .in('status', table === 'matches' ? OPEN : ['scheduled', 'disputed'])
    .gte('starts_at', new Date(now.getTime() - RESULT_WAIT_MS).toISOString())
    .lt('starts_at', new Date(now.getTime() - GAME_LENGTH_MS).toISOString())
    .order('starts_at', { ascending: true })
    .limit(1000);
  if (error) throw new ActionError(500, 'Could not load the games.');
  const games = (data ?? []) as GameRow[];
  if (!games.length) return [];
  const column = table === 'matches' ? 'match_id' : 'fixture_id';
  const { data: bs } = await svc.from('scoreboards').select('*').in(column, games.map((g) => g.id));
  const byGame = new Map(((bs ?? []) as Board[]).map((b) => [b[column], b]));
  return games
    .map((g) => ({ g, board: byGame.get(g.id) ?? null }))
    .filter(({ g, board: b }) => phaseOf(g, b, now.getTime()) === 'needs_result');
}

/** Ask once: a host about each game, a competition's organisers once a day while new results are missing. */
export async function askForResults(svc: SupabaseClient, now: Date = new Date()): Promise<{ asked: number }> {
  const due = await needResult(svc, 'matches', now);
  const ids = [...new Set(due.map(({ g }) => String(g['sport_id'])))];
  const { data: named } = ids.length ? await svc.from('sports').select('id,name').in('id', ids) : { data: [] };
  const sportName = new Map(((named ?? []) as { id: string; name: string }[]).map((s) => [s.id, s.name]));
  let asked = await each(due, 'reminder', async ({ g, board }) => {
    // Teams playing a friendly don't join one by one; a pickup game needs someone besides the host.
    if (!board && g['kind'] !== 'team-vs-team') {
      const { data } = await svc.from('match_participants').select('user_id').eq('match_id', g.id).eq('status', 'joined');
      // Nobody but the host came forward: there was no game to ask about.
      if ((data ?? []).length < 2) return false;
    }
    // A run or a ride has no score to ask for: it happened, so it goes into everyone's record.
    if (!board && g['kind'] !== 'team-vs-team' && !hasSides(sportName.get(String(g['sport_id'])))) {
      await finishUnscored(svc, null, g.id);
      return false;
    }
    const score = board && board.status !== 'setup' ? { home: board.home_score, away: board.away_score } : {};
    const out = await commit(svc, { event: { entity: 'matches', entity_id: g.id, type: 'needs_result', key: `ask:${g.id}:${String(g['starts_at'])}`, data: score }, writes: [] });
    return !out.duplicate;
  });

  const byEvent = new Map<string, GameRow[]>();
  for (const { g } of await needResult(svc, 'fixtures', now)) {
    if (!g['home_team_id'] || !g['away_team_id']) continue;
    byEvent.set(String(g['competition_id']), [...(byEvent.get(String(g['competition_id'])) ?? []), g]);
  }
  const day = new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 10);
  asked += await each([...byEvent], 'reminder', async ([competitionId, games]) => {
    if (!games.some((g) => now.getTime() - new Date(String(g['starts_at'])).getTime() < DAY)) return false;
    if ((await loadCompetitionV2(svc, competitionId)).status !== 'live') return false;
    const out = await commit(svc, { event: { entity: 'competitions', entity_id: competitionId, type: 'needs_results', key: `ask:${competitionId}:${day}`, data: { count: games.length } }, writes: [] });
    return !out.duplicate;
  });
  return { asked };
}

/** Pool tournaments whose date went by without a draw: the organiser is asked, once for each date, to run, move or close it. */
export async function askAboutPool(svc: SupabaseClient, now: Date = new Date()): Promise<{ asked: number }> {
  const { data, error } = await svc.from('competitions').select('id,name,status,organiser_id,pool_settings').eq('kind', 'pool').eq('status', 'registration').lte('starts_on', now.toISOString().slice(0, 10)).limit(LIMIT);
  if (error) throw new ActionError(500, 'Could not load the tournaments.');
  type P = { id: string; name: string; status: string; organiser_id: string; pool_settings: { startsAt?: string } | null };
  const due = ((data ?? []) as P[]).filter((c) => poolWentBy(c.status, c.pool_settings?.startsAt, now.getTime()));
  const asked = await each(due, 'pool reminder', async (c) => {
    const out = await commit(svc, {
      event: { entity: 'competitions', entity_id: c.id, type: 'pool_went_by', key: `went-by:${c.id}:${c.pool_settings?.startsAt}`, data: notes(null, [{ to: [c.organiser_id], type: 'pool_went_by', payload: { competitionId: c.id, title: c.name } }]) as unknown as Record<string, unknown> },
      writes: [],
    });
    return !out.duplicate;
  });
  return { asked };
}

follows('matches:needs_result', [
  {
    name: 'people',
    run: async (svc, e) => {
      const m = await loadGame(svc, 'matches', e.entity_id);
      if (OPEN.includes(m.status)) await notifyUsers([String(m['organiser_id'])], 'game_needs_result', { matchId: m.id, title: m['title'], startsAt: m['starts_at'], ...e.data });
    },
  },
]);
follows('competitions:needs_results', [
  {
    name: 'people',
    run: async (svc, e) => {
      const c = await loadCompetitionV2(svc, e.entity_id);
      await notifyUsers(await organisersOf(svc, c), 'game_needs_result', { competitionId: c.id, title: c.name, count: e.data['count'] });
    },
  },
]);

/** The hourly run. Each part stands alone: one failing leaves the others to finish. */
export async function tendGames(svc: SupabaseClient, now: Date = new Date()) {
  const part = async <T>(what: string, run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (err) {
      console.error('hourly run failed', what, err instanceof Error ? err.message : 'unknown');
      return null;
    }
  };
  return {
    closed: await part('closing', () => closeUntended(svc, now)),
    lapsed: await part('lapsing', () => expireOffers(svc, now)),
    asked: await part('asking', () => askForResults(svc, now)),
    pool: await part('pool dates', () => askAboutPool(svc, now)),
    followUps: await part('follow-ups', () => settleWaiting(svc)),
  };
}
