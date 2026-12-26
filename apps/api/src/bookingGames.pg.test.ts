import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// What a confirmed booking makes, and exactly who hears about it, once.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));
vi.mock('./supabase.js', async (real) => ({ ...(await real<object>()), createServiceClient: () => svc }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [OWNER, CAP, MATE, RIVAL, FAN] = [id(1), id(2), id(3), id(4), id(5)] as const;
const VENUE = id(10);
const [REDS, BLUES] = [id(20), id(21)] as const;
const FOOTBALL = id(40);
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const dayIn = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

const [vb, actions, games] = await Promise.all([import('./venueBooking.js'), import('./actions.js'), import('./bookingGames.js')]);
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const told = async (type: string) => (await q('select user_id from notifications where type = $1', [type])).map((r) => String(r['user_id'])).sort();
let spaceId = '';

async function book(who: string, date: string, startTime: string, body: object) {
  const sent = (await vb.requestSpace(svc, who, { venueId: VENUE, spaceId, date, startTime, hours: 1, ...body })) as unknown as { made: { id: string }[] };
  return sent.made.map((m) => m.id);
}
const confirm = (bookingId: string) => vb.respondSpaceBooking(svc, OWNER, { venueId: VENUE, bookingId, decision: 'confirm' });
const gameOf = async (bookingId: string) => (await q('select m.* from bookings b join matches m on m.id = b.match_id where b.id = $1', [bookingId]))[0];
const clear = () => db.exec('delete from notifications');

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`
    insert into auth.users (id, email) values ('${OWNER}','o@x.test'), ('${CAP}','c@x.test'), ('${MATE}','m@x.test'), ('${RIVAL}','r@x.test'), ('${FAN}','f@x.test');
    insert into profiles (id, name) values ('${OWNER}','Owner'), ('${CAP}','Cap'), ('${MATE}','Mate'), ('${RIVAL}','Rival'), ('${FAN}','Fan') on conflict (id) do update set name = excluded.name;
    delete from sports where lower(name) = 'football';
    insert into sports (id, name) values ('${FOOTBALL}','Football');
    insert into teams (id, name, sport_id, area, created_by) values ('${REDS}','Reds','${FOOTBALL}','Kabulonga','${CAP}'), ('${BLUES}','Blues','${FOOTBALL}','Woodlands','${RIVAL}');
    insert into team_members (team_id, user_id, role) values ('${REDS}','${CAP}','owner'), ('${REDS}','${MATE}','player'), ('${BLUES}','${RIVAL}','owner') on conflict (team_id, user_id) do update set role = excluded.role;
    insert into user_follows (user_id, subject_type, subject_id) values ('${FAN}','venue','${VENUE}');
  `);
  await q(`insert into venues (id, name, owner_id, status, sports, opening_hours) values ($1,'Arena',$2,'approved','{Football}',$3)`, [VENUE, OWNER, JSON.stringify(Object.fromEntries(DAYS.map((d) => [d, { open: '06:00', close: '22:00' }])))]);
  spaceId = ((await vb.upsertSpace(svc, OWNER, { venueId: VENUE, name: 'Pitch', hourlyPrice: 300, unitCount: 1 })) as { spaceId: string }).spaceId;
}, 120_000);
afterAll(() => db.close());

describe('a booking decides who hears', () => {
  it('a team session: nobody until the venue confirms, then the squad, once', async () => {
    await clear();
    await expect(book(MATE, dayIn(3), '07:00', { purpose: 'team', teamId: REDS })).rejects.toThrow(/captain/);
    const [b] = await book(CAP, dayIn(3), '08:00', { purpose: 'team', teamId: REDS });
    expect(await told('team_booking')).toEqual([]);
    await confirm(b!);
    await games.makeBookingGames(svc, 'bookings', b!);
    expect(await told('team_booking')).toEqual([MATE]);
    expect(await gameOf(b!)).toMatchObject({ team_id: REDS, visibility: 'private', title: 'Reds training' });
  });

  it('a match: the other side is challenged and takes up the same game', async () => {
    await clear();
    const [b] = await book(CAP, dayIn(4), '08:00', { purpose: 'team', teamId: REDS, game: { kind: 'match', opponentTeamId: BLUES } });
    await confirm(b!);
    expect(await told('team_challenged')).toEqual([RIVAL]);
    const match = await gameOf(b!);
    const [ch] = await q('select * from challenges where match_id = $1', [match!['id']]);
    expect(ch).toMatchObject({ target_team_id: BLUES, status: 'open' });
    await expect(actions.proposeTime(svc, RIVAL, ch!['id'], BLUES, `${dayIn(9)}T10:00:00Z`)).rejects.toThrow(/booked/);
    await actions.acceptChallenge(svc, RIVAL, ch!['id'], BLUES);
    expect(await gameOf(b!)).toMatchObject({ id: match!['id'], kind: 'team-vs-team', title: 'Reds vs Blues', visibility: 'public' });
  });

  it('a match turned down leaves the booking and the session', async () => {
    const [b] = await book(CAP, dayIn(5), '08:00', { purpose: 'team', teamId: REDS, game: { kind: 'match', opponentTeamId: BLUES } });
    await confirm(b!);
    const match = await gameOf(b!);
    await clear();
    const [ch] = await q('select id from challenges where match_id = $1', [match!['id']]);
    await actions.declineChallenge(svc, RIVAL, ch!['id']);
    expect((await q('select status from challenges where id = $1', [ch!['id']]))[0]!['status']).toBe('declined');
    expect(await told('challenge_declined')).toEqual([CAP]);
    expect((await gameOf(b!))!['status']).toBe('open');
  });

  it('an open game goes public to followers, one message for a block of weeks', async () => {
    await clear();
    const ids = await book(CAP, dayIn(6), '08:00', { purpose: 'open', weeks: 3, game: { sportId: FOOTBALL, capacity: 10 } });
    expect(ids).toHaveLength(3);
    const [g] = await q('select group_id from bookings where id = $1', [ids[0]]);
    await vb.respondSpaceBooking(svc, OWNER, { venueId: VENUE, groupId: g!['group_id'], decision: 'confirm' });
    expect(await told('venue_new_game')).toEqual([FAN]);
    const made = await q('select visibility from matches where organiser_id = $1 and title = $2', [CAP, 'Football at Arena']);
    expect(made).toHaveLength(3);
    expect(made.every((m) => m['visibility'] === 'public')).toBe(true);
  });

  it('a private booking tells nobody else; a declined one makes nothing', async () => {
    await clear();
    const [p] = await book(CAP, dayIn(7), '09:00', { purpose: 'private' });
    await confirm(p!);
    expect(await gameOf(p!)).toBeUndefined();
    const [d] = await book(CAP, dayIn(8), '09:00', { purpose: 'team', teamId: REDS });
    await vb.respondSpaceBooking(svc, OWNER, { venueId: VENUE, bookingId: d!, decision: 'decline' });
    expect(await gameOf(d!)).toBeUndefined();
    expect(await told('team_booking')).toEqual([]);
    expect(await told('venue_new_game')).toEqual([]);
  });

  it('the venue cancelling tells everyone playing; the game stays', async () => {
    const [b] = await book(CAP, dayIn(9), '08:00', { purpose: 'team', teamId: REDS });
    await confirm(b!);
    await clear();
    await vb.cancelSpaceBooking(svc, OWNER, { venueId: VENUE, bookingId: b!, reason: 'Flooded' });
    expect(await told('booking_game_unvenued')).toEqual([CAP, MATE]);
    expect((await gameOf(b!))!['status']).toBe('open');
  });

  it('the booker can call the game off with the booking', async () => {
    const [b] = await book(CAP, dayIn(10), '08:00', { purpose: 'team', teamId: REDS });
    await confirm(b!);
    await vb.cancelSpaceBooking(svc, CAP, { bookingId: b!, cancelGame: true });
    expect((await gameOf(b!))!['status']).toBe('cancelled');
  });
});
