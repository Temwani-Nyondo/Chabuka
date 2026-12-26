import { describe, expect, it } from 'vitest';
import { placePoints, pointsRules, pointsTable } from './activities.js';

const units = [{ id: 'red', headCount: 40 }, { id: 'blue', headCount: 20 }, { id: 'new', headCount: null }];

describe('activity points', () => {
  it('gives place points, doubled for a relay, and nothing past the last scoring place', () => {
    const rules = pointsRules(null);
    expect([placePoints(rules, 1, false), placePoints(rules, 1, true), placePoints(rules, 9, false)]).toEqual([5, 10, 0]);
  });

  it('counts only the best results, and splits a tie by first places', () => {
    const scores = [{ unitId: 'red', points: 5, first: true }, { unitId: 'red', points: 1 }, { unitId: 'red', points: 1 }, { unitId: 'blue', points: 3 }, { unitId: 'blue', points: 3 }];
    expect(pointsTable(units, scores, pointsRules({ bestN: 2 })).map((r) => [r.unitId, r.points, r.place])).toEqual([['red', 6, 1], ['blue', 6, 2], ['new', 0, 3]]);
  });

  it('ranks by points per pupil, never putting a side of unknown size ahead', () => {
    const scores = [{ unitId: 'red', points: 10 }, { unitId: 'blue', points: 8 }, { unitId: 'new', points: 50 }];
    expect(pointsTable(units, scores, pointsRules({ perHead: true })).map((r) => [r.unitId, r.perHead])).toEqual([['blue', 0.4], ['red', 0.25], ['new', null]]);
  });
});
