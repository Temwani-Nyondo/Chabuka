import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// The money page, on the real database: who may ask, who may pay, and who sees who has paid.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [CAPTAIN, PLAYER, PARENT, CHILD, STRANGER] = [id(1), id(2), id(3), id(4), id(5)] as const;
const TEAM = id(20);
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const money = await import('./money.js');
const { encryptToken } = await import('./waitapp.js');

const sold: Record<string, any>[] = [];
const fetch = (async (_url: string, init?: { body?: string }) => {
  sold.push(JSON.parse(init?.body ?? '{}'));
  return new Response(JSON.stringify({ eventId: `ev-${sold.length}`, checkoutUrl: `https://waitapp.test/checkout/${sold.length}/`, currency: 'ZMW', status: 'pending_review' }), { status: 201 });
}) as unknown as typeof globalThis.fetch;

let fee = '';

beforeAll(async () => {
  process.env.WAITAPP_PARTNER_SECRET = 'test-secret-of-enough-length';
  process.env.WAITAPP_TOKEN_KEY = Buffer.alloc(32, 9).toString('base64');
  db = await pgWorld();
  svc = pgClient(db) as never;
  const people = [CAPTAIN, PLAYER, PARENT, CHILD, STRANGER];
  await db.exec(`insert into auth.users (id, email) values ${people.map((p, i) => `('${p}', 'p${i}@x.test')`).join(',')};
    insert into profiles (id, name) values ${people.map((p, i) => `('${p}', 'Person ${i}')`).join(',')} on conflict (id) do update set name = excluded.name;
    update profiles set birth_year = extract(year from now())::int - 12 where id = '${CHILD}';`);
  await q(`insert into teams (id, name, sport_id, created_by) values ($1,'Hill Side',(select id from sports limit 1),$2)`, [TEAM, CAPTAIN]);
  await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'owner'), ($1,$3,'player'), ($1,$4,'player') on conflict (team_id, user_id) do update set role = excluded.role`, [TEAM, CAPTAIN, PLAYER, CHILD]);
  await q(`insert into guardianships (guardian_id, child_id) values ($1,$2)`, [PARENT, CHILD]);
}, 120_000);
afterAll(() => db.close());

describe('asking for money', () => {
  it('needs the team to have its own WaitApp account, and an adult who runs it', async () => {
    const ask = { kind: 'membership' as const, title: '2027 membership', amount: 50 };
    await expect(money.createMoneyItem(svc, CAPTAIN, 'team', TEAM, ask, { fetch })).rejects.toMatchObject({ status: 409 });
    await q(`insert into entity_waitapp_links (entity_kind, entity_id, restaurant_id, token_enc, payee_name) values ('team',$1,'r1',$2,'Person 0')`, [TEAM, encryptToken('team-token')]);
    await expect(money.createMoneyItem(svc, PLAYER, 'team', TEAM, ask, { fetch })).rejects.toMatchObject({ status: 403 });
    const out = await money.createMoneyItem(svc, CAPTAIN, 'team', TEAM, ask, { fetch });
    fee = out.id;
    expect(out.checking).toBe(true);
    expect(sold[0]).toMatchObject({ entryKind: 'membership', listed: false, standing: true, tiers: [{ price: 50 }] });
  });
});

describe('paying and being counted', () => {
  it('lets a guardian pay for their child, and nobody pay as a child or for a stranger', async () => {
    await expect(money.membershipPayLink(svc, PARENT, fee, { memberId: CHILD })).rejects.toThrow(/still checking/);
    await (await import('./sales.js')).recordSale(svc, 'ev-1', 'live');
    const { url } = await money.membershipPayLink(svc, PARENT, fee, { memberId: CHILD });
    expect(decodeURIComponent(url)).toContain(money.moneyRef(fee, CHILD));
    await expect(money.membershipPayLink(svc, CHILD, fee, { memberId: CHILD })).rejects.toMatchObject({ status: 403 });
    await expect(money.membershipPayLink(svc, STRANGER, fee, { memberId: PLAYER })).rejects.toMatchObject({ status: 403 });
  });

  it('records a WaitApp payment once, takes a refund back, and keeps the list of who paid to those who run it', async () => {
    const item = (await money.moneyItemForEvent(svc, 'ev-1'))!;
    const paid = { paymentId: 'pay-1', ticketIds: ['t1'], amount: 50, ref: money.moneyRef(fee, CHILD) };
    await money.recordMoney(svc, item, paid);
    await money.recordMoney(svc, item, paid);
    const captain = (await money.moneyPage(svc, CAPTAIN, 'team', TEAM)).items[0]!;
    expect(captain.payments).toBe(1);
    expect(captain.members.find((m) => m.memberId === CHILD)).toMatchObject({ paid: true, byHand: false });
    const parent = (await money.moneyPage(svc, PARENT, 'team', TEAM)).items[0]!;
    expect(parent.members).toEqual([]);
    expect(parent.mine).toMatchObject([{ memberId: CHILD, paid: true }]);
    await expect(money.moneyPage(svc, STRANGER, 'team', TEAM)).rejects.toMatchObject({ status: 403 });
    await money.moneyRefunded(svc, fee, ['t1']);
    expect((await money.moneyPage(svc, PARENT, 'team', TEAM)).items[0]!.mine[0]!.paid).toBe(false);
  });

  it('tells a guardian and a member what is still to pay', async () => {
    expect((await money.myDues(svc, PARENT)).dues).toMatchObject([{ title: '2027 membership', ownerName: 'Hill Side', memberName: 'Person 3' }]);
    expect((await money.myDues(svc, PLAYER)).dues).toMatchObject([{ memberName: null, amount: 50 }]);
    expect((await money.myDues(svc, STRANGER)).dues).toEqual([]);
  });

  it('lets whoever runs it tick off money handed over, without touching WaitApp payments', async () => {
    await money.markPaid(svc, CAPTAIN, fee, { memberId: PLAYER, paid: true });
    expect((await money.moneyPage(svc, PLAYER, 'team', TEAM)).items[0]!.mine[0]).toMatchObject({ paid: true, byHand: true });
    await expect(money.markPaid(svc, PLAYER, fee, { memberId: PLAYER, paid: false })).rejects.toMatchObject({ status: 403 });
    await money.markPaid(svc, CAPTAIN, fee, { memberId: PLAYER, paid: false });
    expect((await money.moneyPage(svc, PLAYER, 'team', TEAM)).items[0]!.mine[0]!.paid).toBe(false);
  });
});
