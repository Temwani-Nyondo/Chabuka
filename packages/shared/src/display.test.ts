import { describe, expect, it } from 'vitest';
import { collapseSeries, groupNotes, lusakaDay, peopleLabel } from './display.js';

const g = (id: string, seriesId: string | null, startsAt: string) => ({ id, seriesId, startsAt });
const info = (x: ReturnType<typeof g>) => x;

describe('collapseSeries', () => {
  it('keeps one row per series, at its soonest game, with the later dates in order', () => {
    const rows = collapseSeries(
      [g('a', 's1', '2026-12-17T16:30:00Z'), g('x', null, '2026-12-18T10:00:00Z'), g('c', 's1', '2026-12-31T16:30:00Z'), g('b', 's1', '2026-12-24T16:30:00Z')],
      info,
    );
    expect(rows.map((r) => r.item.id)).toEqual(['a', 'x']);
    expect(rows[0]!.laterDates).toEqual(['2026-12-24T16:30:00Z', '2026-12-31T16:30:00Z']);
    expect(rows[1]!.laterDates).toEqual([]);
  });

  it('uses the soonest game even when the list is not sorted', () => {
    const rows = collapseSeries([g('late', 's', '2026-12-24T16:30:00Z'), g('soon', 's', '2026-12-17T16:30:00Z')], info);
    expect(rows.map((r) => r.item.id)).toEqual(['soon']);
    expect(rows[0]!.laterDates).toEqual(['2026-12-24T16:30:00Z']);
  });
});

const note = (id: string, type: string, payload: Record<string, unknown>, at: string) => ({ id, type, payload, created_at: at, read_at: null });

describe('groupNotes', () => {
  it('groups joins of one game on one day, whoever joined', () => {
    const groups = groupNotes([
      note('1', 'player_joined', { matchId: 'm', title: 'Thu 5s', playerName: 'Mutale' }, '2026-11-18T10:00:00Z'),
      note('2', 'player_joined', { matchId: 'm', title: 'Thu 5s', playerName: 'Bwalya' }, '2026-11-18T09:00:00Z'),
      note('3', 'player_joined', { matchId: 'other', title: 'Tue 5s' }, '2026-11-18T08:00:00Z'),
    ]);
    expect(groups.map((x) => x.notes.map((n) => n.id))).toEqual([['1', '2'], ['3']]);
  });

  it('groups identical repeats but not different ones, and splits by Lusaka day', () => {
    const p = { title: 'Temwani', spaceName: 'Main course', startsAt: '2026-11-21T09:00:00Z' };
    const groups = groupNotes([
      note('1', 'space_booking_requested', p, '2026-11-21T12:00:00Z'),
      note('2', 'space_booking_requested', { ...p }, '2026-11-21T11:00:00Z'),
      note('3', 'space_booking_requested', { ...p, spaceName: 'Range' }, '2026-11-21T10:00:00Z'),
      note('4', 'space_booking_requested', p, '2026-11-20T21:30:00Z'), // 23:30 in Lusaka, the day before
    ]);
    expect(groups.map((x) => x.notes.map((n) => n.id))).toEqual([['1', '2'], ['3'], ['4']]);
  });

  it('reads the Lusaka day', () => {
    expect(lusakaDay('2026-11-20T22:30:00Z')).toBe('2026-11-21');
  });
});

describe('peopleLabel', () => {
  it('names people when it can', () => {
    expect(peopleLabel(['Mutale'], 1)).toBe('Mutale');
    expect(peopleLabel(['Mutale', 'Bwalya'], 2)).toBe('Mutale and Bwalya');
    expect(peopleLabel(['Mutale', null, 'Bwalya'], 5)).toBe('Mutale and 4 others');
    expect(peopleLabel([null, undefined], 4)).toBe('4 players');
    expect(peopleLabel([], 1)).toBe('A player');
  });
});
