import { afterEach, describe, expect, it } from 'vitest';
import { FakeQuery } from './testing.js';
import type { Row } from './testing.js';
import * as o from './orgs.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DIRECTOR = id(1);
const COACH = id(2);
const PARENT = id(3);
const STRANGER = id(4);
const SPORT = id(40);
const NOW = new Date('2026-11-26T10:00:00Z');

function world() {
  const names = ['profiles', 'organisations', 'org_staff', 'org_members', 'roster_claims', 'staff_invites', 'teams', 'team_members', 'guardianships', 'platform_admins', 'sports', 'competition_entries', 'competitions'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  const keys: Record<string, (x: Row) => string> = {
    org_staff: (x) => `${String(x['org_id'])}:${String(x['user_id'])}`,
    org_members: (x) => `${String(x['org_id'])}:${String(x['player_id'])}`,
    team_members: (x) => `${String(x['team_id'])}:${String(x['user_id'])}`,
    guardianships: (x) => `${String(x['guardian_id'])}:${String(x['child_id'])}`,
    platform_admins: (x) => String(x['user_id']),
    roster_claims: (x) => String(x['code']),
    staff_invites: (x) => String(x['code']),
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
    auth: { admin: { createUser: async () => ({ data: { user: { id: id(n++) } }, error: null }), deleteUser: async () => ({ error: null }) } },
  };
  for (const u of [DIRECTOR, COACH, PARENT, STRANGER]) t['profiles']!.set(u, { id: u, account_kind: 'adult', birth_year: 1985 });
  t['sports']!.set(SPORT, { id: SPORT, name: 'netball' });
  return { t, svc: client as never };
}

afterEach(() => {
  delete process.env['CHILD_PROFILES_ENABLED'];
});

async function school() {
  const w = world();
  const { orgId } = await o.createOrg(w.svc, DIRECTOR, { kind: 'school', name: 'Kabulonga Primary' });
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
      { name: 'Chipo Banda', birthDate: '2014-05-01', sex: 'female', grade: 'Grade 6' },
      { name: 'Grown Up', birthDate: '2000-01-01', sex: 'male' },
      { name: 'Bad Row', birthDate: '01/05/2014', sex: 'female' },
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

  it('coaches cannot upload rosters', async () => {
    process.env['CHILD_PROFILES_ENABLED'] = 'true';
    const w = await school();
    w.t['org_staff']!.set(`${w.orgId}:${COACH}`, { org_id: w.orgId, user_id: COACH, role: 'coach' });
    await expect(o.importRoster(w.svc, COACH, { orgId: w.orgId, rows: [{ name: 'A B', birthDate: '2014-01-01', sex: 'male' }] })).rejects.toThrow(/cannot do that/);
  });

  it('a parent claims a child only with the matching date of birth, and becomes the main guardian', async () => {
    process.env['CHILD_PROFILES_ENABLED'] = 'true';
    const w = await school();
    const out = await o.importRoster(w.svc, DIRECTOR, { orgId: w.orgId, rows: [{ name: 'Chipo Banda', birthDate: '2014-05-01', sex: 'female' }] }, { now: NOW });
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
    expect(w.t['teams']!.get(teamId)).toMatchObject({ org_id: w.orgId, category_label: 'U12 Girls' });
    const out = await o.importRoster(w.svc, DIRECTOR, { orgId: w.orgId, rows: [{ name: 'Chipo Banda', birthDate: '2014-05-01', sex: 'female' }] }, { now: NOW });
    const kid = out.added[0]!.playerId;
    await expect(o.setSquad(w.svc, DIRECTOR, { teamId, add: [STRANGER] })).rejects.toThrow(/roster/);
    await o.setSquad(w.svc, DIRECTOR, { teamId, add: [kid] });
    expect(w.t['team_members']!.get(`${teamId}:${kid}`)).toMatchObject({ role: 'player' });
    await expect(o.setSquad(w.svc, STRANGER, { teamId, add: [kid] })).rejects.toThrow(/not found/);
    await o.setSquad(w.svc, DIRECTOR, { teamId, remove: [kid] });
    expect(w.t['team_members']!.has(`${teamId}:${kid}`)).toBe(false);
  });
});
