import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { nextPaidUntil } from '@chabuka/shared';
import { pgClient, pgWorld } from './pgTesting.js';

// The yearly fee on the real database: who is Active, what a Listed team may not do, and WaitApp's payment messages.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));
const notified = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
vi.mock('./actions.js', async (original) => ({ ...(await original<typeof import('./actions.js')>()), notifyUsers: notified }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [CAPTAIN, STRANGER, HEAD] = [id(1), id(2), id(3)] as const;
const [OLD, NEW, LISTED, HOUSE, REPS] = [id(11), id(12), id(13), id(14), id(15)] as const;
const SCHOOL = id(20);
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const at = (day: string) => ({ now: new Date(`${day}T12:00:00Z`) });
const fees = await import('./fees.js');

const pay = (reference: string, items: { kind: 'team' | 'school'; id: string }[], day: string) =>
  fees.applyFeePaid(svc, { reference, payer: CAPTAIN, items: items.map((i) => ({ ...i, name: 'X' })), amount: 100, currency: 'ZMW' }, at(day));
const paidUntil = async (column: 'team_id' | 'org_id', owner: string) =>
  (await q(`select to_char(paid_until, 'YYYY-MM-DD') d from fee_accounts where ${column} = $1`, [owner]))[0]?.d ?? null;

beforeAll(async () => {
  process.env.TEAM_FEES_FROM = '2027-01-01';
  process.env.WAITAPP_PARTNER_SECRET = 'test-secret-of-enough-length';
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`
    insert into auth.users (id, email) values ('${CAPTAIN}', 'c@x.test'), ('${STRANGER}', 's@x.test'), ('${HEAD}', 'h@x.test');
    insert into profiles (id, name) values ('${CAPTAIN}', 'C'), ('${STRANGER}', 'S'), ('${HEAD}', 'H') on conflict (id) do update set name = excluded.name;
  `);
  const [sport] = await q(`select id from sports limit 1`);
  await q(`insert into organisations (id, kind, name, created_by, created_at) values ($1,'school','Hill School',$2,'2026-06-01')`, [SCHOOL, HEAD]);
  await q(`insert into org_staff (org_id, user_id, role) values ($1,$2,'director') on conflict do nothing`, [SCHOOL, HEAD]);
  const [set] = await q(`insert into org_group_sets (org_id, name, kind) values ($1,'Houses','houses') returning id`, [SCHOOL]);
  const [house] = await q(`insert into org_groups (set_id, org_id, name) values ($1,$2,'Eagles') returning id`, [set.id, SCHOOL]);
  const team = (teamId: string, name: string, created: string, extra: { listed?: string; org?: string; group?: string } = {}) =>
    q(`insert into teams (id, name, sport_id, category, created_by, created_at, listed_at, org_id, group_id) values ($1,$2,$3,'recreational',$4,$5,$6,$7,$8)`, [teamId, name, sport.id, CAPTAIN, created, extra.listed ?? null, extra.org ?? null, extra.group ?? null]);
  await team(OLD, 'Old Boys', '2026-03-01');
  await team(NEW, 'New Boys', '2027-03-01');
  await team(LISTED, 'Listed Lads', '2027-03-01', { listed: '2027-03-01' });
  await team(HOUSE, 'Eagles', '2027-03-01', { org: SCHOOL, group: house.id });
  await team(REPS, 'Hill U13', '2027-03-01', { org: SCHOOL });
  for (const t of [OLD, NEW]) await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'owner')`, [t, CAPTAIN]);
  // Most of these tests are about one team at a time; the one free month a year per owner has its own test.
  await q(`delete from fee_trials where team_id = $1`, [OLD]);
}, 120_000);
afterAll(() => {
  delete process.env.TEAM_FEES_FROM;
  return db.close();
});

describe('yearly fees', () => {
  it('knows who is covered, free, unclaimed or due', async () => {
    const map = await fees.teamFees(svc, [OLD, NEW, LISTED, HOUSE, REPS], at('2027-03-15'));
    expect(map.get(OLD)).toMatchObject({ state: 'listed', active: false });
    expect(map.get(NEW)).toMatchObject({ state: 'trial', active: true, canEnter: false });
    expect(map.get(LISTED)).toMatchObject({ state: 'name', active: false, canEnter: false });
    expect(map.get(HOUSE)).toMatchObject({ state: 'free', active: true, schoolId: null });
    expect(map.get(REPS)).toMatchObject({ state: 'listed', schoolId: SCHOOL });
  });

  it('gives an owner one free month in twelve', async () => {
    await q(`update fee_trials set started_at = '2027-03-01' where team_id = $1`, [NEW]);
    await q(`insert into fee_trials (user_id, team_id, started_at) values ($1,$2,'2027-01-05')`, [CAPTAIN, OLD]);
    expect((await fees.teamFees(svc, [NEW], at('2027-03-15'))).get(NEW)).toMatchObject({ state: 'listed', canEnter: false });
    await q(`update fee_trials set started_at = '2025-06-01' where team_id = $1`, [OLD]);
    expect((await fees.teamFees(svc, [NEW], at('2027-03-15'))).get(NEW)).toMatchObject({ state: 'listed' });
    await q(`delete from fee_trials where team_id = $1`, [OLD]);
    expect((await fees.teamFees(svc, [NEW], at('2027-03-15'))).get(NEW)).toMatchObject({ state: 'trial' });
  });

  it('warns once, a week before and on the last day of a free period', async () => {
    // Fees began on 1 January: the team and school already here are free until the 31st. The school's teams ride along.
    expect(await fees.runFeeReminders(svc, at('2027-01-23'))).toEqual({ sent: 0 });
    expect(await fees.runFeeReminders(svc, at('2027-01-24'))).toEqual({ sent: 2 });
    expect(await fees.runFeeReminders(svc, at('2027-01-24'))).toEqual({ sent: 0 });
    expect(await fees.runFeeReminders(svc, at('2027-01-31'))).toEqual({ sent: 2 });
    // A team made later has its own 30 days.
    expect(await fees.runFeeReminders(svc, at('2027-03-24'))).toEqual({ sent: 1 });
    const toCaptain = notified.mock.calls.filter((c) => (c[0] as string[]).includes(CAPTAIN) && c[1] === 'fee_due').map((c) => c[2] as { title: string; days: number; free: boolean });
    expect(toCaptain.map((p) => [p.title, p.days, p.free])).toEqual([['Old Boys', 7, true], ['Old Boys', 0, true], ['New Boys', 7, true]]);
    expect(await paidUntil('team_id', OLD)).toBeNull();
  });

  it('locks a lapsed team out of management and new competitions, and says why', async () => {
    await expect(fees.requireActiveTeam(svc, OLD, 'post a challenge', at('2027-03-15'))).rejects.toThrow("Old Boys's yearly fee is due");
    await expect(fees.requireCanEnter(svc, [NEW, LISTED], null, at('2027-03-15'))).rejects.toThrow('before New Boys, Listed Lads can enter');
  });

  it('records a payment once, and adds a year for each separate one', async () => {
    await pay('CHBFEE_1', [{ kind: 'team', id: OLD }, { kind: 'school', id: SCHOOL }], '2027-03-15');
    await pay('CHBFEE_1', [{ kind: 'team', id: OLD }], '2027-03-15');
    expect(await paidUntil('team_id', OLD)).toBe('2028-03-15');
    expect(await paidUntil('org_id', SCHOOL)).toBe('2028-03-15');
    expect((await fees.teamFees(svc, [REPS], at('2027-04-01'))).get(REPS)).toMatchObject({ state: 'paid', active: true });
    await pay('CHBFEE_2', [{ kind: 'team', id: OLD }], '2027-03-16');
    expect(await paidUntil('team_id', OLD)).toBe('2029-03-15');
  });

  it('counts dates the same way the shared rule does', async () => {
    for (const [ref, day] of [['CHBFEE_G', '2029-03-29'], ['CHBFEE_L', '2031-06-01']] as const) {
      const before = await paidUntil('team_id', OLD);
      await pay(ref, [{ kind: 'team', id: OLD }], day);
      expect(await paidUntil('team_id', OLD)).toBe(nextPaidUntil(before, day));
    }
  });

  it('takes back the year a refunded payment bought', async () => {
    expect((await fees.applyFeeRefunded(svc, { reference: 'CHBFEE_L' })).handled).toBe(true);
    expect(await paidUntil('team_id', OLD)).toBe('2030-03-15');
    expect((await fees.applyFeeRefunded(svc, { reference: 'CHBFEE_L' })).handled).toBe(false);
  });

  it('makes a pay link only for people who may pay, naming what is paid for', async () => {
    await expect(fees.feePayLink(svc, STRANGER, { teamIds: [OLD] }, at('2027-03-15'))).rejects.toThrow('Only Old Boys');
    const { url } = await fees.feePayLink(svc, CAPTAIN, { teamIds: [OLD, HOUSE] }, at('2027-03-15'));
    const [body, signature] = url.split('/pay/chabuka/')[1]!.split('.') as [string, string];
    expect(signature).toBe(crypto.createHmac('sha256', process.env.WAITAPP_PARTNER_SECRET!).update(`fee.${body}`).digest('hex'));
    expect(JSON.parse(Buffer.from(body, 'base64url').toString()).items).toEqual([{ kind: 'team', id: OLD, name: 'Old Boys' }]);
  });

  it('shows the price WaitApp will charge, and none when WaitApp cannot say', async () => {
    const asked: string[] = [];
    const waitapp = (async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify({ local: { ZM: { amount: 100, currency: 'ZMW' } }, card: { amount: 5, currency: 'USD' } }));
    }) as typeof fetch;
    const down = (async () => new Response('{}', { status: 500 })) as typeof fetch;
    const none = await fees.feeStatus(svc, CAPTAIN, { teamIds: [OLD] }, { ...at('2029-01-01'), fetch: down });
    expect(none.teams[0]?.price).toBeNull();
    const first = await fees.feeStatus(svc, CAPTAIN, { teamIds: [OLD] }, { ...at('2029-01-02'), fetch: waitapp });
    expect(first.teams[0]?.price).toEqual({ amount: 100, currency: 'ZMW' });
    await fees.feeStatus(svc, CAPTAIN, { teamIds: [OLD] }, { ...at('2029-01-02'), fetch: waitapp });
    expect(asked).toHaveLength(1);
    const token = asked[0]!.split('/api/pay/chabuka/')[1]!;
    expect(JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString())).toMatchObject({ v: 1, items: [{ kind: 'team' }] });
  });

  it('reminds once, on the right days', async () => {
    expect(await fees.runFeeReminders(svc, at('2029-03-08'))).toEqual({ sent: 0 });
    expect(await fees.runFeeReminders(svc, at('2030-02-13'))).toEqual({ sent: 1 });
    expect(await fees.runFeeReminders(svc, at('2030-02-13'))).toEqual({ sent: 0 });
  });
});
