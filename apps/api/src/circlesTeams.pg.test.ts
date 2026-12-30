import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// What circles may do, and teams joining and leaving an organisation, on the real database.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BOSS = id(1); // runs the club
const CAP = id(2); // owns a team of their own
const KID = id(3);
const CLUB = id(20);
const CIRCLE = id(21);
const PAID = id(31);
const UNPAID = id(32);
const JUNIORS = id(33);
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const orgTeams = await import('./orgTeams.js');
const circles = await import('./circles.js');
const fees = await import('./fees.js');

beforeAll(async () => {
  process.env.TEAM_FEES_FROM = '2026-01-01';
  db = await pgWorld();
  svc = pgClient(db) as never;
  for (const [u, n] of [[BOSS, 'Boss'], [CAP, 'Cap'], [KID, 'Kid']] as const) {
    await db.exec(`insert into auth.users (id, email) values ('${u}','${n}@x.test'); insert into profiles (id, name) values ('${u}','${n}') on conflict (id) do nothing;`);
  }
  await q(`update profiles set birth_date = '2015-01-01' where id = $1`, [KID]);
  const [sport] = await q(`select id from sports limit 1`);
  await q(`insert into organisations (id, kind, name, created_by, review_status) values ($1,'club','Hill Club',$2,'approved')`, [CLUB, BOSS]);
  await q(`insert into org_staff (org_id, user_id, role) values ($1,$2,'director') on conflict do nothing`, [CLUB, BOSS]);
  for (const [t, n] of [[PAID, 'Paid side'], [UNPAID, 'Unpaid side'], [JUNIORS, 'Juniors']] as const) {
    await q(`insert into teams (id, name, sport_id, category, created_by, created_at) values ($1,$2,$3,'recreational',$4,'2025-01-01')`, [t, n, sport.id, CAP]);
    await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'owner')`, [t, CAP]);
  }
  await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'player')`, [JUNIORS, KID]);
  await q(`update teams set org_id = $2, category_label = 'U12' where id = $1`, [JUNIORS, CLUB]);
  await q(`insert into circles (id, name, sport_id, created_by) values ($1,'Sunday League Friends',$2,$3)`, [CIRCLE, sport.id, CAP]);
  await fees.applyFeePaid(svc, { reference: 'T1', payer: CAP, items: [{ kind: 'team', id: PAID, name: 'Paid side' }], amount: 100, currency: 'ZMW' });
}, 120_000);
afterAll(() => {
  delete process.env.TEAM_FEES_FROM;
  return db.close();
});

describe('a team joining an organisation', () => {
  it('needs its own fee paid and both sides', async () => {
    await expect(orgTeams.askOrgTeam(svc, CAP, { orgId: CLUB, teamId: UNPAID })).rejects.toThrow(/fee is paid/);
    expect(await orgTeams.askOrgTeam(svc, CAP, { orgId: CLUB, teamId: PAID })).toEqual({ state: 'asked' });
    expect((await q(`select org_id from teams where id = $1`, [PAID]))[0]!.org_id).toBeNull();
    expect(await orgTeams.askOrgTeam(svc, BOSS, { orgId: CLUB, teamId: PAID })).toEqual({ state: 'joined' });
  });

  it('keeps its own date and takes no place', async () => {
    const fee = (await fees.teamFees(svc, [PAID])).get(PAID)!;
    expect(fee.state).toBe('paid');
    expect(fee.schoolId).toBeNull();
  });

  it('has thirty days after leaving, then pays for itself', async () => {
    await q(`update fee_accounts set paid_until = '2026-02-01' where team_id = $1`, [PAID]);
    await orgTeams.leaveOrganisation(svc, CAP, { teamId: PAID });
    const day = (n: number) => ({ now: new Date(Date.now() + n * 86_400_000) });
    expect((await fees.teamFees(svc, [PAID], day(29))).get(PAID)!.active).toBe(true);
    expect((await fees.teamFees(svc, [PAID], day(32))).get(PAID)!.active).toBe(false);
  });
});

describe('circles', () => {
  it('keep a club’s under-18 side out', async () => {
    await q(`insert into circle_members (circle_id, user_id) values ($1,$2)`, [CIRCLE, CAP]);
    await expect(circles.joinCircleAsTeam(svc, CAP, { circleId: CIRCLE, teamId: JUNIORS })).rejects.toThrow(/adults/);
  });

  it('let only their own teams take a challenge made in them', async () => {
    await circles.joinCircleAsTeam(svc, CAP, { circleId: CIRCLE, teamId: PAID });
    await expect(circles.requireCircleTeams(svc, CIRCLE, [PAID])).resolves.toBeUndefined();
    await expect(circles.requireCircleTeams(svc, CIRCLE, [PAID, UNPAID])).rejects.toThrow(/Only teams in Sunday League Friends/);
  });
});

describe('under-18s and teams', () => {
  const roster = () => import('./roster.js');
  it('keeps under-16s out of adult sides, and lets only a parent add a 16 year old', async () => {
    const { refuseUnlessMayJoin } = await roster();
    await expect(refuseUnlessMayJoin(svc, KID, UNPAID, true)).rejects.toThrow(/Under-16s/);
    await q(`update profiles set birth_date = (current_date - interval '16 years 2 months') where id = $1`, [KID]);
    await expect(refuseUnlessMayJoin(svc, KID, UNPAID, false)).rejects.toThrow(/parent or guardian adds you/);
    await expect(refuseUnlessMayJoin(svc, KID, UNPAID, true)).resolves.toBeUndefined();
    await expect(refuseUnlessMayJoin(svc, KID, JUNIORS, true)).rejects.toThrow(/under-18 team/);
  });
  it('lets an academy with one youth team pay for that team only', async () => {
    const ACADEMY = id(22);
    const [sport] = await q(`select id from sports limit 1`);
    await q(`insert into organisations (id, kind, name, created_by, review_status) values ($1,'academy','Stars Academy',$2,'approved')`, [ACADEMY, BOSS]);
    await q(`insert into teams (id, name, sport_id, category, created_by, org_id) values ($1,'Stars U14',$2,'competitive',$3,$4)`, [id(40), sport.id, BOSS, ACADEMY]);
    expect((await fees.teamFees(svc, [id(40)])).get(id(40))!.schoolId).toBeNull();
  });
});
