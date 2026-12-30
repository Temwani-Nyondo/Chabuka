import { describe, expect, it } from 'vitest';
import { coveredTeams, personCannotRun, planKindOf } from './plans';

const t = (id: string, createdAt: string) => ({ id, createdAt });

describe('what a person can run', () => {
  const event = { kind: 'tournament', format: 'round_robin', startsOn: '2027-03-01' };
  it('is any tournament, with a table up to 31 days, and never a league', () => {
    expect(personCannotRun({ ...event, endsOn: '2027-03-31' })).toBeNull();
    expect(personCannotRun({ ...event, endsOn: '2027-04-01' })).toMatch(/within 31 days/);
    expect(personCannotRun({ ...event, format: 'knockout', endsOn: '2027-12-01' })).toBeNull();
    expect(personCannotRun({ ...event, kind: 'league' })).toMatch(/Leagues/);
  });
});

describe('places', () => {
  const teams = [t('c', '2027-03-01'), t('a', '2027-01-01'), t('b', '2027-02-01')];
  it('covers the teams given a place, then the longest standing while there is room', () => {
    expect([...coveredTeams(teams, [], 2)].sort()).toEqual(['a', 'b']);
    expect([...coveredTeams(teams, ['c'], 2)].sort()).toEqual(['a', 'c']);
    // A place used by a team that has gone stays used.
    expect([...coveredTeams(teams, ['gone'], 2)].sort()).toEqual(['a', 'gone']);
  });
  it('knows a school from a club', () => {
    expect([planKindOf('university'), planKindOf('club')]).toEqual(['school', 'organisation']);
  });
});
