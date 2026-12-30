import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { reduceScoreboard } from '@chabuka/shared';
import type {
  BoardCare,
  RosterPlayer,
  ScoreboardConfig,
  ScoreboardEventInput,
  ScoreboardEventRecord,
  ScoreboardSport,
  ScoreboardState,
  TieView,
} from '@chabuka/shared';
import { API_BASE } from './api';
import { supabase } from './supabase';

// Client for the scoreboard API, plus the live hook the viewer and the control
// panel share. The reducer from @chabuka/shared runs here too, so what a viewer
// sees is computed exactly the way the server computes it.

export interface PublicBoard {
  shareCode: string;
  sport: ScoreboardSport;
  config: ScoreboardConfig;
  homeName: string;
  awayName: string;
  status: 'setup' | 'live' | 'paused' | 'break' | 'ended';
  homeScore: number;
  awayScore: number;
  officialName: string | null;
  mvpPlayerId: string | null;
  resultPosted: boolean;
  startedAt: string | null;
  endedAt: string | null;
  serverNow: number;
  title: string | null;
  /** open: being scored. quiet: nobody has scored for hours. stopped: too old to carry on. closed: the game is settled. */
  care: BoardCare;
  closedReason: string | null;
  lastEventAt: string | null;
  /** The game's own final score, which is the truth however it was entered. */
  result: { home: number; away: number; confirmed: boolean } | null;
}

export interface BoardRoster {
  id: string;
  side: 'home' | 'away';
  name: string;
  number: number | null;
  starter: boolean;
}

export interface BoardBundle {
  board: PublicBoard;
  roster: BoardRoster[];
  events: ScoreboardEventRecord[];
}

export interface ControlBundle extends BoardBundle {
  id: string;
  isOfficial: boolean;
  /** Runs the clock only; the scorekeeper (official) records everything else. */
  isTimekeeper: boolean;
  timekeeper: { userId: string; name: string } | null;
  canManage: boolean;
  fixtureId: string | null;
  matchId: string | null;
  /** The tournament a fixture belongs to, for its result page. */
  competitionId: string | null;
  /** A level score needs a winner on penalties. */
  knockout: boolean;
  candidates: { userId: string; name: string }[];
  pickup: boolean;
}

export interface TargetInfo {
  canCreate: boolean;
  board: { id: string; shareCode: string; status: PublicBoard['status']; isOfficial: boolean; canManage: boolean;
    homeName: string; awayName: string; homeScore: number; awayScore: number; care: BoardCare; lastEventAt: string | null } | null;
}

export class ScoreboardApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

/** A court token is passed around like a sign-in token, with this prefix, so the same screens work with or without an account. */
export const COURT_PREFIX = 'court:';
export const isCourtToken = (t: string | undefined): t is string => !!t && t.startsWith(COURT_PREFIX);

async function call<T>(path: string, method: string, token?: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    const court = isCourtToken(token);
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(court ? { 'x-court-token': token.slice(COURT_PREFIX.length) } : token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    // Offline or the server is asleep: status 0 tells callers to retry later.
    throw new ScoreboardApiError('Could not reach the Chabuka server.', 0);
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new ScoreboardApiError(data?.error ?? 'Something went wrong. Try again.', res.status);
  return data as T;
}

export const fetchPublicBoard = (code: string) => call<BoardBundle>(`/api/public/scoreboard/${encodeURIComponent(code)}`, 'GET');
export const fetchControlBoard = async (token: string, id: string): Promise<ControlBundle> => {
  if (isCourtToken(token)) {
    const view = await call<CourtView>('/api/court/view', 'GET', token);
    if (!view.board) throw new ScoreboardApiError(view.note ?? 'Nothing is on this court yet.', 409);
    // Whoever holds the court code is the scorekeeper for this one board.
    return { ...view.board, isOfficial: true, isTimekeeper: false, timekeeper: null, canManage: false, fixtureId: null, matchId: null, competitionId: null, knockout: view.board.knockout ?? false, candidates: [], pickup: false };
  }
  return call<ControlBundle>(`/api/scoreboards/${id}`, 'GET', token);
};
export const fetchTargetInfo = (token: string, target: { fixtureId?: string; matchId?: string }) =>
  call<TargetInfo>(
    `/api/scoreboards/by-target?${target.fixtureId ? `fixtureId=${target.fixtureId}` : `matchId=${target.matchId}`}`,
    'GET',
    token,
  );
export const createBoard = (token: string, body: unknown) => call<{ id: string; shareCode: string }>('/api/scoreboards', 'POST', token, body);
export const appointOfficialCall = (token: string, id: string, officialId: string) =>
  call<{ ok: true }>(`/api/scoreboards/${id}/appoint`, 'POST', token, { officialId });
export const appointTimekeeperCall = (token: string, id: string, timekeeperId: string | null) =>
  call<{ ok: true }>(`/api/scoreboards/${id}/timekeeper`, 'POST', token, { timekeeperId });
export const setLineupCall = (token: string, id: string, starters: string[]) =>
  call<{ ok: true }>(`/api/scoreboards/${id}/lineup`, 'POST', token, { starters });
export const addPlayerCall = (token: string, id: string, body: { side: 'home' | 'away'; name: string; number?: number; starter?: boolean }) =>
  call<{ id: string }>(`/api/scoreboards/${id}/players`, 'POST', token, body);
export const movePlayerCall = (token: string, id: string, playerId: string, side: 'home' | 'away') =>
  call<{ ok: true }>(`/api/scoreboards/${id}/players/${playerId}/side`, 'POST', token, { side });
export const postEventsCall = (token: string, id: string, events: ScoreboardEventInput[]) =>
  call<{
    accepted: { clientId: string; seq: number }[];
    duplicates: number;
    error: { index: number; message: string } | null;
    status: PublicBoard['status'];
    score: { home: number; away: number };
    care: BoardCare;
    /** The game was already settled: these taps are kept as history and change nothing. */
    late?: { result: { home: number; away: number } | null };
  }>(isCourtToken(token) ? '/api/court/events' : `/api/scoreboards/${id}/events`, 'POST', token, { events });
export const undoCall = (token: string, id: string) =>
  call<{ voidedSeq: number | null; status: PublicBoard['status'] }>(isCourtToken(token) ? '/api/court/undo' : `/api/scoreboards/${id}/undo`, 'POST', token, {});
/** Pick a game up again after a long break. */
export const continueCall = (token: string, id: string) => call<{ status: PublicBoard['status']; care: BoardCare }>(`/api/scoreboards/${id}/continue`, 'POST', token, {});

/** "Sat 20 Dec, 14:05": when somebody last scored. */
export const lastTouched = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export const finishCall = (token: string, id: string, opts: { mvpPlayerId?: string; winnerSide?: 'home' | 'away' } = {}) =>
  call<{ homeScore: number; awayScore: number }>(
    isCourtToken(token) ? '/api/court/finish' : `/api/scoreboards/${id}/finish`,
    'POST',
    token,
    isCourtToken(token) ? { winnerSide: opts.winnerSide } : opts,
  );

// --- Scoring at a court with a code (no account) ------------------------------------

export interface CourtInfo {
  id: string;
  label: string;
  kind: 'court' | 'table' | 'pitch';
  competition: string;
}
export interface CourtMatchInfo {
  kind: 'fixture' | 'pool';
  id: string;
  matchNo: number | null;
  roundLabel: string | null;
  a: string;
  b: string;
  raceTo: number | null;
}
export interface CourtView {
  court: CourtInfo;
  match: CourtMatchInfo | null;
  board: (BoardBundle & { id: string; knockout?: boolean }) | null;
  /** A team match of individual games: scored one game at a time. */
  tie?: TieView | null;
  note: string | null;
}
/** Scoring a team match at its court: a whole game, one frame, taking the last one back, or a deciding game. */
export const courtTieCall = (token: string, what: 'game' | 'frame' | 'undo' | 'decider', body: object = {}) =>
  call<{ state: string; note?: string }>(`/api/court/tie-${what}`, 'POST', COURT_PREFIX + token, body);
export const enterCourtCall = (code: string, deviceId: string) =>
  call<{ token: string; expiresAt: string; court: CourtInfo }>('/api/court/enter', 'POST', undefined, { code, deviceId });
export const fetchCourtView = (token: string) => call<CourtView>('/api/court/view', 'GET', COURT_PREFIX + token);

export function scoreboardUrl(code: string): string {
  return `${window.location.origin}/s/${code}`;
}

// --- Live updates ---------------------------------------------------------------

interface Update {
  board: PublicBoard;
  roster?: BoardRoster[];
  add: ScoreboardEventRecord[];
  voided: number[];
}

/** Merge one broadcast into what we already hold. Returns null when events are missing (refetch). */
function mergeUpdate(prev: BoardBundle, u: Update): BoardBundle | null {
  const bySeq = new Map(prev.events.map((e) => [e.seq, e]));
  for (const e of u.add) bySeq.set(e.seq, e);
  const seqs = [...bySeq.keys()].sort((a, b) => a - b);
  for (let i = 1; i < seqs.length; i++) if (seqs[i] !== (seqs[i - 1] ?? 0) + 1) return null;
  for (const v of u.voided) {
    const e = bySeq.get(v);
    if (e) bySeq.set(v, { ...e, voided: true });
  }
  return { board: u.board, roster: u.roster ?? prev.roster, events: seqs.map((s) => bySeq.get(s)!) };
}

export interface LiveBoard {
  bundle: BoardBundle | null;
  state: ScoreboardState | null;
  error: string | null;
  /** Server clock estimate: add to Date.now() to get server time. */
  offset: number;
  live: boolean;
  refresh: () => void;
}

/** Watches one scoreboard: first load, live pushes, and a polling fallback. */
export function useLiveBoard(code: string | undefined): LiveBoard {
  const [bundle, setBundle] = useState<BoardBundle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [live, setLive] = useState(false);
  const bundleRef = useRef<BoardBundle | null>(null);
  bundleRef.current = bundle;

  const load = useCallback(async () => {
    if (!code) return;
    try {
      const sentAt = Date.now();
      const data = await fetchPublicBoard(code);
      setOffset(Math.round(data.board.serverNow - (sentAt + Date.now()) / 2));
      setBundle(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the scoreboard.');
    }
  }, [code]);

  useEffect(() => {
    void load();
  }, [load]);

  // Live push over Supabase Realtime broadcast: no table is exposed.
  useEffect(() => {
    if (!code || !supabase) return;
    const client = supabase;
    const channel = client.channel(`scoreboard:${code}`);
    channel
      .on('broadcast', { event: 'update' }, (msg) => {
        const u = msg.payload as Update;
        const prev = bundleRef.current;
        if (!prev) {
          void load();
          return;
        }
        const merged = mergeUpdate(prev, u);
        if (merged) {
          setBundle({ ...merged, board: { ...u.board } });
          setOffset(u.board.serverNow - Date.now());
        } else {
          void load();
        }
      })
      .subscribe((status) => setLive(status === 'SUBSCRIBED'));
    return () => {
      setLive(false);
      void client.removeChannel(channel);
    };
  }, [code, load]);

  // Polling keeps the page right if the live connection drops.
  useEffect(() => {
    const status = bundle?.board.status;
    const every = live ? 30_000 : status === 'ended' ? 60_000 : 10_000;
    const t = window.setInterval(() => void load(), every);
    return () => window.clearInterval(t);
  }, [bundle?.board.status, live, load]);

  const state = useMemo(
    () =>
      bundle
        ? reduceScoreboard(
            bundle.board.config,
            bundle.roster.map((r): RosterPlayer => ({ id: r.id, side: r.side, name: r.name, number: r.number, starter: r.starter })),
            bundle.events,
          )
        : null,
    [bundle],
  );

  return { bundle, state, error, offset, live, refresh: () => void load() };
}

/** A ticking "now" in server time, for running clocks. */
export function useServerNow(offset: number, running: boolean): number {
  const [now, setNow] = useState(() => Date.now() + offset);
  useEffect(() => {
    setNow(Date.now() + offset);
    if (!running) return;
    const t = window.setInterval(() => setNow(Date.now() + offset), 250);
    return () => window.clearInterval(t);
  }, [offset, running]);
  return now;
}
