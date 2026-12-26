import { afterEach, describe, expect, it } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';
import * as g from './guardians.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PARENT = id(1);
const OTHER = id(2);
const ADMIN = id(3);
const CHILD = id(10);
const TEAM = id(20);
const POLL = id(30);
const NOW = new Date('2026-11-26T10:00:00Z');

function world() {
  const names = ['profiles', 'guardianships', 'guardian_invites', 'consent_events', 'child_passes', 'platform_admins', 'team_members', 'teams', 'polls', 'poll_responses', 'match_participants', 'matches', 'fixtures', 'announcements', 'challenges', 'availability_responses', 'competitions', 'sports', 'scoreboards'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  const keys: Record<string, (x: Row) => string> = {
    guardianships: (x) => `${String(x['guardian_id'])}:${String(x['child_id'])}`,
    platform_admins: (x) => String(x['user_id']),
    team_members: (x) => `${String(x['team_id'])}:${String(x['user_id'])}`,
    poll_responses: (x) => `${String(x['poll_id'])}:${String(x['user_id'])}`,
    guardian_invites: (x) => String(x['code']),
    availability_responses: (x) => `${String(x['subject_type'])}:${String(x['subject_id'])}:${String(x['user_id'])}`,
  };
  let n = 100;
  const created: string[] = [];
  const client = {
    from(table: string) {
      const map = t[table];
      if (!map) throw new Error(`unexpected table ${table}`);
      return new FakeQuery(map, keys[table] ?? ((x) => {
        if (!x['id']) x['id'] = id(n++);
        return String(x['id']);
      }));
    },
    auth: {
      admin: {
        createUser: async () => {
          const uid = id(n++);
          created.push(uid);
          return { data: { user: { id: uid } }, error: null };
        },
        deleteUser: async (uid: string) => {
          t['profiles']!.delete(uid);
          return { error: null };
        },
      },
    },
  };
  return { t, created, svc: withRpc(client) as never };
}

afterEach(() => {
  delete process.env['CHILD_PROFILES_ENABLED'];
});

describe('ages', () => {
  it('counts a birthday only once it has passed', () => {
    expect(g.ageOn('2010-11-26', NOW)).toBe(16);
    expect(g.ageOn('2010-11-27', NOW)).toBe(15);
  });
  it('treats child accounts and under-18 dates of birth as minors', () => {
    expect(g.isMinorProfile({ account_kind: 'child' }, NOW)).toBe(true);
    expect(g.isMinorProfile({ account_kind: 'adult', birth_date: '2009-01-01' }, NOW)).toBe(true);
    expect(g.isMinorProfile({ account_kind: 'adult', birth_year: 1990 }, NOW)).toBe(false);
    expect(g.isMinorProfile({ account_kind: 'adult' }, NOW)).toBe(false);
  });
});

describe('adding a child', () => {
  it('is closed to the public until switched on, open to platform admins for testing', async () => {
    const w = world();
    w.t['profiles']!.set(PARENT, { id: PARENT, account_kind: 'adult', birth_year: 1985 });
    await expect(g.addChild(w.svc, PARENT, { name: 'Chipo Banda', birthDate: '2015-03-02', sex: 'female' }, { now: NOW })).rejects.toThrow(/coming soon/);
    w.t['platform_admins']!.set(PARENT, { user_id: PARENT });
    const out = await g.addChild(w.svc, PARENT, { name: 'Chipo Banda', birthDate: '2015-03-02', sex: 'female' }, { now: NOW });
    expect(out.age).toBe(11);
    expect(w.t['profiles']!.get(out.childId)).toMatchObject({ account_kind: 'child', own_login: false, birth_date: '2015-03-02', visibility: 'private' });
    expect(w.t['guardianships']!.get(`${PARENT}:${out.childId}`)).toMatchObject({ is_primary: true });
  });

  it('refuses adults, future dates and minors as guardians', async () => {
    process.env['CHILD_PROFILES_ENABLED'] = 'true';
    const w = world();
    w.t['profiles']!.set(PARENT, { id: PARENT, account_kind: 'adult', birth_year: 1985 });
    await expect(g.addChild(w.svc, PARENT, { name: 'Big Kid', birthDate: '2005-01-01', sex: 'male' }, { now: NOW })).rejects.toThrow(/18 or over/);
    await expect(g.addChild(w.svc, PARENT, { name: 'Not Yet', birthDate: '2027-01-01', sex: 'male' }, { now: NOW })).rejects.toThrow(/future/);
    w.t['profiles']!.set(OTHER, { id: OTHER, account_kind: 'adult', birth_date: '2010-01-01' });
    await expect(g.addChild(w.svc, OTHER, { name: 'Little One', birthDate: '2018-01-01', sex: 'male' }, { now: NOW })).rejects.toThrow(/parent or guardian/);
  });
});

describe('managing a child', () => {
  function family() {
    const w = world();
    w.t['profiles']!.set(PARENT, { id: PARENT, account_kind: 'adult' });
    w.t['profiles']!.set(CHILD, { id: CHILD, name: 'Chipo Banda', account_kind: 'child', own_login: false, birth_date: '2015-03-02' });
    w.t['guardianships']!.set(`${PARENT}:${CHILD}`, { guardian_id: PARENT, child_id: CHILD, is_primary: true });
    return w;
  }

  it('records every consent change and refuses anyone who is not a guardian', async () => {
    const w = family();
    await g.updateChild(w.svc, PARENT, { childId: CHILD, consentPhotos: true, consentPublicName: false }, { now: NOW });
    expect(w.t['profiles']!.get(CHILD)).toMatchObject({ consent_photos: true, consent_public_name: false });
    expect([...w.t['consent_events']!.values()].map((e) => `${String(e['field'])}=${String(e['value'])}`).sort()).toEqual(['consent_photos=true', 'consent_public_name=false']);
    await expect(g.updateChild(w.svc, OTHER, { childId: CHILD, consentPhotos: true })).rejects.toThrow(/not found/);
  });

  it('only allows the child their own login from 16', async () => {
    const w = family();
    await expect(g.enableChildLogin(w.svc, PARENT, { childId: CHILD, email: 'chipo@example.com' }, { now: NOW })).rejects.toThrow(/from 16/);
  });

  it('lets a guardian do only child-safe things for the child', async () => {
    const w = family();
    const run = async () => 'ran';
    await expect(g.actForChild(w.svc, PARENT, CHILD, 'join_match', {}, run)).rejects.toThrow(/not something/);
    await expect(g.actForChild(w.svc, PARENT, CHILD, 'join_circle', {}, run)).rejects.toThrow(/not something/);
    await expect(g.actForChild(w.svc, OTHER, CHILD, 'set_sports', {}, run)).rejects.toThrow(/not found/);
    expect(g.GUARDIAN_ACTIONS.has('claim_invite_link')).toBe(true);
  });

  it('refuses under-18s where adults gather', async () => {
    const w = family();
    await expect(g.refuseIfMinor(w.svc, CHILD, 'no')).rejects.toThrow('no');
    await expect(g.refuseIfMinor(w.svc, PARENT, 'no')).resolves.toBeUndefined();
  });

  it('a pass with a PIN opens only with the PIN; availability only when the guardian allowed it, only for their team', async () => {
    process.env['CHILD_PROFILES_ENABLED'] = 'true';
    const w = family();
    const made = await g.createPass(w.svc, PARENT, { childId: CHILD, kind: 'device', pin: '4821', canSetAvailability: false });
    const token = made.url.split('/pass/')[1]!;
    await expect(g.passView(w.svc, token)).rejects.toThrow(/Enter the PIN/);
    await expect(g.passView(w.svc, token, '0000')).rejects.toThrow(/Wrong PIN/);
    const view = await g.passView(w.svc, token, '4821');
    expect(view.firstName).toBe('Chipo');
    w.t['polls']!.set(POLL, { id: POLL, team_id: TEAM, question: 'Saturday?', status: 'open' });
    await expect(g.passAnswerPoll(w.svc, token, { pin: '4821', pollId: POLL, response: 'in' })).rejects.toThrow(/let you mark/);

    const open = await g.createPass(w.svc, PARENT, { childId: CHILD, kind: 'device', canSetAvailability: true });
    const t2 = open.url.split('/pass/')[1]!;
    await expect(g.passAnswerPoll(w.svc, t2, { pollId: POLL, response: 'in' })).rejects.toThrow(/not your team/);
    w.t['team_members']!.set(`${TEAM}:${CHILD}`, { team_id: TEAM, user_id: CHILD, role: 'player' });
    await expect(g.passAnswerPoll(w.svc, t2, { pollId: POLL, response: 'in' })).resolves.toEqual({ answer: 'in' });

    await g.revokePass(w.svc, PARENT, { passId: open.id });
    await expect(g.passView(w.svc, t2)).rejects.toThrow(/not valid/);
  });

  it('a calendar pass gives a feed and cannot open the device view', async () => {
    process.env['CHILD_PROFILES_ENABLED'] = 'true';
    const w = family();
    const cal = await g.createPass(w.svc, PARENT, { childId: CHILD, kind: 'calendar' });
    const token = cal.url.split('/api/pass/')[1]!.replace('/calendar.ics', '');
    expect(await g.passCalendar(w.svc, token)).toContain('BEGIN:VCALENDAR');
    await expect(g.passView(w.svc, token)).rejects.toThrow(/not valid/);
  });

  it('the main guardian deletes the account; another guardian only unlinks', async () => {
    const w = family();
    w.t['guardianships']!.set(`${OTHER}:${CHILD}`, { guardian_id: OTHER, child_id: CHILD, is_primary: false });
    expect(await g.removeChild(w.svc, OTHER, { childId: CHILD })).toEqual({ state: 'unlinked' });
    expect(w.t['profiles']!.has(CHILD)).toBe(true);
    expect(await g.removeChild(w.svc, PARENT, { childId: CHILD })).toEqual({ state: 'deleted' });
  });
});
void ADMIN;

describe('answering for a child', () => {
  const FIXTURE = id(40);
  const COMP = id(41);
  function squad() {
    const w = world();
    const soon = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
    w.t['profiles']!.set(CHILD, { id: CHILD, name: 'Thandi Banda', account_kind: 'child' });
    w.t['guardianships']!.set(`${PARENT}:${CHILD}`, { guardian_id: PARENT, child_id: CHILD, is_primary: true });
    w.t['teams']!.set(TEAM, { id: TEAM, name: 'Under 12s' });
    w.t['team_members']!.set(`${TEAM}:${CHILD}`, { team_id: TEAM, user_id: CHILD, role: 'player' });
    w.t['competitions']!.set(COMP, { id: COMP, name: 'Cup', sport_id: id(42), organiser_id: ADMIN });
    w.t['fixtures']!.set(FIXTURE, { id: FIXTURE, competition_id: COMP, home_team_id: TEAM, away_team_id: id(43), starts_at: soon, status: 'scheduled' });
    return w;
  }

  it('lists the game that has no answer, and records the parent\'s answer as the child\'s', async () => {
    const w = squad();
    expect(await g.availabilityAsks(w.svc, CHILD)).toMatchObject([{ type: 'fixture', id: FIXTURE, team: 'Under 12s', answer: null }]);
    await g.answerForChild(w.svc, PARENT, { childId: CHILD, subjectType: 'fixture', subjectId: FIXTURE, status: 'in' });
    expect(w.t['availability_responses']!.get(`fixture:${FIXTURE}:${CHILD}`)).toMatchObject({ user_id: CHILD, status: 'in' });
    expect((await g.availabilityAsks(w.svc, CHILD))[0]!.answer).toBe('in');
  });

  it('refuses anyone who is not their guardian', async () => {
    const w = squad();
    await expect(g.answerForChild(w.svc, OTHER, { childId: CHILD, subjectType: 'fixture', subjectId: FIXTURE, status: 'out' })).rejects.toThrow();
    expect(w.t['availability_responses']!.size).toBe(0);
  });
});
