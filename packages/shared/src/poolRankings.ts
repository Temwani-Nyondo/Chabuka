import { z } from 'zod';
import { isDecider } from './draw.js';
import type { DrawTarget } from './draw.js';
import { poolStandings } from './pool.js';

// Rankings over several pool tournaments: where everyone finished, what a place is worth, and who leads. Also a player's
// own record: form, run-outs and who they have beaten. Pure rules; reading and saving is in the API.

const uuid = z.string().uuid();
export const rankingPointsSchema = z
  .array(z.object({ place: z.number().int().min(1).max(256), points: z.number().int().min(0).max(10_000) }))
  .min(1, 'Say what first place is worth')
  .max(20)
  .refine((r) => r[0]?.place === 1, 'Start with first place')
  .refine((r) => r.every((x, i) => i === 0 || x.place > r[i - 1]!.place), 'Put the places in order');
export type RankingPoints = z.infer<typeof rankingPointsSchema>;

/** The places a form asks about. Each line covers everyone down to the next. */
export const RANKING_LINES = [1, 2, 3, 5, 9, 17] as const;
export const DEFAULT_RANKING_POINTS: RankingPoints = [
  { place: 1, points: 100 },
  { place: 2, points: 75 },
  { place: 3, points: 50 },
  { place: 5, points: 25 },
  { place: 9, points: 10 },
];

export const savePoolRankingSchema = z.object({
  id: uuid.optional(),
  name: z.string().trim().min(3, 'Give it a name').max(80),
  points: rankingPointsSchema,
  best: z.number().int().min(1).max(100).nullable().default(null),
  /** The tournaments that count. */
  events: z.array(uuid).max(200),
});
export type SavePoolRanking = z.infer<typeof savePoolRankingSchema>;
export const poolRankingIdSchema = z.object({ rankingId: uuid });

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
export const placeLabel = ordinal;
/** "3rd and 4th", "5th to 8th", "17th and below". */
export function lineLabel(from: number, next: number | null): string {
  if (next === null) return from === 1 ? 'Everyone' : `${ordinal(from)} and below`;
  if (next - from === 1) return ordinal(from);
  return next - from === 2 ? `${ordinal(from)} and ${ordinal(from + 1)}` : `${ordinal(from)} to ${ordinal(next - 1)}`;
}

/** What finishing in this place is worth. */
export function pointsForPlace(table: RankingPoints, place: number): number {
  let worth = 0;
  for (const line of table) if (line.place <= place) worth = line.points;
  return worth;
}

export interface PlacedMatch {
  stage: string;
  bracket: string | null;
  round: number;
  group: string | null;
  a: string | null;
  b: string | null;
  framesA: number;
  framesB: number;
  winner: 'a' | 'b' | null;
  finished: boolean;
  winnerTo: DrawTarget | null;
  loserTo: DrawTarget | null;
}

const sameRecord = (x: { won: number; framesFor: number; framesAgainst: number }, y: { won: number; framesFor: number; framesAgainst: number }) =>
  x.won === y.won && x.framesFor === y.framesFor && x.framesAgainst === y.framesAgainst;

/** Places down a table; players with the very same record share one. */
function tablePlaces(matches: readonly PlacedMatch[]): Map<string, number> {
  const ids = [...new Set(matches.flatMap((m) => [m.a, m.b]).filter((x): x is string => !!x))];
  const rows = poolStandings(ids, matches.filter((m) => m.finished));
  const out = new Map<string, number>();
  rows.forEach((r, i) => out.set(r.id, i > 0 && sameRecord(r, rows[i - 1]!) ? out.get(rows[i - 1]!.id)! : i + 1));
  return out;
}

/**
 * Where everyone finished. In a knockout, players put out in the same round share a place (both beaten semi-finalists
 * are 3rd unless they played for it). Those who never got out of their group come after everyone who did, by their place
 * in it. Empty until the final has been played.
 */
export function finishingPlaces(matches: readonly PlacedMatch[]): Map<string, number> {
  const knockout = matches.filter((m) => m.stage === 'knockout');
  if (!knockout.length) return matches.length && matches.every((m) => m.finished || !m.a || !m.b) ? tablePlaces(matches) : new Map();
  const decider = knockout.find((m) => isDecider(m) && m.finished && m.winner);
  if (!decider) return new Map();
  // Higher went further. Whoever drops out on the way is judged by the match that put them out.
  const reached = new Map<string, number>();
  const side = (m: PlacedMatch, won: boolean) => ((m.winner === 'a') === won ? m.a : m.b);
  for (const m of knockout) {
    if (!m.finished || !m.winner) continue;
    const out = side(m, false);
    if (m === decider || m.bracket === 'third' || m.loserTo || !out) continue;
    reached.set(out, (m.bracket === 'losers' ? 0 : 1000) + m.round);
  }
  const third = knockout.find((m) => m.bracket === 'third' && m.finished && m.winner);
  const set = (id: string | null, worth: number) => id && reached.set(id, worth);
  if (third) {
    set(side(third, false), 5000);
    set(side(third, true), 6000);
  }
  set(side(decider, false), 8000);
  set(side(decider, true), 9000);
  // A third-place match that was never played: both are third.
  for (const m of knockout) for (const id of [m.a, m.b]) if (id && !reached.has(id)) reached.set(id, m.bracket === 'third' ? 4000 : 0);

  const labels = [...new Set(matches.filter((m) => m.stage === 'group').map((m) => m.group))];
  for (const g of labels) {
    for (const [id, place] of tablePlaces(matches.filter((m) => m.stage === 'group' && m.group === g))) if (!reached.has(id)) reached.set(id, -place);
  }
  const all = [...reached.entries()];
  return new Map(all.map(([id, worth]) => [id, 1 + all.filter(([, w]) => w > worth).length]));
}

/** Everyone who took part in at least one match that was really played. A no-show earns nothing. */
export const turnedUp = (matches: readonly (PlacedMatch & { walkover?: boolean })[]): Set<string> =>
  new Set(matches.filter((m) => m.finished).flatMap((m) => (m.walkover ? [m.winner === 'a' ? m.a : m.b] : [m.a, m.b])).filter((x): x is string => !!x));

export interface RankedResult {
  eventId: string;
  key: string;
  place: number;
}
export interface RankingRow {
  key: string;
  rank: number;
  total: number;
  /** Tournaments played, and the places in them. */
  events: number;
  wins: number;
  best: number;
  results: { eventId: string; place: number; points: number; counts: boolean }[];
}

/** The ranking: points for each place, only the best few when the organiser says so. Level players share a rank. */
export function rankingTable(results: readonly RankedResult[], points: RankingPoints, best: number | null): RankingRow[] {
  const by = new Map<string, Map<string, RankedResult>>();
  for (const r of results) {
    const mine = by.get(r.key) ?? new Map<string, RankedResult>();
    // The same person twice in one tournament: their better finish.
    const had = mine.get(r.eventId);
    if (!had || r.place < had.place) mine.set(r.eventId, r);
    by.set(r.key, mine);
  }
  const rows = [...by.entries()].map(([key, mine]) => {
    const scored = [...mine.values()].map((r) => ({ eventId: r.eventId, place: r.place, points: pointsForPlace(points, r.place), counts: false })).sort((a, b) => b.points - a.points || a.place - b.place);
    scored.forEach((r, i) => (r.counts = best === null || i < best));
    return {
      key,
      rank: 0,
      total: scored.reduce((n, r) => n + (r.counts ? r.points : 0), 0),
      events: scored.length,
      wins: scored.filter((r) => r.place === 1).length,
      best: Math.min(...scored.map((r) => r.place)),
      results: scored,
    };
  });
  rows.sort((a, b) => b.total - a.total || b.wins - a.wins || a.best - b.best || a.key.localeCompare(b.key));
  rows.forEach((r, i) => {
    const up = rows[i - 1];
    r.rank = up && up.total === r.total && up.wins === r.wins && up.best === r.best ? up.rank : i + 1;
  });
  return rows;
}

// --- A player's own record ----------------------------------------------------------------------------------------------

export interface PoolResult {
  id: string;
  when: string | null;
  game: string;
  /** Their account, or their name when they have none. */
  opponent: { id: string | null; name: string };
  mine: number;
  theirs: number;
  won: boolean;
  runouts: number;
  event: { name: string; to: string } | null;
  /** Doubles count in the record, not against one opponent. */
  doubles: boolean;
}
export interface PoolRecord {
  played: number;
  won: number;
  framesFor: number;
  framesAgainst: number;
  runouts: number;
  /** The last ten, newest first. */
  form: ('w' | 'l')[];
  opponents: { id: string | null; name: string; played: number; won: number; lost: number }[];
}

/** Results newest first, in; the record, out. */
export function poolRecord(results: readonly PoolResult[]): PoolRecord {
  const opponents = new Map<string, PoolRecord['opponents'][number]>();
  const r: PoolRecord = { played: results.length, won: 0, framesFor: 0, framesAgainst: 0, runouts: 0, form: results.slice(0, 10).map((x) => (x.won ? 'w' : 'l')), opponents: [] };
  for (const x of results) {
    if (x.won) r.won += 1;
    r.framesFor += x.mine;
    r.framesAgainst += x.theirs;
    r.runouts += x.runouts;
    if (x.doubles) continue;
    const key = x.opponent.id ?? `name:${x.opponent.name.toLowerCase()}`;
    const o = opponents.get(key) ?? { ...x.opponent, played: 0, won: 0, lost: 0 };
    o.played += 1;
    if (x.won) o.won += 1;
    else o.lost += 1;
    opponents.set(key, o);
  }
  r.opponents = [...opponents.values()].sort((a, b) => b.played - a.played || a.name.localeCompare(b.name));
  return r;
}
