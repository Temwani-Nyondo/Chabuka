import type { PoolSettings } from '@chabuka/shared';
import { API_BASE } from './api';

// Pool and billiards (pool.ts on the API): tournaments, casual challenges and ratings.

export interface PoolMatchView {
  id: string;
  stage: 'knockout' | 'league' | 'group' | 'casual';
  round: number;
  roundName: string;
  slot: number;
  group: string | null;
  a: string;
  b: string;
  framesA: number;
  framesB: number;
  winner: 'a' | 'b' | null;
  status: string;
  table: string | null;
  mine: boolean;
  reportedByMe: boolean;
  // The draw plan (event-day tools).
  matchNo?: number | null;
  bracket?: string | null;
  winnerTo?: { matchNo: number; side: 'a' | 'b' } | null;
  loserTo?: { matchNo: number; side: 'a' | 'b' } | null;
  entryA?: string | null;
  entryB?: string | null;
  courtId?: string | null;
  /** The court or table's name, when the match is on one. */
  court?: string | null;
  calledAt?: string | null;
  startedAt?: string | null;
  startsAt?: string | null;
}

export interface PoolTableRow {
  id: string;
  name: string;
  played: number;
  won: number;
  lost: number;
  framesFor: number;
  framesAgainst: number;
}

export interface PoolEventView {
  id: string;
  name: string;
  status: string;
  area: string | null;
  location: string | null;
  description: string | null;
  bannerUrl: string | null;
  settings: PoolSettings;
  /** The organiser's WaitApp currency (ZMW until paid entries open). */
  currency: string;
  organiser: boolean;
  checkoutOpen: boolean;
  spotsLeft: number;
  entries: { id: string; name: string; status: string; seed: number | null; mine: boolean }[];
  myEntries: { id: string; status: string }[];
  matches: PoolMatchView[];
  league: PoolTableRow[] | null;
  groups: { label: string; table: PoolTableRow[] }[];
}

export interface MyPool {
  rating: { rating: number; played: number; won: number };
  challenges: {
    id: string;
    opponent: string;
    iAmA: boolean;
    game: string;
    raceTo: number;
    status: string;
    framesA: number;
    framesB: number;
    winner: 'a' | 'b' | null;
    startsAt: string | null;
    incoming: boolean;
    toConfirm: boolean;
  }[];
  tournaments: { id: string; name: string; status: string; startsAt: string | null }[];
}

async function call<T>(path: string, token: string, init: { method?: string; body?: unknown } = {}, fallback = 'Something went wrong.'): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: init.method ?? 'GET',
      headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
  } catch {
    throw new Error('Could not reach the Chabuka server.');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? fallback);
  return data as T;
}
const post = <T>(path: string, token: string, body: unknown, fallback = 'That did not work.') => call<T>(path, token, { method: 'POST', body }, fallback);

export const fetchMyPool = (token: string) => call<MyPool>('/api/pool/me', token, {}, 'Could not load your pool.');
export const fetchRankings = (token: string) =>
  call<{ players: { rank: number; userId: string; name: string; rating: number; played: number; won: number }[] }>('/api/pool/rankings', token, {}, 'Could not load the rankings.');
export const fetchPoolEvent = (token: string, id: string) => call<PoolEventView>(`/api/pool/events/${id}`, token, {}, 'Could not load the tournament.');
export const createPoolEvent = (token: string, body: unknown) => post<{ competitionId: string }>('/api/pool/events', token, body, 'Could not create the tournament.');
export const openPoolEntries = (token: string, competitionId: string) => post<{ state: string; checkoutUrl: string | null }>('/api/pool/events/open-entries', token, { competitionId });
export const enterPool = (token: string, body: { competitionId: string; playerName: string; partnerName?: string }) =>
  post<{ state: string; entryId: string; checkoutUrl: string | null }>('/api/pool/events/enter', token, body, 'Could not enter.');
export const cancelPoolEntry = (token: string, entryId: string) => post('/api/pool/events/cancel-entry', token, { entryId });
export const cancelPool = (token: string, competitionId: string) => post('/api/pool/events/cancel', token, { competitionId }, 'Could not cancel the tournament.');
export const drawPool = (token: string, competitionId: string) => post<{ players: number }>('/api/pool/events/draw', token, { competitionId }, 'Could not make the draw.');
export interface DrawPreview<Seed> {
  seeds: Seed[];
  matches: { match_no: number; bracket: string; round: number; slot: number; round_label: string; winner_to: { matchNo: number; side: 'a' | 'b' } | null; loser_to: { matchNo: number; side: 'a' | 'b' } | null; a: string | null; b: string | null; aName: string | null; bName: string | null }[];
  note: string | null;
}
export const previewPoolDraw = (token: string, competitionId: string) =>
  post<DrawPreview<{ seed: number; entryId: string; name: string }>>('/api/pool/events/draw-preview', token, { competitionId }, 'Could not preview the draw.');
export const setPoolSeeds = (token: string, competitionId: string, order: string[]) => post('/api/pool/events/seeds', token, { competitionId, order }, 'Could not save the seeds.');
export const updatePoolSettings = (token: string, competitionId: string, settings: PoolSettings) => post('/api/pool/events/settings', token, { competitionId, settings }, 'Could not save the settings.');
export const startPoolKnockout = (token: string, competitionId: string) => post('/api/pool/events/start-knockout', token, { competitionId });
export const reportFrames = (token: string, matchId: string, framesA: number, framesB: number, over: { replace?: boolean; endBoard?: boolean } = {}) =>
  post<{ state: string }>('/api/pool/matches/report', token, { matchId, framesA, framesB, ...over }, 'Could not save the result.');
export const confirmFrames = (token: string, matchId: string) => post('/api/pool/matches/confirm', token, { matchId });
export const disputeFrames = (token: string, matchId: string) => post('/api/pool/matches/dispute', token, { matchId });
export const challengePlayer = (token: string, body: { opponentId: string; game?: string; raceTo?: number; startsAt?: string }) =>
  post<{ matchId: string }>('/api/pool/challenges', token, body, 'Could not send the challenge.');
export const respondChallenge = (token: string, matchId: string, accept: boolean) => post('/api/pool/challenges/respond', token, { matchId, accept });
export const cancelChallenge = (token: string, matchId: string) => post('/api/pool/challenges/cancel', token, { matchId });
export const recordCasualResult = (token: string, body: { opponentId: string; raceTo: number; framesMine: number; framesTheirs: number }) =>
  post<{ matchId: string }>('/api/pool/challenges/record', token, body, 'Could not save the result.');
export const fetchPoolOpponents = (token: string) =>
  fetch(`${API_BASE}/api/pool/opponents`, { headers: { Authorization: `Bearer ${token}` } })
    .then((r) => (r.ok ? (r.json() as Promise<{ players: { id: string; name: string }[] }>) : { players: [] }))
    .catch(() => ({ players: [] as { id: string; name: string }[] }));
