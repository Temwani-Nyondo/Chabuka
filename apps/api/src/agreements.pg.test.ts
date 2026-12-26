import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// Things two people agree on, on a real Postgres: challenges, venue bookings, slots, competition entries. Whatever two
// people press at once, one of them wins, the other is told why, and both sides hear about it once.

let db: PGlite;
let svc: never;
vi.mock('./supabase.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./supabase.js')>()), createServiceClient: () => svc }));
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const people = [1, 2, 3, 4, 5].map(id);
const [ORG, A, B, C, STAFF] = people as [string, string, string, string, string];
const FOOTBALL = id(40);
let next = 1000;
const newId = () => id(next++);
const HOUR = 3_600_000;

const [actions, comps, vb, un] = await Promise.all([import('./actions.js'), import('./competitions.js'), import('./venueBooking.js'), import('./untended.js')]);

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`
    insert into auth.users (id, email) values ${people.map((p) => `('${p}', '${p}@x.test')`).join(',')};
    insert into profiles (id, name) values ${people.map((p, i) => `('${p}', 'Person ${i}')`).join(',')} on conflict (id) do update set name = excluded.name;
    delete from sports where lower(name) = 'football';
    insert into sports (id, name) values ('${FOOTBALL}', 'Football');
  `);
}, 120_000);
afterAll(() => db.close());

const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const one = async (table: string, rowId: string) => (await q(`select to_jsonb(t) r from ${table} t where id = $1`, [rowId]))[0]!['r'] as Record<string, any>;
const told = async (type: string) => (await q('select user_id from notifications where type = $1 order by created_at', [type])).map((r) => r['user_id']);
const iso = (ms: number) => new Date(ms).toISOString();
const ok = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === 'fulfilled').length;
const why = (rs: PromiseSettledResult<unknown>[]) => rs.flatMap((r) => (r.status === 'rejected' ? [String((r.reason as Error).message)] : []));

async function team(owner: string, name = 'Team') {
  const t = newId();
  await q('insert into teams (id, name, sport_id, created_by) values ($1,$2,$3,$4)', [t, name, FOOTBALL, owner]);
  await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'owner')`, [t, owner]);
  return t;
}
const challenge = async (t: string, owner: string, from = 24, to = 28) =>
  ((await actions.postChallenge(svc, owner, { teamId: t, level: 'intermediate', windowStart: iso(Date.now() + from * HOUR), windowEnd: iso(Date.now() + to * HOUR), area: 'Woodlands', radiusKm: 10 } as never)) as { challenge: { id: string } }).challenge.id;

describe('challenges', () => {
  it('three captains accept at once: one game, one opponent, and the poster hears once', async () => {
    const [home, a, b, c] = [await team(ORG, 'Home'), await team(A, 'A'), await team(B, 'B'), await team(C, 'C')];
    const ch = await challenge(home, ORG);
    const out = await Promise.allSettled([actions.acceptChallenge(svc, A, ch, a), actions.acceptChallenge(svc, B, ch, b), actions.acceptChallenge(svc, C, ch, c)]);
    expect(ok(out)).toBe(1);
    expect(why(out)).toEqual(['This challenge has already been accepted.', 'This challenge has already been accepted.']);
    expect(await q(`select id from matches where kind = 'team-vs-team'`)).toHaveLength(1);
    expect(await told('challenge_accepted')).toEqual([ORG]);
  });

  it('another time can be proposed and taken back, a stranger cannot close it, and it lapses in the end', async () => {
    const [home, a] = [await team(ORG, 'Home 2'), await team(A, 'A 2')];
    const ch = await challenge(home, ORG);
    await expect(actions.declineChallenge(svc, B, ch)).rejects.toThrow(/Only the team that posted/);
    await actions.proposeTime(svc, A, ch, a, iso(Date.now() + 40 * HOUR));
    expect(await told('challenge_time_proposed')).toEqual([ORG]);
    await actions.declineChallenge(svc, A, ch, a);
    expect(await one('challenges', ch)).toMatchObject({ status: 'open', opponent_team_id: null, proposed_starts_at: null });
    expect(await un.expireOffers(svc)).toEqual({ challenges: 0, bookings: 0 });
    expect(await un.expireOffers(svc, new Date(Date.now() + 29 * HOUR))).toMatchObject({ challenges: 1 });
    expect(await one('challenges', ch)).toMatchObject({ status: 'expired' });
    await expect(actions.acceptChallenge(svc, A, ch, a)).rejects.toThrow(/no longer open/);
    expect(await told('challenge_expired')).toEqual([ORG]);
  });
});

async function venue() {
  const v = newId();
  await q(`insert into venues (id, name, owner_id, status, sports, opening_hours) values ($1,'Arena',$2,'approved','{Football}',$3)`, [v, ORG, JSON.stringify(Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, { open: '06:00', close: '22:00' }])))]);
  await q('update venues set status = $2 where id = $1', [v, 'approved']);
  await q(`insert into venue_staff (venue_id, user_id, role) values ($1,$2,'manager')`, [v, STAFF]);
  return v;
}
const day = iso(Date.now() + 72 * HOUR).slice(0, 10);

describe('booking a space', () => {
  it('the last pitch is confirmed once, whoever answers, and the database itself refuses an overlap', async () => {
    const v = await venue();
    const { spaceId } = (await vb.upsertSpace(svc, ORG, { venueId: v, name: 'Pitch', unitCount: 1 })) as { spaceId: string };
    const ask = (u: string) => vb.requestSpace(svc, u, { venueId: v, spaceId, date: day, startTime: '10:00', hours: 1 });
    const [a, b] = (await Promise.all([ask(A), ask(B)])) as unknown as { made: { id: string }[] }[];
    await expect(ask(A)).rejects.toThrow(/already asked/);
    expect(new Set(await told('booking_requested'))).toEqual(new Set([ORG, STAFF]));
    const answer = (who: string, bookingId: string) => vb.respondSpaceBooking(svc, who, { venueId: v, bookingId, decision: 'confirm' });
    const out = await Promise.allSettled([answer(ORG, a!.made[0]!.id), answer(STAFF, b!.made[0]!.id), answer(STAFF, a!.made[0]!.id)]);
    expect(ok(out)).toBe(1);
    const held = await q(`select id from bookings where space_id = $1 and status = 'confirmed'`, [spaceId]);
    expect(held).toHaveLength(1);
    expect((await q('select count(*)::int n from tickets where booking_id = $1', [held[0]!['id']]))[0]!['n']).toBe(1);
    await expect(vb.walkInBooking(svc, ORG, { venueId: v, spaceId, date: day, startTime: '10:00', hours: 1, guestName: 'Phone' })).rejects.toThrow(/Every unit/);
    await expect(
      q(`insert into bookings (venue_id, space_id, unit_no, starts_at, ends_at, requester_id, status) select venue_id, space_id, unit_no, starts_at + interval '30 minutes', ends_at + interval '30 minutes', requester_id, 'confirmed' from bookings where id = $1`, [held[0]!['id']]),
    ).rejects.toThrow(/bookings_no_overlap/);
    // Closing the pitch calls the booking off with its ticket, and the player is told why.
    const closure = { venueId: v, startsAt: `${day}T00:00:00Z`, endsAt: `${day}T23:00:00Z`, reason: 'Burst pipe', cancelBookings: true };
    await vb.addClosure(svc, ORG, closure);
    expect(await one('bookings', held[0]!['id'])).toMatchObject({ status: 'cancelled', cancelled_reason: 'Closed: Burst pipe' });
    expect((await q(`select status from tickets where booking_id = $1`, [held[0]!['id']]))[0]!['status']).toBe('cancelled');
    expect((await told('booking_cancelled_by_venue')).length).toBeGreaterThan(0);
  });

  it('a slot type sets the length and price, and two types share the pitch', async () => {
    const v = await venue();
    const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
    const slot = (sid: string, name: string, minutes: number, price: number) => ({ id: sid, name, minutes, price, days: [...days], from: '10:00', to: '16:00', everyMin: 0 as const });
    const { spaceId } = (await vb.upsertSpace(svc, ORG, { venueId: v, name: 'Arena 1', sessions: [slot('h', 'Hour', 60, 300), slot('n', 'Match', 90, 420)] })) as { spaceId: string };
    const times = async () => (await vb.getAvailability(svc, v, spaceId, day)).slots.map((s) => `${s.start} ${s.sessionId}`);
    expect(await times()).toContain('10:00 n');
    const ask = (body: object) => vb.requestSpace(svc, C, { venueId: v, spaceId, date: day, startTime: '10:00', ...body });
    await expect(ask({})).rejects.toThrow(/Choose what you are booking/);
    await expect(ask({ sessionId: 'gone' })).rejects.toThrow(/no longer free/);
    const sent = (await ask({ sessionId: 'n', hours: 8 })) as unknown as { made: { id: string }[] };
    const row = await one('bookings', sent.made[0]!.id);
    expect([Number(row['pay_at_venue_amount']), row['currency'], row['session_name']]).toEqual([420, 'ZMW', 'Match']);
    expect(new Date(row['ends_at']).getTime() - new Date(row['starts_at']).getTime()).toBe(90 * 60_000);
    await vb.respondSpaceBooking(svc, ORG, { venueId: v, bookingId: sent.made[0]!.id, decision: 'confirm' });
    // 10:00 to 11:30 is taken, so both types lose every start that touches it.
    expect((await times()).slice(0, 2)).toEqual(['11:30 n', '12:00 h']);
    await expect(vb.walkInBooking(svc, ORG, { venueId: v, spaceId, date: day, startTime: '11:00', sessionId: 'h', guestName: 'Phone' })).rejects.toThrow(/Every unit/);
    await expect(vb.walkInBooking(svc, ORG, { venueId: v, spaceId, date: day, startTime: '12:00', guestName: 'Phone' })).rejects.toThrow(/Choose what is being booked/);
    // Editing the space without sending slot types keeps them.
    await vb.upsertSpace(svc, ORG, { venueId: v, spaceId, name: 'Arena one' });
    expect((await one('venue_spaces', spaceId))['sessions']).toHaveLength(2);
  });

  it('a tee time is shared up to its places', async () => {
    const v = await venue();
    const { spaceId } = (await vb.upsertSpace(svc, ORG, { venueId: v, name: 'First tee', bookingKind: 'tee', tee: { intervalMin: 10, playersPerSlot: 4, firstTee: '07:00', lastTee: '16:00' } })) as { spaceId: string };
    const walk = (players: number) => vb.walkInBooking(svc, ORG, { venueId: v, spaceId, date: day, startTime: '08:00', hours: 1, players, guestName: 'Four ball' });
    const out = await Promise.allSettled([walk(2), walk(2), walk(1)]);
    expect((await q(`select coalesce(sum(players), 0)::int n from bookings where space_id = $1 and status = 'confirmed'`, [spaceId]))[0]!['n']).toBeLessThanOrEqual(4);
    expect(ok(out)).toBe(2);
  });
});

describe('a free slot at a venue', () => {
  it('one place, two confirmations: one gets it, and cancelling tells the other side', async () => {
    const v = await venue();
    const slotInput = { venueId: v, startsAt: iso(Date.now() + 50 * HOUR), endsAt: iso(Date.now() + 52 * HOUR), capacity: 1, repeatWeeks: 1 };
    const published = await Promise.allSettled([actions.createVenueSlot(svc, ORG, slotInput as never), actions.createVenueSlot(svc, ORG, slotInput as never)]);
    expect(ok(published)).toBe(1);
    const slot = (await q('select id from venue_slots where venue_id = $1', [v]))[0]!['id'] as string;
    const ask = async (u: string) => ((await actions.requestBooking(svc, u, { venueId: v, slotId: slot })) as { booking: { id: string } }).booking.id;
    const [a, b] = [await ask(A), await ask(B)];
    const twice = await Promise.allSettled([ask(C), ask(C)]);
    expect(ok(twice)).toBe(1);
    const out = await Promise.allSettled([a, b].map((x) => actions.respondBooking(svc, ORG, x, 'confirm')));
    expect(ok(out)).toBe(1);
    expect(why(out)).toEqual(['This slot is fully booked.']);
    const won = ok([out[0]!]) ? a : b;
    const who = won === a ? A : B;
    await expect(ask(STAFF)).rejects.toThrow(/fully booked/);
    const before = (await told('booking_cancelled_by_player')).length;
    await Promise.allSettled([1, 2].map(() => actions.cancelBooking(svc, who, won)));
    expect((await told('booking_cancelled_by_player')).length - before).toBe(2); // the owner and the staff member, once each
    // The place is free again, and what nobody answers lapses at its time.
    expect(await un.expireOffers(svc, new Date(Date.now() + 51 * HOUR))).toMatchObject({ bookings: 2 });
  });
});

describe('entering a competition', () => {
  it('never takes more teams than there are places, and a decision reaches the team once', async () => {
    const c = newId();
    await q(`insert into competitions (id, organiser_id, sport_id, name, kind, format, status, max_entries, starts_on, requires_approval) values ($1,$2,$3,'Cup','tournament','knockout','registration',2,current_date,true)`, [c, ORG, FOOTBALL]);
    const teams = await Promise.all([A, B, C].map((u, i) => team(u, `Entry ${i}`)));
    const enter = (i: number) => comps.registerTeam(svc, [A, B, C][i]!, { competitionId: c, teamId: teams[i]!, contactName: 'X', contactPhone: '0977000000', answers: [] } as never);
    const out = await Promise.allSettled([enter(0), enter(1), enter(2), enter(0)]);
    expect((await q('select count(*)::int n from competition_entries where competition_id = $1', [c]))[0]!['n']).toBe(2);
    expect(why(out).every((m) => /full/.test(m))).toBe(true);
    const mine = (await q('select team_id from competition_entries where competition_id = $1', [c]))[0]!['team_id'];
    await Promise.all([1, 2].map(() => comps.reviewEntry(svc, ORG, { competitionId: c, teamId: mine, decision: 'approve' })));
    expect(await told('entry_reviewed')).toHaveLength(1);
    // Leaving and coming back keeps one entry.
    const captain = [A, B, C][teams.indexOf(mine)]!;
    await comps.withdrawEntry(svc, captain, { competitionId: c, teamId: mine });
    await comps.withdrawEntry(svc, captain, { competitionId: c, teamId: mine });
    expect(await told('entry_withdrawn')).toEqual([ORG]);
    expect(await enter(teams.indexOf(mine))).toEqual({ status: 'pending' });
  });
});
