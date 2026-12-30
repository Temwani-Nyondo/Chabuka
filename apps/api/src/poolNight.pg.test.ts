import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { rotation } from '@chabuka/shared';
import { pgClient, pgWorld } from './pgTesting.js';

// A pool night, rankings and a season brought over, on a real Postgres with every migration.

let db: PGlite;
let svc: never;
vi.mock('./supabase.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./supabase.js')>()), createServiceClient: () => svc }));
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [ORG, ANN, BEN, KID, OTHER] = [1, 2, 3, 4, 5].map(id) as [string, string, string, string, string];
const POOL = id(41);
let next = 7000;
const newId = () => id(next++);

const [pool, night, ranks, untended, ties, claims, seasons] = await Promise.all([
  import('./pool.js'), import('./poolNight.js'), import('./poolRankings.js'), import('./untended.js'), import('./ties.js'), import('./teamClaims.js'), import('./leagueImport.js'),
]);
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const HOUR = 3_600_000;
const soon = (h = 24) => new Date(Date.now() + h * HOUR).toISOString();

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  const people = [ORG, ANN, BEN, KID, OTHER];
  await db.exec(`
    insert into auth.users (id, email) values ${people.map((p) => `('${p}', '${p}@x.test')`).join(',')};
    insert into profiles (id, name) values ${people.map((p, i) => `('${p}', '${['Olga Org', 'Ann Banda', 'Ben Phiri', 'Kid Mwale', 'Other Zulu'][i]}')`).join(',')} on conflict (id) do update set name = excluded.name;
    update profiles set birth_year = extract(year from now())::int - 12 where id = '${KID}';
    delete from sports where lower(name) = 'pool';
    insert into sports (id, name) values ('${POOL}', 'pool');
  `);
}, 120_000);
afterAll(() => db.close());

async function event(settings: Record<string, unknown> = {}, names: string[] = []) {
  const r = await pool.createPoolEvent(svc, ORG, { name: 'Friday Pool', area: 'Lusaka', settings: { game: '8-ball', play: 'singles', format: 'knockout', raceTo: 3, startsAt: soon(), fieldLimit: 16, adultsOnly: true, ...settings } });
  const c = (r as { competitionId: string }).competitionId;
  if (names.length) await night.addPlayers(svc, ORG, { competitionId: c, players: names.map((name) => ({ name })) });
  return c;
}
const view = (c: string, who: string | null = ORG) => pool.poolView(svc, who, c);
const report = (m: string, a: number, b: number) => pool.reportFrames(svc, ORG, { matchId: m, framesA: a, framesB: b });
/** Plays every open match; side A always wins 3-1. */
async function playOut(c: string) {
  for (;;) {
    const m = (await view(c)).matches.find((x) => x.status === 'scheduled' && x.entryA && x.entryB);
    if (!m) return;
    await report(m.id, 3, 1);
  }
}
const ratingOf = async (u: string, game = '8-ball') => (await q('select rating, played, won from pool_ratings where user_id = $1 and game = $2', [u, game]))[0];

describe('names, cash and the field', () => {
  it('typed names go in, repeats do not, and more than the limit is asked about first', async () => {
    const c = await event({ fieldLimit: 4 }, ['Ann', 'Ben', 'Cy']);
    expect(await night.addPlayers(svc, ORG, { competitionId: c, players: [{ name: 'ann' }] })).toMatchObject({ state: 'unchanged', already: ['ann'] });
    const more = { competitionId: c, players: [{ name: 'Di' }, { name: 'Ed' }] };
    expect(await night.addPlayers(svc, ORG, more)).toMatchObject({ state: 'full', needed: 5 });
    expect((await view(c)).entries).toHaveLength(3);
    await night.addPlayers(svc, ORG, { ...more, makeRoom: true });
    expect(await view(c)).toMatchObject({ settings: { fieldLimit: 5 } });
    await expect(night.addPlayers(svc, OTHER, more)).rejects.toThrow();
  });
  it('cash is a note only the organiser sees', async () => {
    const c = await event({}, ['Ann']);
    const e = (await view(c)).entries[0]!;
    await night.markCash(svc, ORG, { entryId: e.id, paid: true });
    expect((await view(c)).entries[0]).toMatchObject({ paid: 'cash', typed: true });
    const open = (await view(c, null)).entries[0]!;
    expect(open).not.toHaveProperty('paid');
    expect(open).not.toHaveProperty('typed');
    await expect(night.markCash(svc, OTHER, { entryId: e.id, paid: false })).rejects.toThrow();
  });
  it('a page open to anyone shows no child’s full name, and a private one nothing', async () => {
    const c = await event({ adultsOnly: false });
    await pool.enterPool(svc, KID, { competitionId: c, playerName: 'Kid Mwale' });
    expect(JSON.stringify(await view(c, null))).not.toContain('Mwale');
    await q(`update competitions set visibility = 'private' where id = $1`, [c]);
    await expect(view(c, null)).rejects.toThrow(/not found/);
  });
});

describe('starts and matches given to someone', () => {
  it('only the difference counts, and a played match keeps the start it had', async () => {
    const c = await event({}, ['Ann', 'Ben']);
    const [a, b] = (await view(c)).entries;
    await night.setStarts(svc, ORG, { competitionId: c, starts: [{ entryId: a!.id, start: 2 }, { entryId: b!.id, start: 1 }] });
    await expect(night.setStarts(svc, ORG, { competitionId: c, starts: [{ entryId: a!.id, start: 3 }] })).rejects.toThrow(/most someone can start on is 2/);
    await pool.drawPool(svc, ORG, { competitionId: c });
    const m = (await view(c)).matches[0]!;
    expect([m.startA, m.startB].sort()).toEqual([0, 1]);
    const [fa, fb] = m.startA ? [0, 3] : [3, 0];
    await expect(report(m.id, fa, fb)).rejects.toThrow(/starts on 1/);
    await report(m.id, m.startA ? 3 : 1, m.startA ? 1 : 3);
    await night.setStarts(svc, ORG, { competitionId: c, starts: [{ entryId: a!.id, start: 0 }] }).catch(() => undefined);
    expect((await view(c)).matches[0]).toMatchObject({ startA: m.startA, startB: m.startB });
  });
  it('a walkover moves the draw on and leaves ratings alone', async () => {
    const c = await event();
    await pool.enterPool(svc, ANN, { competitionId: c, playerName: 'Ann Banda' });
    await pool.enterPool(svc, BEN, { competitionId: c, playerName: 'Ben Phiri' });
    await pool.drawPool(svc, ORG, { competitionId: c });
    const m = (await view(c)).matches[0]!;
    await pool.awardMatch(svc, ORG, { matchId: m.id, winner: 'a', kind: 'walkover' });
    expect((await view(c))).toMatchObject({ status: 'finished', matches: [{ kind: 'walkover', winner: 'a' }] });
    expect(await ratingOf(ANN)).toBeUndefined();
    await expect(pool.awardMatch(svc, OTHER, { matchId: m.id, winner: 'b', kind: 'walkover' })).rejects.toThrow(/organiser/);
  });
});

describe('late, moved, and again', () => {
  it('a late player meets someone who had no first match', async () => {
    const c = await event({}, ['Ann', 'Ben', 'Cy']);
    await pool.drawPool(svc, ORG, { competitionId: c });
    const { byes } = await night.lateView(svc, ORG, c);
    expect(byes).toHaveLength(1);
    await night.addLate(svc, ORG, { competitionId: c, name: 'Di', place: { kind: 'bye', entryId: byes[0]!.entryId } });
    const v = await view(c);
    expect(v.matches).toHaveLength(3);
    await playOut(c);
    expect((await view(c)).status).toBe('finished');
  });
  it('or takes a no-show’s place, or joins a league with a match against everyone', async () => {
    const c = await event({}, ['Ann', 'Ben']);
    await pool.drawPool(svc, ORG, { competitionId: c });
    const gone = (await night.lateView(svc, ORG, c)).instead[0]!;
    await night.addLate(svc, ORG, { competitionId: c, name: 'Di', place: { kind: 'instead', entryId: gone } });
    const m = (await view(c)).matches[0]!;
    expect([m.a, m.b]).toContain('Di');
    const l = await event({ format: 'round_robin', legs: 2, roundEveryDays: 7 }, ['Ann', 'Ben', 'Cy']);
    await pool.drawPool(svc, ORG, { competitionId: l });
    expect((await view(l)).matches).toHaveLength(6);
    await night.addLate(svc, ORG, { competitionId: l, name: 'Di', place: { kind: 'join', group: null } });
    const ms = (await view(l)).matches;
    expect(ms).toHaveLength(12);
    expect(ms.filter((x) => [x.a, x.b].includes('Di'))).toHaveLength(6);
    // Nobody plays twice in a round, and rounds are a week apart.
    for (const r of new Set(ms.map((x) => x.round))) {
      const names = ms.filter((x) => x.round === r).flatMap((x) => [x.a, x.b]);
      expect(new Set(names).size).toBe(names.length);
    }
    const at = (r: number) => new Date(ms.find((x) => x.round === r)!.startsAt!).getTime();
    expect(at(2) - at(1)).toBe(7 * 24 * HOUR);
  });
  it('a date that went by closes entries, asks once, and moving it opens them again', async () => {
    const c = await event({}, ['Ann']);
    await q(`update competitions set pool_settings = jsonb_set(pool_settings, '{startsAt}', to_jsonb($2::text)), starts_on = current_date - 2 where id = $1`, [c, soon(-48)]);
    expect((await view(c)).wentBy).toBe(true);
    await expect(pool.enterPool(svc, ANN, { competitionId: c, playerName: 'Ann Banda' })).rejects.toThrow(/passed/);
    await untended.askAboutPool(svc);
    await untended.askAboutPool(svc);
    expect(await q(`select 1 from notifications where type = 'pool_went_by' and payload->>'competitionId' = $1`, [c])).toHaveLength(1);
    await night.movePool(svc, ORG, { competitionId: c, startsAt: soon() });
    expect((await view(c)).wentBy).toBe(false);
  });
  it('run it again makes one copy however often it is pressed', async () => {
    const c = await event({}, ['Ann', 'Ben']);
    const body = { competitionId: c, startsAt: soon(8 * 24), invite: true, bringNames: true };
    const [a, b] = await Promise.all([night.runAgain(svc, ORG, body), night.runAgain(svc, ORG, body)]);
    expect(a.competitionId).toBe(b.competitionId);
    expect((await view(a.competitionId)).entries.map((e) => e.name).sort()).toEqual(['Ann', 'Ben']);
  });
});

it('a claimed name brings its results to the account', async () => {
  const c = await event({ game: 'blackball' }, ['Annie', 'Benny']);
  await pool.drawPool(svc, ORG, { competitionId: c });
  await playOut(c);
  const [x, y] = (await view(c)).entries;
  for (const [e, who] of [[x!, ANN], [y!, BEN]] as const) {
    await night.askForName(svc, who, { entryId: e.id });
    await expect(night.answerName(svc, who, { entryId: e.id, yes: true })).rejects.toThrow();
    await night.answerName(svc, ORG, { entryId: e.id, yes: true });
  }
  const [a, b] = [await ratingOf(ANN, 'blackball'), await ratingOf(BEN, 'blackball')];
  expect([a!['played'], b!['played'], a!['rating'] + b!['rating']]).toEqual([1, 1, 2400]);
  // Blackball says nothing about 8-ball.
  expect(await ratingOf(ANN)).toBeUndefined();
  await expect(night.askForName(svc, KID, { entryId: x!.id })).rejects.toThrow(/under 18/);
});

describe('rankings', () => {
  it('adds up finishes over tournaments, by the organiser’s points, for the same name', async () => {
    const [one, two] = [await event({}, ['Ann', 'Ben', 'Cy', 'Di']), await event({}, ['Ann', 'Ben'])];
    for (const c of [one, two]) {
      await pool.drawPool(svc, ORG, { competitionId: c });
      await playOut(c);
    }
    const points = [{ place: 1, points: 10 }, { place: 2, points: 6 }, { place: 3, points: 3 }];
    const { rankingId } = await ranks.saveRanking(svc, ORG, { name: 'Friday ranking', points, best: null, events: [one, two] });
    const v = await ranks.rankingView(svc, null, rankingId);
    expect(v.rows.reduce((n, r) => n + r.total, 0)).toBe(10 + 6 + 3 + 3 + 10 + 6);
    expect(v.rows).toHaveLength(4);
    await ranks.saveRanking(svc, ORG, { id: rankingId, name: 'Friday ranking', points, best: 1, events: [one, two] });
    expect((await ranks.rankingView(svc, null, rankingId)).rows.every((r) => r.results.filter((x) => x.counts).length === 1)).toBe(true);
    await expect(ranks.saveRanking(svc, OTHER, { id: rankingId, name: 'Mine now', points, best: null, events: [] })).rejects.toThrow(/organiser/);
    await expect(ranks.saveRanking(svc, OTHER, { name: 'Not my event', points, best: null, events: [one] })).rejects.toThrow(/you run/);
    expect((await view(one)).rankings).toMatchObject([{ id: rankingId, name: 'Friday ranking' }]);
    const again = await night.runAgain(svc, ORG, { competitionId: one, startsAt: soon(200), invite: false, bringNames: false });
    expect((await ranks.rankingView(svc, ORG, rankingId)).events.map((e) => e.id)).toContain(again.competitionId);
  });
  it('a player’s record is theirs, and a child’s is not shown to strangers', async () => {
    const c = await event({ game: '9-ball' });
    await pool.enterPool(svc, ANN, { competitionId: c, playerName: 'Ann Banda' });
    await pool.enterPool(svc, BEN, { competitionId: c, playerName: 'Ben Phiri' });
    await pool.drawPool(svc, ORG, { competitionId: c });
    await playOut(c);
    const mine = await ranks.playerPool(svc, ANN, ANN);
    if (!mine.visible) throw new Error('hidden from herself');
    expect(mine.ratings.map((r) => r.game)).toContain('9-ball');
    expect(mine.record.opponents.find((o) => o.id === BEN)).toBeTruthy();
    expect(mine.results[0]).toMatchObject({ game: '9-ball', opponent: { id: BEN } });
    expect(await ranks.playerPool(svc, OTHER, KID)).toEqual({ visible: false });
  });
  it('lists one game at a time, and one country, town or club', async () => {
    await q(`insert into pool_ratings (user_id, game, rating, played, won) select unnest($1::uuid[]), 'snooker', 1300, 5, 3`, [[ORG, ANN, BEN]]);
    await q(`update profiles set city = 'Kitwe', country_code = 'ZM' where id = any($1)`, [[ORG, ANN, BEN]]);
    await q(`update profiles set city = 'Ndola' where id = $1`, [BEN]);
    const all = await ranks.poolLeaderboard(svc, ANN, { game: 'snooker' });
    expect(all.players).toHaveLength(3);
    // Two people are too few to name their town.
    expect(all.towns).toEqual([]);
    expect((await ranks.poolLeaderboard(svc, ANN, { game: 'snooker', town: 'Ndola' })).players).toEqual([]);
    expect((await ranks.poolLeaderboard(svc, ANN, { game: 'snooker', country: 'KE' })).players).toEqual([]);
  });
});

/** A league with no teams yet. */
async function league() {
  const c = newId();
  await q(`insert into competitions (id, organiser_id, sport_id, name, kind, format, starts_on, max_entries, status, visibility, area) values ($1,$2,$3,'Chongwe League','league','double_round_robin','2026-01-01',64,'live','public','Chongwe')`, [c, ORG, POOL]);
  return c;
}

describe('a season brought over', () => {
  const season = (competitionId: string) => ({
    competitionId,
    teams: [{ name: 'Lions' }, { name: 'Eagles' }, { name: 'Hawks' }],
    games: [
      { home: 'Lions', away: 'Eagles', homeScore: 14, awayScore: 9, startsAt: '2026-06-13T16:00:00.000Z', round: 1 },
      { home: 'Hawks', away: 'Lions', homeScore: 11, awayScore: 14, startsAt: '2026-06-20T16:00:00.000Z', round: 2 },
      { home: 'Eagles', away: 'Hawks', homeScore: null, awayScore: null, startsAt: soon(100), round: 3 },
    ],
    squads: [{ team: 'Lions', names: ['Joseph B', 'Mary P'] }],
  });
  it('saves teams, games and players once, however often it is sent', async () => {
    const c = await league();
    expect(await seasons.bringSeason(svc, ORG, season(c))).toMatchObject({ teams: 3, games: { added: 3 }, players: 2, notes: [] });
    expect(await seasons.bringSeason(svc, ORG, season(c))).toMatchObject({ teams: 0, games: { added: 0, skipped: 2 }, players: 0 });
    expect(await q('select status from fixtures where competition_id = $1 order by round', [c])).toEqual([{ status: 'finished' }, { status: 'finished' }, { status: 'scheduled' }]);
    await expect(seasons.bringSeason(svc, OTHER, season(await league()))).rejects.toThrow();
    await expect(seasons.bringSeason(svc, ORG, { ...season(c), teams: [], games: [{ home: 'Lions', away: 'Nobody' }] })).rejects.toThrow(/Nobody is not in this league/);
  });
  it('reads a CueScore league, and says so plainly when it can’t', async () => {
    const t = (teamId: number, name: string) => ({ teamId, name });
    const answer = (body: unknown, ok = true) => vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response);
    const feed = { name: 'Big League', owner: { name: 'Pool Assoc' }, matches: [
      { playerA: t(1, 'Lions'), playerB: t(2, 'Eagles'), scoreA: 10, scoreB: 16, matchstatus: 'finished', round: 1, starttime: '2026-06-10T17:56:00Z' },
      { playerA: t(2, 'Eagles'), playerB: t(1, 'Lions'), scoreA: 0, scoreB: 0, matchstatus: 'waiting', round: 2, starttime: '' },
      { playerA: [], playerB: t(1, 'Lions'), scoreA: 0, scoreB: 0, matchstatus: 'waiting', round: 2, starttime: '' },
    ] };
    const link = { link: 'https://cuescore.com/tournament/Big+League/83562223' };
    const get = answer(feed);
    const r = await seasons.readCuescore(link, get);
    expect(get.mock.calls[0]).toMatchObject(['https://api.cuescore.com/tournament/?id=83562223', { redirect: 'error' }]);
    expect(r).toMatchObject({ id: 83562223, owner: 'Pool Assoc', games: [{ home: 'Lions', homeScore: 10, awayScore: 16, round: 1 }, { homeScore: null, startsAt: null }] });
    expect(r.games).toHaveLength(2);
    await expect(seasons.readCuescore({ link: 'https://evil.test/tournament/x/83562223' }, get)).rejects.toThrow(/not a CueScore/);
    await expect(seasons.readCuescore(link, answer({ error: 'x' }))).rejects.toThrow(/no open league/);
    await expect(seasons.readCuescore(link, answer({ hello: 1 }))).rejects.toThrow(/Paste/);
    await expect(seasons.readCuescore(link, answer({ ...feed, matches: [{ playerA: { name: 'A' }, playerB: { name: 'B' } }] }))).rejects.toThrow(/single players/);
  });
});

describe('ratings from team matches', () => {
  async function rated(on: boolean) {
    const c = await league();
    await seasons.bringSeason(svc, ORG, { competitionId: c, teams: [{ name: `Home ${next}` }, { name: `Away ${next}` }], games: [{ home: `Home ${next}`, away: `Away ${next}` }], squads: [{ team: `Home ${next}`, names: ['Ann B'] }, { team: `Away ${next}`, names: ['Ben P'] }] });
    next += 1;
    await ties.setTieTemplate(svc, ORG, { competitionId: c, games: rotation({ size: 1, rounds: 1, raceTo: 3, game: '10-ball' }), rules: { rated: on } });
    const f = (await q('select * from fixtures where competition_id = $1', [c]))[0]!;
    const squad = async (team: string) => (await q('select id from competition_squads where competition_id = $1 and team_id = $2', [c, team]))[0]!['id'] as string;
    const [h, a] = [await squad(f['home_team_id']), await squad(f['away_team_id'])];
    await ties.submitLineup(svc, ORG, { fixtureId: f['id'], side: 'home', places: [h] });
    await ties.submitLineup(svc, ORG, { fixtureId: f['id'], side: 'away', places: [a] });
    await ties.recordTieGame(svc, ORG, { fixtureId: f['id'], gameNo: 1, homeScore: 3, awayScore: 1 });
    for (const [s, u, t] of [[h, ANN, f['home_team_id']], [a, BEN, f['away_team_id']]] as const) {
      await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'player') on conflict do nothing`, [t, u]);
      await claims.linkSquadPlayer(svc, ORG, { squadId: s, userId: u });
    }
    return f['id'] as string;
  }
  it('count only when the organiser says so, once the player has an account, and follow a correction', async () => {
    await rated(false);
    expect(await ratingOf(ANN, '10-ball')).toBeUndefined();
    const f = await rated(true);
    expect(await ratingOf(ANN, '10-ball')).toMatchObject({ played: 1, won: 1 });
    await ties.recordTieGame(svc, ORG, { fixtureId: f, gameNo: 1, homeScore: 0, awayScore: 3 });
    const [a, b] = [await ratingOf(ANN, '10-ball'), await ratingOf(BEN, '10-ball')];
    expect([a!['played'], a!['won'], b!['played'], b!['won'], a!['rating'] + b!['rating']]).toEqual([1, 0, 1, 1, 2400]);
  });
});

it('one old rating becomes one for each game, losing nothing, and running it twice changes nothing', async () => {
  const old = new PGlite();
  await old.exec(`
    create table profiles (id uuid primary key); create table competitions (id uuid primary key); create table fixture_games (id uuid primary key);
    create table pool_matches (id uuid primary key, game text not null);
    create table pool_ratings (user_id uuid primary key references profiles (id), rating integer not null default 1200, played integer not null default 0, won integer not null default 0, updated_at timestamptz not null default now());
    create table pool_rating_events (match_id uuid primary key references pool_matches (id), winner_id uuid not null, loser_id uuid not null, winner_change integer not null, loser_change integer not null, created_at timestamptz not null default now());
    insert into profiles values ('${ANN}'), ('${BEN}'), ('${OTHER}');
    insert into pool_matches values ('${id(1)}', '8-ball'), ('${id(2)}', '8-ball'), ('${id(3)}', 'blackball');
    insert into pool_rating_events values ('${id(1)}', '${ANN}', '${BEN}', 24, -24), ('${id(2)}', '${ANN}', '${BEN}', 22, -22), ('${id(3)}', '${BEN}', '${ANN}', 27, -27);
    -- Ann also won a match before changes were written down (+24).
    insert into pool_ratings (user_id, rating, played, won) values ('${ANN}', 1243, 4, 3), ('${BEN}', 1181, 3, 1), ('${OTHER}', 1176, 1, 0);
  `);
  const sql = readFileSync(new URL('../../../supabase/migrations/20270111000001_pool_rankings.sql', import.meta.url), 'utf8');
  await old.exec(sql);
  await old.exec(sql);
  const rows = (await old.query<Record<string, unknown>>('select user_id, game, rating, played, won from pool_ratings order by user_id, game')).rows;
  expect(rows).toEqual([
    { user_id: ANN, game: '8-ball', rating: 1270, played: 3, won: 3 },
    { user_id: ANN, game: 'blackball', rating: 1173, played: 1, won: 0 },
    { user_id: BEN, game: '8-ball', rating: 1154, played: 2, won: 0 },
    { user_id: BEN, game: 'blackball', rating: 1227, played: 1, won: 1 },
    { user_id: OTHER, game: '8-ball', rating: 1176, played: 1, won: 0 },
  ]);
  await old.close();
}, 60_000);
