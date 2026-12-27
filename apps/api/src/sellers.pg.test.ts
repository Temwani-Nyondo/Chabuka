import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// Whose WaitApp account a sale goes into, on the real database: a school's own once its director sets it up.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [HEAD, COACH] = [id(1), id(2)] as const;
const SCHOOL = id(20);
const [SALE, SECOND] = [id(31), id(32)] as const;
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const sellers = await import('./sellers.js');
const { encryptToken, signState } = await import('./waitapp.js');

/** A stand-in for WaitApp that remembers which token each call came with. */
function waitapp(status = 200, data: Record<string, unknown> = { eventId: 'ev' }) {
  const calls: { url: string; token: string; body: Record<string, any> }[] = [];
  const fetch = (async (url: string, init?: { headers?: Record<string, string>; body?: string }) => {
    calls.push({ url, token: init?.headers?.['authorization']?.replace('Bearer ', '') ?? '', body: JSON.parse(init?.body ?? '{}') });
    return new Response(JSON.stringify(data), { status });
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}
const post = { method: 'POST' as const, body: {} };
const sell = async (userId: string, sale: Parameters<typeof sellers.sellerCall>[2]) => {
  const w = waitapp();
  await sellers.sellerCall(svc, userId, sale, '/api/partner/chabuka/events', post, { fetch: w.fetch });
  return w.calls[0]!.token;
};

beforeAll(async () => {
  process.env.WAITAPP_PARTNER_SECRET = 'test-secret-of-enough-length';
  process.env.WAITAPP_TOKEN_KEY = Buffer.alloc(32, 9).toString('base64');
  process.env.APP_URL = 'https://chabuka.test';
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`
    insert into auth.users (id, email) values ('${HEAD}', 'h@x.test'), ('${COACH}', 'c@x.test');
    insert into profiles (id, name) values ('${HEAD}', 'Head Teacher'), ('${COACH}', 'Coach') on conflict (id) do update set name = excluded.name;
  `);
  await q(`insert into organisations (id, kind, name, created_by) values ($1,'school','Hill School',$2)`, [SCHOOL, HEAD]);
  await q(`insert into org_staff (org_id, user_id, role) values ($1,$2,'director'), ($1,$3,'coach') on conflict do nothing`, [SCHOOL, HEAD, COACH]);
  for (const [user, token] of [[HEAD, 'head-own'], [COACH, 'coach-own']] as const) {
    await q(`insert into waitapp_links (user_id, restaurant_id, token_enc) values ($1,$2,$3)`, [user, `r-${token}`, encryptToken(token)]);
  }
}, 120_000);
afterAll(() => db.close());

describe('a school with its own organiser account', () => {
  it('sends the director to WaitApp with the school and the adult who is paid', async () => {
    const w = waitapp(200, { handshakeId: 'h-1' });
    const { url } = await sellers.startOrganiserConnect(svc, HEAD, { kind: 'org', id: SCHOOL, payeeName: 'Head Teacher' }, { fetch: w.fetch });
    expect(w.calls[0]!.body).toMatchObject({ kind: 'org', chabukaId: SCHOOL, name: 'Hill School', payeeName: 'Head Teacher', countryCode: 'ZM' });
    expect(url).toContain('/connect/chabuka-organiser?h=h-1');
    await expect(sellers.startOrganiserConnect(svc, COACH, { kind: 'org', id: SCHOOL, payeeName: 'Coach' }, { fetch: w.fetch })).rejects.toMatchObject({ status: 403 });
  });

  it('keeps the account the director comes back with, and nobody else can finish their link', async () => {
    const state = signState(`${HEAD}:org:${SCHOOL}:${Buffer.from('Head Teacher').toString('base64url')}`);
    expect(sellers.isOrganiserState(state)).toBe(true);
    const w = waitapp(200, { token: 'school-token', restaurantId: 'r-school', organiserName: 'Hill School', currency: 'ZMW' });
    await expect(sellers.completeOrganiserConnect(svc, COACH, 'code-1', state, { fetch: w.fetch })).rejects.toMatchObject({ status: 400 });
    await sellers.completeOrganiserConnect(svc, HEAD, 'code-1', state, { fetch: w.fetch });
    const account = await sellers.entityAccount(svc, HEAD, 'org', SCHOOL, { fetch: waitapp(200, { approved: false }).fetch });
    expect(account).toMatchObject({ organiserName: 'Hill School', payeeName: 'Head Teacher', approved: false });
  });

  it('takes a director\'s sale for the school into the school\'s account, and a coach\'s into their own', async () => {
    expect(await sell(HEAD, { saleId: SALE, orgId: SCHOOL })).toBe('school-token');
    expect(await sell(COACH, { saleId: SECOND, orgId: SCHOOL })).toBe('coach-own');
  });

  it('leaves each sale where it was opened', async () => {
    // The coach refreshing the school's sale still asks the school's account; the director's later call on the coach's stays the coach's.
    expect(await sell(COACH, { saleId: SALE, alreadyOnSale: true })).toBe('school-token');
    expect(await sell(COACH, { saleId: SECOND, orgId: SCHOOL, alreadyOnSale: true })).toBe('coach-own');
    await sellers.removeEntityAccount(svc, HEAD, 'org', SCHOOL);
    await expect(sell(HEAD, { saleId: SALE, orgId: SCHOOL, alreadyOnSale: true })).rejects.toMatchObject({ status: 409 });
  });

  it('keeps the tokens away from signed-in clients', async () => {
    const grants = await q(`select grantee from information_schema.role_table_grants where table_name in ('entity_waitapp_links','waitapp_sale_sellers') and grantee in ('anon','authenticated')`);
    expect(grants).toEqual([]);
  });
});
