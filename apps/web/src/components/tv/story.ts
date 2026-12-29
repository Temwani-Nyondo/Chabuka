// What the venue TV says about an event, worked out from the matches it already has.
import type { TvMatch, TvView } from '../../lib/tv';

export interface Record_ {
  played: number;
  won: number;
  drawn: number;
  lost: number;
  scored: number;
  conceded: number;
  /** Finished matches in the order they were numbered. */
  path: { id: string; round: string | null; opponent: string; mine: number; theirs: number; result: 'W' | 'D' | 'L' }[];
}

export function recordOf(v: TvView, name: string): Record_ {
  const r: Record_ = { played: 0, won: 0, drawn: 0, lost: 0, scored: 0, conceded: 0, path: [] };
  for (const m of v.matches) {
    if (!m.finished || (m.a !== name && m.b !== name)) continue;
    const side = m.a === name ? 'a' : 'b';
    const mine = (side === 'a' ? m.scoreA : m.scoreB) ?? 0;
    const theirs = (side === 'a' ? m.scoreB : m.scoreA) ?? 0;
    const winner = m.winner ?? (mine === theirs ? null : mine > theirs ? side : side === 'a' ? 'b' : 'a');
    const result = winner == null ? 'D' : winner === side ? 'W' : 'L';
    r.played += 1;
    r.won += result === 'W' ? 1 : 0;
    r.drawn += result === 'D' ? 1 : 0;
    r.lost += result === 'L' ? 1 : 0;
    r.scored += mine;
    r.conceded += theirs;
    r.path.push({ id: m.id, round: m.roundLabel, opponent: (side === 'a' ? m.b : m.a) ?? 'To be decided', mine, theirs, result });
  }
  return r;
}

/** The matches worth a head to head: what is on a court now, else what is next. */
export function headToHeads(v: TvView): TvMatch[] {
  const onCourt = v.courts.flatMap((c) => (c.now?.a && c.now.b ? [c.now] : []));
  return (onCourt.length ? onCourt : v.queue.filter((m) => m.a && m.b).slice(0, 1)).slice(0, 4);
}

export const isKnockout = (m: TvMatch) => m.stage === 'knockout' && !!m.roundLabel;

export interface Round {
  label: string;
  matches: TvMatch[];
}

/** One half of the draw as columns, a round each, in playing order. */
export function roundsOf(matches: TvMatch[]): Round[] {
  const byLabel = new Map<string, TvMatch[]>();
  for (const m of matches) byLabel.set(m.roundLabel!, [...(byLabel.get(m.roundLabel!) ?? []), m]);
  const first = (r: Round) => Math.min(...r.matches.map((m) => m.matchNo ?? 1e9));
  return [...byLabel.entries()].map(([label, ms]) => ({ label, matches: ms })).sort((a, b) => first(a) - first(b));
}

export const mainDraw = (v: TvView) => v.matches.filter((m) => isKnockout(m) && m.bracket !== 'losers' && m.bracket !== 'third');
export const losersDraw = (v: TvView) => v.matches.filter((m) => isKnockout(m) && m.bracket === 'losers');

export const winnerName = (m: TvMatch) => (m.winner === 'a' ? m.a : m.winner === 'b' ? m.b : null);

/** Whoever won the last match of the draw, once it is played. */
export function champion(v: TvView): { name: string; final: TvMatch } | null {
  const draw = mainDraw(v);
  if (draw.length === 0) return null;
  const final = draw.reduce((a, b) => ((b.matchNo ?? 0) > (a.matchNo ?? 0) ? b : a));
  const name = final.finished && final.winnerTo == null ? winnerName(final) : null;
  return name ? { name, final } : null;
}
