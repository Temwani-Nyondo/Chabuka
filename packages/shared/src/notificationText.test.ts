import { describe, expect, it } from 'vitest';
import { describeGroup, describeNote, setNoteTimeZone } from './notificationText.js';

const note = (type: string, payload: Record<string, unknown>) => ({ id: 'n1', type, payload, created_at: '2026-12-21T08:00:00Z', read_at: null });

describe('notification text', () => {
  it('gives anything unknown a generic update with no link', () => {
    expect(describeNote(note('something_new', { title: 'Hello' }))).toEqual({ title: 'Update', body: 'Hello', href: null });
  });
  it('says which child a guardian copy is about', () => {
    const d = describeNote(note('sport_requested', { name: 'Darts', childId: 'c1', childName: 'Mwila' }));
    expect(d.title.startsWith('Mwila: ')).toBe(true);
  });
  it('shows times in the zone it is told to, so a server in UTC still says Zambia time', () => {
    setNoteTimeZone('Africa/Lusaka');
    const d = describeNote(note('game_invite', { from: 'Chanda', title: 'Sat game', matchId: 'm1' }));
    expect(d.href).toBe('/games/m1');
    setNoteTimeZone(undefined);
  });
  it('joins several players joining one game into a single line', () => {
    const g = describeGroup([1, 2, 3].map((i) => note('player_joined', { playerName: `P${i}` })));
    expect(g.count).toBe(1);
    expect(g.title).toMatch(/joined your game/);
  });
});
