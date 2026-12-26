import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// Booking without an account: nothing reaches the venue until the emailed link is used.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));
vi.mock('./supabase.js', async (real) => ({ ...(await real<object>()), createServiceClient: () => svc }));
const mails: { to: string; heading: string; codes?: string[]; button: { url: string } }[] = [];
vi.mock('./guestEmail.js', () => ({ sendGuestMail: vi.fn(async (m: (typeof mails)[number]) => (mails.push(m), true)) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const OWNER = id(1);
const VENUE = id(10);
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const day = new Date(Date.now() + 72 * 3_600_000).toISOString().slice(0, 10);

const [vb, guests] = await Promise.all([import('./venueBooking.js'), import('./guestBookings.js')]);
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
let next = 100;
const createUser = async (email: string) => {
  const uid = id(next++);
  await q('insert into auth.users (id, email) values ($1,$2)', [uid, email]);
  return uid;
};
let spaceId = '';
const details = (startTime: string, more: object = {}) => ({ venueId: VENUE, spaceId, date: day, startTime, hours: 1, email: 'Guest@X.test', name: 'Grace Guest', phone: '0970000000', ageConfirmed: true, ...more });
const tokenOf = (url: string) => url.split('/booking/')[1]!;

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`
    insert into auth.users (id, email) values ('${OWNER}','o@x.test');
    insert into profiles (id, name) values ('${OWNER}','Owner') on conflict (id) do update set name = excluded.name;
  `);
  await q(`insert into venues (id, name, owner_id, status, sports, opening_hours) values ($1,'Arena',$2,'approved','{Football}',$3)`, [VENUE, OWNER, JSON.stringify(Object.fromEntries(DAYS.map((d) => [d, { open: '06:00', close: '22:00' }])))]);
  spaceId = ((await vb.upsertSpace(svc, OWNER, { venueId: VENUE, name: 'Pitch', hourlyPrice: 300, unitCount: 1 })) as { spaceId: string }).spaceId;
}, 120_000);
afterAll(() => db.close());

describe('booking as a guest', () => {
  it('asks by email first, then reaches the venue once, and hears the answer with a ticket', async () => {
    await guests.startGuestBooking(svc, details('08:00'), '1.1.1.1', { createUser });
    expect(await q('select 1 from bookings')).toHaveLength(0);
    expect(mails.at(-1)!.to).toBe('guest@x.test');
    const token = tokenOf(mails.at(-1)!.button.url);

    const sent = await guests.sendGuestBooking(svc, token, { createUser });
    expect(sent.bookings.map((b) => b.status)).toEqual(['requested']);
    await guests.sendGuestBooking(svc, token, { createUser });
    const rows = await q('select * from bookings');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ purpose: 'private', status: 'requested' });
    expect((await q('select name from profiles where id = $1', [rows[0]!['requester_id']]))[0]!['name']).toBe('Grace Guest');

    await vb.respondSpaceBooking(svc, OWNER, { venueId: VENUE, bookingId: rows[0]!['id'], decision: 'confirm' });
    expect(mails.at(-1)!.to).toBe('guest@x.test');
    expect(mails.at(-1)!.codes).toHaveLength(1);

    const after = await guests.cancelGuestBooking(svc, token);
    expect(after.bookings.map((b) => b.status)).toEqual(['cancelled']);
  });

  it('uses the account the email already has, and refuses a forged or stale link', async () => {
    await guests.startGuestBooking(svc, details('09:00', { name: 'Other Name' }), null, { createUser });
    const token = tokenOf(mails.at(-1)!.button.url);
    await expect(guests.sendGuestBooking(svc, `${token.split('.')[0]}.${'a'.repeat(32)}`)).rejects.toThrow(/not valid/);
    await expect(guests.sendGuestBooking(svc, token, { now: new Date(Date.now() + 3_600_000), createUser })).rejects.toThrow(/run out/);
    await guests.sendGuestBooking(svc, token, { createUser });
    expect((await q('select count(distinct requester_id)::int n from bookings'))[0]!['n']).toBe(1);
  });

  it('limits how often one email can ask, and needs the age box', async () => {
    await expect(guests.startGuestBooking(svc, details('10:00', { ageConfirmed: false }), null)).rejects.toThrow();
    for (const t of ['10:00', '11:00', '12:00']) await guests.startGuestBooking(svc, details(t), null);
    await expect(guests.startGuestBooking(svc, details('13:00'), null)).rejects.toThrow(/Too many/);
  });
});
