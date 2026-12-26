import { describe, expect, it, vi } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';

// Circle privacy, join requests, personal invites, moderators and bans (same core rules as Angles circles).
vi.mock('./actions.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./actions.js')>();
  return { ...real, notifyUsers: async () => undefined };
});
const actions = await import('./actions.js');
const inv = await import('./invites.js');
const ct = await import('./circles.js');
const social = await import('./social.js');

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

const setPrivacy = (w: ReturnType<typeof world>, privacy: string) => {
  w.t['circles']!.get(CIRCLE)!['privacy'] = privacy;
};
const member = (w: ReturnType<typeof world>, u: string) => w.t['circle_members']!.get(`${CIRCLE}:${u}`);

describe('circle privacy', () => {
  it('public circles join straight away', async () => {
    const w = world();
    expect(await actions.joinCircle(w.svc, NEWBIE, CIRCLE)).toMatchObject({ state: 'joined' });
    expect(member(w, NEWBIE)).toBeTruthy();
  });

  it('private circles take a request; a moderator lets it in; declining removes it', async () => {
    const w = world();
    setPrivacy(w, 'private');
    expect(await actions.joinCircle(w.svc, NEWBIE, CIRCLE)).toMatchObject({ state: 'requested' });
    expect(member(w, NEWBIE)).toBeUndefined();
    expect(await actions.joinCircle(w.svc, NEWBIE, CIRCLE)).toMatchObject({ state: 'requested' });
    await expect(ct.listJoinRequests(w.svc, MEMBER, CIRCLE)).rejects.toThrow(/owner, admins or moderators/);
    await social.addCircleAdmin(w.svc, OWNER, { circleId: CIRCLE, userId: MEMBER, role: 'moderator' });
    expect((await ct.listJoinRequests(w.svc, MEMBER, CIRCLE)).requests.map((r) => r.userId)).toEqual([NEWBIE]);
    await ct.decideJoinRequest(w.svc, MEMBER, { circleId: CIRCLE, userId: NEWBIE, approve: true });
    expect(member(w, NEWBIE)).toBeTruthy();
    expect(w.t['circle_join_requests']!.size).toBe(0);

    expect(await actions.joinCircle(w.svc, STRANGER, CIRCLE)).toMatchObject({ state: 'requested' });
    await ct.decideJoinRequest(w.svc, OWNER, { circleId: CIRCLE, userId: STRANGER, approve: false });
    expect(member(w, STRANGER)).toBeUndefined();
    expect(w.t['circle_join_requests']!.size).toBe(0);
  });

  it('invite-only circles refuse a plain join, but take an invite link or a personal invite', async () => {
    const w = world();
    setPrivacy(w, 'invite_only');
    await expect(actions.joinCircle(w.svc, NEWBIE, CIRCLE)).rejects.toThrow(/invite only/);
    const link = await inv.circleInviteLink(w.svc, MEMBER, { circleId: CIRCLE });
    expect(await inv.claimInvite(w.svc, NEWBIE, { code: link.code })).toMatchObject({ joined: 'joined' });

    // A personal invite from someone they play with
    w.t['team_members']!.set(`${TEAM}:${MEMBER}`, { team_id: TEAM, user_id: MEMBER, role: 'player' });
    await ct.inviteToCircle(w.svc, MEMBER, { circleId: CIRCLE, userIds: [CAPTAIN] });
    expect(w.t['circle_invites']!.get(`${CIRCLE}:${CAPTAIN}`)).toBeTruthy();
    expect(await actions.joinCircle(w.svc, CAPTAIN, CIRCLE)).toMatchObject({ state: 'joined' });
    expect(w.t['circle_invites']!.size).toBe(0);
  });

  it('a declined invite no longer gets past invite-only', async () => {
    const w = world();
    setPrivacy(w, 'invite_only');
    w.t['circle_invites']!.set(`${CIRCLE}:${NEWBIE}`, { circle_id: CIRCLE, user_id: NEWBIE, invited_by: MEMBER });
    await ct.declineCircleInvite(w.svc, NEWBIE, { circleId: CIRCLE });
    await expect(actions.joinCircle(w.svc, NEWBIE, CIRCLE)).rejects.toThrow(/invite only/);
  });

  it('a private circle takes a team only from a captain who is already inside', async () => {
    const w = world();
    setPrivacy(w, 'private');
    await expect(ct.joinCircleAsTeam(w.svc, CAPTAIN, { circleId: CIRCLE, teamId: TEAM })).rejects.toThrow(/Join this circle yourself/);
    w.t['circle_members']!.set(`${CIRCLE}:${CAPTAIN}`, { circle_id: CIRCLE, user_id: CAPTAIN, removed_at: null });
    const r = await ct.joinCircleAsTeam(w.svc, CAPTAIN, { circleId: CIRCLE, teamId: TEAM });
    expect(r.joined).toBeGreaterThan(0);
    expect(member(w, NEWBIE)).toBeTruthy();
  });

  it('invite-only circles stay out of Discover unless you were invited', async () => {
    const w = world();
    setPrivacy(w, 'invite_only');
    expect((await social.listCircles(w.svc, NEWBIE)).discover).toHaveLength(0);
    w.t['circle_invites']!.set(`${CIRCLE}:${NEWBIE}`, { circle_id: CIRCLE, user_id: NEWBIE, invited_by: MEMBER });
    expect((await social.listCircles(w.svc, NEWBIE)).discover[0]).toMatchObject({ invited: true });
  });
});

describe('circles are sport communities', () => {
  const FOOTBALL = id(40);
  const NETBALL = id(41);
  it('Discover puts circles for my sports first, then my area', async () => {
    const w = world();
    w.t['circles']!.get(CIRCLE)!['sport_id'] = FOOTBALL;
    w.t['circles']!.set(id(2), { id: id(2), name: 'Lusaka Netball', created_by: OWNER, sport_id: NETBALL, area: 'Woodlands', age_bands: [], genders: [], levels: [], created_at: '2026-12-08' });
    w.t['circles']!.set(id(3), { id: id(3), name: 'Woodlands Football', created_by: OWNER, sport_id: FOOTBALL, area: 'Woodlands', age_bands: [], genders: [], levels: [], created_at: '2026-12-07' });
    w.t['user_sports']!.set(`${NEWBIE}:${FOOTBALL}`, { user_id: NEWBIE, sport_id: FOOTBALL, level: 'recreational' });
    w.t['profiles']!.get(NEWBIE)!['area'] = 'Woodlands';
    const out = await social.listCircles(w.svc, NEWBIE);
    expect(out.discover.map((c) => c.circle.name)).toEqual(['Woodlands Football', 'Avondale Sunday League', 'Lusaka Netball']);
    expect(out.mySportIds).toEqual([FOOTBALL]);
  });

  it('a team joins only the circles for the sport it plays', async () => {
    const w = world();
    w.t['circles']!.get(CIRCLE)!['sport_id'] = FOOTBALL;
    w.t['teams']!.get(TEAM)!['sport_id'] = NETBALL;
    await expect(ct.joinCircleAsTeam(w.svc, CAPTAIN, { circleId: CIRCLE, teamId: TEAM })).rejects.toThrow(/another sport/);
    w.t['teams']!.get(TEAM)!['sport_id'] = FOOTBALL;
    expect((await ct.joinCircleAsTeam(w.svc, CAPTAIN, { circleId: CIRCLE, teamId: TEAM })).joined).toBeGreaterThan(0);
  });

  it('a new circle needs a sport and a focus from the list', async () => {
    const { createCircleSchema } = await import('@chabuka/shared');
    expect(createCircleSchema.safeParse({ name: 'X', area: 'Y' }).success).toBe(false);
    expect(createCircleSchema.safeParse({ name: 'X', area: 'Y', sportId: FOOTBALL, category: 'Workplace' }).success).toBe(false);
    expect(createCircleSchema.safeParse({ name: 'X', area: 'Y', sportId: FOOTBALL, category: 'Training' }).success).toBe(true);
  });
});

describe('circle moderators and bans', () => {
  it('moderators remove and ban members, but not admins, settings or other moderators', async () => {
    const w = world();
    for (const u of [NEWBIE, STRANGER]) w.t['circle_members']!.set(`${CIRCLE}:${u}`, { circle_id: CIRCLE, user_id: u, removed_at: null });
    await social.addCircleAdmin(w.svc, OWNER, { circleId: CIRCLE, userId: MEMBER, role: 'moderator' });
    expect(await social.circleRole(w.svc, CIRCLE, MEMBER)).toBeNull(); // not an admin
    expect(await social.circleModRole(w.svc, CIRCLE, MEMBER)).toBe('moderator');
    await expect(actions.updateCircle(w.svc, MEMBER, { circleId: CIRCLE, name: 'Mine now' })).rejects.toThrow(/admins/);
    await expect(social.removeCircleMember(w.svc, MEMBER, { circleId: CIRCLE, userId: OWNER })).rejects.toThrow(/owner cannot/);

    await social.removeCircleMember(w.svc, MEMBER, { circleId: CIRCLE, userId: STRANGER });
    expect(member(w, STRANGER)).toBeUndefined();
    expect(await actions.joinCircle(w.svc, STRANGER, CIRCLE)).toMatchObject({ state: 'joined' }); // removed, not banned

    await social.banCircleMember(w.svc, MEMBER, { circleId: CIRCLE, userId: NEWBIE });
    await expect(actions.joinCircle(w.svc, NEWBIE, CIRCLE)).rejects.toThrow(/removed you/);
    const link = await inv.circleInviteLink(w.svc, OWNER, { circleId: CIRCLE });
    const claim = await inv.claimInvite(w.svc, NEWBIE, { code: link.code });
    expect(claim.joined).not.toBe('joined');
    expect((await ct.removedMembers(w.svc, MEMBER, CIRCLE)).removed.map((r) => r.userId)).toEqual([NEWBIE]);
    await ct.restoreCircleMember(w.svc, MEMBER, { circleId: CIRCLE, userId: NEWBIE });
    expect(await actions.joinCircle(w.svc, NEWBIE, CIRCLE)).toMatchObject({ state: 'joined' });

    // Admins can add moderators; only the owner adds admins; a moderator cannot act on another moderator
    await social.addCircleAdmin(w.svc, OWNER, { circleId: CIRCLE, userId: STRANGER, role: 'admin' });
    await social.addCircleAdmin(w.svc, STRANGER, { circleId: CIRCLE, userId: NEWBIE, role: 'moderator' });
    await expect(social.addCircleAdmin(w.svc, STRANGER, { circleId: CIRCLE, userId: NEWBIE, role: 'admin' })).rejects.toThrow(/owner/);
    await expect(social.banCircleMember(w.svc, MEMBER, { circleId: CIRCLE, userId: NEWBIE })).rejects.toThrow(/owner or an admin/);
    await expect(social.banCircleMember(w.svc, MEMBER, { circleId: CIRCLE, userId: STRANGER })).rejects.toThrow(/Only the owner/);
  });

  it('moderators delete posts', async () => {
    const w = world();
    const { postId } = await social.postToCircle(w.svc, OWNER, { circleId: CIRCLE, body: 'Hello' });
    await expect(social.deleteCirclePost(w.svc, MEMBER, { postId })).rejects.toThrow(/author/);
    await social.addCircleAdmin(w.svc, OWNER, { circleId: CIRCLE, userId: MEMBER, role: 'moderator' });
    await social.deleteCirclePost(w.svc, MEMBER, { postId });
  });

  it('rules, welcome and privacy are saved by admins', async () => {
    const w = world();
    await actions.updateCircle(w.svc, OWNER, { circleId: CIRCLE, privacy: 'private', rules: ['Be on time.'], welcome: 'Welcome in.', category: 'Social games' });
    expect(w.t['circles']!.get(CIRCLE)).toMatchObject({ privacy: 'private', rules: ['Be on time.'], welcome: 'Welcome in.', category: 'Social games' });
    const view = await social.getCircle(w.svc, NEWBIE, CIRCLE);
    expect(view.circle).toMatchObject({ rules: ['Be on time.'], welcome: 'Welcome in.' });
  });
});
