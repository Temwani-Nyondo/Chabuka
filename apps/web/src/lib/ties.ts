import type { TieGame, TieView } from '@chabuka/shared';
import { API_BASE } from './api';

async function call<T>(path: string, token: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error('You look to be offline. Try again when you are back online.');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? 'That did not work.');
  return data as T;
}

export const fetchTie = (token: string, fixtureId: string) => call<TieView | null>(`/api/ties/${fixtureId}`, token);
export const saveTieTemplate = (token: string, competitionId: string, games: TieGame[] | null) => call('/api/ties/template', token, { competitionId, games });
export const saveTieLineup = (token: string, fixtureId: string, gameNo: number, side: 'home' | 'away', players: string[]) => call('/api/ties/lineup', token, { fixtureId, gameNo, side, players });
export const recordTieGame = (token: string, fixtureId: string, gameNo: number, homeScore: number, awayScore: number) =>
  call<{ state: string; home: number; away: number; note?: string }>('/api/ties/record', token, { fixtureId, gameNo, homeScore, awayScore });
