import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// Houses and grades against the real database: one group per set at a time, moving up a year, and who may change them.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [DIRECTOR, COACH, OUTSIDER, P1, P2] = [id(1), id(2), id(3), id(4), id(5)] as const;
const ORG = id(10);
const NOW = new Date('2027-01-11T08:00:00Z');
const NEXT_YEAR = new Date('2028-01-10T08:00:00Z');

const G = await import('./orgGroups.js');
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  const people = [DIRECTOR, COACH, OUTSIDER, P1, P2];
  await db.exec(`
    insert into auth.users (id, email) values ${people.map((p, i) => `('${p}', 'u${i}@x.test')`).join(',')};
    insert into profiles (id, name) values ${people.map((p, i) => `('${p}', 'Person ${i}')`).join(',')} on conflict (id) do update set name = excluded.name;
  `);
  await q(`insert into organisations (id, kind, name, created_by) values ($1,'school','Kabulonga Primary',$2)`, [ORG, DIRECTOR]);
  await q(`insert into org_staff (org_id, user_id, role) values ($1,$2,'director'), ($1,$3,'coach')`, [ORG, DIRECTOR, COACH]);
  await q(`insert into org_members (org_id, player_id) values ($1,$2), ($1,$3)`, [ORG, P1, P2]);
}, 120_000);
afterAll(() => db.close());

describe('groups', () => {
  it('keeps one group per set, moves a year up once, and keeps the history', async () => {
    const { setId } = await G.createGroupSet(svc, DIRECTOR, { orgId: ORG, name: 'Grades', kind: 'grades', groups: [{ name: 'Grade 6', headCount: 40 }, { name: 'Grade 7', headCount: 38 }] });
    const grades = async () => (await G.groupsView(svc, DIRECTOR, ORG)).sets[0]!.groups;
    const [six, seven] = await grades();
    await G.assignPupils(svc, DIRECTOR, { orgId: ORG, setId, groupId: six!.id, playerIds: [P1] }, { now: NOW });
    await G.assignPupils(svc, DIRECTOR, { orgId: ORG, setId, groupId: seven!.id, playerIds: [P2] }, { now: NOW });

    expect(await G.moveUp(svc, DIRECTOR, { orgId: ORG, setId }, { now: NEXT_YEAR })).toEqual({ moved: 1, left: 1 });
    expect((await grades()).map((g) => [g.name, g.playerIds, g.headCount])).toEqual([['Grade 6', [], null], ['Grade 7', [P1], 40]]);
    await expect(G.moveUp(svc, DIRECTOR, { orgId: ORG, setId }, { now: NEXT_YEAR })).rejects.toThrow('already moved');
    expect((await q(`select status from org_members where player_id = $1`, [P2]))[0]!.status).toBe('left');
    expect(await q(`select 1 from org_member_groups where player_id = $1`, [P1])).toHaveLength(2);
  });

  it('lets coaches look but not change, and nobody else in', async () => {
    await expect(G.createGroupSet(svc, COACH, { orgId: ORG, name: 'Houses', kind: 'houses', groups: [{ name: 'Red' }] })).rejects.toThrow('role');
    expect((await G.groupsView(svc, COACH, ORG)).sets).toHaveLength(1);
    await expect(G.groupsView(svc, OUTSIDER, ORG)).rejects.toThrow('not found');
    await G.createGroupSet(svc, DIRECTOR, { orgId: ORG, name: 'Houses', kind: 'houses', groups: [{ name: 'Red' }, { name: 'Blue' }] });
    await expect(G.createGroupSet(svc, DIRECTOR, { orgId: ORG, name: 'houses', kind: 'houses', groups: [{ name: 'Red' }] })).rejects.toThrow('already');
  });

  it('lets someone ask to help run it, and only the director answers', async () => {
    expect((await G.findOrgs(svc, OUTSIDER, 'kabulonga')).orgs.map((o) => [o.name, o.mine])).toEqual([['Kabulonga Primary', false]]);
    await G.askToHelpRun(svc, OUTSIDER, { orgId: ORG, message: 'I teach PE' });
    await expect(G.decideStaffRequest(svc, COACH, { orgId: ORG, userId: OUTSIDER, role: 'coach' })).rejects.toThrow('role');
    expect((await G.orgHome(svc, DIRECTOR, ORG, { now: NOW })).staffRequests).toHaveLength(1);
    await G.decideStaffRequest(svc, DIRECTOR, { orgId: ORG, userId: OUTSIDER, role: 'coach' });
    expect((await G.orgHome(svc, OUTSIDER, ORG, { now: NOW })).role).toBe('coach');
  });
});
