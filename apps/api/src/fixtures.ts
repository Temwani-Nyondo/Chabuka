import type { SupabaseClient } from '@supabase/supabase-js';
import { BOARD_EARLY_MS, boardCare, competitionSchema, fixtureSchema, knockoutWinner } from '@chabuka/shared';
import type { Competition, Fixture, ScheduleFixtureInput } from '@chabuka/shared';
import { ActionError, notifyUsers } from './actions.js';
import * as comps from './competitions.js';
import { FIXTURE_PLACES, movePlaces } from './drawPlaces.js';
import type { PlaceRow, PlaceWork } from './drawPlaces.js';
import { decidesEvent } from './drawStore.js';
import { boardInUse, moveGame } from './games.js';
import type { BoardChange, GameBoard, GameRow } from './games.js';
import { follows } from './lifecycle.js';
import type { Check, Json, LifecycleEvent, Write } from './lifecycle.js';
import * as records from './records.js';
import * as social from './social.js';

// Tournament and league matches. A result, the places it fills in the draw, its scoreboard and the end of the event are
// one change: they are saved together, and withdrawing the result takes all of it back.

export type ResultKind = 'played' | 'walkover' | 'abandoned' | 'awarded';

export interface FixtureResult {
  home: number;
  away: number;
  /** A knockout match that ended level: who went through. */
  winner?: string | null;
  source: 'manual' | 'scoreboard' | 'auto';
  kind?: ResultKind;
  note?: string | null;
  /** The person was shown the result this replaces and chose to change it. */
  replace?: boolean;
  /** The person was shown the running scoreboard and chose to end it with this score. */
  endBoard?: boolean;
  mvpPlayerId?: string | null;
  boardVersion?: number | null;
  /** Saved with the result (the last game of a team tie). */
  writes?: Write[];
  checks?: Check[];
  /** Looks again at the match as it is at the moment of saving; throws to refuse. */
  guard?: (f: Fixture) => void;
}

const over = (f: { status: string }) => f.status === 'finished' || f.status === 'cancelled';

/** The draw rows of a competition with their versions, so filling a place is refused if the place has moved on. */
async function drawRows(svc: SupabaseClient, competitionId: string): Promise<(Fixture & { version?: number | null })[]> {
  const { data, error } = await svc.from('fixtures').select('*').eq('competition_id', competitionId);
  if (error) throw new ActionError(500, 'Could not load the matches.');
  return ((data ?? []) as Json[]).map((r) => ({ ...fixtureSchema.parse(r), version: (r['version'] as number | undefined) ?? null }));
}

/** Is the event decided once `mine` stands as given? A league division ends when its organiser closes the season. */
function eventOver(c: Competition, all: Fixture[], mine: Fixture): boolean {
  if (c.league_id) return false;
  const rows = all.map((x) => (x.id === mine.id ? mine : x));
  const knockout = rows.filter((x) => x.stage === 'knockout');
  // A third-place match still to be played keeps the event running.
  if (knockout.length) return knockout.some((x) => decidesEvent(x) && x.status === 'finished' && !!knockoutWinner(x)) && knockout.every((x) => x.bracket !== 'third' || over(x));
  return c.format !== 'groups_knockout' && rows.every(over);
}

const placeRow = (x: Fixture & { version?: number | null }): PlaceRow => ({ ...x, a: x.home_team_id, b: x.away_team_id, version: x.version ?? null, reported: !!x.reported_side });
const moveTeams = (svc: SupabaseClient, f: Fixture, all: (Fixture & { version?: number | null })[], was: string | null, winner: string | null) =>
  movePlaces(svc, FIXTURE_PLACES, placeRow(f), all.filter((x) => x.stage === 'knockout').map(placeRow), was, winner);
const NO_PLACES: PlaceWork = { checks: [], writes: [], matches: [] };

interface CompetitionRow {
  c: Competition;
  version: number | null;
}
async function competitionRow(svc: SupabaseClient, id: string): Promise<CompetitionRow> {
  const { data } = await svc.from('competitions').select('*').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Competition not found.');
  return { c: competitionSchema.parse(data), version: ((data as { version?: number }).version as number | undefined) ?? null };
}

/** Everything else that has to be true for a match to change: the event as it was read. Two last results can't both miss that the event is over. */
const eventCheck = (e: CompetitionRow): Check => ({ table: 'competitions', id: e.c.id, version: e.version, ...(e.c.league_id ? {} : { touch: true }) });

const statusWrite = (c: Competition, isOver: boolean): Write[] => {
  if (c.league_id) return [];
  if (isOver && c.status === 'live') return [{ op: 'update', table: 'competitions', where: { id: c.id }, set: { status: 'finished' }, expect: 1 }];
  if (!isOver && c.status === 'finished') return [{ op: 'update', table: 'competitions', where: { id: c.id }, set: { status: 'live' }, expect: 1 }];
  return [];
};

export const FROM_BOARD_NOTE = 'From the scoreboard, not confirmed';

/**
 * A group score changed after the knockout was drawn. If it changes who qualified, the right teams take the same places
 * (dates and venues stay), as long as the knockout has not started.
 */
async function requalify(svc: SupabaseClient, c: Competition, all: (Fixture & { version?: number | null })[], after: Fixture): Promise<{ checks: Check[]; writes: Write[] }> {
  const seeds = await comps.groupSeeder(svc, c);
  const was = seeds(all);
  const now = seeds(all.map((x) => (x.id === after.id ? after : x)));
  const moved = new Map(was.flatMap((team, i): [string, string][] => (now[i] && now[i] !== team ? [[team, now[i]!]] : [])));
  if (moved.size === 0) return { checks: [], writes: [] };
  const knockout = all.filter((x) => x.stage === 'knockout');
  const affected = knockout.filter((x) => moved.has(x.home_team_id ?? '') || moved.has(x.away_team_id ?? ''));
  const { data: boards } = await svc.from('scoreboards').select('id').in('fixture_id', affected.map((x) => x.id));
  if (knockout.some((x) => x.status === 'finished' || x.status === 'disputed' || x.reported_side) || ((boards ?? []) as unknown[]).length > 0) {
    throw new ActionError(409, 'This score changes who qualified, and the knockout has already started. Withdraw the knockout results first.');
  }
  const swap = (team: string | null | undefined) => (team ? (moved.get(team) ?? team) : null);
  return {
    checks: affected.map((x): Check => ({ table: 'fixtures', id: x.id, version: x.version })),
    writes: affected.map((x): Write => ({ op: 'update', table: 'fixtures', where: { id: x.id }, set: { home_team_id: swap(x.home_team_id), away_team_id: swap(x.away_team_id) }, expect: 1 })),
  };
}

/** Is this match so far off that nothing about it can be scored yet? */
export const tooEarly = (startsAt: string | null | undefined, now = Date.now()): boolean => !!startsAt && new Date(startsAt).getTime() - now > BOARD_EARLY_MS;
export const TOO_EARLY = 'This game is not until later. Change its date first if it was played early.';

/** The one way a tournament or league match gets a result. */
export async function recordFixture(svc: SupabaseClient, actor: string | null, fixtureId: string, r: FixtureResult) {
  const kind = r.kind ?? 'played';
  return moveGame<{ over: boolean }>(svc, { table: 'fixtures', id: fixtureId, actor }, async (g, board) => {
    const f = fixtureSchema.parse(g);
    r.guard?.(f);
    const e = await competitionRow(svc, f.competition_id);
    if (e.c.status === 'cancelled') throw new ActionError(409, 'This competition was cancelled.');
    if (e.c.status === 'registration') throw new ActionError(409, 'This competition has not started yet.');
    if (!f.home_team_id || !f.away_team_id) throw new ActionError(409, 'Both teams are not known yet.');
    if (f.status === 'cancelled' && kind === 'played') throw new ActionError(409, 'This game was cancelled. Put it back on the schedule first.');
    if (kind === 'played' && tooEarly(f.starts_at)) throw new ActionError(409, TOO_EARLY);
    const level = r.home === r.away;
    if (kind === 'walkover' && level) throw new ActionError(400, 'A walkover needs a winner.');
    let winner: string | null = null;
    if (f.stage === 'knockout') {
      winner = level ? (r.winner ?? null) : r.home > r.away ? f.home_team_id : f.away_team_id;
      if (!winner || (winner !== f.home_team_id && winner !== f.away_team_id)) throw new ActionError(409, 'A knockout game needs a winner: say who won on penalties.');
    }
    const had = f.status === 'finished';
    if (had && f.home_score === r.home && f.away_score === r.away && (f.stage !== 'knockout' || knockoutWinner(f) === winner) && (f.result_kind ?? 'played') === kind) {
      // Someone has now looked at the score taken from the scoreboard, and it stands.
      if (r.source === 'manual' && f.result_note === FROM_BOARD_NOTE) return { type: 'confirm_result', set: { result_note: null }, data: { home: r.home, away: r.away }, result: { over: false } };
      return null;
    }
    if (had && r.source !== 'manual') throw new ActionError(409, `This game already has a result: ${f.home_score}-${f.away_score}.`);
    if (had && !r.replace) throw new ActionError(409, `This game already has a result: ${f.home_score}-${f.away_score}. The organiser can correct it.`);
    if (r.source === 'manual' && kind === 'played' && boardInUse(board) && !r.endBoard && (board.home_score !== r.home || board.away_score !== r.away)) {
      throw new ActionError(409, `The scoreboard for this game says ${board.home_score}-${board.away_score}. Use that score, or say yours replaces it.`);
    }
    const all = await drawRows(svc, f.competition_id);
    const set: Json = { status: 'finished', home_score: r.home, away_score: r.away, winner_team_id: level ? winner : null, result_kind: kind, result_note: r.note ?? null };
    const after: Fixture = { ...f, ...(set as Partial<Fixture>) };
    const places = f.stage === 'knockout' ? await moveTeams(svc, f, all, had ? knockoutWinner(f) : null, winner) : NO_PLACES;
    const redraw = f.stage === 'group' && all.some((x) => x.stage === 'knockout') ? await requalify(svc, e.c, all, after) : { checks: [], writes: [] };
    const isOver = eventOver(e.c, all, after);
    const close: BoardChange | null = !board
      ? null
      : r.source === 'manual'
        ? had && board.closed_reason
          ? null
          : { to: 'closed', reason: kind === 'played' ? 'manual_result' : 'awarded' }
        : { to: 'closed', reason: 'result', set: { mvp_player_id: r.mvpPlayerId ?? null } };
    return {
      type: had ? 'correct' : 'finish',
      set,
      board: close,
      boardVersion: r.boardVersion,
      checks: [eventCheck(e), ...places.checks, ...redraw.checks, ...(r.checks ?? [])],
      writes: [...places.writes, ...redraw.writes, ...statusWrite(e.c, isOver), ...(r.writes ?? [])],
      data: {
        home: r.home,
        away: r.away,
        source: r.source,
        kind,
        ...(had ? { oldHome: f.home_score, oldAway: f.away_score } : {}),
        next: places.matches,
        ...(isOver && e.c.status === 'live' ? { over: true } : {}),
        // A correction after the event ended can hand the title to the other side.
        ...(isOver && had && e.c.status === 'finished' && f.stage === 'knockout' && decidesEvent(f) && knockoutWinner(f) !== winner ? { over: true } : {}),
      },
      result: { over: isOver },
    };
  });
}

/** Withdraw a result: the match is to be played (or scored) again, and whoever it sent through comes back out of the draw. */
export async function reopenFixture(
  svc: SupabaseClient,
  actor: string | null,
  fixtureId: string,
  opts: { boardSet?: Json; boardVersion?: number | null; writes?: Write[]; checks?: Check[] } = {},
) {
  return moveGame(svc, { table: 'fixtures', id: fixtureId, actor }, async (g, board) => {
    const f = fixtureSchema.parse(g);
    if (f.status !== 'finished') throw new ActionError(409, 'This game has no result to withdraw.');
    const e = await competitionRow(svc, f.competition_id);
    if (e.c.status === 'cancelled') throw new ActionError(409, 'This competition was cancelled.');
    const all = await drawRows(svc, f.competition_id);
    // The group stage decided who is in the knockout: it can't change under a draw that is already made.
    if (f.stage === 'group' && all.some((x) => x.stage === 'knockout')) throw new ActionError(409, 'The knockout has been drawn from these results. Correct the score instead.');
    const places = f.stage === 'knockout' ? await moveTeams(svc, f, all, knockoutWinner(f), null) : NO_PLACES;
    return {
      type: 'reopen',
      set: { status: 'scheduled', home_score: null, away_score: null, winner_team_id: null, result_kind: 'played', result_note: null, reported_by: null, reported_side: null, reported_home: null, reported_away: null, reported_winner: null, reported_at: null },
      board: board ? ({ to: 'unposted', set: opts.boardSet ?? {} } as BoardChange) : null,
      boardVersion: opts.boardVersion,
      checks: [eventCheck(e), ...places.checks, ...(opts.checks ?? [])],
      writes: [...places.writes, ...statusWrite(e.c, false), ...(opts.writes ?? [])],
      data: { oldHome: f.home_score, oldAway: f.away_score },
      result: 'reopened',
    };
  });
}

/** What a new date, a postponement or a cancellation does to the match's scoreboard. */
export function rescheduledBoard(board: GameBoard | null, status: string | undefined, moving: boolean): BoardChange | null {
  if (!board) return null;
  if (status === 'cancelled') return { to: 'closed', reason: 'cancelled' };
  if (status === 'postponed') return { to: 'closed', reason: 'postponed' };
  const live = boardInUse(board) && board.status !== 'ended' && boardCare({ status: board.status, lastEventAt: board.last_event_at, closedReason: board.closed_reason, sport: board.sport }) === 'open';
  if (moving && live) throw new ActionError(409, 'The scoreboard for this game is running. Finish it first.');
  // Back on the schedule, or on another day: it will be played afresh.
  return moving || board.closed_reason ? { to: 'fresh' } : null;
}

/** The organiser gives a match a date and place, postpones it, calls it off, or puts it back. */
export async function changeFixture(svc: SupabaseClient, actor: string, input: ScheduleFixtureInput, opts: { answering?: string } = {}) {
  return moveGame(svc, { table: 'fixtures', id: input.fixtureId, actor }, async (g, board) => {
    const f = fixtureSchema.parse(g);
    if (f.status === 'finished') throw new ActionError(409, 'This game has a result.');
    // Saying yes to the other captain's date: only while that is still the date being asked for.
    if (opts.answering && f.move_request?.at !== opts.answering) throw new ActionError(409, 'The request has changed. Look again.');
    const e = await competitionRow(svc, f.competition_id);
    if (e.c.status === 'cancelled') throw new ActionError(409, 'This competition was cancelled.');
    if (input.status === 'cancelled' && f.stage === 'knockout') throw new ActionError(409, 'The next round needs a winner from this match. Postpone it, or award it to one side.');
    const time = (x: string | null | undefined) => (x ? new Date(x).getTime() : null);
    const moving = input.startsAt !== undefined && time(input.startsAt) !== time(f.starts_at);
    const set: Json = {};
    if (moving) set['starts_at'] = input.startsAt;
    if (input.venueId !== undefined && input.venueId !== (f.venue_id ?? null)) set['venue_id'] = input.venueId;
    if (input.venueName !== undefined && (input.venueName || null) !== (f.venue_name ?? null)) set['venue_name'] = input.venueName || null;
    // A new date brings a postponed match back, unless it is being postponed to that date's announcement.
    const status = input.status ?? (moving && input.startsAt && f.status === 'postponed' ? 'scheduled' : undefined);
    if (status !== undefined && status !== f.status) {
      if (f.status === 'disputed' && status === 'scheduled') throw new ActionError(409, 'The two captains reported different scores. Enter the right one.');
      set['status'] = status;
    }
    if (Object.keys(set).length === 0 && !opts.answering) return null;
    // The date is settled one way or another, so nobody is asking any more.
    if (f.move_request && (moving || opts.answering || set['status'])) set['move_request'] = null;
    const off = set['status'] === 'cancelled' || set['status'] === 'postponed';
    if (off) Object.assign(set, { court_id: null, called_at: null, started_at: null });
    const change = off || moving || set['status'] === 'scheduled' ? rescheduledBoard(board, status, moving || set['status'] === 'scheduled') : null;
    const cancelled = set['status'] === 'cancelled';
    const back = set['status'] === 'scheduled' && f.status === 'cancelled';
    // Calling off the last open match can end the event; putting one back opens it again.
    const isOver = cancelled || back ? eventOver(e.c, await drawRows(svc, f.competition_id), { ...f, status: String(set['status']) as Fixture['status'] }) : null;
    return {
      type: cancelled ? 'cancel' : set['status'] === 'postponed' ? 'postpone' : 'move',
      set,
      board: change,
      checks: [eventCheck(e)],
      writes: isOver === null ? [] : statusWrite(e.c, isOver),
      data: { ...(opts.answering ? { agreed: true } : {}), startsAt: (set['starts_at'] as string | null | undefined) ?? f.starts_at ?? '', ...(isOver && e.c.status === 'live' ? { over: true } : {}) },
      result: 'saved',
    };
  });
}

const OPEN_FIXTURES = ['scheduled', 'postponed', 'disputed'];
const OPEN_POOL = ['proposed', 'scheduled', 'awaiting_confirmation', 'disputed'];

/** The event is over or called off: whatever inside it is still open closes with it. */
export async function closeMatchesOf(svc: SupabaseClient, competitionId: string, note: string, only?: string[]): Promise<Write[]> {
  const [{ data: fs }, { data: ps }] = await Promise.all([
    svc.from('fixtures').select('id,status').eq('competition_id', competitionId).in('status', OPEN_FIXTURES),
    svc.from('pool_matches').select('id,status').eq('competition_id', competitionId).in('status', OPEN_POOL),
  ]);
  const pick = (rows: unknown) => ((rows ?? []) as { id: string }[]).map((r) => r.id).filter((id) => !only || only.includes(id));
  const fixtures = pick(fs);
  const pool = pick(ps);
  const at = new Date().toISOString();
  const boards = (column: string, ids: string[]): Write => ({ op: 'update', table: 'scoreboards', where: { [column]: ids, closed_reason: null }, set: { status: 'ended', ended_at: at, closed_reason: 'cancelled' } });
  return [
    ...(fixtures.length
      ? ([
          { op: 'update', table: 'fixtures', where: { id: fixtures, status: OPEN_FIXTURES }, set: { status: 'cancelled', result_note: note, court_id: null, called_at: null } },
          { op: 'update', table: 'fixture_games', where: { fixture_id: fixtures, status: ['scheduled', 'live'] }, set: { status: 'cancelled' } },
          boards('fixture_id', fixtures),
        ] satisfies Write[])
      : []),
    ...(pool.length ? ([{ op: 'update', table: 'pool_matches', where: { id: pool, status: OPEN_POOL }, set: { status: 'cancelled', court_id: null, called_at: null } }, boards('pool_match_id', pool)] satisfies Write[]) : []),
  ];
}

// --- What follows ------------------------------------------------------------------------------------------------------------------

async function now(svc: SupabaseClient, e: LifecycleEvent): Promise<{ f: Fixture; c: Competition } | null> {
  const { data } = await svc.from('fixtures').select('*').eq('id', e.entity_id).maybeSingle();
  if (!data) return null;
  const f = fixtureSchema.parse(data);
  return { f, c: await comps.loadCompetitionV2(svc, f.competition_id) };
}
const teamsOf = (f: Fixture | GameRow) => [(f as Fixture).home_team_id, (f as Fixture).away_team_id].filter((x): x is string => !!x);

const recordsStep = { name: 'records', run: (svc: SupabaseClient, e: LifecycleEvent) => records.onGameFinished(svc, 'fixture', e.entity_id) };

follows(['fixtures:finish', 'fixtures:correct'], [
  recordsStep,
  {
    // The two teams hear their result; people following the event or a team hear it once.
    name: 'people',
    run: async (svc, e) => {
      const x = await now(svc, e);
      if (!x) return;
      const base = { competitionId: x.c.id, fixtureId: x.f.id, name: x.c.name, ...(await social.fixtureNames(svc, x.f)) };
      const players = (await comps.membersOfTeams(svc, teamsOf(x.f))).filter((u) => u !== e.actor_id);
      await notifyUsers(players, 'game_result_final', { ...base, homeName: base.home, awayName: base.away, home: e.data['home'], away: e.data['away'], ...(e.type === 'correct' ? { corrected: true } : {}) });
      const followers = (await social.followersForFixture(svc, x.c, x.f, 'final')).filter((u) => u !== e.actor_id && !players.includes(u));
      await notifyUsers(followers, 'result_posted', { ...base, homeScore: e.data['home'], awayScore: e.data['away'] });
    },
  },
  {
    // Both sides of a later match are now known: tell them who they play.
    name: 'next',
    run: async (svc, e) => {
      for (const id of (e.data['next'] as string[] | undefined) ?? []) {
        const next = await comps.loadFixtureV2(svc, id);
        if (!next.home_team_id || !next.away_team_id || next.status !== 'scheduled') continue;
        const n = await social.fixtureNames(svc, next);
        await notifyUsers(await comps.membersOfTeams(svc, teamsOf(next)), 'next_opponent', { competitionId: next.competition_id, matchId: next.id, pool: false, matchNo: next.match_no ?? null, a: n.home, b: n.away });
      }
    },
  },
]);
follows(['fixtures:finish', 'fixtures:correct', 'fixtures:cancel'], [
  {
    name: 'over',
    run: async (svc, e) => {
      if (!e.data['over']) return;
      const x = await now(svc, e);
      if (!x || x.c.status !== 'finished') return;
      const champion = x.f.stage === 'knockout' ? knockoutWinner(x.f) : null;
      if (champion) await notifyUsers(await comps.membersOfTeams(svc, [champion]), 'competition_won', { competitionId: x.c.id, name: x.c.name });
      await social.eventNewsToCircle(svc, x.c.id, `${x.c.name} is over. See the final table and results.`);
    },
  },
]);
follows('fixtures:reopen', [recordsStep]);
follows(['fixtures:cancel', 'fixtures:postpone', 'fixtures:move'], [
  {
    name: 'people',
    run: async (svc, e) => {
      const x = await now(svc, e);
      if (!x) return;
      const type = e.type === 'cancel' ? 'fixture_cancelled' : e.type === 'postpone' ? 'fixture_postponed' : 'fixture_scheduled';
      await notifyUsers((await comps.membersOfTeams(svc, teamsOf(x.f))).filter((u) => u !== e.actor_id), type, { competitionId: x.c.id, fixtureId: x.f.id, name: x.c.name, startsAt: e.data['startsAt'] ?? '' });
    },
  },
]);
