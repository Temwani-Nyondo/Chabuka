import type { SupabaseClient } from '@supabase/supabase-js';
import { refuseUnlessCrowd } from './guardians.js';
import { BOARD_EARLY_MS, boardCare, canMove } from '@chabuka/shared';
import type { LifecycleTable, ReportScoreInput, UpdateMatchInput } from '@chabuka/shared';
import { ActionError, notifyUsers } from './actions.js';
import { change, commit, follows } from './lifecycle.js';
import type { Check, Json, LifecycleEvent, Write } from './lifecycle.js';
import * as records from './records.js';
import * as social from './social.js';

// One game, one truth. A game, its scoreboard and everything that hangs off them change here and nowhere else: the
// scoreboard's Finish, a typed score, a captain's confirmation, a court code, a league's walkover and Gaffer all end up
// in moveGame, which saves the game, closes (or resets) its scoreboard and records the history as one change.

export type GameTable = Extract<LifecycleTable, 'matches' | 'fixtures' | 'pool_matches'>;
export type GameRow = Json & { id: string; status: string; version?: number | null };

export interface GameBoard {
  id: string;
  share_code: string;
  sport: string | null;
  status: string;
  home_score: number;
  away_score: number;
  home_name: string;
  away_name: string;
  last_event_at: string | null;
  last_seq: number;
  ended_at: string | null;
  closed_reason: string | null;
  result_posted: boolean;
  version?: number | null;
}

const BOARD_COLUMN: Record<GameTable, string> = { matches: 'match_id', fixtures: 'fixture_id', pool_matches: 'pool_match_id' };

export type BoardChange =
  /** The game is settled: nothing more can be scored. */
  | { to: 'closed'; reason: 'result' | 'manual_result' | 'cancelled' | 'postponed' | 'no_result' | 'awarded'; set?: Json }
  /** The game will be played afresh: the old taps stay as history and stop counting. */
  | { to: 'fresh' }
  /** The result was withdrawn: the scoreboard is as it was before it was confirmed. */
  | { to: 'unposted'; set?: Json };

export interface Decision<T> {
  type: string;
  set: Json;
  board?: BoardChange | null;
  /** The version of the scoreboard this was worked out from, when the caller read its taps itself. */
  boardVersion?: number | null | undefined;
  checks?: Check[];
  writes?: Write[];
  data?: Json;
  key?: string | null;
  result: T;
}

export async function loadGame(svc: SupabaseClient, table: GameTable, id: string): Promise<GameRow> {
  const { data, error } = await svc.from(table).select('*').eq('id', id).maybeSingle();
  if (error) throw new ActionError(500, 'Could not load the game.');
  if (!data) throw new ActionError(404, 'Game not found.');
  return data as GameRow;
}

export async function boardOf(svc: SupabaseClient, table: GameTable, id: string): Promise<GameBoard | null> {
  const { data } = await svc.from('scoreboards').select('*').eq(BOARD_COLUMN[table], id).maybeSingle();
  return (data as GameBoard | null) ?? null;
}

/** Is somebody's scoring on this board still the only record of the game? */
export const boardInUse = (b: GameBoard | null): b is GameBoard => !!b && !b.closed_reason && b.status !== 'setup';

function boardWrites(b: GameBoard, c: BoardChange, now: string): Write[] {
  if (c.to === 'fresh') {
    return [
      { op: 'update', table: 'scoreboard_events', where: { scoreboard_id: b.id, voided: false }, set: { voided: true } },
      {
        op: 'update',
        table: 'scoreboards',
        where: { id: b.id },
        set: { status: 'setup', home_score: 0, away_score: 0, started_at: null, ended_at: null, last_event_at: null, closed_reason: null, result_posted: false, mvp_player_id: null },
      },
    ];
  }
  if (c.to === 'unposted') return [{ op: 'update', table: 'scoreboards', where: { id: b.id }, set: { closed_reason: null, result_posted: false, mvp_player_id: null, ...c.set } }];
  return [
    {
      op: 'update',
      table: 'scoreboards',
      where: { id: b.id },
      set: { status: 'ended', ended_at: b.ended_at ?? now, closed_reason: c.reason, result_posted: c.reason === 'result' || c.reason === 'manual_result' || c.reason === 'awarded', ...c.set },
    },
  ];
}

const REFUSED: Record<string, string> = {
  cancelled: 'This was cancelled. Create a new one instead.',
  finished: 'This game already has a result.',
  declined: 'This challenge was declined.',
};

/**
 * Change a game. `decide` gets the game and its scoreboard as they are now and says what should change; if anyone
 * changes either before it is saved, it is asked again with the new facts.
 */
export async function moveGame<T>(
  svc: SupabaseClient,
  ref: { table: GameTable; id: string; actor: string | null },
  decide: (g: GameRow, board: GameBoard | null) => Promise<Decision<T> | null> | Decision<T> | null,
): Promise<{ result: T | null; game: GameRow; before: GameRow; changed: boolean }> {
  return change(async () => {
    const before = await loadGame(svc, ref.table, ref.id);
    const board = await boardOf(svc, ref.table, ref.id);
    const d = await decide(before, board);
    if (!d) return { result: null, game: before, before, changed: false };
    const to = d.set['status'];
    if (typeof to === 'string' && !canMove(ref.table, before.status, to)) {
      throw new ActionError(409, REFUSED[before.status] ?? 'That is not possible for this game any more.');
    }
    const now = new Date().toISOString();
    const writes: Write[] = [{ op: 'update', table: ref.table, where: { id: ref.id }, set: d.set, expect: 1 }];
    const checks: Check[] = [{ table: ref.table, id: ref.id, version: before.version, touch: Object.keys(d.set).length === 0 }, ...(d.checks ?? [])];
    if (board) {
      checks.push({ table: 'scoreboards', id: board.id, version: d.boardVersion ?? board.version });
      if (d.board) writes.push(...boardWrites(board, d.board, now));
    }
    writes.push(...(d.writes ?? []));
    await commit(svc, {
      checks,
      event: {
        entity: ref.table,
        entity_id: ref.id,
        type: d.type,
        actor_id: ref.actor,
        key: d.key ?? null,
        data: { from: before.status, to: typeof to === 'string' ? to : before.status, ...(board ? { boardId: board.id } : {}), ...d.data },
      },
      writes,
    });
    return { result: d.result, game: { ...before, ...d.set }, before, changed: true };
  });
}

// --- Pickup and friendly games (matches) ---------------------------------------------------------------------------------

const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
const score = (g: GameRow) => ({ home: num(g['home_score']), away: num(g['away_score']) });
const startOf = (g: GameRow) => new Date(String(g['starts_at'])).getTime();

async function joinedIds(svc: SupabaseClient, matchId: string): Promise<string[]> {
  const { data, error } = await svc.from('match_participants').select('user_id').eq('match_id', matchId).eq('status', 'joined');
  if (error) throw new ActionError(500, 'Could not load the players.');
  return ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
}

/** Null is no limit (a run, walk or ride): such a game is never full. */
const capOf = (g: GameRow): number | null => (g['capacity'] == null ? null : Number(g['capacity']));
const isFull = (joined: number, capacity: number | null) => capacity != null && joined >= capacity;
const placesStatus = (g: GameRow, joined: number, capacity: number | null) => (g['kind'] === 'players' && isFull(joined, capacity) ? 'full' : 'open');

export interface ResultInput {
  home: number;
  away: number;
  /** The person was shown the score this replaces and chose to change it. */
  replace?: boolean;
  /** The person was shown the running scoreboard and chose to end it with this score. */
  endBoard?: boolean;
  source: 'manual' | 'scoreboard' | 'auto';
  mvpPlayerId?: string | null;
  /** From the scoreboard: the version its score was worked out from. */
  boardVersion?: number | null;
}

/** The one way a match gets a score. */
export async function recordMatchResult(svc: SupabaseClient, actor: string | null, matchId: string, r: ResultInput) {
  return moveGame(svc, { table: 'matches', id: matchId, actor }, (g, board) => {
    const old = score(g);
    if (g.status === 'cancelled') throw new ActionError(409, 'This game was cancelled, so it has no score.');
    if (startOf(g) - Date.now() > BOARD_EARLY_MS) throw new ActionError(409, 'This game has not been played yet. Change its time first if you played early.');
    const had = g.status === 'finished' && old.home != null && old.away != null;
    if (had) {
      if (old.home === r.home && old.away === r.away) {
        if (g['result_confirmed'] !== false || r.source !== 'manual') return null;
        return { type: 'confirm_result', set: { result_confirmed: true }, data: { home: r.home, away: r.away }, result: 'confirmed' };
      }
      if (r.source !== 'manual') throw new ActionError(409, `This game already has a result: ${old.home}-${old.away}.`);
      if (!r.replace) throw new ActionError(409, `This game already has a result: ${old.home}-${old.away}. Correct it from the game page.`);
    }
    if (r.source === 'manual' && boardInUse(board) && !r.endBoard && (board.home_score !== r.home || board.away_score !== r.away)) {
      throw new ActionError(409, `The scoreboard for this game says ${board.home_score}-${board.away_score}. Use that score, or say yours replaces it.`);
    }
    return {
      type: had ? 'correct' : 'finish',
      set: { status: 'finished', home_score: r.home, away_score: r.away, result_source: r.source, result_confirmed: r.source !== 'auto' },
      board: board
        ? r.source === 'manual'
          ? had && board.closed_reason
            ? null
            : { to: 'closed', reason: 'manual_result' }
          : { to: 'closed', reason: 'result', set: { mvp_player_id: r.mvpPlayerId ?? null } }
        : null,
      boardVersion: r.boardVersion,
      data: { home: r.home, away: r.away, source: r.source, ...(had ? { oldHome: old.home, oldAway: old.away } : {}) },
      result: had ? 'corrected' : 'finished',
    };
  });
}

export async function reportMatchScore(svc: SupabaseClient, userId: string, input: ReportScoreInput) {
  const g = await loadGame(svc, 'matches', input.matchId);
  if (g['organiser_id'] !== userId) throw new ActionError(403, 'Only the organiser can report the score.');
  return recordMatchResult(svc, userId, input.matchId, {
    home: input.homeScore,
    away: input.awayScore,
    source: 'manual',
    ...(input.replace ? { replace: true } : {}),
    ...(input.endBoard ? { endBoard: true } : {}),
  });
}

/** Nobody has a score: close the game so it stops asking. A score can still be added later. */
export async function closeWithoutResult(svc: SupabaseClient, actor: string | null, matchId: string, how: 'host' | 'auto') {
  return moveGame(svc, { table: 'matches', id: matchId, actor }, (g, board) => {
    if (g.status === 'no_result') return null;
    if (startOf(g) > Date.now()) throw new ActionError(409, 'A game can only be finished after it kicks off.');
    return {
      type: 'no_result',
      set: { status: 'no_result', home_score: null, away_score: null, result_source: null, result_confirmed: true },
      board: board ? { to: 'closed', reason: 'no_result' } : null,
      data: { how },
      result: 'no_result',
    };
  });
}

/** It was played but nobody kept score, or there is none to keep (a run): it counts as played, with no winner. */
export async function finishUnscored(svc: SupabaseClient, actor: string | null, matchId: string) {
  return moveGame(svc, { table: 'matches', id: matchId, actor }, (g, board) => {
    if (g.status === 'finished') return null;
    if (g.status === 'cancelled') throw new ActionError(409, REFUSED['cancelled']!);
    if (startOf(g) > Date.now()) throw new ActionError(409, 'A game can only be finished after it kicks off.');
    return {
      type: 'finish',
      set: { status: 'finished', home_score: null, away_score: null, result_source: 'manual', result_confirmed: true },
      board: board ? { to: 'closed', reason: 'no_result' } : null,
      data: {},
      result: 'finished',
    };
  });
}

/** Withdraw a result: the game is waiting for one again. */
export async function reopenMatch(svc: SupabaseClient, actor: string, matchId: string, opts: { boardSet?: Json; boardVersion?: number | null; writes?: Write[] } = {}) {
  return moveGame(svc, { table: 'matches', id: matchId, actor }, async (g, board) => {
    if (g.status !== 'finished' && g.status !== 'no_result') throw new ActionError(409, 'This game has no result to withdraw.');
    const joined = await joinedIds(svc, matchId);
    const old = score(g);
    return {
      type: 'reopen',
      set: { status: placesStatus(g, joined.length, capOf(g)), home_score: null, away_score: null, result_source: null, result_confirmed: true },
      board: board ? { to: 'unposted', set: opts.boardSet ?? {} } : null,
      boardVersion: opts.boardVersion,
      ...(opts.writes ? { writes: opts.writes } : {}),
      data: { oldHome: old.home, oldAway: old.away },
      result: 'reopened',
    };
  });
}

/** The accepted challenge behind a team match, if it is one. */
async function sidesOf(svc: SupabaseClient, matchId: string): Promise<string[]> {
  const { data } = await svc.from('challenges').select('team_id,opponent_team_id').eq('match_id', matchId).eq('status', 'accepted').maybeSingle();
  const c = data as { team_id: string; opponent_team_id: string | null } | null;
  return c ? [c.team_id, ...(c.opponent_team_id ? [c.opponent_team_id] : [])] : [];
}

async function leadsSide(svc: SupabaseClient, userId: string, matchId: string): Promise<boolean> {
  const teams = await sidesOf(svc, matchId);
  if (!teams.length) return false;
  const { data } = await svc.from('team_members').select('role').in('team_id', teams).eq('user_id', userId);
  return ((data ?? []) as { role: string }[]).some((r) => r.role === 'owner' || r.role === 'captain');
}

/** The host edits, moves, calls off or closes their game. */
export async function changeMatch(svc: SupabaseClient, userId: string, input: UpdateMatchInput) {
  const first = await loadGame(svc, 'matches', input.matchId);
  if (first['organiser_id'] !== userId) {
    // In a team match either side's captains can call it off; only the organiser edits or scores it.
    const calledOff = input.status === 'cancelled' && [input.title, input.startsAt, input.capacity, input.level, input.notes].every((v) => v === undefined);
    if (!calledOff || !(await leadsSide(svc, userId, input.matchId))) throw new ActionError(403, 'Only the organiser can change this game.');
  }
  if (input.status === 'finished') return finishUnscored(svc, userId, input.matchId);
  if (input.status === 'no_result') return closeWithoutResult(svc, userId, input.matchId, 'host');
  if (input.status === 'open' && input.startsAt === undefined && (first.status === 'finished' || first.status === 'no_result')) return reopenMatch(svc, userId, input.matchId);

  const { data: ticketing } = await svc.from('match_ticketing').select('match_id').eq('match_id', input.matchId).maybeSingle();
  return moveGame(svc, { table: 'matches', id: input.matchId, actor: userId }, async (g, board) => {
    if (g.status === 'cancelled') throw new ActionError(409, REFUSED['cancelled']!);
    const moving = input.startsAt !== undefined && new Date(input.startsAt).getTime() !== startOf(g);
    if (g.status === 'finished') throw new ActionError(409, 'This game is finished. Only its score can change now.');
    if (ticketing && (moving || input.status === 'cancelled' || input.status === 'postponed')) {
      throw new ActionError(409, 'This sells tickets through WaitApp. Cancel or move it there so ticket holders are refunded or told.');
    }
    if (moving && new Date(input.startsAt!).getTime() < Date.now()) throw new ActionError(409, 'Pick a time in the future.');
    if (moving && new Date(input.startsAt!).getTime() > Date.now() + 731 * 86_400_000) throw new ActionError(409, 'Pick a date within the next two years.');
    if (input.status === 'open' && !moving && startOf(g) < Date.now()) throw new ActionError(409, 'Pick a new time first.');
    const joined = await joinedIds(svc, g.id);
    if (input.capacity != null && input.capacity < joined.length) {
      throw new ActionError(409, `${joined.length} players are already in, so the limit must be at least ${joined.length}.`);
    }
    const set: Json = {};
    if (input.title !== undefined) set['title'] = input.title;
    if (input.startsAt !== undefined) set['starts_at'] = input.startsAt;
    if (input.capacity !== undefined) set['capacity'] = input.capacity;
    if (input.level !== undefined) set['level'] = input.level;
    if (input.notes !== undefined) set['notes'] = input.notes || null;
    let type = 'edit';
    let change: BoardChange | null = null;
    if (input.status === 'cancelled') {
      type = 'cancel';
      set['status'] = 'cancelled';
      change = { to: 'closed', reason: 'cancelled' };
    } else if (input.status === 'postponed' && !moving) {
      type = 'postpone';
      set['status'] = 'postponed';
      change = { to: 'closed', reason: 'postponed' };
    } else {
      const capacity = 'capacity' in set ? (set['capacity'] as number | null) : capOf(g);
      // A new time brings a postponed (or never finished) game back; open and full follow the places.
      if (g.status !== 'postponed' || moving || input.status === 'open') set['status'] = placesStatus(g, joined.length, capacity);
      if (moving) {
        type = 'move';
        // It will be played afresh. A scoreboard someone is scoring right now is never thrown away by an edit.
        if (boardInUse(board) && board.status !== 'ended' && boardCare({ status: board.status, lastEventAt: board.last_event_at, closedReason: board.closed_reason, sport: board.sport }) === 'open') {
          throw new ActionError(409, 'The scoreboard for this game is running. Finish it first.');
        }
        change = { to: 'fresh' };
      }
    }
    for (const k of Object.keys(set)) if (set[k] === g[k]) delete set[k];
    if (Object.keys(set).length === 0) return null;
    return { type, set, board: board ? change : null, data: { reason: input.reason ?? '', ...(moving ? { oldTime: g['starts_at'], newTime: input.startsAt } : {}) }, result: type };
  });
}

/** A ticketed game is called off or moved on WaitApp, which refunds or tells the ticket holders; the game follows. */
export async function followTicketing(svc: SupabaseClient, matchId: string, what: { cancelled: string | null } | { startsAt: string; refundChoiceDeadline: string | null }) {
  return moveGame(svc, { table: 'matches', id: matchId, actor: null }, async (g, board) => {
    // Already played, or already called off: later news about its tickets does not change that.
    if (g.status === 'finished' || g.status === 'no_result' || g.status === 'cancelled') return null;
    if ('cancelled' in what) {
      return { type: 'cancel', set: { status: 'cancelled' }, board: board ? { to: 'closed', reason: 'cancelled' } : null, data: { reason: what.cancelled ?? '' }, result: 'cancelled' };
    }
    if (new Date(what.startsAt).getTime() === startOf(g)) return null;
    const joined = await joinedIds(svc, matchId);
    return {
      type: 'move',
      set: { starts_at: what.startsAt, status: placesStatus(g, joined.length, capOf(g)) },
      board: board ? { to: 'fresh' } : null,
      data: { reason: '', oldTime: g['starts_at'], newTime: what.startsAt, refundChoiceDeadline: what.refundChoiceDeadline },
      result: 'moved',
    };
  });
}

// --- Places -------------------------------------------------------------------------------------------------------------------

const seat = (rows: { status: string }[], matchId: string, userId: string, status: 'joined' | 'withdrawn'): Write =>
  rows.length
    ? { op: 'update', table: 'match_participants', where: { match_id: matchId, user_id: userId }, set: { status }, expect: 1 }
    : { op: 'insert', table: 'match_participants', row: { match_id: matchId, user_id: userId, status } };

async function seatOf(svc: SupabaseClient, matchId: string, userId: string): Promise<{ status: string }[]> {
  const { data } = await svc.from('match_participants').select('status').eq('match_id', matchId).eq('user_id', userId).maybeSingle();
  return data ? [data as { status: string }] : [];
}

/** A game that sells tickets is joined by buying one and left by refunding it, both on WaitApp. */
async function refuseIfTicketed(svc: SupabaseClient, matchId: string, why: string) {
  const { data } = await svc.from('match_ticketing').select('match_id').eq('match_id', matchId).maybeSingle();
  if (data) throw new ActionError(409, why);
}

/** Take a place. Counting and taking are one step, so the last place goes to one person. */
export async function takePlace(svc: SupabaseClient, userId: string, matchId: string, opts: { paid?: boolean } = {}) {
  if (!opts.paid) await refuseIfTicketed(svc, matchId, 'This sells tickets. Buy a ticket to join.');
  return moveGame<'joined'>(svc, { table: 'matches', id: matchId, actor: userId }, async (g) => {
    const mine = await seatOf(svc, matchId, userId);
    if (mine[0]?.status === 'joined') return null;
    const joined = await joinedIds(svc, matchId);
    if (!opts.paid) {
      if (!(g as { team_id?: string | null }).team_id) await refuseUnlessCrowd(svc, userId, (g as { crowd?: string }).crowd, "Under-18s don't join open pickup games on Chabuka. They play through their team, school or club.");
      if (g.status !== 'open' && g.status !== 'full') throw new ActionError(409, 'This is not open to join.');
      if (startOf(g) < Date.now()) throw new ActionError(409, 'This has already started or finished.');
      if (isFull(joined.length, capOf(g))) throw new ActionError(409, 'This is full.');
    }
    const set: Json = g.status === 'open' || g.status === 'full' ? { status: placesStatus(g, joined.length + 1, capOf(g)) } : {};
    if (set['status'] === g.status) delete set['status'];
    return { type: opts.paid ? 'join_paid' : 'join', set, writes: [seat(mine, matchId, userId, 'joined')], data: { userId, count: joined.length + 1 }, result: 'joined' };
  });
}

/** Give a place up. A full game has room again. */
export async function leavePlace(svc: SupabaseClient, userId: string, matchId: string, opts: { refunded?: boolean } = {}) {
  if (!opts.refunded) await refuseIfTicketed(svc, matchId, 'This sells tickets. Ask for a refund through WaitApp to give up your spot.');
  return moveGame<'left'>(svc, { table: 'matches', id: matchId, actor: userId }, async (g) => {
    const mine = await seatOf(svc, matchId, userId);
    if (mine[0]?.status !== 'joined') return null;
    if (!opts.refunded) {
      if (g.status === 'finished' || g.status === 'no_result') throw new ActionError(409, 'This is over, so you are part of its record.');
      if (g.status === 'open' || g.status === 'full') {
        if (startOf(g) < Date.now()) throw new ActionError(409, 'This has already started. Tell the host if you did not come.');
      }
    }
    const joined = await joinedIds(svc, matchId);
    const set: Json = g.status === 'full' ? { status: 'open' } : {};
    return { type: opts.refunded ? 'leave_refunded' : 'leave', set, writes: [seat(mine, matchId, userId, 'withdrawn')], data: { userId, count: joined.length - 1 }, result: 'left' };
  });
}

// --- What follows ----------------------------------------------------------------------------------------------------------------

async function matchNow(svc: SupabaseClient, e: LifecycleEvent) {
  const { data } = await svc.from('matches').select('*').eq('id', e.entity_id).maybeSingle();
  return data as (GameRow & { title: string; organiser_id: string; circle_id: string | null; series_id: string | null; starts_at: string }) | null;
}

/** The players, the host, and the whole team when it is a team's session booked at a venue. */
const everyone = async (svc: SupabaseClient, m: { id: string; organiser_id: string; team_id?: unknown }, but: string | null) => {
  const squad = typeof m.team_id === 'string' ? (((await svc.from('team_members').select('user_id').eq('team_id', m.team_id)).data ?? []) as { user_id: string }[]).map((r) => r.user_id) : [];
  return [...new Set([...(await joinedIds(svc, m.id)), m.organiser_id, ...squad])].filter((u) => u !== but);
};

/** Everyone, and in a team match both squads: the players of a challenge never "join", so they are not on its list. */
const everyoneAndSides = async (svc: SupabaseClient, m: { id: string; organiser_id: string; team_id?: unknown }, but: string | null) => {
  const teams = await sidesOf(svc, m.id);
  const squads = teams.length ? (((await svc.from('team_members').select('user_id').in('team_id', teams)).data ?? []) as { user_id: string }[]).map((r) => r.user_id) : [];
  return [...new Set([...(await everyone(svc, m, but)), ...squads])].filter((u) => u !== but);
};

const recordsStep = { name: 'records', run: (svc: SupabaseClient, e: LifecycleEvent) => records.onGameFinished(svc, 'match', e.entity_id) };

/** The result as a post in the game's circle: one post, kept in step with the score. */
const circleStep = {
  name: 'circle',
  run: async (svc: SupabaseClient, e: LifecycleEvent) => {
    const m = await matchNow(svc, e);
    if (!m?.circle_id) return;
    const { data } = await svc.from('circle_posts').select('id').eq('circle_id', m.circle_id).eq('link_id', m.id).eq('kind', 'result').maybeSingle();
    const post = data as { id: string } | null;
    if (m.status !== 'finished' || m['home_score'] == null) {
      if (post) await svc.from('circle_posts').delete().eq('id', post.id);
      return;
    }
    const body = `Final: ${m.title} ${String(m['home_score'])}-${String(m['away_score'])}.`;
    if (post) await svc.from('circle_posts').update({ body }).eq('id', post.id);
    else await social.autoPost(svc, m.circle_id, 'result', { type: 'match', id: m.id }, body);
  },
};

const seriesStep = {
  name: 'series',
  run: async (svc: SupabaseClient, e: LifecycleEvent) => {
    const m = await matchNow(svc, e);
    if (m?.series_id) await (await import('./competitions.js')).topUpSeries(svc, m.series_id);
  },
};

async function sideNames(svc: SupabaseClient, m: { id: string }): Promise<{ homeName: string; awayName: string }> {
  const b = await boardOf(svc, 'matches', m.id);
  if (b) return { homeName: b.home_name, awayName: b.away_name };
  const { data } = await svc.from('challenges').select('team_id,opponent_team_id').eq('match_id', m.id).maybeSingle();
  const c = data as { team_id: string; opponent_team_id: string | null } | null;
  if (!c) return { homeName: 'Side A', awayName: 'Side B' };
  const { data: ts } = await svc.from('teams').select('id,name').in('id', [c.team_id, c.opponent_team_id ?? c.team_id]);
  const names = new Map(((ts ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
  return { homeName: names.get(c.team_id) ?? 'Home', awayName: names.get(c.opponent_team_id ?? '') ?? 'Away' };
}

const tellResult = {
  name: 'people',
  run: async (svc: SupabaseClient, e: LifecycleEvent) => {
    const m = await matchNow(svc, e);
    if (!m || e.data['home'] == null) return;
    await notifyUsers(await everyone(svc, m, e.actor_id), e.type === 'correct' ? 'game_result_corrected' : 'game_result', {
      matchId: m.id,
      title: m.title,
      home: e.data['home'],
      away: e.data['away'],
      ...(await sideNames(svc, m)),
      ...(e.data['source'] === 'auto' ? { auto: true } : {}),
    });
  },
};

follows(['matches:finish', 'matches:correct'], [recordsStep, tellResult, circleStep, seriesStep]);
follows(['matches:reopen', 'matches:no_result'], [recordsStep, circleStep, seriesStep]);
follows('matches:cancel', [
  recordsStep,
  {
    name: 'people',
    run: async (svc, e) => {
      const m = await matchNow(svc, e);
      if (m) await notifyUsers(await everyoneAndSides(svc, m, e.actor_id), 'game_cancelled', { matchId: m.id, title: m.title, reason: e.data['reason'] ?? '' });
    },
  },
  seriesStep,
]);
follows(['matches:postpone', 'matches:move'], [
  {
    name: 'people',
    run: async (svc, e) => {
      const m = await matchNow(svc, e);
      if (m) await notifyUsers(await everyoneAndSides(svc, m, e.actor_id), 'game_postponed', { matchId: m.id, title: m.title, newDate: e.data['newTime'] ?? '', reason: e.data['reason'] ?? '', ...(e.data['refundChoiceDeadline'] ? { refundChoiceDeadline: e.data['refundChoiceDeadline'] } : {}) });
    },
  },
  seriesStep,
]);
follows('matches:join', [
  {
    name: 'people',
    run: async (svc, e) => {
      const m = await matchNow(svc, e);
      if (!m || m.organiser_id === e.actor_id || !e.actor_id) return;
      const { firstNameOf } = await import('./actions.js');
      const playerName = await firstNameOf(svc, e.actor_id);
      await notifyUsers([m.organiser_id], 'player_joined', { matchId: m.id, title: m.title, ...(playerName ? { playerName } : {}) });
    },
  },
]);
follows('matches:leave', [
  {
    name: 'people',
    run: async (svc, e) => {
      const m = await matchNow(svc, e);
      if (!m || !e.actor_id) return;
      // The host giving up their own place is news to everyone else in the game.
      if (m.organiser_id === e.actor_id) return void (await notifyUsers(await everyone(svc, m, e.actor_id), 'host_left', { matchId: m.id, title: m.title }));
      const { firstNameOf } = await import('./actions.js');
      const playerName = await firstNameOf(svc, e.actor_id);
      await notifyUsers([m.organiser_id], 'player_left', { matchId: m.id, title: m.title, ...(playerName ? { playerName } : {}) });
    },
  },
]);
