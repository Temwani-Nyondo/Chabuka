import { z } from 'zod';

// School activities and their points (plan Part B, phase 4). Pure rules: the ready-made activities, the points an
// organiser sets, and how a table is worked out. The API feeds it results.

export const ACTIVITY_TYPES = ['inter_house', 'sports_day', 'inter_school', 'term_league', 'shared_cup'] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];
export const BETWEEN = ['houses', 'schools', 'shared'] as const;
export type Between = (typeof BETWEEN)[number];

export const BETWEEN_LABELS: Record<Between, string> = { houses: 'Our houses', schools: 'Schools', shared: 'Shared houses' };
export const UNIT_LABELS: Record<Between, string> = { houses: 'House', schools: 'School', shared: 'Shared house' };

/** Ready-made starts. Everything in them can be changed afterwards. */
export const ACTIVITY_PRESETS: Record<ActivityType, { label: string; blurb: string; between: Between[]; events: { name: string; relay?: boolean }[] }> = {
  inter_house: { label: 'Inter-house day', blurb: 'Your houses compete for the day.', between: ['houses'], events: [{ name: '100 m' }, { name: '200 m' }, { name: 'Long jump' }, { name: '4 x 100 m relay', relay: true }] },
  sports_day: { label: 'Athletics or swimming day', blurb: 'Races and field events, placed first, second, third.', between: ['houses', 'schools', 'shared'], events: [{ name: '50 m' }, { name: '100 m' }, { name: '200 m' }, { name: '400 m' }, { name: '4 x 100 m relay', relay: true }] },
  inter_school: { label: 'Inter-school tournament', blurb: 'Schools play each other, matched by birth year.', between: ['schools'], events: [] },
  term_league: { label: 'Term league', blurb: 'Games over a term, with a running table.', between: ['houses', 'schools'], events: [] },
  shared_cup: { label: 'Shared-house cup', blurb: 'Houses from different schools join up as one.', between: ['shared'], events: [] },
};

export const pointsSchema = z.object({
  win: z.number().min(0).max(100).default(3),
  draw: z.number().min(0).max(100).default(1),
  loss: z.number().min(0).max(100).default(0),
  /** Points for first, second, third... */
  places: z.array(z.number().min(0).max(1000)).min(1).max(20).default([5, 3, 2, 1]),
  relayMultiplier: z.number().min(1).max(5).default(2),
  /** Only each side's best N results count. Unset = all of them. */
  bestN: z.number().int().min(1).max(200).nullable().default(null),
  /** Rank by points for each pupil, so a small house can win. */
  perHead: z.boolean().default(false),
});
export type PointsRules = z.infer<typeof pointsSchema>;

/** The organiser's rules over the usual ones. Anything stored that no longer fits falls back. */
export const pointsRules = (stored: unknown): PointsRules => pointsSchema.safeParse(stored ?? {}).data ?? pointsSchema.parse({});

export function placePoints(rules: PointsRules, place: number, relay: boolean): number {
  return (rules.places[place - 1] ?? 0) * (relay ? rules.relayMultiplier : 1);
}

export interface PointsRow {
  unitId: string;
  place: number;
  points: number;
  results: number;
  firsts: number;
  headCount: number | null;
  /** Points per pupil, when the table is ranked that way and the size is known. */
  perHead: number | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * One table. `scores` holds one entry per result (a finish or a match). Level sides share a place; more first places
 * break a tie first. Ranked per pupil, a side with no size goes to the bottom, never ahead on a guess.
 */
export function pointsTable(units: { id: string; headCount: number | null }[], scores: { unitId: string; points: number; first?: boolean }[], rules: PointsRules): PointsRow[] {
  const rows = units.map((u) => {
    const mine = scores.filter((s) => s.unitId === u.id);
    const counted = [...mine].sort((a, b) => b.points - a.points).slice(0, rules.bestN ?? mine.length);
    const points = round2(counted.reduce((n, s) => n + s.points, 0));
    const perHead = rules.perHead && u.headCount ? round2(points / u.headCount) : null;
    return { unitId: u.id, place: 0, points, results: mine.length, firsts: mine.filter((s) => s.first).length, headCount: u.headCount, perHead };
  });
  const value = (r: PointsRow) => (rules.perHead ? (r.perHead ?? -1) : r.points);
  rows.sort((a, b) => value(b) - value(a) || b.firsts - a.firsts);
  rows.forEach((r, i) => {
    const above = rows[i - 1];
    r.place = above && value(above) === value(r) && above.firsts === r.firsts ? above.place : i + 1;
  });
  return rows;
}
