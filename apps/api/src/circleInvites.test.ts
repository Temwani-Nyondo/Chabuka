import { describe, expect, it, vi } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';

vi.mock('./actions.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./actions.js')>();
  return { ...real, notifyUsers: async () => undefined };
});
const inv = await import('./invites.js');
const ct = await import('./circles.js');
const social = await import('./social.js');
const pr = await import('./prompts.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CIRCLE = id(1);
const OWNER = id(10);
const MEMBER = id(11);
const NEWBIE = id(12);
const STRANGER = id(13);
const KID = id(14);
const CAPTAIN = id(15);
const TEAM = id(20);
const GAME = id(30);

function world() {
  const names = ['circles', 'circle_members', 'circle_admins', 'circle_teams', 'circle_posts', 'profiles', 'user_sports', 'invite_links', 'invite_link_uses', 'sports', 'matches', 'match_participants', 'team_members', 'teams', 'competitions', 'fixtures', 'prompt_dismissals', 'notifications', 'circle_join_requests', 'circle_invites', 'circle_moderators'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  const keys: Record<string, (x: Row) => string> = {
    circle_members: (x) => `${String(x['circle_id'])}:${String(x['user_id'])}`,
    circle_admins: (x) => `${String(x['circle_id'])}:${String(x['user_id'])}`,
    circle_teams: (x) => `${String(x['circle_id'])}:${String(x['team_id'])}`,
    invite_links: (x) => String(x['code']),
    invite_link_uses: (x) => `${String(x['code'])}:${String(x['user_id'])}`,
    team_members: (x) => `${String(x['team_id'])}:${String(x['user_id'])}`,
    match_participants: (x) => `${String(x['match_id'])}:${String(x['user_id'])}`,
    prompt_dismissals: (x) => `${String(x['user_id'])}:${String(x['kind'])}:${String(x['target_id'])}`,
    circle_join_requests: (x) => `${String(x['circle_id'])}:${String(x['user_id'])}`,
    circle_invites: (x) => `${String(x['circle_id'])}:${String(x['user_id'])}`,
    circle_moderators: (x) => `${String(x['circle_id'])}:${String(x['user_id'])}`,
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
  };
  t['circles']!.set(CIRCLE, { id: CIRCLE, name: 'Avondale Sunday League', description: 'Sunday football for adults', created_by: OWNER, sport_id: null, area: 'Avondale', age_bands: [], genders: [], levels: [], archived_at: null, whatsapp_url: 'https://chat.whatsapp.com/ABC' });
  t['circle_admins']!.set(`${CIRCLE}:${OWNER}`, { circle_id: CIRCLE, user_id: OWNER, role: 'owner' });
  for (const u of [OWNER, MEMBER]) t['circle_members']!.set(`${CIRCLE}:${u}`, { circle_id: CIRCLE, user_id: u, removed_at: null, created_at: '2026-11-01' });
  for (const u of [OWNER, MEMBER, NEWBIE, STRANGER, CAPTAIN]) t['profiles']!.set(u, { id: u, name: `Player ${u.slice(-2)}`, account_kind: 'adult', birth_year: 1990, created_at: '2026-12-06T00:00:00Z' });
  t['profiles']!.set(KID, { id: KID, name: 'Kid', account_kind: 'child', birth_date: '2015-01-01' });
  t['teams']!.set(TEAM, { id: TEAM, name: 'Kalingalinga Stars' });
  t['team_members']!.set(`${TEAM}:${CAPTAIN}`, { team_id: TEAM, user_id: CAPTAIN, role: 'captain' });
  t['team_members']!.set(`${TEAM}:${KID}`, { team_id: TEAM, user_id: KID, role: 'player' });
  t['team_members']!.set(`${TEAM}:${NEWBIE}`, { team_id: TEAM, user_id: NEWBIE, role: 'player' });
  t['matches']!.set(GAME, { id: GAME, title: 'Friday 5s', starts_at: '2027-01-08T16:00:00Z', status: 'open', organiser_id: STRANGER, circle_id: null });
  return { t, svc: withRpc(client) as never };
}

describe('circle invite links', () => {
  it('a member makes one; it previews the circle without the WhatsApp group; claiming joins the circle', async () => {
    const w = world();
    await expect(inv.circleInviteLink(w.svc, STRANGER, { circleId: CIRCLE })).rejects.toThrow(/Join the circle/);
    const link = await inv.circleInviteLink(w.svc, MEMBER, { circleId: CIRCLE });
    expect(link.text).toContain('Join Avondale Sunday League on Chabuka');
    const again = await inv.circleInviteLink(w.svc, MEMBER, { circleId: CIRCLE });
    expect(again.code).toBe(link.code);
    const preview = await inv.invitePreview(w.svc, link.code);
    expect(preview).toMatchObject({ valid: true, kind: 'circle', circle: { name: 'Avondale Sunday League', members: 2 } });
    expect(JSON.stringify(preview)).not.toContain('whatsapp');
    const r = await inv.claimInvite(w.svc, NEWBIE, { code: link.code });
    expect(r).toMatchObject({ circleId: CIRCLE, joined: 'joined' });
    expect(w.t['circle_members']!.get(`${CIRCLE}:${NEWBIE}`)).toBeTruthy();
  });

  it('a removed member cannot get back in by link, and an archived circle stops its links', async () => {
    const w = world();
    const link = await inv.circleInviteLink(w.svc, MEMBER, { circleId: CIRCLE });
    w.t['circle_members']!.set(`${CIRCLE}:${STRANGER}`, { circle_id: CIRCLE, user_id: STRANGER, removed_at: '2026-12-01' });
    expect((await inv.claimInvite(w.svc, STRANGER, { code: link.code })).joinError).toMatch(/removed you/);
    await ct.archiveCircle(w.svc, OWNER, { circleId: CIRCLE });
    await expect(inv.claimInvite(w.svc, NEWBIE, { code: link.code })).rejects.toThrow(/revoked/);
  });
});

describe('running a circle', () => {
  it('members see who is in it and the WhatsApp link; outsiders see neither', async () => {
    const w = world();
    const asMember = await social.getCircle(w.svc, MEMBER, CIRCLE);
    expect(asMember.members.map((m) => m.userId).sort()).toEqual([OWNER, MEMBER].sort());
    expect(asMember.whatsappUrl).toBe('https://chat.whatsapp.com/ABC');
    const asStranger = await social.getCircle(w.svc, STRANGER, CIRCLE);
    expect(asStranger.members).toEqual([]);
    expect(asStranger.whatsappUrl).toBeNull();
  });

  it('only the owner archives or deletes; archiving blocks joining; deleting needs the exact name', async () => {
    const w = world();
    await expect(ct.archiveCircle(w.svc, MEMBER, { circleId: CIRCLE })).rejects.toThrow(/owner/);
    await ct.archiveCircle(w.svc, OWNER, { circleId: CIRCLE });
    await expect(ct.joinCircleAsTeam(w.svc, CAPTAIN, { circleId: CIRCLE, teamId: TEAM })).rejects.toThrow(/archived/);
    await ct.unarchiveCircle(w.svc, OWNER, { circleId: CIRCLE });
    await expect(ct.deleteCircle(w.svc, OWNER, { circleId: CIRCLE, confirmName: 'wrong' })).rejects.toThrow(/Type the circle name/);
    await ct.deleteCircle(w.svc, OWNER, { circleId: CIRCLE, confirmName: 'avondale sunday league' });
    expect(w.t['circles']!.has(CIRCLE)).toBe(false);
  });

  it('an admin can let a removed member back', async () => {
    const w = world();
    w.t['circle_members']!.set(`${CIRCLE}:${STRANGER}`, { circle_id: CIRCLE, user_id: STRANGER, removed_at: '2026-12-01', removed_by: OWNER });
    expect((await ct.removedMembers(w.svc, OWNER, CIRCLE)).removed.map((r) => r.userId)).toEqual([STRANGER]);
    await expect(ct.restoreCircleMember(w.svc, MEMBER, { circleId: CIRCLE, userId: STRANGER })).rejects.toThrow(/admins/);
    await ct.restoreCircleMember(w.svc, OWNER, { circleId: CIRCLE, userId: STRANGER });
    // Let back in: the ban is cleared, and they can join again themselves.
    expect(w.t['circle_members']!.get(`${CIRCLE}:${STRANGER}`)).toBeUndefined();
  });
});

describe('teams in a circle', () => {
  it("a captain brings the team in: eligible players join, a child is skipped and named back", async () => {
    const w = world();
    await expect(ct.joinCircleAsTeam(w.svc, NEWBIE, { circleId: CIRCLE, teamId: TEAM })).rejects.toThrow(/captain or owner/);
    const r = await ct.joinCircleAsTeam(w.svc, CAPTAIN, { circleId: CIRCLE, teamId: TEAM });
    expect(r.joined).toBe(2);
    expect(r.skipped).toEqual([{ name: 'Kid', reason: expect.stringMatching(/adults/) }]);
    expect(w.t['circle_teams']!.has(`${CIRCLE}:${TEAM}`)).toBe(true);
    // A player who joins the team later follows it into the circle.
    w.t['profiles']!.set(id(16), { id: id(16), name: 'Late', account_kind: 'adult', birth_year: 1995 });
    await ct.syncNewTeamMember(w.svc, TEAM, id(16));
    expect(w.t['circle_members']!.get(`${CIRCLE}:${id(16)}`)).toBeTruthy();
  });
});

describe('games in a circle', () => {
  it('a player in the game who is a circle member publishes it; others cannot', async () => {
    const w = world();
    await expect(ct.publishGameToCircle(w.svc, MEMBER, { matchId: GAME, circleId: CIRCLE })).rejects.toThrow(/organiser or a player/);
    w.t['match_participants']!.set(`${GAME}:${MEMBER}`, { match_id: GAME, user_id: MEMBER, status: 'joined' });
    await ct.publishGameToCircle(w.svc, MEMBER, { matchId: GAME, circleId: CIRCLE });
    expect(w.t['matches']!.get(GAME)!['circle_id']).toBe(CIRCLE);
    await expect(ct.publishGameToCircle(w.svc, STRANGER, { matchId: GAME, circleId: CIRCLE })).rejects.toThrow(/Join the circle/);
  });
});

describe('clearable reminders', () => {
  it('cleared stays hidden; snoozed comes back when the time is up', async () => {
    const w = world();
    const now = new Date('2026-12-06T10:00:00Z');
    await pr.dismissPrompt(w.svc, OWNER, { kind: 'result', targetId: GAME }, { now });
    await pr.dismissPrompt(w.svc, OWNER, { kind: 'result', targetId: 'g2', days: 7 }, { now });
    expect([...(await pr.hiddenPrompts(w.svc, OWNER, { now }))].sort()).toEqual([`result:${GAME}`, 'result:g2'].sort());
    expect([...(await pr.hiddenPrompts(w.svc, OWNER, { now: new Date('2026-12-14T10:00:00Z') }))]).toEqual([`result:${GAME}`]);
    await pr.clearPrompts(w.svc, OWNER, { items: [{ kind: 'confirm', targetId: 'f1' }] });
    expect((await pr.hiddenPrompts(w.svc, OWNER)).has('confirm:f1')).toBe(true);
  });
});
