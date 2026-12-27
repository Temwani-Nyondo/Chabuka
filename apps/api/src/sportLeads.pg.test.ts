import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// Sport leads and the director, on the real database: a lead runs their own sport and no other.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [HEAD, LEAD, OTHER] = [id(1), id(2), id(3)] as const;
const SCHOOL = id(20);
const [NETBALL_TEAM, FOOTBALL_TEAM] = [id(31), id(32)] as const;
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const orgs = await import('./orgs.js');
const { runsTeamForOrg } = await import('./sportLeads.js');
let netball = '';
let football = '';

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`insert into auth.users (id, email) values ('${HEAD}', 'h@x.test'), ('${LEAD}', 'l@x.test'), ('${OTHER}', 'o@x.test');
    insert into profiles (id, name) values ('${HEAD}', 'Head'), ('${LEAD}', 'Lead'), ('${OTHER}', 'Other') on conflict (id) do update set name = excluded.name;`);
  const sports = await q(`select id from sports order by name limit 2`);
  [netball, football] = [sports[0]!.id, sports[1]!.id];
  await q(`insert into organisations (id, kind, name, created_by, review_status) values ($1,'school','Hill School',$2,'approved')`, [SCHOOL, HEAD]);
  await q(`insert into org_staff (org_id, user_id, role) values ($1,$2,'director'), ($1,$3,'coach') on conflict (org_id, user_id) do update set role = excluded.role`, [SCHOOL, HEAD, LEAD]);
  for (const [team, sport] of [[NETBALL_TEAM, netball], [FOOTBALL_TEAM, football]] as const) {
    await q(`insert into teams (id, name, sport_id, created_by, org_id) values ($1,'Side',$2,$3,$4)`, [team, sport, HEAD, SCHOOL]);
  }
}, 120_000);
afterAll(() => db.close());

describe('a sport lead', () => {
  it('is made by the director from a coach, and by nobody else', async () => {
    await expect(orgs.setSportLead(svc, LEAD, { orgId: SCHOOL, staffUserId: LEAD, sportIds: [netball] })).rejects.toMatchObject({ status: 403 });
    await expect(orgs.setSportLead(svc, HEAD, { orgId: SCHOOL, staffUserId: HEAD, sportIds: [netball] })).rejects.toMatchObject({ status: 409 });
    expect(await orgs.setSportLead(svc, HEAD, { orgId: SCHOOL, staffUserId: LEAD, sportIds: [netball] })).toEqual({ role: 'lead' });
  });

  it('runs their own sport and no other, and sees no birth dates or parent links', async () => {
    expect(await runsTeamForOrg(svc, NETBALL_TEAM, LEAD)).toBe(true);
    expect(await runsTeamForOrg(svc, FOOTBALL_TEAM, LEAD)).toBe(false);
    const view = await orgs.orgView(svc, LEAD, SCHOOL);
    expect(view.teams.map((t) => t.id)).toEqual([NETBALL_TEAM]);
    expect(view.players.every((p) => p.birthDate === null && p.claimUrl === null)).toBe(true);
    await expect(orgs.setSquad(svc, LEAD, { teamId: FOOTBALL_TEAM, add: [] })).rejects.toMatchObject({ status: 403 });
  });

  it('leaves the director running every team, and a stranger none', async () => {
    expect(await runsTeamForOrg(svc, FOOTBALL_TEAM, HEAD)).toBe(true);
    expect(await runsTeamForOrg(svc, FOOTBALL_TEAM, OTHER)).toBe(false);
  });

  it('goes back to being a coach when their sports are taken away', async () => {
    expect(await orgs.setSportLead(svc, HEAD, { orgId: SCHOOL, staffUserId: LEAD, sportIds: [] })).toEqual({ role: 'coach' });
    expect(await runsTeamForOrg(svc, NETBALL_TEAM, LEAD)).toBe(false);
  });
});
