import { describe, expect, it } from 'vitest';
import { lateRounds, matchStarts, nextWeekly, parsePlayers, poolSettingsSchema, poolWentBy, roundStartsAt, suggestStarts } from './pool.js';
import { leagueRounds } from './competitions.js';
import { initialState, reduceScoreboard } from './scoreboard.js';
import type { FramesConfig, FramesState } from './scoreboard.js';

describe('names pasted from a chat', () => {
  it('takes off numbers, bullets and marks, and reads who has paid', () => {
    const list = parsePlayers('1. Chanda Mwila \u2705\n2) *Bwalya*\n- Mutale (paid)\n4 Kelvin - paid\n\n5.\n\u2022 Joe Phiri \u{1F3B1}\nchanda mwila');
    expect(list).toEqual([{ name: 'Chanda Mwila', paid: true }, { name: 'Bwalya' }, { name: 'Mutale', paid: true }, { name: 'Kelvin', paid: true }, { name: 'Joe Phiri' }]);
  });
  it('reads one line with commas, keeps names that only look like marks, and pairs for doubles', () => {
    expect(parsePlayers('Tina, Paidamoyo, J.B. Banda').map((p) => p.name)).toEqual(['Tina', 'Paidamoyo', 'J.B. Banda']);
    expect(parsePlayers("O'Brien\nJean-Luc\nSandy & Rob").map((p) => p.name)).toEqual(["O'Brien", 'Jean-Luc', 'Sandy & Rob']);
    expect(parsePlayers('1. Sandy & Rob\n2. Andy and Brandon paid\n3. Alone', true)).toEqual([{ name: 'Sandy', partner: 'Rob' }, { name: 'Andy', partner: 'Brandon', paid: true }, { name: 'Alone' }]);
  });
});

describe('starts', () => {
  it('only the difference counts, and nobody starts on the winning frame', () => {
    expect(matchStarts(3, 1, 7)).toEqual({ a: 2, b: 0 });
    expect(matchStarts(0, 9, 5)).toEqual({ a: 0, b: 4 });
  });
  it('are suggested from ratings, and left alone for someone with no rating', () => {
    const m = suggestStarts([{ id: 'x', rating: 1500 }, { id: 'y', rating: 1290 }, { id: 'z', rating: null }, { id: 'w', rating: 700 }], 100, 5);
    expect([...m]).toEqual([['x', 0], ['y', 2], ['w', 4]]);
  });
  it('put the weaker player ahead on the scoreboard from the first frame', () => {
    const c: FramesConfig = { kind: 'frames', sport: 'pool', raceTo: 3, breakRule: 'alternate', firstBreak: 'home', start: { home: 0, away: 2 } };
    expect(initialState(c)).toMatchObject({ score: { home: 0, away: 2 } });
    const ev = (seq: number, type: string, side?: 'home' | 'away') => ({ seq, type, at: seq, ...(side ? { side } : {}) }) as never;
    const s = reduceScoreboard(c, [], [ev(1, 'period_start'), ev(2, 'frame', 'home'), ev(3, 'frame', 'away')]) as FramesState;
    expect(s).toMatchObject({ status: 'ended', winner: 'away', score: { home: 1, away: 3 }, stats: { away: { frames: 1 } } });
  });
});

describe('dates', () => {
  it('next week is the same day and time, always ahead', () => {
    const at = '2026-12-04T16:00:00.000Z';
    const now = Date.parse('2026-12-29T10:00:00Z');
    expect(nextWeekly(at, now)).toBe('2027-01-01T16:00:00.000Z');
    expect(nextWeekly('2027-01-08T16:00:00.000Z', now)).toBe('2027-01-15T16:00:00.000Z');
  });
  it('a night has gone by only when nobody drew it', () => {
    const at = '2026-12-04T16:00:00.000Z';
    expect(poolWentBy('registration', at, Date.parse('2026-12-04T20:00:00Z'))).toBe(false);
    expect(poolWentBy('registration', at, Date.parse('2026-12-05T10:00:00Z'))).toBe(true);
    expect(poolWentBy('live', at, Date.parse('2026-12-05T10:00:00Z'))).toBe(false);
  });
  it('older tournaments read as before: once round, all on the day', () => {
    const s = poolSettingsSchema.parse({ startsAt: '2026-12-04T16:00:00.000Z' });
    expect(s).toMatchObject({ legs: 1, roundEveryDays: 0 });
    expect(roundStartsAt(s, 5)).toBe(s.startsAt);
    expect(roundStartsAt({ ...s, roundEveryDays: 7 }, 3)).toBe('2026-12-18T16:00:00.000Z');
  });
});

describe('joining a league late', () => {
  const check = (n: number, legs: 1 | 2, shut: number[]) => {
    const ids = Array.from({ length: n }, (_, i) => `p${i}`);
    const old = leagueRounds(ids, legs).map((m) => ({ round: m.round, open: !shut.includes(m.round), a: m.home, b: m.away }));
    const added = lateRounds('new', ids, old, legs);
    expect(added).toHaveLength(n * legs);
    for (const id of ids) expect(added.filter((m) => m.home === id || m.away === id)).toHaveLength(legs);
    const seen = new Set<string>();
    for (const m of [...old.map((x) => [x.round, x.a, x.b] as const), ...added.map((x) => [x.round, x.home, x.away] as const)]) {
      for (const who of [m[1], m[2]]) {
        expect(seen.has(`${m[0]}:${who}`)).toBe(false);
        seen.add(`${m[0]}:${who}`);
      }
    }
    expect(added.some((m) => shut.includes(m.round))).toBe(false);
    return added;
  };
  it('meets everyone, never twice in one round, never in a round already played', () => {
    const odd = check(7, 1, []);
    expect(Math.max(...odd.map((m) => m.round))).toBe(7); // an odd field had a gap every round: no extra weeks
    check(8, 1, []);
    check(7, 2, [1, 2, 3]);
    check(11, 1, [1]);
  });
});
