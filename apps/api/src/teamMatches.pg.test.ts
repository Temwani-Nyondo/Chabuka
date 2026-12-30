import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { rotation } from '@chabuka/shared';
import type { TieRules } from '@chabuka/shared';
import { pgClient, pgWorld } from './pgTesting.js';

// Pool league nights on a real Postgres: race to 14 and race to 25, line-ups kept from the other side, names without
// accounts, scoring frame by frame, and what it all does to the table.

let db: PGlite;
let svc: never;
vi.mock('./supabase.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./supabase.js')>()), createServiceClient: () => svc }));
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1);
const CAP_H = id(2);
const CAP_A = id(3);
const NEW = id(4);
const STRANGER = id(9);
const POOL = id(41);
let next = 5000;
const newId = () => id(next++);

const [ties, leagues, claims, comps, tv, courts] = await Promise.all([import('./ties.js'), import('./leagues.js'), import('./teamClaims.js'), import('./competitions.js'), import('./tv.js'), import('./courtScoring.js')]);

const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const fixture = async (f: string) => (await q('select * from fixtures where id = $1', [f]))[0]!;
const told = async (type: string, f: string) => (await q(`select user_id from notifications where type = $1 and payload->>'fixtureId' = $2 order by user_id`, [type, f])).map((r) => r['user_id']);

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  const people = [ORG, CAP_H, CAP_A, NEW, STRANGER];
  await db.exec(`
    insert into auth.users (id, email) values ${people.map((p) => `('${p}', '${p}@x.test')`).join(',')};
    insert into profiles (id, name) values ${people.map((p, i) => `('${p}', 'Person ${i}')`).join(',')} on conflict (id) do update set name = excluded.name;
    delete from sports where lower(name) = 'pool';
    insert into sports (id, name) values ('${POOL}', 'Pool');
  `);
}, 120_000);
afterAll(() => db.close());

/** A league of two teams, each with a captain and five typed names, and one match between them. */
async function night(o: { games?: ReturnType<typeof rotation>; rules?: Partial<TieRules>; startsAt?: string; stage?: string } = {}) {
  const [comp, home, away, f] = [newId(), newId(), newId(), newId()];
  await q(`insert into competitions (id, organiser_id, sport_id, name, kind, format, starts_on, max_entries, status, visibility) values ($1,$2,$3,'Chongwe League','league','double_round_robin','2026-01-01',64,'live','public')`, [comp, ORG, POOL]);
  for (const [t, name, cap] of [[home, 'Lions', CAP_H], [away, 'Eagles', CAP_A]] as const) {
    await q(`insert into teams (id, name, sport_id, created_by) values ($1,$2,$3,$4)`, [t, `${name} ${t.slice(-4)}`, POOL, cap]);
    await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'captain') on conflict do nothing`, [t, cap]);
    await q(`insert into competition_entries (competition_id, team_id, status) values ($1,$2,'approved')`, [comp, t]);
  }
  await q(`insert into fixtures (id, competition_id, home_team_id, away_team_id, status, stage, starts_at) values ($1,$2,$3,$4,'scheduled',$5,$6)`, [f, comp, home, away, o.stage ?? 'league', o.startsAt ?? null]);
  await ties.setTieTemplate(svc, ORG, { competitionId: comp, games: o.games ?? rotation({ size: 5, rounds: 5, raceTo: 1 }), rules: o.rules ?? {} });
  const squad = async (team: string, cap: string, n: number, prefix: string) => {
    await claims.registerPlayers(svc, cap, { competitionId: comp, teamId: team, names: Array.from({ length: n }, (_, i) => `${prefix} ${'ABCDEFGH'[i]}`) });
    return (await q('select id from competition_squads where competition_id = $1 and team_id = $2 order by player_name', [comp, team])).map((r) => r['id'] as string);
  };
  return { comp, home, away, f, H: await squad(home, CAP_H, 6, 'Home'), A: await squad(away, CAP_A, 6, 'Away') };
}
const lineup = (w: Awaited<ReturnType<typeof night>>, side: 'home' | 'away', who = side === 'home' ? CAP_H : CAP_A) =>
  ties.submitLineup(svc, who, { fixtureId: w.f, side, places: (side === 'home' ? w.H : w.A).slice(0, 5) });
const sheet = (h: number, a: number) => Array.from({ length: h + a }, (_, i) => ({ gameNo: i + 1, homeScore: i < h ? 1 : 0, awayScore: i < h ? 0 : 1 }));

describe('line-ups', () => {
  it('names without accounts fill every game of a rotation from one line-up', async () => {
    const w = await night();
    await lineup(w, 'home');
    await lineup(w, 'away');
    const v = (await ties.tieView(svc, STRANGER, w.f))!;
    expect(v.games).toHaveLength(25);
    expect(v.games[0]).toMatchObject({ home: [{ name: 'Home A' }], away: [{ name: 'Away A' }] });
    expect(v.games[5]).toMatchObject({ home: [{ name: 'Home A' }], away: [{ name: 'Away B' }] });
    expect(new Set(v.games.map((g) => `${g.home[0]!.name}/${g.away[0]!.name}`)).size).toBe(25);
    expect(v.lineups.home.places!.map((p) => p!.name)).toEqual(['Home A', 'Home B', 'Home C', 'Home D', 'Home E']);
  });

  it('are kept from the other side, in every answer, until both are in', async () => {
    const w = await night({ rules: { hidden: true } });
    expect(await lineup(w, 'home')).toEqual({ state: 'in' });
    for (const who of [CAP_A, STRANGER]) {
      const v = (await ties.tieView(svc, who, w.f))!;
      expect(v.lineups.home).toEqual({ in: true, places: null });
      expect(v.games.every((g) => g.home.length === 0)).toBe(true);
      // The other squad's names appear nowhere in what is sent.
      expect(JSON.stringify(v)).not.toContain('Home A');
    }
    expect(JSON.stringify(await ties.tieForCourt(svc, w.f))).not.toContain('Home A');
    expect(JSON.stringify(await fixture(w.f))).not.toContain(w.H[0]!);
    expect((await ties.tieView(svc, CAP_H, w.f))!.games[0]!.home).toHaveLength(1);
    expect((await ties.tieView(svc, ORG, w.f))!.games[0]!.home).toHaveLength(1);
    await expect(ties.recordTieGame(svc, CAP_H, { fixtureId: w.f, gameNo: 1, homeScore: 1, awayScore: 0 })).rejects.toThrow(/line-ups have to be in/);
    // Still theirs to change until the other one is in.
    await ties.submitLineup(svc, CAP_H, { fixtureId: w.f, side: 'home', places: [...w.H.slice(1, 6)] });
    expect(await lineup(w, 'away')).toEqual({ state: 'both_in' });
    expect((await ties.tieView(svc, CAP_A, w.f))!.games[0]!.home[0]!.name).toBe('Home B');
    await expect(lineup(w, 'home')).rejects.toThrow(/fixed/);
    expect(await told('lineup_in', w.f)).toEqual([CAP_H, CAP_A].sort());
  });

  it('close when the organiser said, and a short team can leave a place empty', async () => {
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    const w = await night({ rules: { lineupHours: 2 }, startsAt: soon });
    await expect(lineup(w, 'home')).rejects.toThrow(/closed/);
    await ties.submitLineup(svc, ORG, { fixtureId: w.f, side: 'home', places: [w.H[0], w.H[1], w.H[2], w.H[3], null] });
    const v = (await ties.tieView(svc, ORG, w.f))!;
    expect(v.lineups.home.places![4]).toBeNull();
    expect(v.games[4]!.home).toEqual([]);
    await expect(ties.submitLineup(svc, ORG, { fixtureId: w.f, side: 'home', places: [w.H[0], w.H[0], null, null, null] })).rejects.toThrow(/one place/);
  });

  it('a substitute takes over the games not started, and only those', async () => {
    const w = await night();
    await lineup(w, 'home');
    await lineup(w, 'away');
    await ties.recordTieGame(svc, CAP_H, { fixtureId: w.f, gameNo: 1, homeScore: 1, awayScore: 0 });
    await expect(ties.substitute(svc, CAP_H, { fixtureId: w.f, side: 'home', out: w.H[0], in: w.H[1] })).rejects.toThrow(/already in/);
    await expect(ties.substitute(svc, CAP_H, { fixtureId: w.f, side: 'away', out: w.A[0], in: w.A[5] })).rejects.toThrow(/captain/);
    expect(await ties.substitute(svc, CAP_H, { fixtureId: w.f, side: 'home', out: w.H[0], in: w.H[5] })).toMatchObject({ games: 4 });
    const v = (await ties.tieView(svc, CAP_H, w.f))!;
    expect(v.games[0]!.home[0]!.name).toBe('Home A');
    expect(v.games[5]!.home[0]!.name).toBe('Home F');
  });

  it('two captains handing in at the same moment both count', async () => {
    const w = await night({ rules: { hidden: true } });
    await Promise.all([lineup(w, 'home'), lineup(w, 'away')]);
    const v = (await ties.tieView(svc, STRANGER, w.f))!;
    expect([v.lineups.home.in, v.lineups.away.in, v.revealed]).toEqual([true, true, true]);
  });
});

describe('winning a match', () => {
  it('race to 14: a sheet of 23 games ends it 14-9, and the other captain confirms', async () => {
    const w = await night({ games: rotation({ size: 5, rounds: 6, raceTo: 1 }).slice(0, 26), rules: { target: 14 } });
    const games = [...sheet(13, 9), { gameNo: 23, homeScore: 1, awayScore: 0 }];
    await expect(ties.recordTieSheet(svc, CAP_H, { fixtureId: w.f, games: [...games, { gameNo: 24, homeScore: 0, awayScore: 1 }] })).rejects.toThrow(/Game 24: the match was already won/);
    expect(await ties.recordTieSheet(svc, CAP_H, { fixtureId: w.f, games })).toMatchObject({ state: 'awaiting_confirmation', home: 14, away: 9 });
    expect((await ties.tieView(svc, CAP_H, w.f))!.games.filter((g) => g.notNeeded)).toHaveLength(3);
    await comps.confirmResult(svc, CAP_A, w.f);
    expect(await fixture(w.f)).toMatchObject({ status: 'finished', home_score: 14, away_score: 9 });
  });

  it('13-13 is a draw in the league, or needs a deciding game where draws are not allowed', async () => {
    const games = rotation({ size: 5, rounds: 6, raceTo: 1 }).slice(0, 26);
    const w = await night({ games, rules: { target: 14 } });
    await ties.recordTieSheet(svc, ORG, { fixtureId: w.f, games: sheet(13, 13) });
    expect(await fixture(w.f)).toMatchObject({ status: 'finished', home_score: 13, away_score: 13 });

    const cup = await night({ games, rules: { target: 14, draws: false } });
    expect(await ties.recordTieSheet(svc, ORG, { fixtureId: cup.f, games: sheet(13, 13) })).toMatchObject({ state: 'level' });
    expect((await ties.tieView(svc, CAP_H, cup.f))!.needsDecider).toBe(true);
    await ties.addDecider(svc, CAP_H, { fixtureId: cup.f });
    await ties.setTieLineup(svc, CAP_H, { fixtureId: cup.f, gameNo: 27, side: 'home', players: [cup.H[0]] });
    expect(await ties.recordTieGame(svc, ORG, { fixtureId: cup.f, gameNo: 27, homeScore: 0, awayScore: 1 })).toMatchObject({ state: 'finished', home: 13, away: 14 });
    await expect(ties.addDecider(svc, ORG, { fixtureId: cup.f })).rejects.toThrow(/finished/);
  });

  it('race to 25 frames: the last frame ends the match in the middle of a game', async () => {
    const w = await night({ games: rotation({ size: 5, rounds: 1, raceTo: 7 }), rules: { count: 'frames', target: 25 } });
    for (const [n, h, a] of [[1, 7, 5], [2, 7, 4], [3, 3, 7]] as const) await ties.recordTieGame(svc, ORG, { fixtureId: w.f, gameNo: n, homeScore: h, awayScore: a });
    await ties.recordTieGame(svc, ORG, { fixtureId: w.f, gameNo: 4, homeScore: 7, awayScore: 0 });
    // 24-16. One more frame does it.
    expect(await ties.recordTieFrame(svc, ORG, { fixtureId: w.f, gameNo: 5, side: 'home', seen: { home: 0, away: 0 } })).toMatchObject({ state: 'finished', home: 25, away: 16 });
    expect(await fixture(w.f)).toMatchObject({ status: 'finished', home_score: 25, away_score: 16 });
  });

  it('a corrected game takes the result back out, and putting it right brings it back', async () => {
    const w = await night({ rules: { target: 13 } });
    await ties.recordTieSheet(svc, ORG, { fixtureId: w.f, games: sheet(13, 0) });
    expect((await fixture(w.f))['status']).toBe('finished');
    await expect(ties.recordTieGame(svc, CAP_H, { fixtureId: w.f, gameNo: 2, homeScore: 0, awayScore: 1 })).rejects.toThrow(/Ask the organiser/);
    await ties.recordTieGame(svc, ORG, { fixtureId: w.f, gameNo: 2, homeScore: 0, awayScore: 1 });
    expect(await fixture(w.f)).toMatchObject({ status: 'scheduled', home_score: null });
    await ties.recordTieGame(svc, ORG, { fixtureId: w.f, gameNo: 14, homeScore: 1, awayScore: 0 });
    expect(await fixture(w.f)).toMatchObject({ status: 'finished', home_score: 13, away_score: 1 });
  });
});

describe('scoring at the table', () => {
  async function table(w: Awaited<ReturnType<typeof night>>) {
    const court = newId();
    const code = `T${String(next).padStart(5, '0')}`;
    await q(`insert into competition_courts (id, competition_id, label, kind, code, code_active) values ($1,$2,'Table 1','table',$3,true)`, [court, w.comp, code]);
    await q(`update fixtures set court_id = $1, called_at = now() where id = $2`, [court, w.f]);
    return (await courts.enterCourt(svc, { code }, { ip: code })).token;
  }

  it('counts frame by frame, once each, moves on, and takes back the last tap', async () => {
    const w = await night({ games: rotation({ size: 2, rounds: 1, raceTo: 2 }) });
    const token = await table(w);
    const tap = (gameNo: number, side: 'home' | 'away', home: number, away: number, runout = false) => courts.courtTieFrame(svc, token, { gameNo, side, seen: { home, away }, runout });
    await tap(1, 'home', 0, 0, true);
    // The same tap from a second phone, or sent twice, is not a second frame.
    await expect(tap(1, 'home', 0, 0)).rejects.toThrow(/1-0 now/);
    let v = (await courts.courtView(svc, token)).tie!;
    expect(v.games[0]).toMatchObject({ status: 'live', homeScore: 1, awayScore: 0 });
    expect((await tv.tvView(svc, w.comp)).matches[0]).toMatchObject({ live: true, scoreA: 0, scoreB: 0 });
    await tap(1, 'home', 1, 0);
    v = (await courts.courtView(svc, token)).tie!;
    expect(v.games[0]).toMatchObject({ status: 'finished', winner: 'home' });
    expect([v.homeGames, v.awayGames]).toEqual([1, 0]);
    await courts.courtTieUndo(svc, token);
    v = (await courts.courtView(svc, token)).tie!;
    expect(v.games[0]).toMatchObject({ status: 'live', homeScore: 1, awayScore: 0, winner: null });
    await tap(1, 'home', 1, 0);
    await tap(2, 'home', 0, 0);
    await tap(2, 'home', 1, 0);
    expect(await fixture(w.f)).toMatchObject({ status: 'finished', home_score: 2, away_score: 0 });
    expect((await courts.courtView(svc, token)).match).toBeNull();
  });

  it('two phones on the same frame at the same moment count it once', async () => {
    const w = await night({ games: rotation({ size: 2, rounds: 1, raceTo: 5 }) });
    const token = await table(w);
    const both = await Promise.allSettled([1, 2].map(() => courts.courtTieFrame(svc, token, { gameNo: 1, side: 'home', seen: { home: 0, away: 0 } })));
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await q('select home_score, frames from fixture_games where fixture_id = $1 and game_no = 1', [w.f]))[0]).toMatchObject({ home_score: 1, frames: [{ side: 'home' }] });
  });
});

describe('players', () => {
  it('are ranked from their games when the organiser asks for it, and forfeits count for nobody', async () => {
    const w = await night({ games: rotation({ size: 5, rounds: 1, raceTo: 3 }) });
    await lineup(w, 'home');
    await lineup(w, 'away');
    const score = (gameNo: number, homeScore: number, awayScore: number, forfeit = false) => ({ gameNo, homeScore, awayScore, forfeit });
    await ties.recordTieSheet(svc, ORG, { fixtureId: w.f, games: [score(1, 3, 1), score(2, 0, 3), score(3, 3, 0), score(4, 3, 2), score(5, 3, 0, true)] });
    expect(await ties.tiePlayers(svc, null, w.comp)).toEqual({ players: [], shown: false });
    // Showing it does not touch the games, so it can be switched on mid-season.
    await ties.setTieTemplate(svc, ORG, { competitionId: w.comp, games: rotation({ size: 5, rounds: 1, raceTo: 3 }), rules: { showPlayers: true } });
    const { players } = await ties.tiePlayers(svc, null, w.comp);
    expect(players).toHaveLength(8);
    expect(players[0]).toMatchObject({ won: 1, rate: 100 });
    expect(players.find((p) => p.name === 'Home A')).toMatchObject({ played: 1, won: 1, framesFor: 3, framesAgainst: 1 });
    expect(players.some((p) => p.name === 'Home E')).toBe(false);
    await expect(ties.setTieTemplate(svc, ORG, { competitionId: w.comp, games: rotation({ size: 5, rounds: 2, raceTo: 3 }) })).rejects.toThrow(/have been played/);
  });

  it('a typed name goes to the person who joins, games and all, even if they were already registered', async () => {
    const w = await night({ games: rotation({ size: 5, rounds: 1, raceTo: 1 }), rules: { showPlayers: true } });
    await lineup(w, 'home');
    await lineup(w, 'away');
    await ties.recordTieSheet(svc, ORG, { fixtureId: w.f, games: sheet(5, 0) });
    await expect(claims.linkSquadPlayer(svc, CAP_H, { squadId: w.H[0], userId: NEW })).rejects.toThrow(/join the team/);
    await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'player') on conflict do nothing`, [w.home, NEW]);
    await expect(claims.linkSquadPlayer(svc, CAP_A, { squadId: w.H[0], userId: NEW })).rejects.toThrow(/captain/);
    await claims.registerPlayers(svc, CAP_H, { competitionId: w.comp, teamId: w.home, playerIds: [NEW] });
    expect(await claims.linkSquadPlayer(svc, CAP_H, { squadId: w.H[0], userId: NEW })).toEqual({ state: 'joined' });
    const { players } = await ties.tiePlayers(svc, null, w.comp);
    expect(players.find((p) => p.name === 'Person 3')).toMatchObject({ played: 1, won: 1 });
    expect(players.some((p) => p.name === 'Home A')).toBe(false);
  });
});

describe('the table', () => {
  it('gives frame and bonus points, takes them for a walkover, and is worked out afresh when they change', async () => {
    const w = await night({ rules: { target: 13 } });
    await q(`insert into fixtures (competition_id, home_team_id, away_team_id, status, stage) values ($1,$2,$3,'scheduled','league')`, [w.comp, w.away, w.home]);
    const table = async () => Object.fromEntries((await leagues.divisionTable(svc, await comps.loadCompetitionV2(svc, w.comp))).map((r) => [r.teamId, r.points]));
    await ties.recordTieSheet(svc, ORG, { fixtureId: w.f, games: [...sheet(12, 12), { gameNo: 25, homeScore: 1, awayScore: 0 }] });
    expect(await table()).toEqual({ [w.home]: 3, [w.away]: 0 });
    await leagues.setPoints(svc, ORG, { competitionId: w.comp, win: 3, draw: 1, loss: 0, perScore: 1, closeLoss: { within: 2, points: 1 }, forfeitPenalty: 2 });
    expect(await table()).toEqual({ [w.home]: 16, [w.away]: 13 });
    await expect(leagues.setPoints(svc, CAP_H, { competitionId: w.comp, win: 9, draw: 1, loss: 0 })).rejects.toThrow();
    await leagues.awardResult(svc, ORG, { fixtureId: w.f, kind: 'walkover', homeScore: 13, awayScore: 0 });
    expect(await table()).toEqual({ [w.home]: 16, [w.away]: -2 });
  });
});

describe('moving a match', () => {
  const later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  it('needs the organiser to allow it, and the other captain to agree', async () => {
    const no = await night();
    await expect(ties.proposeMove(svc, CAP_H, { fixtureId: no.f, startsAt: later(3) })).rejects.toThrow(/organiser sets the dates/);
    const w = await night({ rules: { moves: true }, startsAt: later(1) });
    const wanted = later(5);
    await expect(ties.proposeMove(svc, STRANGER, { fixtureId: w.f, startsAt: wanted })).rejects.toThrow(/captain/);
    await ties.proposeMove(svc, CAP_H, { fixtureId: w.f, startsAt: wanted });
    expect(await told('move_asked', w.f)).toEqual([CAP_A]);
    await expect(ties.answerMove(svc, CAP_H, { fixtureId: w.f, accept: true })).rejects.toThrow(/other captain/);
    await ties.answerMove(svc, CAP_A, { fixtureId: w.f, accept: true });
    const f = await fixture(w.f);
    expect(new Date(f['starts_at']).toISOString()).toBe(wanted);
    expect(f['move_request']).toBeNull();
    expect(await told('move_agreed', w.f)).toEqual([ORG]);
    await ties.proposeMove(svc, CAP_A, { fixtureId: w.f, startsAt: later(9) });
    await ties.answerMove(svc, CAP_H, { fixtureId: w.f, accept: false });
    expect(await told('move_declined', w.f)).toEqual([CAP_A]);
    expect(new Date((await fixture(w.f))['starts_at']).toISOString()).toBe(wanted);
  });
});
