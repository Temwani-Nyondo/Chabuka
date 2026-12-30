import type { Broadcast, RoutePoi, RoutePoint } from '@chabuka/shared';
import { API_BASE } from './api';

export interface TvSponsor {
  id: string;
  name: string;
  logo_url: string | null;
  tier: string;
}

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
  startA?: number;
  startB?: number;
  given?: 'walkover' | 'retired' | null;
  shareCode: string | null;
  stage: string | null;
  winner?: 'a' | 'b' | null;
  winnerTo?: number | null;
  bracket?: string | null;
}

export interface TvRace {
  type: 'race';
  provisional: boolean;
  distances: {
    id: string;
    name: string;
    km: number;
    gunStartedAt: string | null;
    startsAt: string;
    starters: number;
    finished: number;
    published: boolean;
    finishers: { bib: number | null; name: string; club: string | null; gender: string | null; seconds: number }[];
    onCourse: { bib: number | null; name: string; club: string | null; startedAt: string }[];
    course: { points: RoutePoint[]; pois: RoutePoi[]; metres: number; climb: number | null; laps: number } | null;
    checkpoints: { km: number; runners: { bib: number; name: string; seconds: number; sectionKm: number; sectionSeconds: number | null }[] }[];
  }[];
}

export interface TvGolf {
  type: 'golf';
  provisional: boolean;
  scoring: 'stroke' | 'stableford';
  holes: number;
  rows: { id: string; position: string; name: string; thru: number; toPar: number | null; points: number; net: number | null }[];
  side: { contest: string; hole: number; winner: string | null; note: string | null }[];
}

export interface TvActivity {
  type: 'activity';
  host: string;
  table: { name: string; colour: string | null; points: number }[];
  events: { id: string; name: string; places: { place: number; name: string; bib: number | string | null }[] }[];
}

export interface TvView {
  competitionId: string;
  name: string;
  sport: string;
  kind: 'fixture' | 'pool' | 'race' | 'golf' | 'activity';
  board?: TvRace | TvGolf | TvActivity;
  status: string;
  streamUrl: string | null;
  broadcast?: Broadcast;
  sponsors?: TvSponsor[];
  courts: { id: string; label: string; kind: string; streamUrl: string | null; now: TvMatch | null }[];
  queue: TvMatch[];
  results: TvMatch[];
  matches: TvMatch[];
  standings: { name: string; played: number; won: number; drawn: number; lost: number; diff: number; points: number }[];
  crests?: Record<string, { id: string; logo_url: string | null; kit_colour: string | null }>;
}

export async function fetchTv(competitionId: string): Promise<TvView> {
  const res = await fetch(`${API_BASE}/api/public/tv/${encodeURIComponent(competitionId)}`);
  const data = (await res.json().catch(() => null)) as (TvView & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? 'Could not load this event.');
  return data;
}

export interface TvChannel {
  competitionId: string;
  name: string;
  sport: string;
  status: string;
  note: string;
}

export async function fetchChannels(): Promise<TvChannel[]> {
  const res = await fetch(`${API_BASE}/api/public/tv`);
  const data = (await res.json().catch(() => null)) as TvChannel[] | null;
  if (!res.ok || !Array.isArray(data)) throw new Error('Could not load the channels.');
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
