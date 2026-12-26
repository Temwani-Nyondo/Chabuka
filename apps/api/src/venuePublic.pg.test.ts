import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// The venue page anyone can open: every slot with its state, and never who booked it.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [OWNER, A, B] = [id(1), id(2), id(3)] as const;
const VENUE = id(10);
const FOOTBALL = id(40);
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const day = new Date(Date.now() + 72 * 3_600_000).toISOString().slice(0, 10);

const [vb, pub] = await Promise.all([import('./venueBooking.js'), import('./venuePublic.js')]);
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`
    insert into auth.users (id, email) values ('${OWNER}', 'o@x.test'), ('${A}', 'a@x.test'), ('${B}', 'b@x.test');
    insert into profiles (id, name) values ('${OWNER}', 'Owner'), ('${A}', 'Ada Secret'), ('${B}', 'Ben') on conflict (id) do update set name = excluded.name;
    delete from sports where lower(name) = 'football';
    insert into sports (id, name) values ('${FOOTBALL}', 'Football');
  `);
  await q(`insert into venues (id, name, owner_id, status, sports, opening_hours) values ($1,'Arena',$2,'approved','{Football}',$3)`, [VENUE, OWNER, JSON.stringify(Object.fromEntries(DAYS.map((d) => [d, { open: '08:00', close: '12:00' }])))]);
}, 120_000);
afterAll(() => db.close());

describe('the public venue page', () => {
  it('shows every slot with its state and nothing about who booked', async () => {
    const { spaceId } = (await vb.upsertSpace(svc, OWNER, { venueId: VENUE, name: 'Pitch', hourlyPrice: 300, unitCount: 1 })) as { spaceId: string };
    await vb.walkInBooking(svc, OWNER, { venueId: VENUE, spaceId, date: day, startTime: '09:00', hours: 1, guestName: 'Walk In Wanda', guestPhone: '0970000000', note: 'private note' });
    const asked = (await vb.requestSpace(svc, A, { venueId: VENUE, spaceId, date: day, startTime: '10:00', hours: 1, note: 'our secret' })) as unknown as { made: { id: string }[] };
    await vb.respondSpaceBooking(svc, OWNER, { venueId: VENUE, bookingId: asked.made[0]!.id, decision: 'confirm' });

    const anyone = await pub.publicCalendar(svc, VENUE, spaceId, day, 2, null);
    expect(anyone.days[0]!.slots.map((s) => `${s.start} ${s.state} ${s.maxHours}`)).toEqual(['08:00 free 1', '09:00 booked 0', '10:00 booked 0', '11:00 free 1']);
    expect(anyone.days[0]!.load).toBe('some');
    expect(anyone.days[1]!.load).toBe('plenty');
    const text = JSON.stringify([anyone, await pub.publicVenue(svc, VENUE)]);
    for (const secret of ['Wanda', 'Ada', '0970000000', 'private note', 'our secret', OWNER, A]) expect(text).not.toContain(secret);

    const mine = await pub.publicCalendar(svc, VENUE, spaceId, day, 1, A);
    expect(mine.days[0]!.slots.filter((s) => s.mine).map((s) => s.start)).toEqual(['10:00']);
    expect((await pub.publicCalendar(svc, VENUE, spaceId, day, 1, B)).days[0]!.slots.some((s) => s.mine)).toBe(false);
  });

  it('shows an open game on its slot, but never a private one', async () => {
    const [space] = await q(`select id from venue_spaces where venue_id = $1`, [VENUE]);
    const [booked] = await q(`select id from bookings where requester_id = $1`, [A]);
    const match = async (mid: string, visibility: string) => {
      await q(`insert into matches (id, organiser_id, sport_id, title, starts_at, venue_id, capacity, visibility) values ($1,$2,$3,'Five a side',$4,$5,10,$6)`, [mid, A, FOOTBALL, `${day}T08:00:00Z`, VENUE, visibility]);
      await q(`update bookings set match_id = $1 where id = $2`, [mid, booked!['id']]);
      return (await pub.publicCalendar(svc, VENUE, space!['id'], day, 1, null)).days[0]!.slots.find((s) => s.start === '10:00')!.game;
    };
    expect(await match(id(60), 'public')).toMatchObject({ title: 'Five a side', placesLeft: 10, sport: 'Football' });
    expect(await match(id(61), 'private')).toBeUndefined();
  });

  it('hides a venue that is not approved', async () => {
    await q(`update venues set status = 'pending' where id = $1`, [VENUE]);
    await expect(pub.publicVenue(svc, VENUE)).rejects.toThrow(/not found/);
  });
});
