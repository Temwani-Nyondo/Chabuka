import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// "Needs you", what old notifications say, and a game's history, all read from the real state of things: do the job
// anywhere and it is off everyone's list.

let db: PGlite;
let svc: never;
vi.mock('./supabase.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./supabase.js')>()), createServiceClient: () => svc }));
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const people = [1, 2, 3, 4, 5].map(id);
const [HOST, HELPER, A, B, FAN] = people as [string, string, string, string, string];
const FOOTBALL = id(40);
let next = 1000;
const newId = () => id(next++);
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const [ny, gh, actions, comps, prompts, admin, un] = await Promise.all([import('./needsYou.js'), import('./gameHistory.js'), import('./actions.js'), import('./competitions.js'), import('./prompts.js'), import('./teamAdmin.js'), import('./untended.js')]);

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`
    insert into auth.users (id, email) values ${people.map((p) => `('${p}', '${p}@x.test')`).join(',')};
    insert into profiles (id, name) values ${people.map((p, i) => `('${p}', 'Person ${i}')`).join(',')} on conflict (id) do update set name = excluded.name;
    delete from sports where lower(name) = 'football';
    insert into sports (id, name) values ('${FOOTBALL}', 'Football');
    insert into user_availability (user_id, day, time_band) select id, 1, 'evening' from profiles;
  `);
}, 120_000);
afterAll(() => db.close());

const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const list = async (who: string) => (await ny.needsYou(svc, who)).items;
const notes = async (who: string, type: string) => (await q('select id from notifications where user_id = $1 and type = $2 order by created_at', [who, type])).map((r) => r['id'] as string);

async function game(startsAt: number, players: string[], extra: { visibility?: string; kind?: string } = {}) {
  const m = newId();
  await q(`insert into matches (id, organiser_id, sport_id, title, starts_at, status, capacity, visibility, kind) values ($1,$2,$3,'Sunday game',$4,'open',10,$5,$6)`, [m, HOST, FOOTBALL, iso(startsAt), extra.visibility ?? 'public', extra.kind ?? 'players']);
  for (const p of players) await q(`insert into match_participants (match_id, user_id, status) values ($1,$2,'joined')`, [m, p]);
  return m;
}
async function team(owner: string, name: string) {
  const t = newId();
  await q('insert into teams (id, name, sport_id, created_by) values ($1,$2,$3,$4)', [t, name, FOOTBALL, owner]);
  await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'owner')`, [t, owner]);
  return t;
}

describe('a hosted game', () => {
  it('asks for the result until there is one, then says so everywhere', async () => {
    const m = await game(Date.now() - 5 * HOUR, [HOST, A]);
    await un.askForResults(svc);
    const [asked] = await notes(HOST, 'game_needs_result');
    expect(await list(HOST)).toMatchObject([{ kind: 'result', target: m, title: 'How did it finish? Sunday game', to: `/games/${m}?result=1` }]);
    expect(await list(A)).toEqual([]);
    expect((await ny.notesNow(svc, HOST, [asked!])).now).toEqual({});

    await actions.reportScore(svc, HOST, { matchId: m, homeScore: 4, awayScore: 6 });
    expect(await list(HOST)).toEqual([]);
    expect((await ny.notesNow(svc, HOST, [asked!])).now[asked!]).toEqual({ line: 'Result: 4–6', done: true });

    // Correcting it: the other player's old "4–6" says what the score is now.
    const [told] = await notes(A, 'game_result');
    expect((await ny.notesNow(svc, A, [told!])).now).toEqual({});
    await actions.reportScore(svc, HOST, { matchId: m, homeScore: 5, awayScore: 6, replace: true });
    expect((await ny.notesNow(svc, A, [told!])).now[told!]?.line).toBe('Now 5–6');
    // Somebody else's notification says nothing.
    expect((await ny.notesNow(svc, B, [told!])).now).toEqual({});

    const forHost = await gh.gameHistory(svc, HOST, 'match', m);
    expect(forHost.lines.map((l) => [l.who, l.what])).toEqual([['You', 'Result entered: 4–6'], ['You', 'Result corrected from 4–6 to 5–6']]);
    expect((await gh.gameHistory(svc, FAN, 'match', m)).lines[0]!.who).toBe('The host');
  });

  it('nobody else came: no question. A friendly between teams is asked about', async () => {
    await q('delete from matches');
    await game(Date.now() - 5 * HOUR, [HOST]);
    const friendly = await game(Date.now() - 5 * HOUR, [], { kind: 'team-vs-team' });
    expect((await list(HOST)).map((i) => i.target)).toEqual([friendly]);
    await un.askForResults(svc);
    expect((await q(`select payload->>'matchId' m from notifications where type = 'game_needs_result' and payload->>'matchId' = $1`, [friendly])).length).toBe(1);
  });

  it('a score taken from the scoreboard asks to be checked, and a cleared reminder stays cleared', async () => {
    await q('delete from matches');
    const m = await game(Date.now() - 200 * HOUR, [HOST, A]);
    await q(`update matches set status = 'finished', home_score = 1, away_score = 2, result_source = 'auto', result_confirmed = false where id = $1`, [m]);
    const [item] = await list(HOST);
    expect(item).toMatchObject({ title: 'Is this right? Sunday game: 1–2', cta: 'Check' });
    await prompts.dismissPrompt(svc, HOST, { kind: item!.kind, targetId: item!.target });
    expect(await list(HOST)).toEqual([]);
  });

  it("a private game's history is for the people in it", async () => {
    await q('delete from matches');
    const m = await game(Date.now() - 5 * HOUR, [HOST, A], { visibility: 'private' });
    await actions.reportScore(svc, HOST, { matchId: m, homeScore: 1, awayScore: 0 });
    expect((await gh.gameHistory(svc, A, 'match', m)).lines).toHaveLength(1);
    await expect(gh.gameHistory(svc, FAN, 'match', m)).rejects.toThrow(/not found/);
  });
});

describe('a league', () => {
  it('everyone who runs it sees what is missing, and one of them doing it clears it for all', async () => {
    await q('delete from matches');
    const [home, away] = [await team(A, 'Lions'), await team(B, 'Eagles')];
    const [org, c, f1, f2] = [newId(), newId(), newId(), newId()];
    await q(`insert into organisations (id, kind, name, created_by) values ($1,'club','Sunday club',$2)`, [org, HOST]);
    await q(`insert into org_staff (org_id, user_id, role) values ($1,$2,'admin')`, [org, HELPER]);
    await q(`insert into competitions (id, name, kind, sport_id, organiser_id, org_id, status, starts_on) values ($1,'Sunday League','league',$2,$3,$4,'live','2026-12-01')`, [c, FOOTBALL, HOST, org]);
    for (const t of [home, away]) await q(`insert into competition_entries (competition_id, team_id, status) values ($1,$2,'approved')`, [c, t]);
    for (const [f, h] of [[f1, 5], [f2, 30]] as const) await q(`insert into fixtures (id, competition_id, home_team_id, away_team_id, starts_at, status) values ($1,$2,$3,$4,$5,'scheduled')`, [f, c, home, away, iso(Date.now() - h * HOUR)]);

    for (const who of [HOST, HELPER]) expect(await list(who)).toMatchObject([{ kind: 'result', title: '2 results missing in Sunday League' }]);
    await comps.reportResult(svc, HELPER, { fixtureId: f1, homeScore: 2, awayScore: 1 } as never);
    const [left] = await list(HOST);
    expect(left).toMatchObject({ title: '1 result missing in Sunday League', to: `/competitions/${c}?tab=fixtures&result=${f2}` });

    // The home captain reports: the away captain is asked, the organiser is not, until they disagree.
    await comps.reportResult(svc, A, { fixtureId: f2, homeScore: 3, awayScore: 0 } as never);
    expect(await list(HOST)).toEqual([]);
    expect(await list(B)).toMatchObject([{ kind: 'confirm', title: 'Confirm the result: Lions 3–0 Eagles' }]);
    await comps.reportResult(svc, B, { fixtureId: f2, homeScore: 3, awayScore: 3 } as never);
    expect(await list(B)).toEqual([]);
    expect(await list(HELPER)).toMatchObject([{ kind: 'dispute', to: `/competitions/${c}?tab=fixtures&result=${f2}` }]);
    const [asked] = await notes(B, 'result_to_confirm');
    expect((await ny.notesNow(svc, B, [asked!])).now[asked!]).toMatchObject({ done: false });
    expect((await gh.gameHistory(svc, FAN, 'fixture', f2)).lines.map((l) => [l.who, l.what])).toEqual([['The home captain', 'Reported 3–0'], ['The away captain', 'Disputed: 3–3 against 3–0']]);

    // An unclaimed opponent can't confirm anything, so the organiser is asked instead.
    await q(`update fixtures set status = 'scheduled' where id = $1`, [f2]);
    await q('delete from team_members where team_id = $1', [away]);
    expect(await list(HOST)).toMatchObject([{ kind: 'confirm', title: '1 reported result to confirm in Sunday League' }]);
  });
});

describe('a team', () => {
  it('its captains see who asked to join until one of them answers', async () => {
    const t = await team(A, 'Tigers');
    await q(`update teams set join_policy = 'request' where id = $1`, [t]);
    await admin.requestJoinTeam(svc, FAN, { teamId: t });
    expect(await list(A)).toMatchObject([{ kind: 'join', title: '1 person asked to join Tigers', to: `/teams/${t}?tab=admin` }]);
    const [asked] = await notes(A, 'team_join_request');
    const [r] = await q('select id from team_join_requests where team_id = $1', [t]);
    await admin.respondJoinRequest(svc, A, { requestId: r!['id'], decision: 'accept' });
    expect(await list(A)).toEqual([]);
    expect((await ny.notesNow(svc, A, [asked!])).now[asked!]).toEqual({ line: 'They were let in', done: true });
  });
});
