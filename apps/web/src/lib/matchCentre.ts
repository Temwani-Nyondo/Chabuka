import { API_BASE } from './api';

export interface CentreSide {
  name: string;
  colour: string | null;
  logoUrl: string | null;
  seed: number | null;
  form: ('W' | 'D' | 'L')[];
  path: { opponent: string; score: string; won: boolean }[];
}

export interface MatchCentre {
  kind: 'fixture' | 'pool';
  id: string;
  competitionId: string;
  competition: string;
  sport: string;
  roundLabel: string | null;
  matchNo: number | null;
  court: string | null;
  status: string;
  live: boolean;
  a: CentreSide;
  b: CentreSide;
  scoreA: number | null;
  scoreB: number | null;
  winner: 'a' | 'b' | null;
  raceTo: number | null;
  startA?: number;
  startB?: number;
  given?: 'walkover' | 'retired' | null;
  headToHead: { a: number; b: number; draws: number } | null;
  shareCode: string | null;
  streamUrl: string | null;
}

export async function fetchMatchCentre(kind: string, id: string): Promise<MatchCentre> {
  const res = await fetch(`${API_BASE}/api/public/match/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`);
  const data = (await res.json().catch(() => null)) as (MatchCentre & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? 'Could not load this match.');
  return data;
}
