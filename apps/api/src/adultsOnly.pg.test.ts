import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgWorld } from './pgTesting.js';
import { forgetUnderAgeSignUp } from './guardians.js';

// Under 18s cannot set themselves up; a child a parent adds is not affected.

let db: PGlite;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [ADULT, TEEN, CHILD] = [id(1), id(2), id(3)] as const;

beforeAll(async () => {
  db = await pgWorld();
  await db.exec(`insert into auth.users (id, email) values ('${ADULT}','a@x.test'), ('${TEEN}','t@x.test'), ('${CHILD}','c@x.test');
    insert into profiles (id, name) values ('${ADULT}','Adult'), ('${TEEN}','Teen'), ('${CHILD}','Child') on conflict (id) do nothing;`);
}, 120_000);
afterAll(() => db.close());

const asSelf = async (sql: string) => {
  await db.exec(`select set_config('request.jwt.claim.role', 'authenticated', false)`);
  try {
    await db.query(sql);
  } finally {
    await db.exec(`select set_config('request.jwt.claim.role', '', false)`);
  }
};
const yearsAgo = (n: number) => `(current_date - interval '${n} years')::date`;

describe('adults only sign-up', () => {
  it('refuses an under-18 date of birth or year saved by the person', async () => {
    await expect(asSelf(`update profiles set birth_date = ${yearsAgo(15)} where id = '${TEEN}'`)).rejects.toThrow(/for adults/);
    await expect(asSelf(`update profiles set birth_year = extract(year from current_date)::int - 12 where id = '${TEEN}'`)).rejects.toThrow(/for adults/);
    await asSelf(`update profiles set birth_date = ${yearsAgo(30)} where id = '${ADULT}'`);
  });

  it('leaves children a parent or school adds, who can still edit their own name', async () => {
    await db.query(`update profiles set account_kind = 'child', birth_date = ${yearsAgo(10)} where id = '${CHILD}'`);
    await asSelf(`update profiles set name = 'Still a child' where id = '${CHILD}'`);
  });

  it('removes only a new sign-up with nothing saved', async () => {
    const gone = vi.fn(async () => ({ error: null }));
    const svc = (row: object | null) => ({ auth: { admin: { deleteUser: gone } }, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row }) }) }) }) }) as never;
    const now = new Date('2027-01-02T00:00:00Z');
    expect(await forgetUnderAgeSignUp(svc({ created_at: '2027-01-01T12:00:00Z' }), TEEN, now)).toEqual({ removed: true });
    for (const row of [{ created_at: '2026-01-01T00:00:00Z' }, { created_at: '2027-01-01T12:00:00Z', birth_year: 1990 }, { created_at: '2027-01-01T12:00:00Z', account_kind: 'child' }]) {
      expect(await forgetUnderAgeSignUp(svc(row), TEEN, now)).toEqual({ removed: false });
    }
    expect(gone).toHaveBeenCalledTimes(1);
  });
});
