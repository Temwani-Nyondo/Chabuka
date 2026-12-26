import { describe, expect, it } from 'vitest';
import { leagueRounds, leagueTable } from './competitions.js';
import { compareTeamNames, findTeam, intoRounds, isYouthLabel, missingPairs, nextDivisions, parseGames, parseTeamList, squadsOpen } from './leagues.js';

const teams = [
  { id: 'M', name: 'Matero United FC' },
  { id: 'K', name: 'Kabwata Stars' },
  { id: 'C', name: 'Chilenje United' },
];

describe('reading pasted lists', () => {
  it('reads team lists however they are numbered', () => {
    expect(parseTeamList('1. Matero United\n2) Kabwata Stars\n- Chilenje\n\nmatero united\n')).toEqual(['Matero United', 'Kabwata Stars', 'Chilenje']);
    expect(parseTeamList('A Town, B Town')).toEqual(['A Town', 'B Town']);
    // A number that is part of the name stays.
    expect(parseTeamList('5 Star FC\n2 Pac United')).toEqual(['5 Star FC', '2 Pac United']);
  });
  it('matches names without guessing between two', () => {
    expect(compareTeamNames('Matero Utd', 'Matero United F.C.')).toBe('same');
    expect(compareTeamNames('Matero', 'Matero United')).toBe('similar');
    expect(compareTeamNames('Matero United', 'Kabwata United')).toBeNull();
    expect(compareTeamNames('United', 'Kabwata United')).toBeNull();
    expect(findTeam('Matero', [...teams, { id: 'M2', name: 'Matero Rangers' }])).toBeNull();
  });
  it('reads results and fixtures as people write them', () => {
    const { games, problems } = parseGames(
      ['Matero United 2-1 Kabwata Stars', '02/11/2026 Kabwata Stars 0 - 0 Chilenje United', '2026-11-09, Chilenje United, 3, 4, Matero United', 'Matero vs Chilenje 14/12/2026 15:00', 'Matero 2-1 Nobody FC', 'rubbish', 'Matero 1-1 Matero United'].join('\n'),
      teams,
    );
    expect(games.map((g) => [g.homeTeamId, g.homeScore, g.awayScore, g.awayTeamId, g.date, g.time])).toEqual([
      ['M', 2, 1, 'K', null, null],
      ['K', 0, 0, 'C', '2026-11-02', null],
      ['C', 3, 4, 'M', '2026-11-09', null],
      ['M', null, null, 'C', '2026-12-14', '15:00'],
    ]);
    expect(problems.map((p) => p.line)).toEqual([5, 6, 7]);
  });
});

describe('fixtures still to make', () => {
  it('fills the gaps of a season that began elsewhere', () => {
    const ids = ['a', 'b', 'c', 'd'];
    const all = leagueRounds(ids, 2);
    const some = all.slice(0, 5).map((p) => ({ home: p.home, away: p.away }));
    const rest = missingPairs(ids, some, 2);
    expect(rest).toHaveLength(all.length - 5);
    expect(new Set([...some, ...rest].map((p) => `${p.home}>${p.away}`)).size).toBe(12);
    expect(missingPairs(ids, [{ home: 'b', away: 'a' }], 1)).toHaveLength(5);
  });
  it('never puts a team twice in one round', () => {
    const rows = intoRounds(missingPairs(['a', 'b', 'c', 'd', 'e'], [], 2), 4);
    expect(Math.min(...rows.map((r) => r.round))).toBe(4);
    for (const round of new Set(rows.map((r) => r.round))) {
      const names = rows.filter((r) => r.round === round).flatMap((r) => [r.home, r.away]);
      expect(new Set(names).size).toBe(names.length);
    }
  });
});

describe('tables', () => {
  const f = (h: string, a: string, hs: number, as: number) => ({ home_team_id: h, away_team_id: a, home_score: hs, away_score: as, status: 'finished' });
  it('joining part-way gives the same table as playing it all here', () => {
    const early = [f('M', 'K', 2, 1), f('K', 'C', 0, 0)];
    const late = [f('C', 'M', 1, 3)];
    const full = leagueTable(['M', 'K', 'C'], [...early, ...late]);
    const carried = leagueTable(['M', 'K', 'C'], early).map((r) => ({ team_id: r.teamId, played: r.played, won: r.won, drawn: r.drawn, lost: r.lost, goals_for: r.goalsFor, goals_against: r.goalsAgainst, points: r.points }));
    expect(leagueTable(['M', 'K', 'C'], late, undefined, null, carried)).toEqual(full);
  });
  it('takes points off and leaves the games alone', () => {
    const [first, second] = leagueTable(['M', 'K'], [f('M', 'K', 1, 0)], undefined, null, [{ team_id: 'M', points: -6 }]);
    expect(first!.teamId).toBe('K');
    expect(second).toMatchObject({ teamId: 'M', points: -3, played: 1, won: 1 });
  });
});

describe('next season', () => {
  const div = (rank: number, ids: string[]) => ({ name: `Division ${rank}`, rank, table: ids.map((teamId) => ({ teamId })) });
  it('swaps the top and bottom of neighbouring divisions', () => {
    const [one, two, three] = nextDivisions([div(2, ['e', 'f', 'g', 'h']), div(1, ['a', 'b', 'c', 'd']), div(3, ['i', 'j', 'k', 'l'])], 1);
    expect(one!.teams.map((t) => t.teamId).sort()).toEqual(['a', 'b', 'c', 'e']);
    expect(two!.teams.map((t) => t.teamId).sort()).toEqual(['d', 'f', 'g', 'i']);
    expect(three!.teams.map((t) => t.teamId).sort()).toEqual(['h', 'j', 'k', 'l']);
  });
  it('keeps every team once even when asked to move too many', () => {
    const out = nextDivisions([div(1, ['a', 'b', 'c']), div(2, ['d', 'e', 'f']), div(3, ['g', 'h'])], 5).flatMap((d) => d.teams.map((t) => t.teamId));
    expect(out.sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  });
});

it('squads are open before the lock and in a window', () => {
  const rules = { squadLockAt: '2026-10-01T00:00:00Z', windows: [{ from: '2027-01-01', to: '2027-01-31' }] };
  expect(squadsOpen(null, new Date())).toBe(true);
  expect(squadsOpen(rules, new Date('2026-09-30T10:00:00Z'))).toBe(true);
  expect(squadsOpen(rules, new Date('2026-11-01T10:00:00Z'))).toBe(false);
  expect(squadsOpen(rules, new Date('2027-01-31T20:00:00Z'))).toBe(true);
});

it('knows a youth label', () => {
  expect(isYouthLabel('U14 Girls')).toBe(true);
  expect(isYouthLabel(null, 'Under-18')).toBe(true);
  expect(isYouthLabel('Matero United', 'U23')).toBe(false);
});
