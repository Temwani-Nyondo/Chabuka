import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// The ways a stranger or a former adult could still reach a child.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DIRECTOR = id(1);
const COACH = id(2);
const STRANGER = id(3);
const MUM = id(4);
const DAD = id(5);
const CHILD = id(6);
const PUPIL = id(7);
const SCHOOL = id(20);
const TEAM = id(30);

const O = await import('./orgs.js');
const I = await import('./invites.js');
const G = await import('./guardians.js');
const R = await import('./roster.js');
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  const people = [DIRECTOR, COACH, STRANGER, MUM, DAD, CHILD, PUPIL];
  await db.exec(`
    insert into auth.users (id, email) values ${people.map((p, i) => `('${p}', 'u${i}@x.test')`).join(',')};
    insert into profiles (id, name) values ${people.map((p, i) => `('${p}', 'Person ${i}')`).join(',')} on conflict (id) do update set name = excluded.name;
    update profiles set name = 'Chanda Banda', account_kind = 'child', birth_date = '2016-03-04' where id in ('${CHILD}', '${PUPIL}');
  `);
  await q(`insert into organisations (id, kind, name, created_by, review_status) values ($1,'school','Hill School',$2,'approved')`, [SCHOOL, DIRECTOR]);
  await q(`insert into org_staff (org_id, user_id, role) values ($1,$2,'director'), ($1,$3,'admin')`, [SCHOOL, DIRECTOR, COACH]);
  await q(`insert into teams (id, name, created_by, sport_id, org_id) values ($1,'Hill U13',$2,(select id from sports limit 1),$3)`, [TEAM, COACH, SCHOOL]);
  await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'owner'), ($1,$3,'player') on conflict (team_id, user_id) do update set role = excluded.role`, [TEAM, COACH, PUPIL]);
  await q(`insert into invite_links (code, created_by, team_id, multi_use) values ('CHB-YOUTH001',$1,$2,true)`, [COACH, TEAM]);
  await q(`insert into org_members (org_id, player_id, status) values ($1,$2,'active')`, [SCHOOL, PUPIL]);
  await q(`insert into roster_claims (code, org_id, player_id, expires_at) values ('R-GUESS',$1,$2, now() + interval '30 days')`, [SCHOOL, PUPIL]);
  await q(`insert into guardianships (child_id, guardian_id, is_primary) values ($1,$2,true), ($1,$3,false)`, [CHILD, MUM, DAD]);
}, 180_000);
afterAll(() => db.close());

describe('under-18 sides', () => {
  it('cannot be joined by a link, or given a new one', async () => {
    await expect(I.claimInvite(svc, STRANGER, { code: 'CHB-YOUTH001' })).rejects.toThrow('under-18 team');
    await expect(I.groupInviteLink(svc, COACH, { teamId: TEAM })).rejects.toThrow('under-18 team');
    expect(await q('select 1 from team_members where team_id = $1 and user_id = $2', [TEAM, STRANGER])).toEqual([]);
  });
});

describe('a claim link', () => {
  const claim = (birthDate: string) => O.claimRoster(svc, STRANGER, { code: 'R-GUESS', birthDate });

  it('locks after five wrong dates, even for the right one', async () => {
    for (let i = 1; i <= 5; i++) await expect(claim(`2016-01-0${i}`)).rejects.toThrow('does not match');
    await expect(claim('2016-03-04')).rejects.toThrow('Too many wrong dates');
    expect(await q('select 1 from guardianships where child_id = $1', [PUPIL])).toEqual([]);
  });
});

describe('a guardian who is removed', () => {
  it('loses the passes and invites they made, and only the main guardian can do it', async () => {
    await q(`insert into child_passes (child_id, created_by, kind, token_hash) values ($1,$2,'device','h1'), ($1,$3,'device','h2')`, [CHILD, DAD, MUM]);
    await q(`insert into guardian_invites (code, child_id, invited_by, expires_at) values ('G-SPARE',$1,$2, now() + interval '7 days')`, [CHILD, DAD]);
    await expect(G.removeGuardian(svc, DAD, { childId: CHILD, guardianId: MUM })).rejects.toThrow('main guardian');
    await G.removeGuardian(svc, MUM, { childId: CHILD, guardianId: DAD });
    expect(await q('select guardian_id from guardianships where child_id = $1', [CHILD])).toEqual([{ guardian_id: MUM }]);
    expect(await q('select token_hash, revoked_at is null as live from child_passes where child_id = $1 order by token_hash', [CHILD])).toEqual([{ token_hash: 'h1', live: false }, { token_hash: 'h2', live: true }]);
    expect(await q('select 1 from guardian_invites where code = $1', ['G-SPARE'])).toEqual([]);
  });
});

describe('a child on a start list', () => {
  it('is shortened for strangers and whole for their guardian', async () => {
    const rows = [{ user_id: CHILD, runner_name: 'Chanda Banda' }, { user_id: DIRECTOR, runner_name: 'Ada Adult' }];
    expect((await R.maskedEntryNames(svc, rows, 'runner_name', STRANGER)).map((r) => r.runner_name)).toEqual(['Chanda B.', 'Ada Adult']);
    expect((await R.maskedEntryNames(svc, rows, 'runner_name', null))[0]!.runner_name).toBe('Chanda B.');
    expect((await R.maskedEntryNames(svc, rows, 'runner_name', MUM))[0]!.runner_name).toBe('Chanda Banda');
  });
});

describe('a member of staff who is removed', () => {
  it('leaves the school teams, their links die, and unclaimed parent links are replaced', async () => {
    const done = await O.removeStaff(svc, DIRECTOR, { orgId: SCHOOL, staffUserId: COACH });
    expect(done.claimLinksReplaced).toBe(1);
    expect(await q('select user_id, role from team_members where team_id = $1 order by role', [TEAM])).toEqual(
      expect.arrayContaining([{ user_id: DIRECTOR, role: 'owner' }, { user_id: PUPIL, role: 'player' }]),
    );
    expect(await q('select 1 from team_members where team_id = $1 and user_id = $2', [TEAM, COACH])).toEqual([]);
    expect(await q('select 1 from invite_links where code = $1 and revoked_at is null', ['CHB-YOUTH001'])).toEqual([]);
    expect(await q('select 1 from roster_claims where code = $1', ['R-GUESS'])).toEqual([]);
  });
});
