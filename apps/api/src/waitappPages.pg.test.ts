import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// One page, one following, on the real database.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [ADMIN, MEMBER, CHILD] = [id(1), id(2), id(3)] as const;
const [OPEN, HIDDEN] = [id(10), id(11)] as const;
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const pages = await import('./waitappPages.js');
const { signState } = await import('./waitapp.js');

function waitapp(data: Record<string, unknown>, status = 200) {
  const calls: { url: string; body: Record<string, any> }[] = [];
  const fetch = (async (url: string, init?: { body?: string }) => {
    calls.push({ url, body: JSON.parse(init?.body ?? '{}') });
    return new Response(JSON.stringify(data), { status });
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}

beforeAll(async () => {
  process.env.WAITAPP_PARTNER_SECRET = 'test-secret-of-enough-length';
  process.env.APP_URL = 'https://chabuka.test';
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`
    insert into auth.users (id, email) values ('${ADMIN}', 'a@x.test'), ('${MEMBER}', 'm@x.test'), ('${CHILD}', 'c@x.test');
    insert into profiles (id, name) values ('${ADMIN}', 'Admin'), ('${MEMBER}', 'Member'), ('${CHILD}', 'Child') on conflict (id) do update set name = excluded.name;
    update profiles set birth_year = extract(year from now())::int - 12 where id = '${CHILD}';
  `);
  await q(`insert into circles (id, name, created_by, whatsapp_url) values ($1,'Hill Runners',$3,'https://chat.whatsapp.com/abc'), ($2,'Back Room',$3,null)`, [OPEN, HIDDEN, ADMIN]);
  await q(`update circles set privacy = 'private' where id = $1`, [HIDDEN]);
  await q(`insert into circle_members (circle_id, user_id) values ($1,$2), ($1,$3) on conflict do nothing`, [OPEN, ADMIN, MEMBER]);
  await q(`insert into circle_admins (circle_id, user_id, role) values ($1,$2,'owner') on conflict do nothing`, [OPEN, ADMIN]);
  for (const circle of [OPEN, HIDDEN]) {
    await q(`insert into entity_waitapp_links (entity_kind, entity_id, restaurant_id, token_enc, payee_name) values ('circle',$1,$2,'x','Admin')`, [circle, circle === OPEN ? 'r-open' : 'r-hidden']);
  }
}, 120_000);
afterAll(() => db.close());

describe('connecting a person to their WaitApp account', () => {
  it('sends an adult to WaitApp and refuses a child', async () => {
    const { url } = await pages.startPersonConnect(svc, MEMBER);
    expect(url).toContain('/connect/chabuka-person?state=');
    await expect(pages.startPersonConnect(svc, CHILD)).rejects.toMatchObject({ status: 403 });
  });

  it('keeps the account only for the person who started it', async () => {
    const state = signState(`me:${MEMBER}`);
    const w = waitapp({ uid: 'firebase-member', hint: 'm***@x.test' });
    await expect(pages.completePersonConnect(svc, ADMIN, { code: 'code-123456', state }, { fetch: w.fetch })).rejects.toMatchObject({ status: 400 });
    await pages.completePersonConnect(svc, MEMBER, { code: 'code-123456', state }, { fetch: w.fetch });
    expect(await pages.personAccount(svc, MEMBER)).toEqual({ hint: 'm***@x.test' });
  });
});

describe('what a connected business shows', () => {
  it('shows the public circle, counts each person once, and keeps the WhatsApp group back until an admin shares it', async () => {
    const page = await pages.businessPage(svc, 'r-open');
    expect(page).toMatchObject({ circle: { name: 'Hill Runners', whatsappUrl: null }, followers: 2, connected: ['firebase-member'] });
    await expect(pages.setCircleSharing(svc, OPEN, MEMBER, { show: true })).rejects.toMatchObject({ status: 403 });
    await pages.setCircleSharing(svc, OPEN, ADMIN, { show: true });
    expect((await pages.businessPage(svc, 'r-open'))!.circle!.whatsappUrl).toBe('https://chat.whatsapp.com/abc');
  });

  it('shows nothing of a private circle', async () => {
    expect(await pages.businessPage(svc, 'r-hidden')).toBeNull();
    expect(await pages.waitappSide(svc, 'circle', HIDDEN, { fetch: waitapp({}).fetch })).toBeNull();
  });

  it('adds the WaitApp followers who are not already counted', async () => {
    const w = waitapp({ url: 'https://waitapp.online/hill', waitappOnly: 5, events: [{ id: 'e1', url: 'https://elsewhere.test/x' }] });
    const side = await pages.waitappSide(svc, 'circle', OPEN, { fetch: w.fetch });
    expect(w.calls[0]!.body).toEqual({ restaurantId: 'r-open', connectedUids: ['firebase-member'] });
    expect(side).toEqual({ followers: 7, url: 'https://waitapp.online/hill', events: [] });
  });
});
