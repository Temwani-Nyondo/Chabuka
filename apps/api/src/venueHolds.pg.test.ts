import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// A venue's own bookings, against the real tables: a year of repeats saves, and nothing can be booked over it.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));
vi.mock('./supabase.js', async (real) => ({ ...(await real<object>()), createServiceClient: () => svc }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const OWNER = id(1);
const VENUE = id(10);
const DAY = 86_400_000;
const ymd = (ahead: number) => new Date(Date.now() + ahead * DAY).toISOString().slice(0, 10);

const vb = await import('./venueBooking.js');
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
let spaceId = '';

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`
    insert into auth.users (id, email) values ('${OWNER}','o@x.test');
    insert into profiles (id, name) values ('${OWNER}','Owner') on conflict (id) do update set name = excluded.name;
  `);
  await q(`insert into venues (id, name, owner_id, status, sports, opening_hours) values ($1,'Arena',$2,'approved','{Football}','{}')`, [VENUE, OWNER]);
  spaceId = ((await vb.upsertSpace(svc, OWNER, { venueId: VENUE, name: 'Pitch', unitCount: 1 })) as { spaceId: string }).spaceId;
}, 120_000);
afterAll(() => db.close());

describe('a year of the same time every day', () => {
  const hold = () => ({ spaceId, name: 'Mwansa', startTime: '18:00', endTime: '18:30', days: [], from: ymd(2), until: ymd(367) });

  it('saves as one repeat, and the database keeps the time to it', async () => {
    const out = await vb.holdBookings(svc, OWNER, { venueId: VENUE, holds: [hold()] });
    expect(out.made).toBe(366);
    const [group] = await q('select weeks from booking_groups');
    expect(group!['weeks']).toBe(53);
    expect((await q('select count(*)::int as n from bookings where group_id is not null'))[0]!['n']).toBe(366);

    const other = await vb.holdBookings(svc, OWNER, { venueId: VENUE, holds: [{ ...hold(), name: 'Bwalya', until: ymd(4) }] });
    expect(other.made).toBe(0);
    await expect(
      q(`insert into bookings (venue_id, space_id, unit_no, starts_at, ends_at, requested_starts_at, requester_id, status, source)
         select venue_id, space_id, unit_no, starts_at, ends_at, starts_at, requester_id, 'confirmed', 'owner' from bookings limit 1`),
    ).rejects.toThrow(/bookings_no_overlap/);
  }, 120_000);
});
