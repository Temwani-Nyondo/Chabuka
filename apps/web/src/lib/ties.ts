import type { PlayerLine, TieGame, TieRules, TieView } from '@chabuka/shared';
import { API_BASE } from './api';

async function call<T>(path: string, token: string | null, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error('You look to be offline. Try again when you are back online.');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? 'That did not work.');
  return data as T;
}

type Side = 'home' | 'away';
/** One game's score as it is entered. */
export interface GameScore { gameNo: number; homeScore: number; awayScore: number; forfeit?: boolean }
export interface FrameTap { gameNo: number; side: Side; runout?: boolean; seen: { home: number; away: number } }
type Saved = { state: string; home?: number; away?: number; note?: string };

export const fetchTie = (token: string, fixtureId: string) => call<TieView | null>(`/api/ties/${fixtureId}`, token);
export const saveTieTemplate = (token: string, body: { competitionId: string; games: TieGame[] | null; rules: TieRules; everyDivision: boolean }) => call('/api/ties/template', token, body);
export const saveTieLineup = (token: string, fixtureId: string, gameNo: number, side: Side, players: string[]) => call('/api/ties/lineup', token, { fixtureId, gameNo, side, players });
export const submitLineup = (token: string, body: { fixtureId: string; side: Side; places?: (string | null)[]; games?: { gameNo: number; players: string[] }[] }) => call<{ state: 'in' | 'both_in' }>('/api/ties/submit-lineup', token, body);
export const substitute = (token: string, body: { fixtureId: string; side: Side; out: string; in: string }) => call('/api/ties/substitute', token, body);
export const recordTieGame = (token: string, fixtureId: string, game: GameScore) => call<Saved>('/api/ties/record', token, { fixtureId, ...game });
export const recordTieSheet = (token: string, fixtureId: string, games: GameScore[]) => call<Saved>('/api/ties/sheet', token, { fixtureId, games });
export const recordTieFrame = (token: string, fixtureId: string, tap: FrameTap) => call<Saved>('/api/ties/frame', token, { fixtureId, ...tap });
export const undoTie = (token: string, fixtureId: string) => call<Saved>('/api/ties/undo', token, { fixtureId });
export const addDecider = (token: string, fixtureId: string, raceTo: number) => call<Saved>('/api/ties/decider', token, { fixtureId, raceTo });
export const askMove = (token: string, fixtureId: string, startsAt: string, note?: string) => call('/api/fixtures/ask-move', token, { fixtureId, startsAt, note: note || undefined });
export const answerMove = (token: string, fixtureId: string, accept: boolean) => call('/api/fixtures/answer-move', token, { fixtureId, accept });
export type PlayerRow = PlayerLine & { name: string; team: string; teamId: string; userId: string | null };
export const fetchPlayers = (token: string | null, competitionId: string) => call<{ players: PlayerRow[]; shown: boolean }>(`/api/public/competitions/${competitionId}/players`, token);
