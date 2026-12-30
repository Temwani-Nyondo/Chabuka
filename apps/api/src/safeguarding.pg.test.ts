import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MUM = id(1);
const KID = id(2);
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const safe = await import('./safeguarding.js');

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  for (const [u, n] of [[MUM, 'Mum'], [KID, 'Chipo Banda']] as const) {
    await db.exec(`insert into auth.users (id, email) values ('${u}','u${u.slice(-1)}@x.test'); insert into profiles (id, name) values ('${u}','${n}') on conflict (id) do nothing;`);
  }
  await q(`update profiles set account_kind = 'child', birth_date = '2015-01-01' where id = $1`, [KID]);
  await q(`insert into guardianships (guardian_id, child_id) values ($1,$2)`, [MUM, KID]);
}, 120_000);
afterAll(() => db.close());

describe('what reaches the assistant', () => {
  it('never names a child, by id or by name alone', async () => {
    const byId = await safe.hideChildren(svc, id(9), JSON.stringify({ userId: KID, name: 'Chipo Banda', birthDate: '2015-01-01' }));
    expect(byId).not.toMatch(/Chipo|Banda|2015/);
    const byName = await safe.hideChildren(svc, MUM, JSON.stringify({ title: 'Chipo scored twice' }));
    expect(byName).toContain('Under-18 player scored twice');
    expect(await safe.hideChildren(svc, MUM, '{"name":"Mum"}')).toBe('{"name":"Mum"}');
  });
});

describe('concerns and terms', () => {
  it('are due in 24 hours and only admins read them', async () => {
    await safe.reportConcern(svc, MUM, { about: 'A coach is messaging my child at night.' });
    expect((await q(`select (due_at - created_at) > interval '23 hours' ok from safeguarding_reports`))[0]!.ok).toBe(true);
    await expect(safe.listConcerns(svc, MUM)).rejects.toThrow(/Admins only/);
  });
  it('are asked for once per version', async () => {
    const { version, needed } = await safe.policyStatus(svc, MUM);
    expect(needed).toBe(true);
    await safe.acceptPolicies(svc, MUM, { version });
    expect((await safe.policyStatus(svc, MUM)).needed).toBe(false);
  });
  it('lets the clean-up run with no old races', async () => {
    expect(await safe.clearOldEmergencyContacts(svc)).toEqual({ cleared: 0 });
  });
});
