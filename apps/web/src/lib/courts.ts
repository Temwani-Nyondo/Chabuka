import type { AddCourtsInput, CourtKind, DayBoardView, SendToCourtInput, UpdateCourtInput } from '@chabuka/shared';
import { API_BASE } from './api';

// Courts, tables and pitches (courts.ts on the API): the Day board and sending matches to them.

async function call<T>(path: string, token: string, body?: unknown, fallback = 'That did not work.'): Promise<T> {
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
  if (!res.ok) throw new Error(data?.error ?? fallback);
  return data as T;
}

export const fetchDayBoard = (token: string, competitionId: string) => call<DayBoardView>(`/api/courts/${competitionId}/day`, token, undefined, 'Could not load the day board.');
export interface Performer { userId: string; name: string; teamName: string | null; goals: number; assists: number; mvps: number; games: number }
export const fetchPerformers = (token: string, competitionId: string) => call<Performer[]>(`/api/competitions/${competitionId}/performers`, token, undefined, 'Could not load the top performers.');
export const fetchCourtNames = (token: string, competitionId: string) => call<{ id: string; label: string; kind: CourtKind }[]>(`/api/courts/${competitionId}`, token, undefined, 'Could not load the courts.');
export const addCourts = (token: string, body: Partial<AddCourtsInput> & { competitionId: string }) => call('/api/courts/add', token, body, 'Could not add them.');
export const updateCourt = (token: string, body: UpdateCourtInput) => call('/api/courts/update', token, body, 'Could not save that.');
export const removeCourt = (token: string, courtId: string) => call('/api/courts/remove', token, { courtId }, 'Could not remove it.');
export const sendToCourt = (token: string, body: SendToCourtInput) => call<{ state: string; court?: string; told?: number }>('/api/courts/send', token, body, 'Could not send the match.');
