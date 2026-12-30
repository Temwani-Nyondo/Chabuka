import type { PoolResultKind, PoolSettings, TypedPlayer, PoolRecord, PoolResult, RankingPoints, RankingRow } from '@chabuka/shared';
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
  raceTo: number;
  /** Given to one side rather than played out. */
  kind: PoolResultKind;
  /** Frames each side begins on. */
  startA: number;
  startB: number;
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

export interface PoolEntryView {
  id: string;
  name: string;
  status: string;
  seed: number | null;
  mine: boolean;
  start: number;
  /** A typed name nobody has taken yet. */
  open: boolean;
  /** I have said this name is me. */
  asked: boolean;
  // The organiser only:
  typed?: boolean;
  paid?: 'online' | 'cash' | null;
  claim?: string | null;
  rating?: number | null;
}

export interface LatePlaces {
  byes: { entryId: string; matchNo: number | null }[];
  instead: string[];
  join: (string | null)[];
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
  signedIn: boolean;
  /** The rankings it counts towards. */
  rankings: { id: string; name: string }[];
  /** Its date came and went without a draw. */
  wentBy: boolean;
  /** Paid entries are on sale on WaitApp. */
  onSale: boolean;
  entries: PoolEntryView[];
  /** Everyone's record here, for formats without a league table. */
  players: PoolTableRow[] | null;
  myEntries: { id: string; status: string }[];
  matches: PoolMatchView[];
  league: PoolTableRow[] | null;
  groups: { label: string; table: PoolTableRow[] }[];
}

export interface Rated {
  game: string;
  rating: number;
  played: number;
  won: number;
}
export interface MyPool {
  /** One for each game they play, the most played first. */
  ratings: Rated[];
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
  tournaments: { id: string; name: string; status: string; startsAt: string | null; wentBy: boolean; runs: boolean }[];
}

async function call<T>(path: string, token: string | null, init: { method?: string; body?: unknown } = {}, fallback = 'Something went wrong.'): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: init.method ?? 'GET',
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.body ? { 'content-type': 'application/json' } : {}) },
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
export interface Leaders {
  game: string;
  players: { rank: number; userId: string; name: string; rating: number; played: number; won: number }[];
  towns: string[];
  countries: string[];
  clubs: { id: string; name: string }[];
}
export const fetchRankings = (token: string, q: Record<string, string>) => call<Leaders>(`/api/pool/rankings?${new URLSearchParams(q).toString()}`, token, {}, 'Could not load the players.');

export interface PoolRankingView {
  id: string;
  name: string;
  organiser: boolean;
  points: RankingPoints;
  best: number | null;
  events: { id: string; name: string; status: string; startsAt: string | null }[];
  rows: (RankingRow & { userId: string | null; name: string; mine: boolean })[];
}
/** Open to anyone with the link. */
export const fetchPoolRanking = (token: string | null, id: string) => call<PoolRankingView>(`/api/public/pool-ranking/${id}`, token, {}, 'Could not load the ranking.');
export const fetchMyRankings = (token: string) => call<{ rankings: { id: string; name: string; runs: boolean }[] }>('/api/pool/my-rankings', token, {}, 'Could not load your rankings.');
export const savePoolRanking = (token: string, body: { id?: string; name: string; points: RankingPoints; best: number | null; events: string[] }) => post<{ rankingId: string }>('/api/pool/rankings/save', token, body, 'Could not save the ranking.');
export const removePoolRanking = (token: string, rankingId: string) => post('/api/pool/rankings/remove', token, { rankingId });

export type PlayerPoolView = { visible: false } | { visible: true; ratings: Rated[]; record: PoolRecord; results: PoolResult[] };
export const fetchPlayerPool = (token: string, id: string) => call<PlayerPoolView>(`/api/pool/players/${id}`, token);
export interface ClubPool {
  competitions: number;
  players: { id: string; userId: string | null; name: string; played: number; won: number; lost: number; framesFor: number; framesAgainst: number; runouts: number; rate: number }[];
}
export const fetchClubPool = (token: string, id: string) => call<ClubPool>(`/api/pool/clubs/${id}`, token);
/** Open to anyone; signed in, it also says what is yours. */
export const fetchPoolEvent = (token: string | null, id: string) => call<PoolEventView>(`/api/public/pool/${id}`, token, {}, 'Could not load the tournament.');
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

export const addPoolPlayers = (token: string, competitionId: string, players: TypedPlayer[], makeRoom = false) =>
  post<{ state: 'added' | 'unchanged' | 'full'; added: number; already: string[]; places?: number; needed?: number }>('/api/pool/events/players', token, { competitionId, players, ...(makeRoom ? { makeRoom } : {}) }, 'Could not add them.');
export const markPoolCash = (token: string, entryId: string, paid: boolean) => post('/api/pool/entries/cash', token, { entryId, paid });
export const askForPoolName = (token: string, entryId: string) => post('/api/pool/entries/mine', token, { entryId });
export const answerPoolName = (token: string, entryId: string, yes: boolean) => post('/api/pool/entries/mine/answer', token, { entryId, yes });
export const savePoolStarts = (token: string, competitionId: string, starts: { entryId: string; start: number }[]) => post('/api/pool/events/starts', token, { competitionId, starts }, 'Could not save the starts.');
export const fetchLatePlaces = (token: string, competitionId: string) => call<LatePlaces>(`/api/pool/events/${competitionId}/late`, token, {}, 'Could not load the places.');
export type LatePlace = { kind: 'bye' | 'instead'; entryId: string } | { kind: 'join'; group: string | null };
export const addLatePlayer = (token: string, body: { competitionId: string; name: string; partner?: string; paid?: boolean; place: LatePlace }) => post('/api/pool/events/late-player', token, body, 'Could not add them.');
export const movePool = (token: string, competitionId: string, startsAt: string) => post<{ state: string; onSale: boolean }>('/api/pool/events/move', token, { competitionId, startsAt }, 'Could not move it.');
export const movePoolMatch = (token: string, matchId: string, startsAt: string) => post('/api/pool/matches/move', token, { matchId, startsAt }, 'Could not move it.');
export const runPoolAgain = (token: string, body: { competitionId: string; startsAt: string; invite: boolean; bringNames: boolean }) => post<{ competitionId: string }>('/api/pool/events/again', token, body, 'Could not copy it.');
export const awardPoolMatch = (token: string, body: { matchId: string; winner: 'a' | 'b'; kind: 'walkover' | 'retired'; framesA?: number; framesB?: number }) => post('/api/pool/matches/award', token, body);
