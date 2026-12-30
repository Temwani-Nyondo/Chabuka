import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { as, pgClient, pgWorld } from './pgTesting.js';

// The school sport year on the real database: who can see and change what, grounds closed by default, and former
// students who reach no pupil.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [HEAD, COACH, OLD, PARENT, STRANGER, PUPIL] = [id(1), id(2), id(3), id(4), id(5), id(6)] as const;
const [SCHOOL, TEAM, SEASON, EVENT] = [id(20), id(31), id(40), id(41)] as const;
const NOW = { now: new Date('2027-03-01T08:00:00Z') };
// A Saturday and a Monday after NOW.
const [SATURDAY, MONDAY] = ['2027-03-06', '2027-03-08'] as const;
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const life = await import('./schoolLife.js');
const grounds = await import('./grounds.js');
const alumni = await import('./alumni.js');
const { runsTeamForOrg } = await import('./sportLeads.js');

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  const people = [HEAD, COACH, OLD, PARENT, STRANGER, PUPIL];
  await db.exec(`insert into auth.users (id, email) values ${people.map((p, i) => `('${p}', 'p${i}@x.test')`).join(',')};
    insert into profiles (id, name) values ('${HEAD}', 'Head'), ('${COACH}', 'Coach'), ('${OLD}', 'Old Boy'), ('${PARENT}', 'Parent'), ('${STRANGER}', 'Stranger'), ('${PUPIL}', 'Pupil') on conflict (id) do update set name = excluded.name;`);
  await q(`update profiles set birth_date = '1990-01-01' where id = any($1::uuid[])`, [[HEAD, COACH, OLD, PARENT, STRANGER]]);
  await q(`update profiles set birth_date = '2016-05-05' where id = $1`, [PUPIL]);
  const [sport] = await q(`select id from sports order by name limit 1`);
  await q(`insert into organisations (id, kind, name, created_by, review_status) values ($1,'school','Hill School',$2,'approved')`, [SCHOOL, HEAD]);
  await q(`insert into org_staff (org_id, user_id, role) values ($1,$2,'director'), ($1,$3,'coach') on conflict (org_id, user_id) do update set role = excluded.role`, [SCHOOL, HEAD, COACH]);
  await q(`insert into org_members (org_id, player_id) values ($1,$2)`, [SCHOOL, PUPIL]);
  await q(`insert into guardianships (child_id, guardian_id) values ($1,$2)`, [PUPIL, PARENT]);
  await q(`insert into teams (id, name, sport_id, created_by, org_id) values ($1,'Side',$2,$3,$4)`, [TEAM, sport!.id, HEAD, SCHOOL]);
  await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'player')`, [TEAM, PUPIL]);
  await q(`insert into seasons (id, org_id, name, starts_on, status, kind, between_units, created_by) values ($1,$2,'Sports day',$3,'open','sports_day','houses',$4)`, [SEASON, SCHOOL, SATURDAY, HEAD]);
  await q(`insert into activity_events (id, season_id, name, born_from, born_to) values ($1,$2,'100 m',2015,2017)`, [EVENT, SEASON]);
}, 120_000);
afterAll(() => db.close());

describe('the school sport year', () => {
  it('keeps the timetable and rota for staff, changed by the office only', async () => {
    await expect(life.addLesson(svc, COACH, { orgId: SCHOOL, weekday: 1, starts: '10:00', ends: '11:00', className: 'Grade 4' })).rejects.toMatchObject({ status: 403 });
    await expect(life.timetable(svc, STRANGER, SCHOOL)).rejects.toMatchObject({ status: 404 });
    await expect(life.addDuty(svc, HEAD, { orgId: SCHOOL, staffUserId: STRANGER, date: SATURDAY, what: 'Gate' })).rejects.toMatchObject({ status: 409 });
    await life.addDuty(svc, HEAD, { orgId: SCHOOL, staffUserId: COACH, date: SATURDAY, what: 'Gate', time: '08:00' });
    const calendar = await life.orgCalendar(svc, COACH, SCHOOL, NOW);
    expect(calendar.items.map((i) => i.kind).sort()).toEqual(['activity', 'duty']);
  });

  it('runs a sports day: the run sheet is the organiser’s, entries are the school’s own pupils in the age group', async () => {
    await expect(life.setEventTime(svc, COACH, { seasonId: SEASON, eventId: EVENT, startsAt: '09:15', place: 'Track', inCharge: null })).rejects.toMatchObject({ status: 403 });
    await life.setEventTime(svc, HEAD, { seasonId: SEASON, eventId: EVENT, startsAt: '09:15', place: 'Track', inCharge: 'Coach' });
    await expect(life.setEntries(svc, HEAD, { seasonId: SEASON, eventId: EVENT, orgId: SCHOOL, playerIds: [STRANGER] })).rejects.toMatchObject({ status: 409 });
    await life.setEntries(svc, COACH, { seasonId: SEASON, eventId: EVENT, orgId: SCHOOL, playerIds: [PUPIL] });
    expect((await life.runSheet(svc, COACH, SEASON)).events[0]).toMatchObject({ startsAt: '09:15', place: 'Track', entries: [{ name: 'Pupil' }] });
    await expect(life.runSheet(svc, STRANGER, SEASON)).rejects.toMatchObject({ status: 404 });
    expect((await life.myEntries(svc, PARENT, NOW)).entries).toEqual([{ activity: 'Sports day', date: SATURDAY, event: '100 m', time: '09:15', place: 'Track', child: 'Pupil' }]);
    expect((await life.myEntries(svc, STRANGER, NOW)).entries).toEqual([]);
  });

  it('lets a staff patron run the club, only while they are staff', async () => {
    expect(await runsTeamForOrg(svc, TEAM, COACH)).toBe(false);
    await expect(life.setPatron(svc, HEAD, { orgId: SCHOOL, teamId: TEAM, staffUserId: STRANGER })).rejects.toMatchObject({ status: 409 });
    await life.setPatron(svc, HEAD, { orgId: SCHOOL, teamId: TEAM, staffUserId: COACH });
    expect(await runsTeamForOrg(svc, TEAM, COACH)).toBe(true);
  });
});

describe('the school’s own grounds', () => {
  let field = '';
  const ask = (who: string, date: string, from = '09:00', to = '10:00') => grounds.requestSpace(svc, who, { spaceId: field, date, from, to, responsibleName: 'An Adult' }, NOW);

  it('are closed, and not listed, until the school opens hours', async () => {
    field = (await grounds.saveSpace(svc, HEAD, { orgId: SCHOOL, name: 'Field' })).spaceId;
    expect((await grounds.openSpaces(svc, SCHOOL, NOW)).spaces).toEqual([]);
    await expect(ask(STRANGER, SATURDAY)).rejects.toMatchObject({ status: 404 });
  });

  it('never open a primary school on weekdays', async () => {
    const open = { orgId: SCHOOL, spaceId: field, name: 'Field', from: '08:00', to: '17:00', audiences: ['former_students'] };
    await expect(grounds.saveSpace(svc, HEAD, { ...open, days: [6] })).rejects.toMatchObject({ status: 409 });
    await grounds.setLevel(svc, HEAD, { orgId: SCHOOL, level: 'primary' });
    await expect(grounds.saveSpace(svc, HEAD, { ...open, days: [1, 6] })).rejects.toMatchObject({ status: 409 });
    await grounds.saveSpace(svc, HEAD, { ...open, days: [6] });
    expect((await grounds.openSpaces(svc, SCHOOL, NOW)).spaces).toHaveLength(1);
    await expect(ask(STRANGER, MONDAY)).rejects.toMatchObject({ status: 403 });
  });

  it('take a former student the school approved, and a person says yes', async () => {
    await expect(ask(OLD, SATURDAY)).rejects.toMatchObject({ status: 403 });
    await alumni.applyAlumni(svc, OLD, { orgId: SCHOOL, nameAtSchool: 'Old Boy', yearLeft: 2008 });
    await expect(alumni.alumniList(svc, COACH, SCHOOL)).rejects.toMatchObject({ status: 403 });
    await alumni.decideAlumni(svc, HEAD, { orgId: SCHOOL, userId: OLD, approve: true });
    await expect(ask(OLD, SATURDAY, '07:00', '08:00')).rejects.toMatchObject({ status: 409 });
    const { requestId } = await ask(OLD, SATURDAY);
    await expect(grounds.decideSpaceRequest(svc, COACH, { requestId, approve: true })).rejects.toMatchObject({ status: 404 });
    expect((await grounds.decideSpaceRequest(svc, HEAD, { requestId, approve: true })).state).toBe('approved');
    await expect(ask(OLD, SATURDAY, '09:30', '10:30')).rejects.toMatchObject({ status: 409 });
    expect((await grounds.openSpaces(svc, SCHOOL, NOW)).spaces[0]!.taken).toEqual([{ date: SATURDAY, from: '09:00', to: '10:00' }]);
  });

  it('and being a former student shows no pupil', async () => {
    const seen = await as(db, 'authenticated', OLD, (run) => run(`select can_see_roster('${TEAM}') as ok`));
    expect(seen[0]!['ok']).toBe(false);
    await expect(as(db, 'authenticated', OLD, (run) => run('select * from activity_entries'))).rejects.toThrow(/permission denied/);
    await expect(life.awards(svc, OLD, SCHOOL)).rejects.toMatchObject({ status: 404 });
  });
});

describe('a university club’s student captain', () => {
  const [UNI, CLUB] = [id(50), id(51)] as const;

  it('is an adult in the squad, named by the office, and never at a school', async () => {
    const orgs = await import('./orgs.js');
    const [sport] = await q(`select id from sports order by name limit 1`);
    await q(`insert into organisations (id, kind, name, created_by, review_status) values ($1,'university','Lake University',$2,'approved')`, [UNI, HEAD]);
    await q(`insert into org_staff (org_id, user_id, role) values ($1,$2,'director') on conflict (org_id, user_id) do nothing`, [UNI, HEAD]);
    await q(`insert into teams (id, name, sport_id, created_by, org_id) values ($1,'Club',$2,$3,$4)`, [CLUB, sport!.id, HEAD, UNI]);
    await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'player'), ($1,$3,'player')`, [CLUB, OLD, PUPIL]);
    await expect(orgs.setClubCaptain(svc, HEAD, { teamId: TEAM, playerId: PUPIL })).rejects.toMatchObject({ status: 409 });
    await expect(orgs.setClubCaptain(svc, OLD, { teamId: CLUB, playerId: OLD })).rejects.toMatchObject({ status: 404 });
    await expect(orgs.setClubCaptain(svc, HEAD, { teamId: CLUB, playerId: PUPIL })).rejects.toMatchObject({ status: 409 });
    await expect(orgs.setClubCaptain(svc, HEAD, { teamId: CLUB, playerId: STRANGER })).rejects.toMatchObject({ status: 409 });
    await orgs.setClubCaptain(svc, HEAD, { teamId: CLUB, playerId: OLD });
    const team = (await orgs.orgView(svc, HEAD, UNI)).teams[0]!;
    expect(team.captainId).toBe(OLD);
    expect(team.squad).toContain(OLD);
    expect(team.coaches).not.toContain(OLD);
    await orgs.setClubCaptain(svc, HEAD, { teamId: CLUB, playerId: null });
    expect((await q(`select role from team_members where team_id = $1 and user_id = $2`, [CLUB, OLD]))[0]!.role).toBe('player');
  });
});

describe('hiring the grounds out, and booking them yourself', () => {
  const sold: Record<string, any>[] = [];
  const fetch = (async (_url: string, init?: { body?: string }) => {
    sold.push(JSON.parse(init?.body ?? '{}'));
    return new Response(JSON.stringify({ eventId: `ground-${sold.length}`, checkoutUrl: `https://waitapp.test/checkout/g${sold.length}/`, currency: 'ZMW', status: 'pending_review' }), { status: 201 });
  }) as unknown as typeof globalThis.fetch;
  const deps = { ...NOW, fetch };
  const NEXT_SATURDAY = '2027-03-13';
  let court = '';
  const open = () => ({ orgId: SCHOOL, spaceId: court || undefined, name: 'Court', from: '08:00', to: '17:00', days: [6], audiences: ['anyone'], price: 150 });
  const ask = (from: string, to: string) => grounds.requestSpace(svc, STRANGER, { spaceId: court, date: NEXT_SATURDAY, from, to, responsibleName: 'An Adult' }, NOW);

  beforeAll(async () => {
    process.env.WAITAPP_PARTNER_SECRET = 'test-secret-of-enough-length';
    process.env.WAITAPP_TOKEN_KEY = Buffer.alloc(32, 9).toString('base64');
  });

  it('puts an hourly price on sale in the school’s own account, once per price', async () => {
    await expect(grounds.saveSpace(svc, HEAD, open(), deps)).rejects.toMatchObject({ status: 409 });
    const { encryptToken } = await import('./waitapp.js');
    await q(`insert into entity_waitapp_links (entity_kind, entity_id, restaurant_id, token_enc, payee_name) values ('org',$1,'r1',$2,'Head')`, [SCHOOL, encryptToken('school-token')]);
    const made = await grounds.saveSpace(svc, HEAD, open(), deps);
    court = made.spaceId;
    expect(made.checking).toBe(true);
    expect(sold[0]).toMatchObject({ entryKind: 'grounds', standing: true, listed: false, tiers: [{ price: 150 }] });
    await grounds.saveSpace(svc, HEAD, open(), deps);
    expect(sold).toHaveLength(1);
    expect((await grounds.openSpaces(svc, SCHOOL, NOW)).spaces.find((x) => x.id === court)).toMatchObject({ price: 150, currency: 'ZMW' });
  });

  it('charges an outsider by the whole hour, payable only after the yes, and counts only that sale', async () => {
    await (await import('./sales.js')).recordSale(svc, 'ground-1', 'live');
    await expect(ask('09:00', '10:30')).rejects.toMatchObject({ status: 400 });
    const { requestId } = await ask('09:00', '11:00');
    const mine = async () => (await grounds.mySpaceRequests(svc, STRANGER, SCHOOL, NOW)).requests.find((r) => r.id === requestId)!;
    expect(await mine()).toMatchObject({ amount: 300, payUrl: null });
    await grounds.decideSpaceRequest(svc, HEAD, { requestId, approve: true });
    expect(decodeURIComponent((await mine()).payUrl!)).toContain(`cref=grounds:${requestId}&qty=2`);
    const paid = { eventId: 'ground-1', paymentId: 'g-pay-1', ticketIds: ['a', 'b'], amount: 300, ref: grounds.groundsRef(requestId) };
    await grounds.recordGroundsPayment(svc, { ...paid, eventId: 'another-sale', paymentId: 'g-pay-0' });
    expect((await mine()).paid).toBe(0);
    await grounds.recordGroundsPayment(svc, paid);
    await grounds.recordGroundsPayment(svc, paid);
    expect(await mine()).toMatchObject({ paid: 300, payUrl: null });
    await grounds.groundsRefunded(svc, 'ground-1', ['a']);
    expect((await mine()).paid).toBe(0);
  });

  it('gives the school’s own classes and teams the space free, without a double booking', async () => {
    await expect(grounds.bookOwn(svc, STRANGER, { spaceId: court, date: MONDAY, from: '14:00', to: '15:00', teamId: TEAM }, NOW)).rejects.toMatchObject({ status: 403 });
    await expect(grounds.bookOwn(svc, PUPIL, { spaceId: court, date: MONDAY, from: '14:00', to: '15:00', teamId: TEAM }, NOW)).rejects.toMatchObject({ status: 403 });
    await grounds.bookOwn(svc, COACH, { spaceId: court, date: MONDAY, from: '14:00', to: '15:00', teamId: TEAM }, NOW);
    await expect(grounds.bookOwn(svc, COACH, { spaceId: court, date: MONDAY, from: '14:30', to: '15:30', className: 'Grade 4' }, NOW)).rejects.toMatchObject({ status: 409 });
    const view = await grounds.groundsView(svc, HEAD, SCHOOL, NOW);
    expect(view.requests.find((r) => r.forWhom === 'Side')).toMatchObject({ amount: null, status: 'approved' });
    const pitches = await grounds.teamPitches(svc, COACH, TEAM, NOW);
    expect(pitches.bookings).toMatchObject([{ space: 'Court', date: MONDAY }]);
    await grounds.cancelOwn(svc, COACH, { requestId: pitches.bookings[0]!.id });
    expect((await grounds.teamPitches(svc, COACH, TEAM, NOW)).bookings).toEqual([]);
    expect((await grounds.teamPitches(svc, STRANGER, TEAM, NOW)).spaces).toEqual([]);
  });
});
