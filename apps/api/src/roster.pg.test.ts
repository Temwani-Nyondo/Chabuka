import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { as, pgWorld } from './pgTesting.js';

// The rule the app's own reads are held to: who may see the members of an under-18 side.

let db: PGlite;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [PUPIL, MATE, COACH, MUM, STRANGER, ADULT] = [id(1), id(2), id(3), id(4), id(5), id(6)] as const;
const [SCHOOL, CLUB] = [id(20), id(21)] as const;
const [YOUTH, STAFF_SIDE, CLUB_YOUTH] = [id(11), id(12), id(13)] as const;

const seen = (userId: string, team: string) =>
  as(db, 'authenticated', userId, async (q) => (await q(`select user_id from team_members where team_id = $1`, [team])).length);

beforeAll(async () => {
  db = await pgWorld();
  const users = [PUPIL, MATE, COACH, MUM, STRANGER, ADULT];
  await db.exec(`insert into auth.users (id, email) values ${users.map((u, i) => `('${u}', 'u${i}@x.test')`).join(', ')};`);
  await db.exec(`insert into profiles (id, name) values ${users.map((u, i) => `('${u}', 'P${i}')`).join(', ')} on conflict (id) do nothing;`);
  await db.exec(`update profiles set birth_year = 2016 where id in ('${PUPIL}', '${MATE}'); update profiles set birth_year = 1990 where id in ('${COACH}', '${MUM}', '${STRANGER}', '${ADULT}');`);
  await db.exec(`insert into organisations (id, kind, name, created_by) values ('${SCHOOL}','school','Hill School','${COACH}'), ('${CLUB}','club','Town Club','${COACH}');`);
  await db.exec(`insert into org_staff (org_id, user_id, role) values ('${SCHOOL}','${COACH}','coach') on conflict do nothing;`);
  const sport = (await db.query<{ id: string }>(`select id from sports limit 1`)).rows[0]!.id;
  for (const [team, org] of [[YOUTH, SCHOOL], [STAFF_SIDE, SCHOOL], [CLUB_YOUTH, CLUB]]) {
    await db.query(`insert into teams (id, name, sport_id, category, created_by, org_id) values ($1,'T',$2,'recreational',$3,$4)`, [team, sport, COACH, org]);
  }
  await db.exec(`insert into team_members (team_id, user_id, role) values ('${YOUTH}','${PUPIL}','player'), ('${YOUTH}','${MATE}','player'), ('${STAFF_SIDE}','${ADULT}','player'), ('${CLUB_YOUTH}','${PUPIL}','player');`);
  await db.exec(`insert into guardianships (guardian_id, child_id) values ('${MUM}','${PUPIL}');`);
}, 120_000);
afterAll(() => db.close());

describe('who may read a team’s members', () => {
  it('a stranger gets none of a school’s under-18 side', async () => {
    expect(await seen(STRANGER, YOUTH)).toBe(0);
  });

  it('its players, the school’s staff and a player’s guardian get them all', async () => {
    for (const own of [PUPIL, MATE, COACH, MUM]) expect(await seen(own, YOUTH)).toBe(2);
  });

  it('a club’s under-18 side is protected too, with its player and guardian still seeing it', async () => {
    expect(await seen(STRANGER, CLUB_YOUTH)).toBe(0);
    for (const own of [PUPIL, MUM]) expect(await seen(own, CLUB_YOUTH)).toBe(1);
  });

  it('adult sides read as before', async () => {
    expect(await seen(STRANGER, STAFF_SIDE)).toBe(1);
  });
});
