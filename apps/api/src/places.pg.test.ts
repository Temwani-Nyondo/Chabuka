import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// Countries and time zones on the real database: new rows take them from where they belong, and money can only be
// collected where WaitApp takes mobile money.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [KENYAN, ZAMBIAN, VISITOR] = [id(1), id(2), id(3)] as const;
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const { placeOf } = await import('./place.js');
const { requireOnlinePayments } = await import('./billing.js');

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`
    insert into auth.users (id, email) values ('${KENYAN}', 'k@x.test'), ('${ZAMBIAN}', 'z@x.test'), ('${VISITOR}', 'v@x.test');
    insert into profiles (id, name) values ('${KENYAN}', 'K'), ('${ZAMBIAN}', 'Z'), ('${VISITOR}', 'V') on conflict (id) do update set name = excluded.name;
  `);
  await q(`update profiles set country_code = 'KE', time_zone = 'Africa/Nairobi' where id = $1`, [KENYAN]);
  await q(`update profiles set country_code = 'TZ', time_zone = 'Africa/Dar_es_Salaam' where id = $1`, [VISITOR]);
}, 120_000);
afterAll(() => db.close());

describe('places', () => {
  it('starts everyone in Zambia and gives new rows the place they belong to', async () => {
    expect(await placeOf(svc, 'profiles', ZAMBIAN)).toEqual({ countryCode: 'ZM', zone: 'Africa/Lusaka', currency: 'ZMW' });
    const org = id(10);
    await q(`insert into organisations (id, kind, name, created_by) values ($1,'school','Nairobi Primary',$2)`, [org, KENYAN]);
    expect(await placeOf(svc, 'organisations', org)).toEqual({ countryCode: 'KE', zone: 'Africa/Nairobi', currency: 'KES' });
    // A country chosen for the row wins over the maker's, with a zone that fits it.
    const away = id(11);
    await q(`insert into organisations (id, kind, name, created_by, country_code, time_zone) values ($1,'club','Kampala Club',$2,'UG','Africa/Kampala')`, [away, ZAMBIAN]);
    expect((await placeOf(svc, 'organisations', away)).currency).toBe('UGX');
    await q(`update profiles set time_zone = 'Not/AZone' where id = $1`, [ZAMBIAN]);
    expect((await placeOf(svc, 'profiles', ZAMBIAN)).zone).toBe('Africa/Lusaka');
  });

  it('collects money online only where mobile money works', async () => {
    await expect(requireOnlinePayments(svc, KENYAN)).resolves.toBeUndefined();
    await expect(requireOnlinePayments(svc, VISITOR)).rejects.toThrow('not available in Tanzania');
  });
});
