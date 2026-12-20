import { API_BASE } from './api';

export interface TvMatch {
  id: string;
  kind: 'fixture' | 'pool';
  matchNo: number | null;
  roundLabel: string | null;
  a: string | null;
  b: string | null;
  scoreA: number | null;
  scoreB: number | null;
  status: string;
  courtId: string | null;
  live: boolean;
  finished: boolean;
  raceTo: number | null;
  shareCode: string | null;
  stage: string | null;
}

export interface TvView {
  competitionId: string;
  name: string;
  sport: string;
  kind: 'fixture' | 'pool';
  status: string;
  streamUrl: string | null;
  courts: { id: string; label: string; kind: string; streamUrl: string | null; now: TvMatch | null }[];
  queue: TvMatch[];
  results: TvMatch[];
  matches: TvMatch[];
  standings: { name: string; played: number; won: number; drawn: number; lost: number; diff: number; points: number }[];
}

export async function fetchTv(competitionId: string): Promise<TvView> {
  const res = await fetch(`${API_BASE}/api/public/tv/${encodeURIComponent(competitionId)}`);
  const data = (await res.json().catch(() => null)) as (TvView & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? 'Could not load this event.');
  return data;
}

export async function saveStreamLink(token: string, competitionId: string, streamUrl: string): Promise<{ streamUrl: string | null }> {
  const res = await fetch(`${API_BASE}/api/courts/stream`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ competitionId, streamUrl }),
  });
  const data = (await res.json().catch(() => null)) as ({ streamUrl: string | null } & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? 'Could not save the link.');
  return data;
}
