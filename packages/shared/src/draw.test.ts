import { describe, expect, it } from 'vitest';
import { buildDraw, initialSides, isDecider, secondChanceCuts, seedEntries, sourceLabel } from './draw.js';
import type { DrawFormat, DrawMatch } from './draw.js';

const players = (n: number) => Array.from({ length: n }, (_, i) => `p${i + 1}`);
const seedNo = (id: string) => Number(id.slice(1));

/** Play the whole draw; `pick` chooses the winner of each match. Returns per-player stats and the champion. */
function play(plan: DrawMatch[], pick: (a: string, b: string, m: DrawMatch) => string) {
  const sides = initialSides(plan);
  const byNo = new Map(plan.map((m) => [m.matchNo, m]));
  const played = new Map<string, number>();
  const losses = new Map<string, number>();
  const meetings: { a: string; b: string; m: DrawMatch }[] = [];
  let champion: string | null = null;
  let deciders = 0;
  for (const m of [...plan].sort((x, y) => x.matchNo - y.matchNo)) {
    const s = sides.get(m.matchNo)!;
    expect(s.a, `match ${m.matchNo} (${m.label}) side a`).toBeTruthy();
    expect(s.b, `match ${m.matchNo} (${m.label}) side b`).toBeTruthy();
    const a = s.a as string;
    const b = s.b as string;
    expect(a).not.toBe(b);
    meetings.push({ a, b, m });
    const w = pick(a, b, m);
    const l = w === a ? b : a;
    played.set(a, (played.get(a) ?? 0) + 1);
    played.set(b, (played.get(b) ?? 0) + 1);
    losses.set(l, (losses.get(l) ?? 0) + 1);
    for (const [to, who] of [
      [m.winnerTo, w],
      [m.loserTo, l],
    ] as const) {
      if (!to) continue;
      const target = sides.get(to.matchNo)!;
      expect(target[to.side], `#${m.matchNo} fills #${to.matchNo}${to.side} once`).toBeNull();
      target[to.side] = who;
      expect(byNo.get(to.matchNo)!.matchNo).toBeGreaterThan(m.matchNo);
    }
    if (isDecider(m)) {
      deciders += 1;
      champion = w;
    }
  }
  return { played, losses, champion, deciders, meetings };
}

const better = (a: string, b: string) => (seedNo(a) < seedNo(b) ? a : b);
let state = 7;
const coin = (a: string, b: string) => {
  state = (state * 1103515245 + 12345) % 2 ** 31;
  return state % 2 ? a : b;
};

describe('buildDraw', () => {
  for (let n = 3; n <= 32; n += 1) {
    it(`knockout of ${n}: one champion, everyone else out once, byes to top seeds`, () => {
      const plan = buildDraw('knockout', players(n));
      const r = play(plan, better);
      expect(r.deciders).toBe(1);
      expect(r.champion).toBe('p1');
      expect(plan).toHaveLength(n - 1);
      for (const p of players(n)) expect(r.losses.get(p) ?? 0).toBe(p === 'p1' ? 0 : 1);
      // Seeds 1 and 2 only meet in the final.
      const top = r.meetings.filter((x) => [x.a, x.b].sort().join() === 'p1,p2');
      expect(top).toHaveLength(1);
      expect(top[0]!.m.label).toBe('Final');
    });

    it(`double elimination of ${n}: out after two losses, everyone plays twice`, () => {
      const plan = buildDraw('double_elimination', players(n));
      for (const pick of [better, coin]) {
        const r = play(plan, pick);
        expect(r.deciders).toBe(1);
        for (const p of players(n)) {
          expect(r.played.get(p) ?? 0).toBeGreaterThanOrEqual(2);
          if (p !== r.champion) expect(r.losses.get(p) ?? 0).toBeGreaterThanOrEqual(1);
          expect(r.losses.get(p) ?? 0).toBeLessThanOrEqual(2);
        }
        // Everyone except the champion and the grand-final loser (one loss, no reset) is out on two losses.
        const twice = players(n).filter((p) => (r.losses.get(p) ?? 0) === 2).length;
        expect(twice).toBeGreaterThanOrEqual(n - 2);
      }
    });

    for (const cut of secondChanceCuts(n)) {
      it(`second chance of ${n} down to ${cut}: everyone plays twice, then a straight knockout`, () => {
        const plan = buildDraw('second_chance', players(n), { untilLast: cut, thirdPlace: cut >= 4 });
        for (const pick of [better, coin]) {
          const r = play(plan, pick);
          expect(r.deciders).toBe(1);
          for (const p of players(n)) expect(r.played.get(p) ?? 0).toBeGreaterThanOrEqual(2);
        }
      });
    }
  }

  it('numbers matches in playing order and labels the routes', () => {
    const plan = buildDraw('second_chance', players(16), { untilLast: 8 });
    expect(plan.map((m) => m.matchNo)).toEqual(plan.map((_, i) => i + 1));
    const r1 = plan.filter((m) => m.label === 'Round 1');
    expect(r1).toHaveLength(8);
    expect(r1.every((m) => m.loserTo && plan.find((x) => x.matchNo === m.loserTo!.matchNo)?.bracket === 'losers')).toBe(true);
    expect(plan.filter((m) => m.label === 'Winners qualification')).toHaveLength(4);
    expect(plan.filter((m) => m.label === 'Losers qualification')).toHaveLength(4);
    expect(plan.filter((m) => m.label === 'Quarter-final')).toHaveLength(4);
    expect(plan.at(-1)!.label).toBe('Final');
    const fed = plan.find((m) => m.label === 'Quarter-final')!;
    expect(sourceLabel(fed.a)).toMatch(/^Winner of #\d+$/);
  });

  it('adds a third-place match from the semi-final losers', () => {
    const plan = buildDraw('knockout', players(8), { thirdPlace: true });
    const third = plan.find((m) => m.bracket === 'third')!;
    expect(third).toBeTruthy();
    const semis = plan.filter((m) => m.label === 'Semi-final');
    expect(semis.map((m) => m.loserTo?.matchNo)).toEqual([third.matchNo, third.matchNo]);
    expect(third.matchNo).toBeLessThan(plan.find((m) => m.label === 'Final')!.matchNo);
  });

  it('turns a two-player double elimination into a single match', () => {
    expect(buildDraw('double_elimination', players(2))).toHaveLength(1);
  });
});

describe('seedEntries', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const ratings = new Map([
    ['a', 900],
    ['b', 1300],
    ['c', 1100],
    ['d', 1250],
    ['e', 1000],
    ['f', 1200],
  ]);
  it('orders by rating', () => {
    expect(seedEntries(ids, 'rating', { ratings })).toEqual(['b', 'd', 'f', 'c', 'e', 'a']);
  });
  it('keeps the manual order and appends anyone left out', () => {
    expect(seedEntries(ids, 'manual', { manual: ['e', 'a', 'zz', 'e'] })).toEqual(['e', 'a', 'b', 'c', 'd', 'f']);
  });
  it('protects the strongest seeds in a random draw', () => {
    let i = 0;
    const out = seedEntries(ids, 'random', { ratings, protectedSeeds: 2, random: () => [0.1, 0.9, 0.4, 0.6][i++ % 4]! });
    expect(out.slice(0, 2)).toEqual(['b', 'd']);
    expect(new Set(out)).toEqual(new Set(ids));
  });
});

const _formats: DrawFormat[] = ['knockout', 'double_elimination', 'second_chance'];
void _formats;
