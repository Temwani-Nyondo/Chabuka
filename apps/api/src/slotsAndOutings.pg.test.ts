import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { pgClient, pgWorld } from './pgTesting.js';

// Several short slots booked as one, a sport the space is not for, and a run that has no score to ask for.

let db: PGlite;
let svc: never;
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));
vi.mock('./supabase.js', async (real) => ({ ...(await real<object>()), createServiceClient: () => svc }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const OWNER = id(1);
const PLAYER = id(2);
const FRIEND = id(3);
const VENUE = id(10);
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const day = new Date(Date.now() + 72 * 3_600_000).toISOString().slice(0, 10);

const [vb, un] = await Promise.all([import('./venueBooking.js'), import('./untended.js')]);
const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const sport = async (name: string) => (await q('select id from sports where name = $1', [name]))[0]!['id'] as string;
let spaceId = '';
const ask = (startTime: string, more: object = {}) => ({ venueId: VENUE, spaceId, date: day, startTime, sessionId: 'half', ...more });

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`
    insert into auth.users (id, email) values ('${OWNER}','o@x.test'), ('${PLAYER}','p@x.test'), ('${FRIEND}','f@x.test');
    insert into profiles (id, name) values ('${OWNER}','Owner'), ('${PLAYER}','Player'), ('${FRIEND}','Friend') on conflict (id) do update set name = excluded.name;
  `);
  await q(`insert into venues (id, name, owner_id, status, sports, opening_hours) values ($1,'Arena',$2,'approved','{Football,padel}',$3)`, [VENUE, OWNER, JSON.stringify(Object.fromEntries(DAYS.map((d) => [d, { open: '06:00', close: '22:00' }])))]);
  const sessions = [{ id: 'half', name: 'Half hour', minutes: 30, price: 100, days: [...DAYS], from: '06:00', to: '22:00', everyMin: 30 }];
  spaceId = ((await vb.upsertSpace(svc, OWNER, { venueId: VENUE, name: 'Court', sports: ['padel'], unitCount: 1, sessions, currency: 'ZMW' })) as { spaceId: string }).spaceId;
}, 120_000);
afterAll(() => db.close());

describe('several slots at once', () => {
  it('books four half hours as two hours at four times the price', async () => {
    await vb.requestSpace(svc, PLAYER, ask('08:00', { count: 4 }));
    const [row] = await q('select starts_at, ends_at, pay_at_venue_amount from bookings');
    expect((new Date(row!['ends_at']).getTime() - new Date(row!['starts_at']).getTime()) / 60_000).toBe(120);
    expect(Number(row!['pay_at_venue_amount'])).toBe(400);
  });

  it('refuses a run of slots that reaches past closing', async () => {
    await expect(vb.requestSpace(svc, PLAYER, ask('21:00', { count: 4 }))).rejects.toThrow(/in a row/);
  });

  it('refuses a sport the space is not for', async () => {
    await expect(vb.requestSpace(svc, PLAYER, ask('12:00', { purpose: 'private', game: { invite: true, sportId: await sport('Football') } }))).rejects.toThrow(/not for that sport/);
    await vb.requestSpace(svc, PLAYER, ask('12:00', { purpose: 'private', game: { invite: true, sportId: await sport('padel') } }));
  });
});

describe('a run that is over', () => {
  it('goes into the record without anyone being asked for a score', async () => {
    const run = id(50);
    await q(`insert into matches (id, sport_id, organiser_id, title, starts_at, area, status, kind) values ($1,$2,$3,'Sunday run',$4,'Roma','open','players')`, [run, await sport('running'), OWNER, new Date(Date.now() - 6 * 3_600_000).toISOString()]);
    await q(`insert into match_participants (match_id, user_id, status) values ($1,$2,'joined'), ($1,$3,'joined') on conflict do nothing`, [run, OWNER, FRIEND]);
    expect(await un.askForResults(svc)).toEqual({ asked: 0 });
    expect((await q('select status, home_score from matches where id = $1', [run]))[0]).toMatchObject({ status: 'finished', home_score: null });
    expect(await q(`select 1 from notifications where type = 'game_needs_result'`)).toHaveLength(0);
  });
});
