import { describe, expect, it } from 'vitest';
import { recordTieGameSchema, setTieTemplateSchema, tieGameWinner, tieScore } from './ties.js';

describe('team ties', () => {
  it('decides a game only when one side reaches the race and the other has fewer', () => {
    expect(tieGameWinner(7, 3, 7)).toBe('home');
    expect(tieGameWinner(2, 9, 9)).toBe('away');
    expect(tieGameWinner(6, 6, 7)).toBeNull();
    expect(tieGameWinner(7, 7, 7)).toBeNull();
  });
  it('counts games won and says when every game is settled', () => {
    expect(tieScore([{ winner: 'home', status: 'finished' }, { winner: 'away', status: 'finished' }, { winner: null, status: 'scheduled' }])).toEqual({ home: 1, away: 1, complete: false });
    expect(tieScore([{ winner: 'home', status: 'finished' }, { winner: 'home', status: 'finished' }, { winner: null, status: 'cancelled' }])).toEqual({ home: 2, away: 0, complete: true });
  });
  it('validates the template and a score', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(setTieTemplateSchema.parse({ competitionId: id, games: [{ label: '8-ball', raceTo: 7 }] }).games?.[0]?.players).toBe(1);
    expect(() => setTieTemplateSchema.parse({ competitionId: id, games: [] })).toThrow();
    expect(() => recordTieGameSchema.parse({ fixtureId: id, gameNo: 0, homeScore: 1, awayScore: 0 })).toThrow();
  });
});
