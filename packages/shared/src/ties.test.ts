import { describe, expect, it } from 'vitest';
import { DEFAULT_TIE_RULES, playerTable, recordTieGameSchema, rotation, setTieTemplateSchema, settleTieGame, tieGameWinner, tieLevel, tieProblem, tieRulesOf, tieScore } from './ties.js';
import { extraPointsSchema, leagueTable, pointsLine } from './competitions.js';

const g = (homeScore: number, awayScore: number, status = 'finished') => ({ homeScore, awayScore, status, winner: homeScore > awayScore ? ('home' as const) : awayScore > homeScore ? ('away' as const) : null });

describe('team ties', () => {
  it('decides a game only when one side reaches the race and the other has fewer', () => {
    expect(tieGameWinner(7, 3, 7)).toBe('home');
    expect(tieGameWinner(2, 9, 9)).toBe('away');
    expect(tieGameWinner(6, 6, 7)).toBeNull();
    expect(tieGameWinner(7, 7, 7)).toBeNull();
  });
  it('counts games won and says when every game is settled', () => {
    expect(tieScore([g(1, 0), g(0, 1), g(0, 0, 'scheduled')])).toEqual({ home: 1, away: 1, complete: false });
    expect(tieScore([g(1, 0), g(1, 0), g(0, 0, 'cancelled')])).toEqual({ home: 2, away: 0, complete: true });
  });
  it('validates the template and a score', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(setTieTemplateSchema.parse({ competitionId: id, games: [{ label: '8-ball', raceTo: 7 }] }).games?.[0]?.players).toBe(1);
    expect(() => setTieTemplateSchema.parse({ competitionId: id, games: [] })).toThrow();
    expect(() => recordTieGameSchema.parse({ fixtureId: id, gameNo: 0, homeScore: 1, awayScore: 0 })).toThrow();
  });
});

describe('how a match is won', () => {
  const to = (target: number, count: 'games' | 'frames' = 'games') => ({ ...DEFAULT_TIE_RULES, target, count });
  const won = (h: number, a: number) => [...Array.from({ length: h }, () => g(1, 0)), ...Array.from({ length: a }, () => g(0, 1))];

  it('race to 14: stops at 14, and 13-13 is a draw or needs a decider', () => {
    expect(tieScore([...won(14, 9), g(0, 0, 'scheduled')], to(14))).toEqual({ home: 14, away: 9, complete: true });
    expect(tieScore([...won(13, 12), g(0, 0, 'scheduled')], to(14)).complete).toBe(false);
    const level = tieScore(won(13, 13), to(14));
    expect(level).toEqual({ home: 13, away: 13, complete: true });
    expect(tieLevel(level, to(14), false)).toBe(false);
    expect(tieLevel(level, to(14), true)).toBe(true);
    expect(tieLevel(level, { ...to(14), draws: false }, false)).toBe(true);
    expect(settleTieGame(won(14, 9), { homeScore: 1, awayScore: 0, raceTo: 1 }, to(14)).ok).toBe(false);
  });

  it('race to 25 frames: the winning frame can end a game short of its own race', () => {
    const before = [g(13, 5), g(9, 13)];
    const rules = to(25, 'frames');
    expect(tieScore([...before, g(3, 2)], rules)).toEqual({ home: 25, away: 20, complete: true });
    expect(settleTieGame(before, { homeScore: 3, awayScore: 2, raceTo: 13 }, rules)).toEqual({ ok: true, winner: 'home' });
    // Behind in the last game, but over the line in the match.
    expect(settleTieGame(before, { homeScore: 3, awayScore: 4, raceTo: 13 }, rules)).toEqual({ ok: true, winner: 'away' });
    expect(settleTieGame(before, { homeScore: 4, awayScore: 2, raceTo: 13 }, rules).ok).toBe(false);
    expect(settleTieGame(before, { homeScore: 2, awayScore: 2, raceTo: 13 }, rules).ok).toBe(false);
    expect(settleTieGame(before, { homeScore: 3, awayScore: 7, raceTo: 13 }, rules).ok).toBe(false);
  });

  it('a rotation has everyone meet everyone once', () => {
    const games = rotation({ size: 5, rounds: 5, raceTo: 1 });
    expect(games).toHaveLength(25);
    expect(new Set(games.map((x) => `${x.home}-${x.away}`)).size).toBe(25);
    for (let r = 0; r < 5; r += 1) expect(new Set(games.slice(r * 5, r * 5 + 5).map((x) => x.away![0])).size).toBe(5);
    expect(tieProblem(games, to(13))).toBeNull();
    expect(tieProblem(games, to(26))).toMatch(/only add up to 25/);
    expect(tieProblem([games[0]!, { label: 'x', players: 1, raceTo: 1 }], DEFAULT_TIE_RULES)).toMatch(/places/);
  });

  it('keeps a player table, and forfeits count for nobody', () => {
    const rows = playerTable([
      { home: ['a'], away: ['x'], ...g(3, 1), frames: [{ side: 'home', runout: true }] },
      { home: ['a'], away: ['y'], ...g(0, 3) },
      { home: ['b'], away: ['x'], ...g(3, 0), forfeit: true },
    ]);
    expect(rows.find((r) => r.id === 'a')).toMatchObject({ played: 2, won: 1, lost: 1, framesFor: 3, framesAgainst: 4, runouts: 1, rate: 50 });
    expect(rows.some((r) => r.id === 'b')).toBe(false);
    expect(rows[0]!.id).toBe('y');
  });

  it('nonsense rules fall back to how matches always worked', () => {
    expect(tieRulesOf({ target: 'x' })).toEqual(DEFAULT_TIE_RULES);
    expect(tieRulesOf(null)).toEqual(DEFAULT_TIE_RULES);
  });
});

describe('points beyond win, draw and loss', () => {
  const f = (h: string, a: string, hs: number, as: number, result_kind = 'played') => ({ home_team_id: h, away_team_id: a, home_score: hs, away_score: as, status: 'finished', result_kind });
  const extra = extraPointsSchema.parse({ perScore: 1, cleanWin: 2, closeLoss: { within: 1, points: 1 }, forfeitPenalty: 3 });
  const points = (games: ReturnType<typeof f>[], x: typeof extra | null) => Object.fromEntries(leagueTable(['A', 'B'], games, { win: 3, draw: 1, loss: 0, extra: x }).map((r) => [r.teamId, r.points]));
  it('adds frames, a clean win and a close loss', () => {
    expect(points([f('A', 'B', 14, 0)], extra)).toEqual({ A: 3 + 14 + 2, B: 0 });
    expect(points([f('A', 'B', 14, 13)], extra)).toEqual({ A: 17, B: 14 });
    expect(points([f('A', 'B', 14, 0)], null)).toEqual({ A: 3, B: 0 });
  });
  it('a walkover earns no bonus and costs the side that gave it', () => {
    expect(points([f('A', 'B', 14, 0, 'walkover')], extra)).toEqual({ A: 17, B: -3 });
  });
  it('says the points in words', () => {
    expect(pointsLine({ win: 3, draw: 1, loss: 0, extra })).toBe('Win 3, draw 1, loss 0. Also 1 for each frame, 2 more for a win to nil, 1 for losing by 1 or less, 3 off for a walkover.');
  });
});
