import type { Broadcast } from '@chabuka/shared';
import { API_BASE } from './api';

export interface BroadcastSetup {
  competitionId: string;
  name: string;
  kind: string;
  isPrivate: boolean;
  /** School days only: whether anyone with the link may watch. */
  isPublic: boolean | null;
  streamUrl: string | null;
  /** Null for events with no official times or scores to hold back. */
  tvLive: boolean | null;
  broadcast: Broadcast;
  sponsors: { id: string; name: string; logo_url: string | null; tier: string }[];
  distances: { id: string; name: string; km: number; splitKm: number[] }[];
}

export async function fetchBroadcast(token: string, competitionId: string): Promise<BroadcastSetup> {
  const res = await fetch(`${API_BASE}/api/broadcast/${encodeURIComponent(competitionId)}`, { headers: { authorization: `Bearer ${token}` } });
  const data = (await res.json().catch(() => null)) as (BroadcastSetup & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? 'Could not open the broadcast.');
  return data;
}

export interface ScoreLink {
  id: string;
  forName: string;
  forPhone: string | null;
  sentBy: string;
  createdAt: string;
  expiresAt: string;
  openedBy: string | null;
  openedPhone: string | null;
  openedAt: string | null;
  revoked: boolean;
  entries: { at: string; what: string }[];
}

export async function fetchScoreLinks(token: string, eventId: string): Promise<ScoreLink[]> {
  const res = await fetch(`${API_BASE}/api/score-links/${encodeURIComponent(eventId)}`, { headers: { authorization: `Bearer ${token}` } });
  const data = (await res.json().catch(() => null)) as { links?: ScoreLink[]; error?: string } | null;
  if (!res.ok || !data?.links) throw new Error(data?.error ?? 'Could not load the links.');
  return data.links;
}

export type ScoreSheet =
  | { kind: 'race'; name: string; distances: { id: string; name: string; gunStartedAt: string | null; splitKm: number[] }[]; marks: { id: string; distanceId: string; km: number | null; bib: number | null; runner: string | null; at: string }[] }
  | { kind: 'golf'; name: string; holes: number; players: { id: string; name: string; scores: Record<string, number | null> }[] }
  | { kind: 'matches'; name: string; pool: boolean; matches: { id: string; a: string; b: string; round: string | null; stage: string | null; raceTo: number | null; finished: boolean; scoreA: number | null; scoreB: number | null }[] }
  | { kind: 'activity'; name: string; units: { id: string; name: string }[]; events: { id: string; name: string; done: boolean; places: { place: number; name: string }[] }[] };

export class ScoreRefused extends Error {}

/** A scorekeeper's calls carry no sign-in. A refusal is told apart from no signal, so a queued tap is not lost. */
export async function scoreCall<T>(path: 'open' | 'write', body: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}/api/public/score/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) {
    const message = data?.error ?? 'Could not reach Chabuka.';
    if (res.status >= 400 && res.status < 500 && res.status !== 429) throw new ScoreRefused(message);
    throw new Error(message);
  }
  return data;
}
