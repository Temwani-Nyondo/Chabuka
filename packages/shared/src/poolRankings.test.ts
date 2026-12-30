import { describe, expect, it } from 'vitest';
import { buildDraw } from './draw.js';
import type { DrawFormat } from './draw.js';
import { DEFAULT_RANKING_POINTS, finishingPlaces, lineLabel, pointsForPlace, poolRecord, rankingPointsSchema, rankingTable, turnedUp } from './poolRankings.js';
import type { PlacedMatch, PoolResult } from './poolRankings.js';

/** Plays a whole draw: the better seed (lower number) always wins. */
function played(format: DrawFormat, n: number, thirdPlace = false): PlacedMatch[] {
  const plan = buildDraw(format, Array.from({ length: n }, (_, i) => `p${i + 1}`), { thirdPlace });
  const sides = new Map(plan.map((m) => [m.matchNo, { a: m.a?.kind === 'seed' ? m.a.id : null, b: m.b?.kind === 'seed' ? m.b.id : null }]));
  const out: PlacedMatch[] = [];
  for (const m of plan) {
    const s = sides.get(m.matchNo)!;
    const winner = Number(s.a!.slice(1)) < Number(s.b!.slice(1)) ? 'a' : 'b';
    if (m.winnerTo) sides.get(m.winnerTo.matchNo)![m.winnerTo.side] = winner === 'a' ? s.a : s.b;
    if (m.loserTo) sides.get(m.loserTo.matchNo)![m.loserTo.side] = winner === 'a' ? s.b : s.a;
    out.push({ stage: 'knockout', bracket: m.bracket, round: m.round, group: null, a: s.a, b: s.b, framesA: winner === 'a' ? 3 : 1, framesB: winner === 'a' ? 1 : 3, winner, finished: true, winnerTo: m.winnerTo, loserTo: m.loserTo });
  }
  return out;
}
const league = (a: string, b: string, framesA: number, framesB: number, over: Partial<PlacedMatch> = {}): PlacedMatch => ({ stage: 'league', bracket: null, round: 1, group: null, a, b, framesA, framesB, winner: framesA > framesB ? 'a' : 'b', finished: true, winnerTo: null, loserTo: null, ...over });

describe('finishing places', () => {
  it('shares a place between players put out in the same round', () => {
    const p = finishingPlaces(played('knockout', 8));
    expect(['p1', 'p2', 'p3', 'p4', 'p5', 'p8'].map((x) => p.get(x))).toEqual([1, 2, 3, 3, 5, 5]);
  });
  it('uses the third-place match when there is one', () => {
    const p = finishingPlaces(played('knockout', 8, true));
    expect(['p1', 'p2', 'p3', 'p4', 'p5'].map((x) => p.get(x))).toEqual([1, 2, 3, 4, 5]);
  });
  it.each(['double_elimination', 'second_chance'] as const)('places everyone in %s', (format) => {
    const p = finishingPlaces(played(format, 8));
    expect(p.size).toBe(8);
    expect(p.get('p1')).toBe(1);
    expect(p.get('p2')).toBe(2);
    expect(Math.max(...p.values())).toBeLessThanOrEqual(8);
  });
  it('says nothing until the final is played', () => {
    const ms = played('knockout', 4);
    expect(finishingPlaces(ms.map((m, i) => (i === ms.length - 1 ? { ...m, finished: false, winner: null } : m))).size).toBe(0);
  });
  it('puts group players after those who went through', () => {
    const group = (a: string, b: string, g: string) => league(a, b, 3, 0, { stage: 'group', group: g });
    const p = finishingPlaces([
      group('a1', 'a2', 'A'), group('a1', 'a3', 'A'), group('a2', 'a3', 'A'),
      group('b1', 'b2', 'B'), group('b1', 'b3', 'B'), group('b2', 'b3', 'B'),
      league('a1', 'b1', 3, 2, { stage: 'knockout', bracket: 'main' }),
    ]);
    expect(['a1', 'b1', 'a2', 'b2', 'a3', 'b3'].map((x) => p.get(x))).toEqual([1, 2, 3, 3, 5, 5]);
  });
  it('reads a league from its table, and only when it is over', () => {
    const ms = [league('x', 'y', 3, 0), league('x', 'z', 3, 0), league('y', 'z', 3, 1)];
    expect([...finishingPlaces(ms).entries()]).toEqual([['x', 1], ['y', 2], ['z', 3]]);
    expect(finishingPlaces([...ms, league('x', 'y', 0, 0, { finished: false, winner: null })]).size).toBe(0);
  });
  it('leaves out someone who never came', () => {
    const ms = [league('x', 'y', 3, 0), { ...league('x', 'z', 0, 0), winner: 'a' as const, walkover: true }];
    expect([...turnedUp(ms)].sort()).toEqual(['x', 'y']);
  });
});

describe('ranking', () => {
  const pts = DEFAULT_RANKING_POINTS;
  it('covers the places between lines', () => {
    expect([1, 2, 3, 4, 5, 8, 9, 40].map((p) => pointsForPlace(pts, p))).toEqual([100, 75, 50, 50, 25, 25, 10, 10]);
    expect([lineLabel(1, 2), lineLabel(3, 5), lineLabel(5, 9), lineLabel(17, null)]).toEqual(['1st', '3rd and 4th', '5th to 8th', '17th and below']);
    expect(rankingPointsSchema.safeParse([{ place: 2, points: 5 }]).success).toBe(false);
  });
  const results = [
    { eventId: 'e1', key: 'ann', place: 1 }, { eventId: 'e1', key: 'ben', place: 2 },
    { eventId: 'e2', key: 'ann', place: 5 }, { eventId: 'e2', key: 'ben', place: 2 },
    { eventId: 'e3', key: 'ben', place: 2 },
  ];
  it('adds every result', () => {
    expect(rankingTable(results, pts, null).map((r) => [r.key, r.total, r.rank])).toEqual([['ben', 225, 1], ['ann', 125, 2]]);
  });
  it('counts only the best few', () => {
    const t = rankingTable(results, pts, 1);
    expect(t.map((r) => [r.key, r.total])).toEqual([['ann', 100], ['ben', 75]]);
    expect(t[1]!.results.filter((r) => r.counts)).toHaveLength(1);
  });
  it('shares a rank when level', () => {
    expect(rankingTable([{ eventId: 'e', key: 'a', place: 3 }, { eventId: 'e', key: 'b', place: 3 }], pts, null).map((r) => r.rank)).toEqual([1, 1]);
  });
});

it('adds up a player record', () => {
  const g = (name: string, won: boolean, doubles = false): PoolResult => ({ id: name, when: null, game: '8-ball', opponent: { id: null, name }, mine: won ? 3 : 1, theirs: won ? 1 : 3, won, runouts: won ? 1 : 0, event: null, doubles });
  const r = poolRecord([g('Ben', true), g('ben', false), g('Cy & Di', true, true)]);
  expect(r).toMatchObject({ played: 3, won: 2, runouts: 2, framesFor: 7, framesAgainst: 5, form: ['w', 'l', 'w'] });
  expect(r.opponents).toEqual([{ id: null, name: 'Ben', played: 2, won: 1, lost: 1 }]);
});
