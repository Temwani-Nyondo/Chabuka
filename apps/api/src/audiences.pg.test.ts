import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { as, pgWorld } from './pgTesting.js';

// Who a game or circle is for, held by the database itself: these run as the signed-in person, the way a script would.

let db: PGlite;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [HOST, WOMAN, MAN, CHILD, UNSAID] = [id(1), id(2), id(3), id(4), id(5)] as const;
const [OPEN, WOMENS, CIRCLE] = [id(20), id(21), id(30)] as const;
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const asUser = (who: string, sql: string) => as(db, 'authenticated', who, (run) => run(sql));
// Joining is already closed to direct writes; this is the server's own write, which the rule must also hold.
const join = (who: string, match: string) => q(`insert into match_participants (match_id, user_id, status) values ($1, $2, 'joined')`, [match, who]);
const sees = async (who: string) => (await asUser(who, 'select id from matches')).map((r) => r['id']).sort();

beforeAll(async () => {
  db = await pgWorld();
  const people = [HOST, WOMAN, MAN, CHILD, UNSAID];
  await db.exec(`insert into auth.users (id, email) values ${people.map((p, i) => `('${p}', 'p${i}@x.test')`).join(',')};
    insert into profiles (id, name) values ${people.map((p, i) => `('${p}', 'Person ${i}')`).join(',')} on conflict (id) do update set name = excluded.name;
    update profiles set gender = 'female' where id in ('${HOST}', '${WOMAN}');
    update profiles set gender = 'Man' where id = '${MAN}';
    update profiles set birth_year = extract(year from now())::int - 14, gender = 'female' where id = '${CHILD}';`);
  for (const [match, crowd] of [[OPEN, 'adults'], [WOMENS, 'women']] as const) {
    await q(
      `insert into matches (id, organiser_id, sport_id, title, starts_at, area, kind, visibility, status, capacity, crowd)
       values ($1,$2,(select id from sports limit 1),'Game',now() + interval '2 days','Here','players','public','open',10,$3)`,
      [match, HOST, crowd],
    );
  }
  await q(`insert into circles (id, name, sport_id, created_by, area, genders) values ($1,'Women who run',(select id from sports limit 1),$2,'Here','{Women}')`, [CIRCLE, HOST]);
}, 120_000);
afterAll(() => db.close());

describe('who a game is for', () => {
  it('shows each person only what they may join', async () => {
    expect(await sees(WOMAN)).toEqual([OPEN, WOMENS]);
    expect(await sees(MAN)).toEqual([OPEN]);
    expect(await sees(UNSAID)).toEqual([OPEN]);
    expect(await sees(CHILD)).toEqual([]);
  });

  it('refuses the wrong person, even from the server', async () => {
    await expect(asUser(MAN, `insert into match_participants (match_id, user_id, status) values ('${OPEN}', '${MAN}', 'joined')`)).rejects.toThrow();
    await expect(join(CHILD, OPEN)).rejects.toThrow(/crowd/);
    await expect(join(MAN, WOMENS)).rejects.toThrow(/crowd/);
    await expect(join(UNSAID, WOMENS)).rejects.toThrow(/crowd/);
    await join(WOMAN, WOMENS);
    await join(MAN, OPEN);
  });

  it('keeps who is in a women’s game from men', async () => {
    expect(await asUser(MAN, `select user_id from match_participants where match_id = '${WOMENS}'`)).toEqual([]);
    expect(await asUser(WOMAN, `select user_id from match_participants where match_id = '${WOMENS}'`)).not.toEqual([]);
  });

  it('cannot be hosted by a child, or changed once set', async () => {
    const host = (who: string, crowd: string) =>
      asUser(who, `insert into matches (organiser_id, sport_id, title, starts_at, area, kind, visibility, status, capacity, crowd)
        values ('${who}',(select id from sports limit 1),'Mine',now() + interval '1 day','Here','players','public','open',4,'${crowd}')`);
    await expect(host(CHILD, 'adults')).rejects.toThrow(/crowd/);
    await expect(host(MAN, 'women')).rejects.toThrow(/crowd/);
    await expect(asUser(HOST, `update matches set crowd = 'adults' where id = '${WOMENS}'`)).rejects.toThrow(/crowd/);
  });

  it('holds circles the same way, and a child cannot edit their age', async () => {
    // Joining is written by the API; the rule holds for it too.
    const enter = (who: string) => db.query(`insert into circle_members (circle_id, user_id) values ('${CIRCLE}', '${who}')`);
    await expect(enter(CHILD)).rejects.toThrow(/crowd/);
    await expect(enter(MAN)).rejects.toThrow(/crowd/);
    await enter(WOMAN);
    await expect(asUser(CHILD, `update profiles set birth_year = 1990 where id = '${CHILD}'`)).rejects.toThrow(/crowd/);
  });
});
