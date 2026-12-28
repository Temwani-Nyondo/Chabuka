import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { as, pgClient, pgWorld } from './pgTesting.js';

// What a browser holding only the public key, or its own sign-in, can reach around the API.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [OWNER, MEMBER, STRANGER, BANNED, CHILD, MUM, MATE] = [1, 2, 3, 4, 5, 6, 7].map(id) as [string, string, string, string, string, string, string];
const PRIVATE = id(20);
const OPEN = id(21);
const TEAM = id(30);

const S = await import('./social.js');
const A = await import('./actions.js');
const V = await import('./venueBooking.js');
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const browser = <T = Record<string, unknown>>(user: string, sql: string, params: unknown[] = []) => as(db, 'authenticated', user, (run) => run(sql, params)) as Promise<T[]>;
const visitor = (sql: string) => as(db, 'anon', null, (run) => run(sql));

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  const people = [OWNER, MEMBER, STRANGER, BANNED, CHILD, MUM, MATE];
  await db.exec(`
    insert into auth.users (id, email) values ${people.map((p, i) => `('${p}', 'u${i}@x.test')`).join(',')};
    insert into profiles (id, name) values ${people.map((p, i) => `('${p}', 'Person ${i}')`).join(',')} on conflict (id) do update set name = excluded.name;
    update profiles set name = 'Chanda Banda', account_kind = 'child', birth_date = current_date - interval '10 years', gender = 'female' where id = '${CHILD}';
  `);
  await q(`insert into guardianships (child_id, guardian_id) values ($1,$2)`, [CHILD, MUM]);
  await q(`insert into teams (id, name, created_by, sport_id) values ($1,'Juniors',$2,(select id from sports limit 1))`, [TEAM, OWNER]);
  await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'player'), ($1,$3,'player')`, [TEAM, CHILD, MATE]);
  await q(`insert into circles (id, name, area, created_by, privacy) values ($1,'Inner','Roma',$3,'private'), ($2,'Everyone','Roma',$3,'public')`, [PRIVATE, OPEN, OWNER]);
  for (const c of [PRIVATE, OPEN]) await q(`insert into circle_members (circle_id, user_id) values ($1,$2), ($1,$3)`, [c, OWNER, MEMBER]);
  await q(`insert into circle_members (circle_id, user_id, removed_at) values ($1,$2,now())`, [PRIVATE, BANNED]);
  await q(`insert into circle_admins (circle_id, user_id, role) values ($1,$2,'owner')`, [PRIVATE, OWNER]);
  await q(`insert into circle_posts (circle_id, author_id, kind, body) values ($1,$3,'update','the door code'), ($2,$3,'update','hello all')`, [PRIVATE, OPEN, OWNER]);
  await q(`insert into invite_links (code, created_by, team_id, multi_use) values ('CHB-SECRET01',$1,$2,true)`, [OWNER, TEAM]);
}, 120_000);
afterAll(() => db.close());

describe('invite codes', () => {
  it('cannot be listed by a visitor or a signed-in stranger; their maker still sees theirs', async () => {
    expect(await visitor('select code from invite_links')).toEqual([]);
    expect(await browser(STRANGER, 'select code from invite_links')).toEqual([]);
    expect(await browser(OWNER, 'select code from invite_links')).toEqual([{ code: 'CHB-SECRET01' }]);
  });
});

describe('private circles', () => {
  const join = 'insert into circle_members (circle_id, user_id) values ($1,$2)';

  it('cannot be joined from a browser', async () => {
    await expect(browser(STRANGER, join, [PRIVATE, STRANGER])).rejects.toThrow('row-level security');
  });

  it('keeps a ban: the removed person can neither delete their row nor come back', async () => {
    await browser(BANNED, 'delete from circle_members where circle_id = $1 and user_id = $2', [PRIVATE, BANNED]);
    expect(await q('select 1 from circle_members where circle_id = $1 and user_id = $2 and removed_at is not null', [PRIVATE, BANNED])).toHaveLength(1);
    await A.leaveCircle(svc, BANNED, PRIVATE);
    await expect(A.joinCircle(svc, BANNED, PRIVATE)).rejects.toThrow('removed you');
  });

  it('shows posts and members to members only, and the count to anyone', async () => {
    const posts = 'select body from circle_posts where circle_id = $1';
    const members = 'select user_id from circle_members where circle_id = $1';
    expect(await browser(STRANGER, posts, [PRIVATE])).toEqual([]);
    expect(await browser(BANNED, posts, [PRIVATE])).toEqual([]);
    expect(await browser(STRANGER, members, [PRIVATE])).toEqual([]);
    expect(await browser(MEMBER, posts, [PRIVATE])).toEqual([{ body: 'the door code' }]);
    expect(await browser(STRANGER, posts, [OPEN])).toEqual([{ body: 'hello all' }]);
    expect(await browser(STRANGER, 'select members::int from circle_member_counts(array[$1::uuid])', [PRIVATE])).toEqual([{ members: 2 }]);
  });

  it('keeps the posts out of what the app sends a non-member', async () => {
    expect((await S.getCirclePosts(svc, STRANGER, PRIVATE)).posts).toEqual([]);
    expect((await S.getCirclePosts(svc, MEMBER, PRIVATE)).posts.map((p) => p.body)).toEqual(['the door code']);
    const list = await S.listCircles(svc, STRANGER);
    const all = [...list.yours, ...list.discover];
    expect(all.find((c) => c.circle.id === PRIVATE)!.last).toBeNull();
    expect(all.find((c) => c.circle.id === OPEN)!.last!.body).toBe('hello all');
  });
});

describe('children', () => {
  const listed = async (user: string) => (await browser(user, 'select id from public_profiles where id = $1', [CHILD])).length;

  it('are listed only to themselves, a guardian and team mates', async () => {
    expect(await listed(STRANGER)).toBe(0);
    expect([await listed(CHILD), await listed(MUM), await listed(MATE), await listed(OWNER)]).toEqual([1, 1, 1, 0]);
    expect(await browser(STRANGER, `select 1 from public_profiles where name ilike 'Chanda%'`)).toEqual([]);
    expect(await as(db, 'service_role', null, (run) => run('select name from public_profiles where id = $1', [CHILD]))).toEqual([{ name: 'Chanda B.' }]);
  });

  it('do not have their gender answered to anyone who asks', async () => {
    await expect(browser(STRANGER, 'select gender_of($1)', [CHILD])).rejects.toThrow('permission denied');
  });
});

describe('a one-person manager link', () => {
  it('makes one manager, however many open it at once', async () => {
    const venue = id(40);
    await q(`insert into venues (id, name, owner_id, status, sports) values ($1,'Courts',$2,'approved','{Football}')`, [venue, OWNER]);
    await q(`insert into venue_invites (code, venue_id, invited_by, expires_at) values ('V-ONE',$1,$2, now() + interval '1 day')`, [venue, OWNER]);
    const tries = await Promise.allSettled([MEMBER, STRANGER].map((u) => V.claimManagerInvite(svc, u, { code: 'V-ONE' })));
    expect(tries.map((t) => (t.status === 'fulfilled' ? 'fulfilled' : String((t.reason as Error).message))).sort()).toEqual(['That link was already used.', 'fulfilled']);
    expect(await q('select 1 from venue_staff where venue_id = $1', [venue])).toHaveLength(1);
  });
});
