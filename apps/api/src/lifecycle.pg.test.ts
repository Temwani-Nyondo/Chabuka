import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIFECYCLES } from '@chabuka/shared';
import type { PGlite } from '@electric-sql/pglite';
import { as, pgWorld } from './pgTesting.js';

// The database half of "one game, one truth", on a real Postgres with every migration applied.

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HOST = id(1);
const OTHER = id(2);
const SPORT = id(40);
let db: PGlite;
let next = 100;

beforeAll(async () => {
  db = await pgWorld();
  await db.exec(`
    insert into auth.users (id, email) values ('${HOST}', 'h@x.test'), ('${OTHER}', 'o@x.test');
    insert into profiles (id, name) values ('${HOST}', 'Host'), ('${OTHER}', 'Other') on conflict (id) do nothing;
    insert into sports (id, name) values ('${SPORT}', 'Test sport');
  `);
}, 120_000);
afterAll(() => db.close());

async function game(status = 'open', extra = '') {
  const g = id(next++);
  await db.exec(`insert into matches (id, organiser_id, sport_id, title, starts_at, status) values ('${g}', '${HOST}', '${SPORT}', 'Game', now(), '${status}'); ${extra}`);
  return g;
}
const apply = (p: unknown) => as(db, 'service_role', null, async (q) => (await q('select apply_change($1::jsonb) r', [JSON.stringify(p)]))[0]!['r'] as { event_id: string; duplicate: boolean });
const row = async (t: string, i: string) => (await db.query<Record<string, unknown>>(`select * from ${t} where id = $1`, [i])).rows[0]!;

describe('allowed moves', () => {
  it('are the same list in the database and in the app', async () => {
    const rows = (await db.query<{ e: string; f: string; t: string }>('select entity e, from_status f, to_status t from lifecycle_moves')).rows.map((r) => `${r.e}:${r.f}>${r.t}`).sort();
    const app = Object.entries(LIFECYCLES).flatMap(([e, m]) => Object.entries(m as Record<string, readonly string[]>).flatMap(([f, ts]) => ts.map((t) => `${e}:${f}>${t}`))).sort();
    expect(rows).toEqual(app);
  });

  it('use only statuses the tables accept', async () => {
    const checks = (await db.query<{ t: string; d: string }>(`select conrelid::regclass::text t, pg_get_constraintdef(oid) d from pg_constraint where contype = 'c' and pg_get_constraintdef(oid) like 'CHECK ((status = ANY%'`)).rows;
    for (const [e, m] of Object.entries(LIFECYCLES)) {
      const known = [...checks.find((c) => c.t === e)!.d.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
      const used = new Set(Object.entries(m as Record<string, readonly string[]>).flatMap(([f, ts]) => [f, ...ts]));
      for (const s of used) expect(known, e).toContain(s);
      for (const s of known) expect([...used], `${e} never mentions ${s}`).toContain(s);
    }
  });

  it('every move on a game is allowed or refused exactly as listed, even for the API', async () => {
    const all = Object.keys(LIFECYCLES.matches);
    for (const f of all) {
      for (const t of all.filter((x) => x !== f)) {
        const g = await game(f);
        const go = as(db, 'service_role', null, (q) => q('update matches set status = $2 where id = $1', [g, t]));
        if ((LIFECYCLES.matches as Record<string, readonly string[]>)[f]!.includes(t)) await go;
        else await expect(go, `${f} to ${t}`).rejects.toThrow(/cannot go from/);
      }
    }
  }, 30_000);
});

describe('someone going around the API', () => {
  it('cannot finish, score or cancel their own game from a browser, but can still edit its title', async () => {
    const g = await game();
    for (const set of [`status = 'finished'`, 'home_score = 9', `status = 'cancelled'`]) {
      await expect(as(db, 'authenticated', HOST, (q) => q(`update matches set ${set} where id = $1`, [g]))).rejects.toThrow(/through Chabuka/);
    }
    await as(db, 'authenticated', HOST, (q) => q(`update matches set title = 'New name' where id = $1`, [g]));
    expect((await row('matches', g))['title']).toBe('New name');
  });

  it('cannot create a finished game, or put themselves in one', async () => {
    await expect(as(db, 'authenticated', HOST, (q) => q(`insert into matches (organiser_id, sport_id, title, starts_at, status) values ($1, $2, 'x', now(), 'finished')`, [HOST, SPORT]))).rejects.toThrow(/through Chabuka/);
    await expect(as(db, 'authenticated', HOST, (q) => q(`insert into matches (organiser_id, sport_id, title, starts_at, home_score) values ($1, $2, 'x', now(), 3)`, [HOST, SPORT]))).rejects.toThrow(/through Chabuka/);
    const g = await game();
    await expect(as(db, 'authenticated', OTHER, (q) => q(`insert into match_participants (match_id, user_id, status) values ($1, $2, 'joined')`, [g, OTHER]))).rejects.toThrow(/through Chabuka/);
  });

  it('cannot call the change functions', async () => {
    for (const role of ['anon', 'authenticated'] as const) {
      await expect(as(db, role, HOST, (q) => q(`select apply_change('{}'::jsonb)`))).rejects.toThrow(/permission denied/);
      await expect(as(db, role, HOST, (q) => q('select * from claim_event($1)', [id(1)]))).rejects.toThrow(/permission denied/);
    }
  });

  it('can still delete an account that has games, places and history', async () => {
    const u = id(next++);
    await db.exec(`insert into auth.users (id, email) values ('${u}', 'gone@x.test'); insert into profiles (id, name) values ('${u}', 'Gone') on conflict (id) do nothing;`);
    const g = await game();
    await db.exec(`insert into match_participants values ('${g}', '${u}', 'joined'); insert into lifecycle_events (entity, entity_id, type, actor_id) values ('matches', '${g}', 'join', '${u}');`);
    await db.exec(`delete from auth.users where id = '${u}'`);
    expect((await db.query('select 1 from match_participants where user_id = $1', [u])).rows).toHaveLength(0);
  });
});

describe('a change set', () => {
  it('saves everything together, with its history', async () => {
    const g = await game();
    const v = (await row('matches', g))['version'];
    const out = await apply({
      checks: [{ table: 'matches', id: g, version: v }],
      event: { entity: 'matches', entity_id: g, type: 'finish', actor_id: HOST, data: { home: 2 } },
      writes: [
        { op: 'update', table: 'matches', where: { id: g }, set: { status: 'finished', home_score: 2, away_score: 1 }, expect: 1 },
        { op: 'insert', table: 'match_participants', rows: [{ match_id: g, user_id: HOST, status: 'joined' }, { match_id: g, user_id: OTHER, status: 'joined' }] },
      ],
    });
    expect(out.duplicate).toBe(false);
    expect(await row('matches', g)).toMatchObject({ status: 'finished', home_score: 2, away_score: 1 });
    expect(await row('lifecycle_events', out.event_id)).toMatchObject({ entity_id: g, type: 'finish', settled_at: null });
  });

  it('saves nothing if any part fails', async () => {
    const g = await game();
    const bad = apply({
      event: { entity: 'matches', entity_id: g, type: 'finish' },
      writes: [
        { op: 'update', table: 'matches', where: { id: g }, set: { status: 'finished' } },
        { op: 'insert', table: 'match_participants', row: { match_id: g, user_id: id(999999), status: 'joined' } },
      ],
    });
    await expect(bad).rejects.toThrow();
    expect((await row('matches', g))['status']).toBe('open');
    expect((await db.query('select 1 from lifecycle_events where entity_id = $1', [g])).rows).toHaveLength(0);
  });

  it('is refused when what it read has moved on, or when its target is not as expected', async () => {
    const g = await game();
    const v = (await row('matches', g))['version'] as number;
    await db.exec(`update matches set title = 'moved' where id = '${g}'`);
    await expect(apply({ checks: [{ table: 'matches', id: g, version: v }], writes: [] })).rejects.toThrow(/changed this first/);
    await expect(apply({ writes: [{ op: 'update', table: 'matches', where: { id: g, status: 'full' }, set: { status: 'open' }, expect: 1 }] })).rejects.toThrow(/changed this first/);
    await apply({ checks: [{ table: 'matches', id: g, version: v + 1, touch: true }], writes: [] });
    await expect(apply({ checks: [{ table: 'matches', id: g, version: v + 1 }], writes: [] })).rejects.toThrow(/changed this first/);
  });

  it('with the same key happens once', async () => {
    const g = await game();
    const p = { event: { entity: 'matches', entity_id: g, type: 'score', key: `k-${g}` }, writes: [{ op: 'update', table: 'matches', where: { id: g }, set: { home_score: 1 } }] };
    const a = await apply(p);
    await db.exec(`update matches set home_score = 5 where id = '${g}'`);
    const b = await apply(p);
    expect(b).toEqual({ event_id: a.event_id, duplicate: true });
    expect((await row('matches', g))['home_score']).toBe(5);
  });

  it('understands lists, nulls and lists of ids', async () => {
    const [a, b, c] = [await game(), await game('full'), await game('postponed')];
    await apply({ writes: [{ op: 'update', table: 'matches', where: { id: [a, b, c], status: ['open', 'full'], home_score: null }, set: { status: 'cancelled' }, expect: 2 }] });
    expect((await row('matches', c))['status']).toBe('postponed');
  });

  it('only touches the tables it is meant for, and never without a target', async () => {
    await expect(apply({ writes: [{ op: 'delete', table: 'profiles', where: { id: HOST } }] })).rejects.toThrow(/Unknown table/);
    await expect(apply({ writes: [{ op: 'delete', table: 'matches', where: {} }] })).rejects.toThrow(/target/);
  });
});

describe('following up', () => {
  it('gives an event to one worker at a time, and again only after a while', async () => {
    const g = await game();
    const { event_id } = await apply({ event: { entity: 'matches', entity_id: g, type: 'x' }, writes: [] });
    const claim = () => as(db, 'service_role', null, (q) => q('select * from claim_event($1)', [event_id]));
    expect(await claim()).toHaveLength(1);
    expect(await claim()).toHaveLength(0);
    await db.exec(`update lifecycle_events set lease_until = now() - interval '1 second' where id = '${event_id}'`);
    expect(await claim()).toHaveLength(1);
    await db.exec(`update lifecycle_events set settled_at = now(), lease_until = null where id = '${event_id}'`);
    expect(await claim()).toHaveLength(0);
  });
});
