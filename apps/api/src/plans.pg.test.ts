import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// Places and what needs a plan, on the real database.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HEAD = id(1);
const CLUB = id(20);
const TEAMS = [1, 2, 3, 4, 5, 6, 7].map((n) => id(30 + n));
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const at = (day: string) => ({ now: new Date(`${day}T12:00:00Z`) });
const plans = await import('./plans.js');
const fees = await import('./fees.js');

beforeAll(async () => {
  process.env.TEAM_FEES_FROM = '2027-01-01';
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`insert into auth.users (id, email) values ('${HEAD}','h@x.test'); insert into profiles (id, name) values ('${HEAD}','H') on conflict (id) do nothing;`);
  const [sport] = await q(`select id from sports limit 1`);
  await q(`insert into organisations (id, kind, name, created_by, created_at) values ($1,'club','Hill Club',$2,'2027-02-01')`, [CLUB, HEAD]);
  for (const [i, t] of TEAMS.entries()) await q(`insert into teams (id, name, sport_id, category, created_by, created_at, org_id) values ($1,$2,$3,'recreational',$4,$5,$6)`, [t, `Side ${i}`, sport.id, HEAD, `2027-02-0${i + 1}`, CLUB]);
  await fees.applyFeePaid(svc, { reference: 'CLUB1', payer: HEAD, items: [{ kind: 'organisation', id: CLUB, name: 'Hill Club' }], amount: 1000, currency: 'ZMW' }, at('2027-02-10'));
}, 120_000);
afterAll(() => {
  delete process.env.TEAM_FEES_FROM;
  return db.close();
});

const covered = async () => {
  const map = await fees.teamFees(svc, TEAMS, at('2027-06-01'));
  return TEAMS.map((t) => (map.get(t)!.schoolId ? 1 : 0)).join('');
};

describe('an organisation’s five places', () => {
  it('cover its five longest standing teams, and keep a team that has played', async () => {
    expect(await covered()).toBe('1111100');
    // The seventh is given a place and enters a competition: it keeps it, and the fifth makes way.
    await q(`select take_org_place($1,'2028-02-10',$2,5,false)`, [CLUB, TEAMS[6]]);
    expect(await covered()).toBe('1111001');
    await plans.fixPlaces(svc, [TEAMS[6]!], at('2027-06-01'));
    expect((await q(`select locked from org_places where team_id = $1`, [TEAMS[6]]))[0]!.locked).toBe(true);
  });

  it('never hand out a sixth', async () => {
    for (const t of TEAMS.slice(0, 4)) await plans.fixPlaces(svc, [t], at('2027-06-01'));
    expect((await q(`select take_org_place($1,'2028-02-10',$2,5,true) ok`, [CLUB, TEAMS[5]]))[0]!.ok).toBe(false);
    await plans.fixPlaces(svc, [TEAMS[5]!], at('2027-06-01'));
    expect(await covered()).toBe('1111001');
  });

  it('are what let an organisation run a league', async () => {
    await expect(plans.requireCanRun(svc, CLUB, 'run a league', at('2027-06-01'))).resolves.toBeUndefined();
    await expect(plans.requireCanRun(svc, CLUB, 'run a league', at('2029-06-01'))).rejects.toThrow(/yearly fee/);
    await expect(plans.requireCanRun(svc, null, 'run a league', at('2027-06-01'))).rejects.toThrow(/organisation or a school/);
  });
});

describe('swapping a place', () => {
  it('moves a place from a team that has not played, never from one that has', async () => {
    await q(`insert into org_staff (org_id, user_id, role) values ($1,$2,'director') on conflict do nothing`, [CLUB, HEAD]);
    await q(`delete from org_places`);
    await plans.fixPlaces(svc, [TEAMS[0]!], at('2027-06-01'));
    const swap = (replaceTeamId?: string) => plans.setOrgPlace(svc, HEAD, { orgId: CLUB, teamId: TEAMS[6]!, replaceTeamId }, at('2027-06-01'));
    await expect(swap()).rejects.toThrow(/All 5 places/);
    await expect(swap(TEAMS[0])).rejects.toThrow(/keeps its place/);
    await swap(TEAMS[4]);
    expect(await covered()).toBe('1111001');
    const view = await plans.orgPlaces(svc, HEAD, { orgId: CLUB }, at('2027-06-01'));
    expect([view.used, view.limit]).toEqual([5, 5]);
  });
});

describe('one paid team stays one side', () => {
  it('keeps its name during a competition, and its old names afterwards', async () => {
    const actions = await import('./actions.js');
    const [t] = await q(`select sport_id from teams where id = $1`, [TEAMS[0]]);
    const cup = id(90);
    await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'owner') on conflict do nothing`, [TEAMS[0], HEAD]);
    await q(`insert into competitions (id, organiser_id, sport_id, name, kind, format, status, max_entries, starts_on) values ($1,$2,$3,'Cup','tournament','knockout','registration',16,current_date)`, [cup, HEAD, t!.sport_id]);
    await q(`insert into competition_entries (competition_id, team_id, status) values ($1,$2,'approved')`, [cup, TEAMS[0]]);
    await expect(actions.updateTeam(svc, HEAD, { teamId: TEAMS[0]!, name: 'Another Side' })).rejects.toThrow(/name is fixed/);
    await q(`update competitions set status = 'cancelled' where id = $1`, [cup]);
    await actions.updateTeam(svc, HEAD, { teamId: TEAMS[0]!, name: 'Another Side' });
    expect(await q(`select name from team_former_names where team_id = $1`, [TEAMS[0]])).toEqual([{ name: 'Side 0' }]);
  });

  it('remembers who has had a team after it is deleted, so it buys no new free month', async () => {
    const [t] = await q(`select sport_id from teams where id = $1`, [TEAMS[0]]);
    const gone = id(91);
    await q(`insert into teams (id, name, sport_id, category, created_by) values ($1,'Short Lived',$2,'recreational',$3)`, [gone, t!.sport_id, HEAD]);
    await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'owner') on conflict do nothing`, [gone, HEAD]);
    await q(`delete from teams where id = $1`, [gone]);
    expect(await q(`select 1 from fee_trials where team_id = $1`, [gone])).toHaveLength(1);
  });
});
