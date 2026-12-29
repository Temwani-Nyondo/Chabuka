import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// Faults the stress testers found in teams, games and venue bookings, kept fixed.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));
vi.mock('./supabase.js', async (real) => ({ ...(await real<object>()), createServiceClient: () => svc }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [OWNER, CAP, MATE, RIVAL, DEPUTY] = [id(1), id(2), id(3), id(4), id(5)] as const;
const VENUE = id(10);
const [REDS, BLUES] = [id(20), id(21)] as const;
const FOOTBALL = id(40);
const dayIn = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

const [vb, actions, invites, , lc] = await Promise.all([import('./venueBooking.js'), import('./actions.js'), import('./invites.js'), import('./teamAdmin.js'), import('./lifecycle.js')]);
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const told = async (type: string) => (await q('select user_id from notifications where type = $1', [type])).map((r) => String(r['user_id'])).sort();
let spaceId = '';

async function book(who: string, date: string, startTime: string, body: object = {}) {
  const sent = (await vb.requestSpace(svc, who, { venueId: VENUE, spaceId, date, startTime, hours: 1, ...body })) as unknown as { made: { id: string }[] };
  return sent.made[0]!.id;
}
const confirm = (bookingId: string) => vb.respondSpaceBooking(svc, OWNER, { venueId: VENUE, bookingId, decision: 'confirm' });

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`
    insert into auth.users (id, email) values ('${OWNER}','o@x.test'), ('${CAP}','c@x.test'), ('${MATE}','m@x.test'), ('${RIVAL}','r@x.test'), ('${DEPUTY}','d@x.test');
    insert into profiles (id, name) values ('${OWNER}','Owner'), ('${CAP}','Cap'), ('${MATE}','Mate'), ('${RIVAL}','Rival'), ('${DEPUTY}','Deputy') on conflict (id) do update set name = excluded.name;
    delete from sports where lower(name) = 'football';
    insert into sports (id, name) values ('${FOOTBALL}','Football');
    insert into teams (id, name, sport_id, area, created_by) values ('${REDS}','Reds','${FOOTBALL}','Kabulonga','${CAP}'), ('${BLUES}','Blues','${FOOTBALL}','Woodlands','${RIVAL}');
    insert into team_members (team_id, user_id, role) values ('${REDS}','${CAP}','owner'), ('${REDS}','${MATE}','player'), ('${BLUES}','${RIVAL}','owner'), ('${BLUES}','${DEPUTY}','captain') on conflict (team_id, user_id) do update set role = excluded.role;
  `);
  await q(`insert into venues (id, name, owner_id, status, sports, opening_hours) values ($1,'Arena',$2,'approved','{Football}','{}')`, [VENUE, OWNER]);
  spaceId = ((await vb.upsertSpace(svc, OWNER, { venueId: VENUE, name: 'Pitch', unitCount: 2 })) as { spaceId: string }).spaceId;
}, 600_000);
afterAll(() => db.close());

describe('teams', () => {
  it('a captain who did not make the team can rename it', async () => {
    await actions.updateTeam(svc, DEPUTY, { teamId: BLUES, name: 'Blue Hawks' });
    expect((await q('select name from teams where id = $1', [BLUES]))[0]!['name']).toBe('Blue Hawks');
  });

  it('a player a captain removed cannot walk back in with the old link', async () => {
    const link = await invites.groupInviteLink(svc, CAP, { teamId: REDS });
    await actions.removeMember(svc, CAP, { teamId: REDS, userId: MATE });
    await expect(invites.claimInvite(svc, MATE, { code: link.code })).rejects.toThrow(/took you out/);
    await invites.revokeTeamLinks(svc, CAP, { teamId: REDS });
    const fresh = await invites.groupInviteLink(svc, CAP, { teamId: REDS });
    await invites.claimInvite(svc, MATE, { code: fresh.code });
    expect(await q('select 1 from team_members where team_id = $1 and user_id = $2', [REDS, MATE])).toHaveLength(1);
  });

  it('either side can call off a team match, and both squads hear', async () => {
    const window = { windowStart: `${dayIn(9)}T10:00:00Z`, windowEnd: `${dayIn(9)}T12:00:00Z`, area: 'Kabulonga', level: 'recreational' as const, radiusKm: 10 };
    const post = { teamId: REDS, opponentTeamId: BLUES, ...window };
    const posted = (await actions.postChallenge(svc, CAP, post)) as { challenge: { id: string } };
    await expect(actions.postChallenge(svc, CAP, post)).rejects.toThrow(/already/);
    const { matchId } = (await actions.acceptChallenge(svc, RIVAL, posted.challenge.id, BLUES)) as { matchId: string };
    await db.exec('delete from notifications');
    await actions.updateMatch(svc, DEPUTY, { matchId, status: 'cancelled', reason: 'Flooded' });
    expect(await told('game_cancelled')).toEqual([CAP, MATE, RIVAL].sort());
  });
});

describe('venue bookings', () => {
  it('an open game stops taking players when the venue cancels', async () => {
    const b = await book(CAP, dayIn(4), '08:00', { purpose: 'open', game: { sportId: FOOTBALL, capacity: 10 } });
    await confirm(b);
    await vb.cancelSpaceBooking(svc, OWNER, { venueId: VENUE, bookingId: b, reason: 'Flooded' });
    const [m] = await q('select m.status from bookings b join matches m on m.id = b.match_id where b.id = $1', [b]);
    expect(m!['status']).toBe('postponed');
  });

  it('fewer units keeps every confirmed booking on a unit, or refuses', async () => {
    const one = await book(CAP, dayIn(5), '08:00');
    const two = await book(RIVAL, dayIn(5), '08:00');
    await confirm(one);
    await confirm(two);
    await expect(vb.upsertSpace(svc, OWNER, { venueId: VENUE, spaceId, name: 'Pitch', unitCount: 1 })).rejects.toThrow(/confirmed for the same time/);
    await vb.cancelSpaceBooking(svc, CAP, { bookingId: one });
    await vb.upsertSpace(svc, OWNER, { venueId: VENUE, spaceId, name: 'Pitch', unitCount: 1 });
    expect((await q('select unit_no from bookings where id = $1', [two]))[0]!['unit_no']).toBe(1);
  });

  it('a request months ahead shows, and dates and phones have to be real', async () => {
    await book(CAP, dayIn(150), '09:00');
    const requests = await vb.getRequests(svc, OWNER, VENUE);
    expect(requests.some((r) => r.dates.includes(dayIn(150)))).toBe(true);
    await expect(book(CAP, '2027-02-30', '09:00')).rejects.toThrow(/does not exist/);
    await expect(book(CAP, dayIn(6), '09:00', { phone: 'abcdefgh' })).rejects.toThrow(/phone number/);
  });

  it('a cancelled competition takes its requests back', async () => {
    const comp = id(60);
    await q(`insert into competitions (id, organiser_id, sport_id, name, kind, status, max_entries, starts_on) values ($1,$2,$3,'Cup','tournament','registration',8,current_date)`, [comp, CAP, FOOTBALL]);
    const b = await book(CAP, dayIn(20), '09:00', { competitionId: comp });
    await lc.commit(svc, { event: { entity: 'competitions', entity_id: comp, type: 'cancel', actor_id: CAP }, writes: [{ op: 'update', table: 'competitions', where: { id: comp }, set: { status: 'cancelled' } }] });
    expect((await q('select status from bookings where id = $1', [b]))[0]!['status']).toBe('cancelled');
    await expect(book(CAP, dayIn(21), '09:00', { competitionId: comp })).rejects.toThrow(/cancelled/);
  });
});
