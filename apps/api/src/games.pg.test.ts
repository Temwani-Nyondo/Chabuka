import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// Whole stories on a real Postgres with every migration applied: a game, its scoreboard, its result, its series, the
// draw it feeds and the ratings it moves, changed the way the app changes them.

let db: PGlite;
let svc: never;
vi.mock('./supabase.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./supabase.js')>()), createServiceClient: () => svc }));
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HOST = id(1);
const [P1, P2, P3] = [id(2), id(3), id(4)];
const FOOTBALL = id(40);
const POOL = id(41);
let next = 1000;
const newId = () => id(next++);
const HOUR = 3_600_000;

const [un, wa, games, actions, sb, comps, pool, lc] = await Promise.all([import('./untended.js'), import('./waitapp.js'), import('./games.js'), import('./actions.js'), import('./scoreboard.js'), import('./competitions.js'), import('./pool.js'), import('./lifecycle.js')]);

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  const people = [HOST, P1, P2, P3];
  await db.exec(`
    insert into auth.users (id, email) values ${people.map((p) => `('${p}', '${p}@x.test')`).join(',')};
    insert into profiles (id, name) values ${people.map((p, i) => `('${p}', 'Person ${i}')`).join(',')} on conflict (id) do update set name = excluded.name;
    delete from sports where lower(name) in ('football', 'pool');
    insert into sports (id, name) values ('${FOOTBALL}', 'Football'), ('${POOL}', 'Pool');
  `);
}, 120_000);
afterAll(() => db.close());
afterEach(() => vi.useRealTimers());

const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const one = async (table: string, rowId: string) => (await q(`select to_jsonb(t) r from ${table} t where id = $1`, [rowId]))[0]!['r'] as Record<string, any>;
const told = async (type: string, match: string) => (await q(`select user_id from notifications where type = $1 and payload->>'matchId' = $2`, [type, match])).map((r) => r['user_id']);
const at = (ms: number) => vi.setSystemTime(new Date(ms));
const clock = () => vi.useFakeTimers({ toFake: ['Date'] });

async function newMatch(startsAt: number, players: string[] = [HOST, P1], extra: Record<string, unknown> = {}) {
  const m = newId();
  await q(`insert into matches (id, organiser_id, sport_id, title, starts_at, status, capacity, series_id, series_date) values ($1,$2,$3,'Test',$4,'open',$5,$6,$7)`, [m, HOST, FOOTBALL, new Date(startsAt).toISOString(), 'capacity' in extra ? extra['capacity'] : 10, extra['series_id'] ?? null, extra['series_date'] ?? null]);
  for (const p of players) await q(`insert into match_participants (match_id, user_id, status) values ($1,$2,'joined')`, [m, p]);
  return m;
}
const tap = (type: string, when: number, extra: Record<string, unknown> = {}) => ({ clientId: crypto.randomUUID(), type, at: when, ...extra });
async function boardWith(m: string, start: number, home: number, away: number) {
  const b = await sb.createScoreboard(svc, HOST, { matchId: m, officialId: HOST });
  const players = await q('select id, side from scoreboard_players where scoreboard_id = $1', [b.id]);
  const scorer = (side: string) => players.find((p) => p['side'] === side)!['id'];
  let t = start;
  const evs = [tap('period_start', t)];
  for (let i = 0; i < home; i += 1) evs.push(tap('goal', (t += 60_000), { side: 'home', playerId: scorer('home') }));
  for (let i = 0; i < away; i += 1) evs.push(tap('goal', (t += 60_000), { side: 'away', playerId: scorer('away') }));
  const r = await sb.addScoreboardEvents(svc, HOST, b.id, evs, t);
  expect(r.error).toBeNull();
  return { ...b, last: t, scorer };
}

describe('a run with no limit', () => {
  it('takes everyone who asks and is never full', async () => {
    const m = await newMatch(Date.now() + 48 * HOUR, [HOST], { capacity: null });
    for (const p of [P1, P2, P3]) await games.takePlace(svc, p, m);
    expect((await one('matches', m))['status']).toBe('open');
    await games.leavePlace(svc, P1, m);
    expect((await one('matches', m))['status']).toBe('open');
  });
});

describe('the forgotten scoreboard', () => {
  const start = Date.UTC(2026, 11, 20, 14, 0);

  it('left on a timeout for days: the typed result stands and the old scoreboard can never change it', async () => {
    clock();
    at(start);
    const m = await newMatch(start);
    const b = await boardWith(m, start, 4, 6);
    at(b.last);
    await sb.addScoreboardEvents(svc, HOST, b.id, [tap('timeout', b.last + 1000, { side: 'home' })], b.last + 1000);

    // Five days later nothing can be tapped onto it, and it can't be resumed.
    at(start + 5 * 24 * HOUR);
    const late = await sb.addScoreboardEvents(svc, HOST, b.id, [tap('clock_resume', Date.now())]);
    expect(late.error?.message).toMatch(/too long ago/);
    expect(late.care).toBe('stopped');
    await expect(sb.continueScoreboard(svc, HOST, b.id)).rejects.toThrow(/too long ago/);
    await expect(sb.undoLastEvent(svc, HOST, b.id)).rejects.toThrow(/Nobody has scored/);

    // Typing a different score says what the scoreboard has first, then replaces it on purpose.
    await expect(actions.reportScore(svc, HOST, { matchId: m, homeScore: 7, awayScore: 5 })).rejects.toThrow(/says 4-6/);
    await actions.reportScore(svc, HOST, { matchId: m, homeScore: 7, awayScore: 5, endBoard: true });
    expect(await one('matches', m)).toMatchObject({ status: 'finished', home_score: 7, away_score: 5, result_source: 'manual' });
    expect(await one('scoreboards', b.id)).toMatchObject({ status: 'ended', closed_reason: 'manual_result' });

    // The old scoreboard is over in every way there is.
    await expect(sb.finishScoreboard(svc, HOST, b.id)).rejects.toThrow(/entered by hand/);
    await expect(sb.continueScoreboard(svc, HOST, b.id)).rejects.toThrow(/entered by hand/);
    await expect(sb.undoLastEvent(svc, HOST, b.id)).rejects.toThrow(/entered by hand/);
    const after = await sb.addScoreboardEvents(svc, HOST, b.id, [tap('goal', Date.now(), { side: 'away', playerId: b.scorer('away') })]);
    expect(after.late?.result).toEqual({ home: 7, away: 5, confirmed: true });
    expect(await one('matches', m)).toMatchObject({ home_score: 7, away_score: 5 });
    const page = await sb.getPublicScoreboard(svc, b.shareCode);
    expect(page.board).toMatchObject({ care: 'closed', result: { home: 7, away: 5 } });
    // The other player heard the result once.
    expect(await told('game_result', m)).toEqual([P1]);
  });

  it('a break of a few hours can be continued, and the hours away are not played time', async () => {
    clock();
    at(start);
    const m = await newMatch(start);
    const b = await boardWith(m, start, 1, 0);
    at(b.last + 4 * HOUR);
    expect((await sb.addScoreboardEvents(svc, HOST, b.id, [tap('goal', Date.now(), { side: 'home', playerId: b.scorer('home') })])).error?.message).toMatch(/Continue the game first/);
    expect(await sb.continueScoreboard(svc, HOST, b.id)).toEqual({ status: 'paused', care: 'open' });
    const pause = (await q(`select at from scoreboard_events where scoreboard_id = $1 and type = 'clock_pause'`, [b.id]))[0]!;
    expect(Number(pause['at'])).toBe(b.last);
    expect((await sb.addScoreboardEvents(svc, HOST, b.id, [tap('clock_resume', Date.now()), tap('goal', Date.now(), { side: 'home', playerId: b.scorer('home') })])).score).toEqual({ home: 2, away: 0 });
  });

  it('two scorers tapping at the same moment both count', async () => {
    clock();
    at(start);
    const m = await newMatch(start);
    const b = await boardWith(m, start, 0, 0);
    at(b.last + 60_000);
    await Promise.all(Array.from({ length: 6 }, (_, i) => sb.addScoreboardEvents(svc, HOST, b.id, [tap('goal', Date.now(), { side: i % 2 ? 'home' : 'away', playerId: b.scorer(i % 2 ? 'home' : 'away') })])));
    expect(await one('scoreboards', b.id)).toMatchObject({ home_score: 3, away_score: 3, last_seq: 7 });
  });

  it('a result typed while a goal is being tapped never leaves the two disagreeing', async () => {
    clock();
    at(start);
    const m = await newMatch(start);
    const b = await boardWith(m, start, 1, 1);
    at(b.last + 60_000);
    await Promise.allSettled([
      actions.reportScore(svc, HOST, { matchId: m, homeScore: 5, awayScore: 1, endBoard: true }),
      sb.addScoreboardEvents(svc, HOST, b.id, [tap('goal', Date.now(), { side: 'home', playerId: b.scorer('home') })]),
    ]);
    expect(await one('matches', m)).toMatchObject({ status: 'finished', home_score: 5, away_score: 1 });
    expect(await one('scoreboards', b.id)).toMatchObject({ closed_reason: 'manual_result' });
  });
});

describe('correcting, withdrawing and calling off', () => {
  const start = Date.UTC(2026, 11, 21, 14, 0);

  it('a result is never silently replaced, and withdrawing it takes back the player records', async () => {
    clock();
    at(start + 2 * HOUR);
    const m = await newMatch(start);
    await actions.reportScore(svc, HOST, { matchId: m, homeScore: 3, awayScore: 2 });
    expect((await q('select count(*)::int n from player_stats where source_id = $1', [m]))[0]!['n']).toBe(2);
    await expect(actions.reportScore(svc, HOST, { matchId: m, homeScore: 9, awayScore: 0 })).rejects.toThrow(/already has a result: 3-2/);
    // The clock is frozen: move it on, or both history rows carry the same time and come back in either order.
    at(start + 2 * HOUR + 1000);
    await actions.reportScore(svc, HOST, { matchId: m, homeScore: 9, awayScore: 0, replace: true });
    const history = await q(`select type, data from lifecycle_events where entity_id = $1 order by created_at`, [m]);
    expect(history.map((h) => h['type'])).toEqual(['finish', 'correct']);
    expect(history[1]!['data']).toMatchObject({ oldHome: 3, oldAway: 2, home: 9, away: 0 });
    await actions.updateMatch(svc, HOST, { matchId: m, status: 'open' });
    expect(await one('matches', m)).toMatchObject({ status: 'open', home_score: null });
    expect((await q('select count(*)::int n from player_stats where source_id = $1', [m]))[0]!['n']).toBe(0);
  });

  it('cancelling closes the scoreboard with the game, and nothing brings either back', async () => {
    clock();
    at(start);
    const m = await newMatch(start);
    const b = await boardWith(m, start, 1, 0);
    await actions.updateMatch(svc, HOST, { matchId: m, status: 'cancelled' });
    expect(await one('scoreboards', b.id)).toMatchObject({ status: 'ended', closed_reason: 'cancelled' });
    await expect(sb.finishScoreboard(svc, HOST, b.id)).rejects.toThrow(/called off/);
    await expect(actions.reportScore(svc, HOST, { matchId: m, homeScore: 1, awayScore: 0 })).rejects.toThrow(/cancelled/);
  });

  it('undoing the last tap after Finish withdraws the result everywhere', async () => {
    clock();
    at(start);
    const m = await newMatch(start);
    const b = await boardWith(m, start, 2, 1);
    let t = b.last;
    for (const type of ['period_end', 'period_start', 'period_end']) await sb.addScoreboardEvents(svc, HOST, b.id, [tap(type, (t += 60_000))], t);
    at(t);
    await sb.finishScoreboard(svc, HOST, b.id);
    expect(await one('matches', m)).toMatchObject({ status: 'finished', home_score: 2, result_source: 'scoreboard' });
    await expect(sb.finishScoreboard(svc, HOST, b.id)).rejects.toThrow(/already in/);
    await sb.undoLastEvent(svc, HOST, b.id);
    expect(await one('matches', m)).toMatchObject({ status: 'open', home_score: null });
    expect(await one('scoreboards', b.id)).toMatchObject({ closed_reason: null, result_posted: false, status: 'live' });
  });
});

describe('places', () => {
  it('the last place goes to one person, and a drop-out opens the game again', async () => {
    const m = await newMatch(Date.now() + 24 * HOUR, [HOST], { capacity: 2 });
    const out = await Promise.allSettled([P1, P2, P3].map((p) => actions.joinMatch(svc, p, m)));
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect((await one('matches', m))['status']).toBe('full');
    const winner = [P1, P2, P3][out.findIndex((o) => o.status === 'fulfilled')]!;
    await actions.withdrawMatch(svc, winner, m);
    expect((await one('matches', m))['status']).toBe('open');
    expect(await told('player_joined', m)).toEqual([HOST]);
    expect(await told('player_left', m)).toEqual([HOST]);
  });
});

describe('weekly series', () => {
  it('moving or skipping a week never makes a second game for it, and ending can call off what is left', async () => {
    const day = new Date(Date.now() + 26 * HOUR);
    const { seriesId, matchIds } = await comps.createSeries(svc, HOST, { sportId: FOOTBALL, title: 'Thursday', weekday: day.getUTCDay(), time: '18:00', intervalWeeks: 1, startsOn: new Date().toISOString().slice(0, 10), area: 'Lusaka', capacity: 10, visibility: 'private', level: 'recreational' } as never);
    expect(matchIds).toHaveLength(4);
    const first = await one('matches', matchIds[0]!);
    await actions.updateMatch(svc, HOST, { matchId: matchIds[0]!, startsAt: new Date(new Date(first['starts_at']).getTime() + 24 * HOUR).toISOString() });
    await comps.skipOccurrence(svc, HOST, { matchId: matchIds[1]! });
    await Promise.all([comps.topUpSeries(svc, seriesId), comps.topUpSeries(svc, seriesId)]);
    expect((await q('select count(*)::int n from matches where series_id = $1', [seriesId]))[0]!['n']).toBe(4);
    expect(await comps.endSeries(svc, HOST, seriesId, true)).toEqual({ cancelled: 3, left: 0 });
    expect((await q(`select count(*)::int n from matches where series_id = $1 and status = 'cancelled'`, [seriesId]))[0]!['n']).toBe(4);
    expect(await comps.topUpSeries(svc, seriesId)).toEqual([]);
  });
});

describe('a knockout', () => {
  async function cup(teams: number) {
    const c = newId();
    await q(`insert into competitions (id, organiser_id, sport_id, name, kind, format, status, max_entries, starts_on) values ($1,$2,$3,'Cup','tournament','knockout','registration',16,current_date)`, [c, HOST, FOOTBALL]);
    for (let i = 0; i < teams; i += 1) {
      const t = newId();
      await q(`insert into teams (id, name, sport_id, created_by) values ($1,$2,$3,$4)`, [t, `Team ${i}`, FOOTBALL, HOST]);
      await q(`insert into competition_entries (competition_id, team_id, status) values ($1,$2,'approved')`, [c, t]);
    }
    await comps.generateFixtures(svc, HOST, c);
    return c;
  }
  const list = (c: string) => q('select * from fixtures where competition_id = $1 order by match_no', [c]);

  it('is drawn once, however many times the button is pressed', async () => {
    const c = newId();
    await q(`insert into competitions (id, organiser_id, sport_id, name, kind, format, status, max_entries, starts_on) values ($1,$2,$3,'Cup','tournament','knockout','registration',16,current_date)`, [c, HOST, FOOTBALL]);
    for (let i = 0; i < 4; i += 1) {
      const t = newId();
      await q(`insert into teams (id, name, sport_id, created_by) values ($1,$2,$3,$4)`, [t, `Team ${i}`, FOOTBALL, HOST]);
      await q(`insert into competition_entries (competition_id, team_id, status) values ($1,$2,'approved')`, [c, t]);
    }
    await Promise.allSettled([1, 2, 3].map(() => comps.generateFixtures(svc, HOST, c)));
    expect(await list(c)).toHaveLength(3);
  });

  it('sends winners on, follows a correction, and refuses one once the next match has been played', async () => {
    const c = await cup(4);
    const [a, b, final] = (await list(c)) as [any, any, any];
    const report = (f: any, h: number, w: number, extra = {}) => comps.reportResult(svc, HOST, { fixtureId: f.id, homeScore: h, awayScore: w, ...extra });
    await report(a, 2, 0);
    await report(b, 1, 0);
    expect((await one('fixtures', final.id))['home_team_id']).toBe(a.home_team_id);
    await expect(report(a, 0, 2)).rejects.toThrow(/already has a result/);
    await report(a, 0, 2, { replace: true });
    expect((await one('fixtures', final.id))['home_team_id']).toBe(a.away_team_id);
    await report(final, 3, 1);
    expect((await one('competitions', c))['status']).toBe('finished');
    await expect(report(a, 5, 2, { replace: true })).rejects.toThrow(/already played/);
    // The same winner by another score is only a correction.
    await report(a, 0, 4, { replace: true });
    // Withdrawing the final puts the cup back in play.
    await comps.withdrawResult(svc, HOST, final.id);
    expect((await one('competitions', c))['status']).toBe('live');
    // Team ratings end where a fresh calculation would put them: each result counted once.
    expect((await q('select count(*)::int n from rating_events where source_id = any($1)', [[a.id, b.id, final.id]]))[0]!['n']).toBe(2);
  });

  it('called off, everything inside it closes', async () => {
    const c = await cup(4);
    const [a] = (await list(c)) as [any];
    const b = await sb.createScoreboard(svc, HOST, { fixtureId: a.id, officialId: HOST });
    await sb.addScoreboardEvents(svc, HOST, b.id, [tap('period_start', Date.now())]);
    await comps.cancelCompetition(svc, HOST, c);
    expect((await list(c)).every((f) => f['status'] === 'cancelled')).toBe(true);
    expect(await one('scoreboards', b.id)).toMatchObject({ closed_reason: 'cancelled' });
    await expect(comps.reportResult(svc, HOST, { fixtureId: a.id, homeScore: 1, awayScore: 0 })).rejects.toThrow(/cancelled/);
  });

  it('two last results at once still finish a league', async () => {
    const c = newId();
    await q(`insert into competitions (id, organiser_id, sport_id, name, kind, format, status, max_entries, starts_on) values ($1,$2,$3,'Mini','tournament','round_robin','registration',16,current_date)`, [c, HOST, FOOTBALL]);
    for (let i = 0; i < 4; i += 1) {
      const t = newId();
      await q(`insert into teams (id, name, sport_id, created_by) values ($1,$2,$3,$4)`, [t, `Team ${i}`, FOOTBALL, HOST]);
      await q(`insert into competition_entries (competition_id, team_id, status) values ($1,$2,'approved')`, [c, t]);
    }
    await comps.generateFixtures(svc, HOST, c);
    await Promise.all((await list(c)).map((f) => comps.reportResult(svc, HOST, { fixtureId: f['id'], homeScore: 1, awayScore: 0 })));
    expect((await one('competitions', c))['status']).toBe('finished');
  });
});

describe('pool', () => {
  const ratings = async () => Object.fromEntries((await q('select user_id, rating, played, won from pool_ratings where user_id = any($1)', [[P1, P2]])).map((r) => [r['user_id'], [r['rating'], r['played'], r['won']]]));

  it('confirming twice at once moves the ratings once', async () => {
    const m = (await pool.challengePlayer(svc, P1, { opponentId: P2, raceTo: 3 })).matchId;
    await pool.respondChallenge(svc, P2, { matchId: m, accept: true });
    await pool.reportFrames(svc, P1, { matchId: m, framesA: 3, framesB: 1 });
    await Promise.allSettled([1, 2, 3].map(() => pool.confirmFrames(svc, P2, { matchId: m })));
    const r = await ratings();
    expect(r[P1]!.slice(1)).toEqual([1, 1]);
    expect(r[P2]!.slice(1)).toEqual([1, 0]);
    expect(r[P1]![0] + r[P2]![0]).toBe(2400);
    // Running the follow-ups again changes nothing.
    await q(`update lifecycle_events set settled_at = null, steps_done = '{}', lease_until = null where entity_id = $1`, [m]);
    await lc.settleWaiting(svc);
    expect(await ratings()).toEqual(r);
  });
});

describe('games nobody tends', () => {
  const start = Date.UTC(2026, 10, 20, 14, 0);
  const DAY = 24 * HOUR;

  it('the host is asked once, and after a week the scoreboard decides, still open to correction', async () => {
    clock();
    at(start);
    const scored = await newMatch(start);
    const b = await boardWith(scored, start, 4, 6);
    const [blank, nobody, alone] = [await newMatch(start), await newMatch(start), await newMatch(start, [HOST])];
    await boardWith(nobody, start, 0, 0);

    at(start + HOUR);
    await un.askForResults(svc);
    expect(await told('game_needs_result', scored)).toEqual([]);
    at(start + 5 * HOUR);
    await un.askForResults(svc);
    at(start + 6 * HOUR);
    await un.askForResults(svc);
    expect(await told('game_needs_result', scored)).toEqual([HOST]);
    expect(await told('game_needs_result', blank)).toEqual([HOST]);
    expect(await told('game_needs_result', alone)).toEqual([]);
    expect((await q(`select payload from notifications where type = 'game_needs_result' and payload->>'matchId' = $1`, [scored]))[0]!['payload']).toMatchObject({ home: 4, away: 6 });

    at(start + 6 * DAY);
    expect(await un.closeUntended(svc)).toEqual({ scored: 0, unscored: 0 });
    at(start + 7 * DAY + HOUR);
    await un.tendGames(svc);
    expect(await one('matches', scored)).toMatchObject({ status: 'finished', home_score: 4, away_score: 6, result_source: 'auto', result_confirmed: false });
    expect(await one('scoreboards', b.id)).toMatchObject({ status: 'ended', closed_reason: 'result' });
    for (const m of [blank, nobody, alone]) expect(await one('matches', m)).toMatchObject({ status: 'no_result', home_score: null });
    expect(await un.closeUntended(svc)).toEqual({ scored: 0, unscored: 0 });

    // The host stands by one, and corrects the other.
    await actions.reportScore(svc, HOST, { matchId: scored, homeScore: 4, awayScore: 6 });
    expect(await one('matches', scored)).toMatchObject({ result_confirmed: true });
    await actions.reportScore(svc, HOST, { matchId: blank, homeScore: 2, awayScore: 1 });
    expect(await one('matches', blank)).toMatchObject({ status: 'finished', home_score: 2 });
  });

  it('a draw is never decided by a level scoreboard, and never closed without a result', async () => {
    clock();
    at(start);
    const c = newId();
    await q(`insert into competitions (id, organiser_id, sport_id, name, kind, format, status, max_entries, starts_on) values ($1,$2,$3,'Cup','tournament','knockout','registration',16,'2026-11-20')`, [c, HOST, FOOTBALL]);
    for (let i = 0; i < 4; i += 1) {
      const t = newId();
      await q(`insert into teams (id, name, sport_id, created_by) values ($1,$2,$3,$4)`, [t, `Side ${i}`, FOOTBALL, HOST]);
      await q(`insert into competition_entries (competition_id, team_id, status) values ($1,$2,'approved')`, [c, t]);
    }
    await comps.generateFixtures(svc, HOST, c);
    const [a, z] = (await q('select * from fixtures where competition_id = $1 and home_team_id is not null and away_team_id is not null order by match_no', [c])) as [any, any];
    await q('update fixtures set starts_at = $2 where competition_id = $1 and home_team_id is not null', [c, new Date(start).toISOString()]);
    const run = async (f: any, home: number, away: number) => {
      const b = await sb.createScoreboard(svc, HOST, { fixtureId: f.id, officialId: HOST });
      const evs = [tap('period_start', start), ...Array.from({ length: home }, () => tap('goal', start + 60_000, { side: 'home' })), ...Array.from({ length: away }, () => tap('goal', start + 90_000, { side: 'away' }))];
      expect((await sb.addScoreboardEvents(svc, HOST, b.id, evs, start + 120_000)).error).toBeNull();
    };
    await run(a, 1, 1);
    await run(z, 2, 1);
    at(start + 5 * HOUR);
    await un.askForResults(svc);
    await un.askForResults(svc);
    expect((await q(`select payload from notifications where type = 'game_needs_result' and payload->>'competitionId' = $1`, [c])).map((r) => r['payload']['count'])).toEqual([2]);
    at(start + 8 * DAY);
    await un.tendGames(svc);
    expect(await one('fixtures', a.id)).toMatchObject({ status: 'scheduled', home_score: null });
    expect(await one('fixtures', z.id)).toMatchObject({ status: 'finished', home_score: 2, away_score: 1, result_note: 'From the scoreboard, not confirmed' });
    // The organiser says yes, that was the score: nothing changes but the note.
    await comps.reportResult(svc, HOST, { fixtureId: z.id, homeScore: 2, awayScore: 1 } as never);
    expect(await one('fixtures', z.id)).toMatchObject({ status: 'finished', home_score: 2, away_score: 1, result_note: null });
    expect((await q(`select type from lifecycle_events where entity_id = $1 and type in ('confirm_result','correct')`, [z.id])).map((r) => r['type'])).toEqual(['confirm_result']);
    // The other semi-final was level: the organiser has to say who went through.
    const [lb] = await q('select id from scoreboards where fixture_id = $1', [a.id]);
    await expect(sb.finishScoreboard(svc, HOST, lb!['id'])).rejects.toThrow(/not over yet/);
    await expect(comps.reportResult(svc, HOST, { fixtureId: a.id, homeScore: 1, awayScore: 1, endBoard: true } as never)).rejects.toThrow();
    await comps.reportResult(svc, HOST, { fixtureId: a.id, homeScore: 1, awayScore: 1, winnerTeamId: a.away_team_id, endBoard: true } as never);
    expect(await one('fixtures', a.id)).toMatchObject({ status: 'finished', home_score: 1, away_score: 1, winner_team_id: a.away_team_id });
    // The final ends level on its scoreboard: Finish asks for the winner, then takes it.
    const f = (await q('select * from fixtures where competition_id = $1 and home_team_id is not null and away_team_id is not null and id <> all($2::uuid[])', [c, [a.id, z.id]]))[0]!;
    const fb = await sb.createScoreboard(svc, HOST, { fixtureId: f['id'], officialId: HOST });
    let t = Date.now();
    for (const type of ['period_start', 'period_end', 'period_start', 'period_end']) expect((await sb.addScoreboardEvents(svc, HOST, fb.id, [tap(type, (t += 60_000))], t)).error).toBeNull();
    at(t);
    await expect(sb.finishScoreboard(svc, HOST, fb.id)).rejects.toThrow();
    await sb.finishScoreboard(svc, HOST, fb.id, { winnerSide: 'away' });
    expect(await one('fixtures', f['id'])).toMatchObject({ status: 'finished', home_score: 0, away_score: 0, winner_team_id: f['away_team_id'] });
    expect(await one('competitions', c)).toMatchObject({ status: 'finished' });
    expect((await q(`select count(*)::int n from fixtures where competition_id = $1 and home_team_id = $2 or away_team_id = $2`, [c, z.home_team_id]))[0]!['n']).toBeGreaterThan(1);
  });
});

describe('ticketed games', () => {
  it('a buyer always gets a place, a refund frees it, and calling the event off closes the game', async () => {
    const start = Math.round(Date.now() / 1000) * 1000 + 48 * HOUR;
    const m = await newMatch(start, [HOST, P1], { capacity: 2 });
    await q(`insert into match_ticketing (match_id, waitapp_event_id, checkout_url, currency) values ($1,'ev','https://x.test','ZMW')`, [m]);
    await expect(actions.joinMatch(svc, P2, m)).rejects.toThrow(/Buy a ticket/);
    const sale = { matchId: m, paymentId: 'p1', ticketIds: ['t1', 't2'], tierName: null, buyerEmail: 'p2@x.test', ref: `chabuka:${P2}` };
    await wa.applyTicketsIssued(svc, sale);
    await wa.applyTicketsIssued(svc, sale);
    const seat = async () => (await q('select status from match_participants where match_id = $1 and user_id = $2', [m, P2]))[0]!['status'];
    expect(await seat()).toBe('joined');
    await wa.setTicketStatus(svc, m, ['t1'], 'refunded');
    expect(await seat()).toBe('joined');
    await wa.setTicketStatus(svc, m, ['t2'], 'refunded');
    await wa.setTicketStatus(svc, m, ['t2'], 'refunded');
    expect(await seat()).toBe('withdrawn');
    expect(await told('ticket_refunded', m)).toEqual([P2]);
    const later = new Date(start + 72 * HOUR).toISOString();
    await games.followTicketing(svc, m, { startsAt: later, refundChoiceDeadline: null });
    await games.followTicketing(svc, m, { startsAt: later, refundChoiceDeadline: null });
    expect(new Date((await one('matches', m))['starts_at']).toISOString()).toBe(later);
    expect(await told('game_postponed', m)).toHaveLength(2);
    await games.followTicketing(svc, m, { cancelled: 'Rain' });
    await games.followTicketing(svc, m, { cancelled: 'Rain' });
    expect((await one('matches', m))['status']).toBe('cancelled');
    expect(await told('game_cancelled', m)).toHaveLength(2);
  });
});

describe('when something breaks half-way', () => {
  it('the result is whole, and what follows is finished by the hourly job, once', async () => {
    const m = await newMatch(Date.now() - 2 * HOUR);
    // The database refuses the player records this once.
    await db.exec(`create function boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$; create trigger boom_trg before insert on player_stats for each row execute function boom();`);
    await actions.reportScore(svc, HOST, { matchId: m, homeScore: 1, awayScore: 0 });
    expect(await one('matches', m)).toMatchObject({ status: 'finished', home_score: 1 });
    await db.exec('drop trigger boom_trg on player_stats; drop function boom();');
    expect((await q('select settled_at from lifecycle_events where entity_id = $1', [m]))[0]!['settled_at']).toBeNull();
    await lc.settleWaiting(svc);
    expect((await q('select count(*)::int n from player_stats where source_id = $1', [m]))[0]!['n']).toBe(2);
    expect(await told('game_result', m)).toEqual([P1]);
  });
});
