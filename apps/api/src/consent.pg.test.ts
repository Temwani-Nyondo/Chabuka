import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

let db: PGlite;
let svc: any;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HEAD = id(1);
const MUM = id(2);
const COACH = id(3);
const UNCONFIRMED = id(4);
const ORG = id(100);
const NOW = new Date('2027-02-01T10:00:00Z');
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const consent = await import('./consent.js');

beforeAll(async () => {
  process.env['CHILD_PROFILES_ENABLED'] = 'true';
  db = await pgWorld();
  svc = pgClient(db);
  // The part of Supabase auth that adding a child needs.
  svc.auth = {
    admin: {
      createUser: async ({ email }: { email: string }) => ({ data: { user: (await q('insert into auth.users (email) values ($1) returning id', [email]))[0] }, error: null }),
      deleteUser: async (u: string) => ({ data: await q('delete from auth.users where id = $1', [u]), error: null }),
      getUserById: async (u: string) => ({ data: { user: (await q('select id, email, email_confirmed_at from auth.users where id = $1', [u]))[0] ?? null }, error: null }),
    },
  };
  for (const [u, n, confirmed] of [[HEAD, 'Head', true], [MUM, 'Mum Banda', true], [COACH, 'Coach', true], [UNCONFIRMED, 'Dad', false]] as const) {
    await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,$2,$3)`, [u, `u${u.slice(-1)}@x.test`, confirmed ? NOW.toISOString() : null]);
    await q(`insert into profiles (id, name) values ($1,$2) on conflict (id) do update set name = excluded.name`, [u, n]);
  }
  await q(`insert into organisations (id, kind, name, created_by, review_status) values ($1,'school','Kabulonga Primary',$2,'approved')`, [ORG, HEAD]);
  await q(`insert into org_staff (org_id, user_id, role) values ($1,$2,'director'), ($1,$3,'admin')`, [ORG, HEAD, COACH]);
}, 120_000);
afterAll(() => db.close());

const form = (code: string) => ({ code, child: { name: 'Chipo Banda', birthDate: '2016-03-04', sex: 'female' as const }, parentBirthDate: '1990-01-01', isGuardian: true, takePart: true });

describe('parent consent', () => {
  let code = '';

  it('needs the director to accept the agreement before a link exists', async () => {
    await expect(consent.createParentLink(svc, HEAD, { orgId: ORG, label: 'Grade 4' })).rejects.toThrow(/director accepts/);
    await consent.acceptAgreement(svc, HEAD, { orgId: ORG });
    await expect(consent.createParentLink(svc, COACH, { orgId: ORG, label: 'Grade 4' })).rejects.toThrow(/checked/);
    code = (await consent.createParentLink(svc, HEAD, { orgId: ORG, label: 'Grade 4' })).code;
    expect(await consent.parentLinkPreview(svc, code)).toMatchObject({ state: 'open', orgName: 'Kabulonga Primary' });
  });

  it('keeps nothing without both ticks and a confirmed adult', async () => {
    await expect(consent.giveConsent(svc, MUM, { ...form(code), isGuardian: false }, { now: NOW })).rejects.toThrow(/parent or guardian/);
    await expect(consent.giveConsent(svc, MUM, { ...form(code), parentBirthDate: '2012-01-01' }, { now: NOW })).rejects.toThrow(/18 or over/);
    await expect(consent.giveConsent(svc, UNCONFIRMED, form(code), { now: NOW })).rejects.toThrow(/Confirm your email/);
    expect(await q(`select 1 from profiles where account_kind = 'child'`)).toHaveLength(0);
  });

  it('adds the child once, waits for the school, and only then makes them a pupil', async () => {
    const first = await consent.giveConsent(svc, MUM, form(code), { now: NOW });
    const again = await consent.giveConsent(svc, MUM, form(code), { now: NOW });
    expect(again.childId).toBe(first.childId);
    expect(await q(`select 1 from profiles where account_kind = 'child'`)).toHaveLength(1);
    expect(await q(`select 1 from org_members where player_id = $1`, [first.childId])).toHaveLength(0);
    const board = await consent.consentBoard(svc, HEAD, { orgId: ORG });
    expect(board.waiting).toHaveLength(1);
    await consent.decideConsent(svc, HEAD, { id: board.waiting[0]!.id, confirm: true });
    expect((await q(`select status from org_members where player_id = $1`, [first.childId]))[0]!.status).toBe('active');
    await expect(consent.decideConsent(svc, HEAD, { id: board.waiting[0]!.id, confirm: true })).rejects.toThrow(/already answered/);
    expect((await consent.giveConsent(svc, MUM, { ...form(code), photos: true }, { now: NOW })).state).toBe('confirmed');
    expect((await q(`select consent_photos, consent_public_name, consent_live_stream from profiles where id = $1`, [first.childId]))[0]).toEqual({ consent_photos: true, consent_public_name: false, consent_live_stream: false });
  });

  it('puts a confirmed pupil in the class the link was for', async () => {
    const set = (await q(`insert into org_group_sets (org_id, name, kind) values ($1,'Classes','classes') returning id`, [ORG]))[0]!.id;
    const group = (await q(`insert into org_groups (set_id, org_id, name) values ($1,$2,'Grade 5') returning id`, [set, ORG]))[0]!.id;
    const made = await consent.createParentLink(svc, HEAD, { orgId: ORG, label: 'Grade 5', groupId: group });
    const kid = await consent.giveConsent(svc, MUM, { ...form(made.code), child: { name: 'Mwila Banda', birthDate: '2015-05-05', sex: 'male' } }, { now: NOW });
    const board = await consent.consentBoard(svc, HEAD, { orgId: ORG });
    await consent.decideConsent(svc, HEAD, { id: board.waiting[0]!.id, confirm: true });
    expect(await q(`select 1 from org_member_groups where player_id = $1 and group_id = $2`, [kid.childId, group])).toHaveLength(1);
    expect((await consent.consentBoard(svc, HEAD, { orgId: ORG })).progress).toContainEqual({ name: 'Grade 5', pupils: null, confirmed: 1, waiting: 0 });
    // Withdrawing by removing the child takes the consent and the membership with it.
    await q(`delete from auth.users where id = $1`, [kid.childId]);
    expect(await q(`select 1 from child_consents where child_id = $1 union all select 1 from org_members where player_id = $1`, [kid.childId])).toHaveLength(0);
  });

  it('a closed link takes no one', async () => {
    await consent.revokeParentLink(svc, HEAD, { code });
    await expect(consent.giveConsent(svc, MUM, form(code), { now: NOW })).rejects.toThrow(/closed/);
  });

  it('nobody reads the consents from a browser', async () => {
    expect((await q(`select has_table_privilege('authenticated','child_consents','select') a, has_table_privilege('anon','org_parent_links','select') b`))[0]).toEqual({ a: false, b: false });
  });
});
