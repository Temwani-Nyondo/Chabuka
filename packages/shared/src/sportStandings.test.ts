import { describe, expect, it } from 'vitest';
import { leagueTable } from './competitions.js';
import { standingsProfile, tiebreakLine, tiebreakOrder } from './standings.js';

const fx = (h: string, a: string, hs: number, as: number) => ({ home_team_id: h, away_team_id: a, home_score: hs, away_score: as, status: 'finished' as const });

describe('standings profiles', () => {
  it('picks columns and words by sport', () => {
    expect(standingsProfile('Football').columns).toContain('drawn');
    expect(standingsProfile('Basketball').columns).not.toContain('drawn');
    expect(standingsProfile('Basketball').heads.for).toBe('PF');
    expect(standingsProfile('Padel').heads.diff).toBe('Sets');
    expect(standingsProfile('Pool').unit).toBe('frames');
    expect(standingsProfile('Chess').id).toBe('general');
  });

  it('cleans a custom tie-break order and falls back to the default', () => {
    const p = standingsProfile('Football');
    expect(tiebreakOrder(p, ['wins', 'nope', 'wins', 'points'])).toEqual(['wins', 'points']);
    expect(tiebreakOrder(p, [])).toEqual(p.defaultOrder);
    expect(tiebreakLine(p, ['points', 'goal_difference', 'head_to_head'])).toBe('Ordered by points, then goals difference, then head to head.');
  });

  it('applies the organiser order to the table', () => {
    // A and B finish level on points; B has the better goal difference, A has more wins.
    const games = [fx('A', 'C', 1, 0), fx('A', 'D', 1, 0), fx('A', 'E', 0, 5), fx('B', 'C', 6, 0), fx('B', 'D', 0, 0), fx('B', 'E', 0, 0), fx('B', 'F', 0, 0)];
    const teams = ['A', 'B', 'C', 'D', 'E', 'F'];
    const rule = { win: 3, draw: 1, loss: 0 };
    expect(leagueTable(teams, games as never, rule).slice(0, 2).map((r) => r.teamId)).toEqual(['B', 'A']);
    expect(leagueTable(teams, games as never, rule, ['points', 'wins']).slice(0, 2).map((r) => r.teamId)).toEqual(['A', 'B']);
  });
});
