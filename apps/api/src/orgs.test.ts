import { afterEach, describe, expect, it } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';
import * as o from './orgs.js';
import * as a from './adminTools.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DIRECTOR = id(1);
const COACH = id(2);
const PARENT = id(3);
const STRANGER = id(4);
const SPORT = id(40);
const ADMIN = id(5);
const ADMIN2 = id(6);
const NOW = new Date('2026-11-26T10:00:00Z');

function world() {
  const names = ['profiles', 'organisations', 'org_staff', 'org_members', 'roster_claims', 'staff_invites', 'teams', 'team_members', 'guardianships', 'platform_admins', 'sports', 'competition_entries', 'competitions', 'admin_audit',
    'circles', 'circle_members', 'circle_admins', 'circle_teams', 'circle_moderators', 'circle_join_requests', 'circle_invites', 'user_sports', 'org_join_requests', 'notifications', 'staff_declarations', 'pupil_access_log', 'child_consents', 'consent_events'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  const keys: Record<string, (x: Row) => string> = {
    org_staff: (x) => `${String(x['org_id'])}:${String(x['user_id'])}`,
    org_members: (x) => `${String(x['org_id'])}:${String(x['player_id'])}`,
    team_members: (x) => `${String(x['team_id'])}:${String(x['user_id'])}`,
    guardianships: (x) => `${String(x['guardian_id'])}:${String(x['child_id'])}`,
    platform_admins: (x) => String(x['user_id']),
    roster_claims: (x) => String(x['code']),
    staff_invites: (x) => String(x['code']),
    circle_members: (x) => `${String(x['circle_id'])}:${String(x['user_id'])}`,
    circle_admins: (x) => `${String(x['circle_id'])}:${String(x['user_id'])}`,
    circle_teams: (x) => `${String(x['circle_id'])}:${String(x['team_id'])}`,
    circle_moderators: (x) => `${String(x['circle_id'])}:${String(x['user_id'])}`,
    circle_join_requests: (x) => `${String(x['circle_id'])}:${String(x['user_id'])}`,
    circle_invites: (x) => `${String(x['circle_id'])}:${String(x['user_id'])}`,
    user_sports: (x) => `${String(x['user_id'])}:${String(x['sport_id'])}`,
    org_join_requests: (x) => `${String(x['org_id'])}:${String(x['user_id'])}`,
  };
  let n = 100;
  const client = {
    from(table: string) {
      const map = t[table];
      if (!map) throw new Error(`unexpected table ${table}`);
      return new FakeQuery(map, keys[table] ?? ((x) => {
        if (!x['id']) x['id'] = id(n++);
        return String(x['id']);
      }));
    },
    auth: { admin: { listUsers: async () => ({ data: { users: [{ id: ADMIN2, email: 'new.admin@example.com' }] } }), createUser: async () => ({ data: { user: { id: id(n++) } }, error: null }), deleteUser: async () => ({ error: null }) } },
  };
  for (const u of [DIRECTOR, COACH, PARENT, STRANGER, ADMIN, ADMIN2]) t['profiles']!.set(u, { id: u, account_kind: 'adult', birth_year: 1985 });
  t['sports']!.set(SPORT, { id: SPORT, name: 'netball' });
  return { t, svc: withRpc(client) as never };
}

afterEach(() => {
  delete process.env['CHILD_PROFILES_ENABLED'];
});

async function school() {
  const w = world();
  const { orgId } = await o.createOrg(w.svc, DIRECTOR, { kind: 'school', name: 'Kabulonga Primary', safeguardingAccepted: true });
  w.t['organisations']!.get(orgId)!['review_status'] = 'approved';
  return { ...w, orgId };
}

async function pendingSchool() {
  const w = world();
  const { orgId } = await o.createOrg(w.svc, DIRECTOR, { kind: 'school', name: 'Kabulonga Primary', safeguardingAccepted: true });
  w.t['platform_admins']!.set(ADMIN, { user_id: ADMIN, level: 'admin' });
  return { ...w, orgId };
}

describe('organisations', () => {
  it('the creator is the director; strangers see nothing', async () => {
    const w = await school();
    expect(w.t['org_staff']!.get(`${w.orgId}:${DIRECTOR}`)).toMatchObject({ role: 'director' });
    await expect(o.orgView(w.svc, STRANGER, w.orgId, { now: NOW })).rejects.toThrow(/not found/);
  });

  it('staff join by invite link with the role it carries; only directors invite; the last director stays', async () => {
    const w = await school();
    await expect(o.inviteStaff(w.svc, STRANGER, { orgId: w.orgId, role: 'coach' })).rejects.toThrow(/not found/);
    const inv = await o.inviteStaff(w.svc, DIRECTOR, { orgId: w.orgId, role: 'coach' }, { now: NOW });
    await o.claimStaffInvite(w.svc, COACH, { code: inv.code }, { now: NOW });
    expect(w.t['org_staff']!.get(`${w.orgId}:${COACH}`)).toMatchObject({ role: 'coach' });
    await expect(o.inviteStaff(w.svc, COACH, { orgId: w.orgId, role: 'director' })).rejects.toThrow(/cannot do that/);
    await expect(o.removeStaff(w.svc, DIRECTOR, { orgId: w.orgId, staffUserId: DIRECTOR })).rejects.toThrow(/always has one/);
  });
});

describe('roster', () => {
  it('is closed until children are switched on; then adds under-18s with claim links and skips the rest', async () => {
    const w = await school();
    const rows = [
      { name: 'Chipo Banda', birthDate: '2014-05-01', sex: 'female', grade: 'Grade 6', formDate: '2026-01-10', formNumber: 'C-1' },
      { name: 'Grown Up', birthDate: '2000-01-01', sex: 'male', formDate: '2026-01-10', formNumber: 'C-1' },
      { name: 'Bad Row', birthDate: '01/05/2014', sex: 'female', formDate: '2026-01-10', formNumber: 'C-1' },
    ];
    await expect(o.importRoster(w.svc, DIRECTOR, { orgId: w.orgId, rows }, { now: NOW })).rejects.toThrow(/coming soon/);
    process.env['CHILD_PROFILES_ENABLED'] = 'true';
    const out = await o.importRoster(w.svc, DIRECTOR, { orgId: w.orgId, rows }, { now: NOW });
    expect(out.added.map((a) => a.name)).toEqual(['Chipo Banda']);
    expect(out.added[0]!.claimUrl).toMatch(/\/r\/R-/);
    expect(out.skipped.map((s) => s.reason)).toEqual([expect.stringMatching(/18 or over/), expect.stringMatching(/YYYY-MM-DD/)]);
    // The same file again does not make duplicates.
    w.t['profiles']!.set(out.added[0]!.playerId, { id: out.added[0]!.playerId, name: 'Chipo Banda', birth_date: '2014-05-01', account_kind: 'child' });
    const again = await o.importRoster(w.svc, DIRECTOR, { orgId: w.orgId, rows: [rows[0]] }, { now: NOW });
    expect(again.added).toEqual([]);
    expect(again.skipped[0]!.reason).toMatch(/Already/);
  });

  it('gives a coach neither birth dates nor parent links', async () => {
    process.env['CHILD_PROFILES_ENABLED'] = 'true';
    const w = await school();
    const out = await o.importRoster(w.svc, DIRECTOR, { orgId: w.orgId, rows: [{ name: 'Chipo Banda', birthDate: '2014-05-01', sex: 'female', formDate: '2026-01-10', formNumber: 'C-1' }] }, { now: NOW });
    const kid = out.added[0]!.playerId;
    w.t['profiles']!.set(kid, { id: kid, name: 'Chipo Banda', birth_date: '2014-05-01', account_kind: 'child' });
    w.t['org_staff']!.set(`${w.orgId}:${COACH}`, { org_id: w.orgId, user_id: COACH, role: 'coach' });
    // Until the director confirms the coach has been checked, the coach sees no pupils.
    expect((await o.orgView(w.svc, COACH, w.orgId, { now: NOW })).players).toEqual([]);
    w.t['staff_declarations']!.set(`${w.orgId}:${COACH}`, { org_id: w.orgId, user_id: COACH });
    const mine = (await o.orgView(w.svc, DIRECTOR, w.orgId, { now: NOW })).players[0]!;
    expect(mine.birthDate).toBe('2014-05-01');
    expect(mine.claimUrl).toMatch(/\/r\/R-/);
    const theirs = (await o.orgView(w.svc, COACH, w.orgId, { now: NOW })).players[0]!;
    expect(theirs).toMatchObject({ name: 'Chipo Banda', age: mine.age, birthDate: null, claimUrl: null });
  });

  it('coaches cannot upload rosters', async () => {
    process.env['CHILD_PROFILES_ENABLED'] = 'true';
    const w = await school();
    w.t['org_staff']!.set(`${w.orgId}:${COACH}`, { org_id: w.orgId, user_id: COACH, role: 'coach' });
    await expect(o.importRoster(w.svc, COACH, { orgId: w.orgId, rows: [{ name: 'A B', birthDate: '2014-01-01', sex: 'male', formDate: '2026-01-10', formNumber: 'C-1' }] })).rejects.toThrow(/cannot do that/);
  });

  it('a parent claims a child only with the matching date of birth, and becomes the main guardian', async () => {
    process.env['CHILD_PROFILES_ENABLED'] = 'true';
    const w = await school();
    const out = await o.importRoster(w.svc, DIRECTOR, { orgId: w.orgId, rows: [{ name: 'Chipo Banda', birthDate: '2014-05-01', sex: 'female', formDate: '2026-01-10', formNumber: 'C-1' }] }, { now: NOW });
    const kid = out.added[0]!;
    w.t['profiles']!.set(kid.playerId, { id: kid.playerId, name: 'Chipo Banda', birth_date: '2014-05-01', account_kind: 'child' });
    const c = kid.claimUrl.split('/r/')[1]!;
    await expect(o.claimRoster(w.svc, PARENT, { code: c, birthDate: '2014-05-02' }, { now: NOW })).rejects.toThrow(/does not match/);
    await o.claimRoster(w.svc, PARENT, { code: c, birthDate: '2014-05-01' }, { now: NOW });
    expect(w.t['guardianships']!.get(`${PARENT}:${kid.playerId}`)).toMatchObject({ is_primary: true });
    await expect(o.claimRoster(w.svc, STRANGER, { code: c, birthDate: '2014-05-01' }, { now: NOW })).rejects.toThrow(/already claimed/);
  });
});

describe('teams and squads', () => {
  it('staff make teams with their own category; squads come only from the roster; players stay players', async () => {
    process.env['CHILD_PROFILES_ENABLED'] = 'true';
    const w = await school();
    const { teamId } = await o.createOrgTeam(w.svc, DIRECTOR, { orgId: w.orgId, name: 'Kabulonga U12 Girls', sportId: SPORT, categoryLabel: 'U12 Girls' });
    // Its link to the school is org_id; its kind is a squad kind, never 'club'.
    expect(w.t['teams']!.get(teamId)).toMatchObject({ org_id: w.orgId, category_label: 'U12 Girls', category: 'competitive' });
    const out = await o.importRoster(w.svc, DIRECTOR, { orgId: w.orgId, rows: [{ name: 'Chipo Banda', birthDate: '2014-05-01', sex: 'female', formDate: '2026-01-10', formNumber: 'C-1' }] }, { now: NOW });
    const kid = out.added[0]!.playerId;
    await expect(o.setSquad(w.svc, DIRECTOR, { teamId, add: [STRANGER] })).rejects.toThrow(/roster/);
    await o.setSquad(w.svc, DIRECTOR, { teamId, add: [kid] });
    expect(w.t['team_members']!.get(`${teamId}:${kid}`)).toMatchObject({ role: 'player' });
    await expect(o.setSquad(w.svc, STRANGER, { teamId, add: [kid] })).rejects.toThrow(/not found/);
    await o.setSquad(w.svc, DIRECTOR, { teamId, remove: [kid] });
    expect(w.t['team_members']!.has(`${teamId}:${kid}`)).toBe(false);
  });
});

describe('school approval', () => {
  it('a new organisation is pending and cannot touch rosters, parent links or teams until approved', async () => {
    const w = await pendingSchool();
    expect(w.t['organisations']!.get(w.orgId)).toMatchObject({ review_status: 'pending', verified: false });
    await expect(o.importRoster(w.svc, DIRECTOR, { orgId: w.orgId, rows: [{ name: 'Mwila Banda', birthDate: '2015-03-02', sex: 'female', formDate: '2026-01-10', formNumber: 'C-1' }] }, { now: NOW })).rejects.toThrow(/still checking/);
    await expect(o.createOrgTeam(w.svc, DIRECTOR, { orgId: w.orgId, name: 'U12', sportId: SPORT })).rejects.toThrow(/still checking/);
  });

  it('an admin approves it, the director can then work, and the decision is on the record', async () => {
    const w = await pendingSchool();
    await expect(a.reviewOrg(w.svc, STRANGER, { orgId: w.orgId, decision: 'approve' })).rejects.toThrow(/Admins only/);
    await a.reviewOrg(w.svc, ADMIN, { orgId: w.orgId, decision: 'approve' });
    expect(w.t['organisations']!.get(w.orgId)).toMatchObject({ review_status: 'approved', verified: true, reviewed_by: ADMIN });
    await expect(o.requireApproved(w.svc, w.orgId)).resolves.toBeUndefined();
    expect([...w.t['admin_audit']!.values()][0]).toMatchObject({ action: 'org_approved', actor_id: ADMIN });
  });

  it('a rejection needs a reason and shows it to the school', async () => {
    const w = await pendingSchool();
    await expect(a.reviewOrg(w.svc, ADMIN, { orgId: w.orgId, decision: 'reject' })).rejects.toThrow(/Say why/);
    await a.reviewOrg(w.svc, ADMIN, { orgId: w.orgId, decision: 'reject', note: 'No such school found' });
    await expect(o.requireApproved(w.svc, w.orgId)).rejects.toThrow(/No such school found/);
  });
});

describe('director transfer', () => {
  it('hands over to existing staff; the old director becomes an admin; one director always remains', async () => {
    const w = await school();
    const inv = await o.inviteStaff(w.svc, DIRECTOR, { orgId: w.orgId, role: 'admin' }, { now: NOW });
    await o.claimStaffInvite(w.svc, COACH, { code: inv.code }, { now: NOW });
    await expect(o.transferDirector(w.svc, COACH, { orgId: w.orgId, toUserId: DIRECTOR })).rejects.toThrow(/cannot do that/);
    await expect(o.transferDirector(w.svc, DIRECTOR, { orgId: w.orgId, toUserId: STRANGER })).rejects.toThrow(/not on the staff/);
    await o.transferDirector(w.svc, DIRECTOR, { orgId: w.orgId, toUserId: COACH });
    expect(w.t['org_staff']!.get(`${w.orgId}:${COACH}`)).toMatchObject({ role: 'director' });
    expect(w.t['org_staff']!.get(`${w.orgId}:${DIRECTOR}`)).toMatchObject({ role: 'admin' });
  });
});

describe('super-admin', () => {
  it('only a super-admin lists, adds and removes admins, and cannot remove the last super-admin', async () => {
    const w = world();
    w.t['platform_admins']!.set(ADMIN, { user_id: ADMIN, level: 'admin' });
    w.t['platform_admins']!.set(DIRECTOR, { user_id: DIRECTOR, level: 'super' });
    await expect(a.listAdmins(w.svc, ADMIN)).rejects.toThrow(/Super-admins only/);
    await expect(a.setAdmin(w.svc, ADMIN, { email: 'new.admin@example.com', level: 'admin' })).rejects.toThrow(/Super-admins only/);
    await a.setAdmin(w.svc, DIRECTOR, { email: 'new.admin@example.com', level: 'admin' });
    expect(w.t['platform_admins']!.get(ADMIN2)).toMatchObject({ level: 'admin', added_by: DIRECTOR });
    await expect(a.removeAdmin(w.svc, DIRECTOR, { userId: DIRECTOR })).rejects.toThrow(/one super-admin/);
    await expect(a.setAdmin(w.svc, DIRECTOR, { email: 'new.admin@example.com', level: 'super' })).resolves.toBeTruthy();
    await a.removeAdmin(w.svc, DIRECTOR, { userId: ADMIN2 });
    expect(w.t['platform_admins']!.has(ADMIN2)).toBe(false);
    expect([...w.t['admin_audit']!.values()].map((r) => r['action'])).toEqual(['admin_added', 'admin_level_changed', 'admin_removed']);
  });
});

describe('official circles and adult members', () => {
  const FOOTBALL = id(41);
  async function club() {
    const w = world();
    w.t['sports']!.set(FOOTBALL, { id: FOOTBALL, name: 'football' });
    const { orgId } = await o.createOrg(w.svc, DIRECTOR, { kind: 'club', name: 'Avondale FC', area: 'Avondale', safeguardingAccepted: true });
    return { ...w, orgId };
  }

  it('a club still being checked can start with adults: adult teams and its circle, but no under-18 teams', async () => {
    const w = await club();
    await expect(o.createOrgTeam(w.svc, DIRECTOR, { orgId: w.orgId, name: 'Avondale FC Seniors', sportId: FOOTBALL })).resolves.toMatchObject({ teamId: expect.any(String) });
    await expect(o.createOrgTeam(w.svc, DIRECTOR, { orgId: w.orgId, name: 'Avondale FC Juniors', sportId: FOOTBALL, categoryLabel: 'U14 Boys' })).rejects.toThrow(/Under-18 teams open once/);
    await expect(o.createOrgCircle(w.svc, DIRECTOR, { orgId: w.orgId, sportId: FOOTBALL })).resolves.toMatchObject({ circleId: expect.any(String) });
    // Children's data still waits for the check.
    await expect(o.importRoster(w.svc, DIRECTOR, { orgId: w.orgId, rows: [{ name: 'Mwila Banda', birthDate: '2015-03-02', sex: 'female', formDate: '2026-01-10', formNumber: 'C-1' }] }, { now: NOW })).rejects.toThrow(/still checking/);
  });

  it('one official circle per sport, run by staff, with the club teams of that sport in it', async () => {
    const w = await club();
    w.t['organisations']!.get(w.orgId)!['review_status'] = 'approved';
    const { teamId: footballTeam } = await o.createOrgTeam(w.svc, DIRECTOR, { orgId: w.orgId, name: 'Avondale FC Seniors', sportId: FOOTBALL });
    const { teamId: netballTeam } = await o.createOrgTeam(w.svc, DIRECTOR, { orgId: w.orgId, name: 'Avondale Netball', sportId: SPORT });
    await expect(o.createOrgCircle(w.svc, STRANGER, { orgId: w.orgId, sportId: FOOTBALL })).rejects.toThrow(/not found/);
    const { circleId } = await o.createOrgCircle(w.svc, DIRECTOR, { orgId: w.orgId, sportId: FOOTBALL });
    expect(w.t['circles']!.get(circleId)).toMatchObject({ org_id: w.orgId, sport_id: FOOTBALL, name: 'Avondale FC football' });
    expect(w.t['circle_admins']!.get(`${circleId}:${DIRECTOR}`)).toMatchObject({ role: 'owner' });
    expect(w.t['circle_teams']!.has(`${circleId}:${footballTeam}`)).toBe(true);
    expect(w.t['circle_teams']!.has(`${circleId}:${netballTeam}`)).toBe(false);
    await expect(o.createOrgCircle(w.svc, DIRECTOR, { orgId: w.orgId, sportId: FOOTBALL })).rejects.toThrow(/already has/);
    // A second sport gets its own circle; a team made later lands in its sport's circle.
    const { circleId: netball } = await o.createOrgCircle(w.svc, DIRECTOR, { orgId: w.orgId, sportId: SPORT });
    expect(w.t['circle_teams']!.has(`${netball}:${netballTeam}`)).toBe(true);
    const { teamId: later } = await o.createOrgTeam(w.svc, DIRECTOR, { orgId: w.orgId, name: 'Avondale FC Reserves', sportId: FOOTBALL });
    expect(w.t['circle_teams']!.has(`${circleId}:${later}`)).toBe(true);
    const view = await o.orgView(w.svc, DIRECTOR, w.orgId);
    expect(view.circles.map((c) => c.sport).sort()).toEqual(['football', 'netball']);
  });

  it('an adult asks to join a club; staff let them in; they join the circles for the sports they play', async () => {
    const w = await club();
    w.t['organisations']!.get(w.orgId)!['review_status'] = 'approved';
    const { circleId } = await o.createOrgCircle(w.svc, DIRECTOR, { orgId: w.orgId, sportId: FOOTBALL });
    const { circleId: netball } = await o.createOrgCircle(w.svc, DIRECTOR, { orgId: w.orgId, sportId: SPORT });
    w.t['profiles']!.get(STRANGER)!['name'] = 'Mwila Phiri';
    w.t['user_sports']!.set(`${STRANGER}:${FOOTBALL}`, { user_id: STRANGER, sport_id: FOOTBALL, level: 'recreational' });
    expect(await o.requestToJoinOrg(w.svc, STRANGER, { orgId: w.orgId })).toEqual({ state: 'requested' });
    expect((await o.orgView(w.svc, DIRECTOR, w.orgId)).joinRequests.map((r) => r.name)).toEqual(['Mwila Phiri']);
    expect(await o.myOrgStanding(w.svc, STRANGER, w.orgId)).toMatchObject({ member: false, requested: true });
    await expect(o.decideOrgJoin(w.svc, STRANGER, { orgId: w.orgId, userId: STRANGER, approve: true })).rejects.toThrow(/not found/);
    await o.decideOrgJoin(w.svc, DIRECTOR, { orgId: w.orgId, userId: STRANGER, approve: true });
    expect(w.t['org_members']!.get(`${w.orgId}:${STRANGER}`)).toMatchObject({ status: 'active' });
    expect(w.t['org_join_requests']!.size).toBe(0);
    expect(w.t['circle_members']!.has(`${circleId}:${STRANGER}`)).toBe(true);
    expect(w.t['circle_members']!.has(`${netball}:${STRANGER}`)).toBe(false);
    expect(await o.myOrgStanding(w.svc, STRANGER, w.orgId)).toMatchObject({ member: true });
  });

  it('schools add their own players; under-18s cannot ask', async () => {
    const w = await school();
    await expect(o.requestToJoinOrg(w.svc, STRANGER, { orgId: w.orgId })).rejects.toThrow(/adds its players itself/);
    const c = await club();
    c.t['organisations']!.get(c.orgId)!['review_status'] = 'approved';
    c.t['profiles']!.get(STRANGER)!['birth_year'] = 2012;
    await expect(o.requestToJoinOrg(c.svc, STRANGER, { orgId: c.orgId })).rejects.toThrow(/Under-18s/);
  });
});
