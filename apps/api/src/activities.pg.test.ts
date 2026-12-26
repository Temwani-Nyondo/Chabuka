import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// Two schools with a St. John house each, against the real database: the tables are checked by hand, each school
// confirms only its own house, and correcting a result replaces its points.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [HEAD_A, HEAD_B, COACH_A, OUTSIDER] = [id(1), id(2), id(3), id(4)] as const;
const [SCHOOL_A, SCHOOL_B] = [id(10), id(11)] as const;

const A = await import('./activities.js');
const G = await import('./orgGroups.js');
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;

let setA: string;
let houses: Record<string, string>;

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  const people = [HEAD_A, HEAD_B, COACH_A, OUTSIDER];
  await db.exec(`
    insert into auth.users (id, email) values ${people.map((p, i) => `('${p}', 'u${i}@x.test')`).join(',')};
    insert into profiles (id, name) values ${people.map((p, i) => `('${p}', 'Person ${i}')`).join(',')} on conflict (id) do update set name = excluded.name;
  `);
  await q(`insert into organisations (id, kind, name, created_by, review_status) values ($1,'school','Alpha Primary',$2,'approved'), ($3,'school','Beta Primary',$4,'approved')`, [SCHOOL_A, HEAD_A, SCHOOL_B, HEAD_B]);
  await q(`insert into org_staff (org_id, user_id, role) values ($1,$2,'director'), ($3,$4,'director'), ($1,$5,'coach')`, [SCHOOL_A, HEAD_A, SCHOOL_B, HEAD_B, COACH_A]);
  setA = (await G.createGroupSet(svc, HEAD_A, { orgId: SCHOOL_A, name: 'Houses', kind: 'houses', groups: [{ name: 'St. John', headCount: 40 }, { name: 'Luke', headCount: 20 }] })).setId;
  await G.createGroupSet(svc, HEAD_B, { orgId: SCHOOL_B, name: 'Houses', kind: 'houses', groups: [{ name: 'St John House', headCount: 30 }, { name: 'Mark', headCount: 30 }] });
  houses = Object.fromEntries((await q(`select id, name from org_groups`)).map((g) => [g.name, g.id]));
}, 120_000);
afterAll(() => db.close());

const table = async (seasonId: string) => (await A.activityView(svc, HEAD_A, seasonId)).table.map((r) => [r.name, r.points, r.place]);

describe('inter-house day', () => {
  it('adds places and relay points, replaces a corrected result, and shows the public only when switched on', async () => {
    const { seasonId } = await A.createActivity(svc, HEAD_A, { orgId: SCHOOL_A, type: 'inter_house', between: 'houses', name: 'Sports day', date: '2027-03-01', setId: setA });
    const events = (await A.activityView(svc, HEAD_A, seasonId)).events;
    const sprint = events.find((e) => e.name === '100 m')!;
    const relay = events.find((e) => e.relay)!;
    const john = houses['St. John']!;
    const luke = houses['Luke']!;
    await A.recordPlaces(svc, COACH_A, { eventId: sprint.id, places: [{ place: 1, unitId: john, bib: '7' }, { place: 2, unitId: luke }] });
    await A.recordPlaces(svc, COACH_A, { eventId: relay.id, places: [{ place: 1, unitId: luke }, { place: 2, unitId: john }] });
    // 100 m: St. John 5, Luke 3. Relay doubled: Luke 10, St. John 6.
    expect(await table(seasonId)).toEqual([['Luke', 13, 1], ['St. John', 11, 2]]);
    await A.recordPlaces(svc, COACH_A, { eventId: relay.id, places: [{ place: 1, unitId: john }, { place: 2, unitId: luke }] });
    expect(await table(seasonId)).toEqual([['St. John', 15, 1], ['Luke', 9, 2]]);
    // Per pupil: 15 over 40 is less than 9 over 20.
    await A.updateActivity(svc, HEAD_A, { seasonId, rules: { perHead: true } });
    expect((await table(seasonId)).map((r) => r[0])).toEqual(['Luke', 'St. John']);

    await expect(A.recordPlaces(svc, OUTSIDER, { eventId: sprint.id, places: [] })).rejects.toThrow('not found');
    await expect(A.recordPlaces(svc, COACH_A, { eventId: sprint.id, places: [{ place: 1, unitId: houses['Mark']! }] })).rejects.toThrow('not taking part');
    await expect(A.publicActivity(svc, seasonId)).rejects.toThrow('not found');
    await A.updateActivity(svc, HEAD_A, { seasonId, isPublic: true });
    expect((await A.publicActivity(svc, seasonId)).table).toHaveLength(2);
  });
});

describe('two schools sharing St. John', () => {
  it('counts a house only once its own school confirms, and keeps the school table apart', async () => {
    const make = async (between: 'shared' | 'schools', type: 'sports_day') => {
      const { seasonId } = await A.createActivity(svc, HEAD_A, { orgId: SCHOOL_A, type, between, name: `Gala ${between}`, date: '2027-04-01' });
      await q(`insert into season_members (season_id, org_id, status) values ($1,$2,'approved')`, [seasonId, SCHOOL_B]);
      return seasonId;
    };
    const cup = await make('shared', 'sports_day');
    await A.matchShared(svc, HEAD_A, { seasonId: cup });
    let shared = (await A.activityView(svc, HEAD_A, cup)).shared;
    expect(shared.map((s) => s.name)).toEqual(['St. John']);
    expect(shared[0]!.members.map((m) => [m.orgName, m.confirmed]).sort()).toEqual([['Alpha Primary', true], ['Beta Primary', false]]);
    const theirs = houses['St John House']!;
    await expect(A.confirmShared(svc, HEAD_A, { seasonId: cup, groupId: theirs, accept: true })).rejects.toThrow('Only that school');
    expect((await A.activityView(svc, HEAD_A, cup)).units[0]!.headCount).toBe(40);
    await A.confirmShared(svc, HEAD_B, { seasonId: cup, groupId: theirs, accept: true });
    expect((await A.activityView(svc, HEAD_A, cup)).units[0]!.headCount).toBe(70);
    expect((await A.orgActivities(svc, HEAD_B, SCHOOL_B)).activities.map((a) => a.name)).toContain('Gala shared');
    await A.addShared(svc, HEAD_A, { seasonId: cup, name: 'Saints', groupIds: [houses['Luke']!, houses['Mark']!] });
    shared = (await A.activityView(svc, HEAD_A, cup)).shared;
    const [john, saints] = [shared.find((s) => s.name === 'St. John')!.id, shared.find((s) => s.name === 'Saints')!.id];
    const event = (await A.activityView(svc, HEAD_A, cup)).events[0]!;
    await A.recordPlaces(svc, HEAD_A, { eventId: event.id, places: [{ place: 1, unitId: saints }, { place: 2, unitId: john }] });
    expect(await table(cup)).toEqual([['Saints', 5, 1], ['St. John', 3, 2]]);

    // The same day by schools is its own table and starts from nothing: nothing carries across or counts twice.
    const day = await make('schools', 'sports_day');
    expect((await table(day)).map((r) => r[1])).toEqual([0, 0]);

    const next = await make('shared', 'sports_day');
    await A.copyShared(svc, HEAD_A, { seasonId: next, fromSeasonId: cup });
    const copied = (await A.activityView(svc, HEAD_A, next)).shared;
    expect(copied).toHaveLength(2);
    expect(copied.flatMap((s) => s.members).filter((m) => m.orgName === 'Beta Primary').every((m) => !m.confirmed)).toBe(true);
  });
});
