import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { as, pgClient, pgWorld } from './pgTesting.js';

// Paid entries, money stakes and team membership on a real Postgres: the last place, the bib numbers, a payment that
// arrives twice or too late, a payout that stops halfway, and a team that must always have an owner.

let db: PGlite;
let svc: never;
vi.mock('./supabase.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./supabase.js')>()), createServiceClient: () => svc }));
vi.mock('./push.js', () => ({ sendPush: vi.fn(async () => undefined) }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const people = [1, 2, 3, 4, 5, 6].map(id);
const [ORG, A, B, C, D, E] = people as [string, string, string, string, string, string];
const FOOTBALL = id(40);
let next = 1000;
const newId = () => id(next++);

const [actions, races, stakes, teams] = await Promise.all([import('./actions.js'), import('./races.js'), import('./stakes.js'), import('./teamAdmin.js')]);

beforeAll(async () => {
  db = await pgWorld();
  svc = pgClient(db) as never;
  await db.exec(`
    insert into auth.users (id, email) values ${people.map((p) => `('${p}', '${p}@x.test')`).join(',')};
    insert into profiles (id, name) values ${people.map((p, i) => `('${p}', 'Person ${i}')`).join(',')} on conflict (id) do update set name = excluded.name;
    delete from sports where lower(name) = 'football';
    insert into sports (id, name) values ('${FOOTBALL}', 'Football');
  `);
}, 120_000);
afterAll(() => db.close());

const q = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const told = async (type: string) => (await q('select user_id from notifications where type = $1 order by created_at', [type])).map((r) => r['user_id']);
const ok = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === 'fulfilled').length;
const why = (rs: PromiseSettledResult<unknown>[]) => rs.flatMap((r) => (r.status === 'rejected' ? [String((r.reason as Error).message)] : []));

async function race(over: { limit?: number; price?: number; bibTo?: number } = {}) {
  const c = newId();
  const d = newId();
  await q(
    `insert into competitions (id, name, sport_id, organiser_id, kind, format, status, starts_on, max_entries, waitapp_event_id, waitapp_checkout_url)
     values ($1,'City 10K',$2,$3,'race','race','registration',(now() + interval '20 days')::date,64,$4,'https://pay.example.test/e')`,
    [c, FOOTBALL, ORG, `ev-${c}`],
  );
  await q(`insert into race_distances (id, competition_id, name, distance_km, starts_at, field_limit, price, bib_from, bib_to) values ($1,$2,'10K',10,now() + interval '20 days',$3,$4,1,$5)`, [d, c, over.limit ?? 50, over.price ?? 0, over.bibTo ?? 100]);
  return { c, d, event: `ev-${c}` };
}
const enter = (r: { c: string; d: string }, who: string, name = `Runner ${who.slice(-2)}`) =>
  races.enterRace(svc, who, { competitionId: r.c, distanceId: r.d, runnerName: name, gender: 'female', phone: '0977000001', emergencyName: 'Mum', emergencyPhone: '0977000002', acceptWaiver: true });
const entry = async (e: string) => (await q('select * from race_entries where id = $1', [e]))[0]!;

describe('entering a race', () => {
  it('two places and five runners at once: two get in, each with their own number and their own contact details', async () => {
    const r = await race({ limit: 2 });
    const out = await Promise.allSettled([A, B, C, D, E].map((p) => enter(r, p)));
    expect(ok(out)).toBe(2);
    expect(new Set(why(out))).toEqual(new Set(['The 10K is full.']));
    const rows = await q('select bib from race_entries where competition_id = $1 order by bib', [r.c]);
    expect(rows.map((x) => x['bib'])).toEqual([1, 2]);
    expect((await q('select count(*)::int n from race_entry_private p join race_entries e on e.id = p.entry_id where e.competition_id = $1', [r.c]))[0]!['n']).toBe(2);
    expect(await told('race_entry_confirmed')).toHaveLength(2);
  });

  it('no numbers left: refused before anything is saved', async () => {
    const r = await race({ bibTo: 1 });
    await enter(r, A);
    await expect(enter(r, B)).rejects.toThrow(/run out of bib numbers/);
    expect(await q('select id from race_entries where competition_id = $1', [r.c])).toHaveLength(1);
  });

  it('a payment sent three times at once confirms once; a second payment asks for a refund', async () => {
    const r = await race({ price: 100 });
    const e = (await enter(r, A)) as { entryId: string };
    const pay = (paymentId: string) => races.confirmRaceFromTicket(svc, { eventId: r.event, paymentId, ticketIds: [`t-${paymentId}`], ref: `race:${e.entryId}` });
    const before = (await told('race_entry_confirmed')).length;
    await Promise.all([pay('p1'), pay('p1'), pay('p1')]);
    expect(await entry(e.entryId)).toMatchObject({ status: 'confirmed', bib: 1, paid_ref: 'p1' });
    expect(await told('race_entry_confirmed')).toHaveLength(before + 1);
    await pay('p2');
    await pay('p2');
    expect(await entry(e.entryId)).toMatchObject({ status: 'confirmed', paid_ref: 'p1' });
    expect(await told('entry_refund_due')).toEqual([ORG]);
  });

  it('paid after the race was called off: on record, not entered, and the organiser is asked to return it', async () => {
    const r = await race({ price: 100 });
    const e = (await enter(r, B)) as { entryId: string };
    await q(`update competitions set status = 'cancelled' where id = $1`, [r.c]);
    const before = (await told('entry_refund_due')).length;
    await races.confirmRaceFromTicket(svc, { eventId: r.event, paymentId: 'late', ticketIds: ['t9'], ref: `race:${e.entryId}` });
    expect(await entry(e.entryId)).toMatchObject({ status: 'cancelled', paid_ref: 'late', bib: null });
    expect(await told('entry_refund_due')).toHaveLength(before + 1);
    expect(await told('entry_payment_late')).toContain(B);
  });
});

describe('money stakes', () => {
  it('a payout that stops halfway is finished later under the same reference, and never paid twice', async () => {
    const m = newId();
    await q(`update profiles set account_kind = 'adult', birth_year = 1990, stakes_verified_at = now() where id = any($1)`, [[A, B]]);
    await q(`insert into pool_matches (id, stage, status, player_a, player_b, race_to) values ($1,'casual','scheduled',$2,$3,5)`, [m, A, B]);
    const refs: string[] = [];
    let down = true;
    const provider = {
      collect: async (i: { userId: string }) => ({ providerRef: `in-${i.userId}` }),
      payout: async (i: { ref: string }) => {
        refs.push(i.ref);
        if (down) throw new Error('provider down');
        return { providerRef: 'out-1' };
      },
    };
    const on = { enabled: true, provider, config: { rakePct: 10, maxStake: 500, dailyMax: 1000, pairWeeklyLimit: 3 } };
    const { stakeId } = await stakes.offerStake(svc, A, { matchId: m, amount: 50 }, on);
    const paidIn = await Promise.all([stakes.payIn(svc, A, { matchId: m }, on), stakes.payIn(svc, B, { matchId: m }, on)]);
    expect(paidIn.map((p) => p.state).sort()).toEqual(['funding', 'locked']);
    await expect(stakes.settleStake(svc, m, B, on)).rejects.toThrow(/provider down/);
    // Owed is on record before any money moves.
    expect(await stakes.stakeBalance(svc, stakeId)).toEqual({ in: 100, out: 100 });
    down = false;
    await stakes.settleStake(svc, m, B, on);
    await stakes.settleStake(svc, m, B, on);
    expect(refs).toEqual([`stake-win:${stakeId}`, `stake-win:${stakeId}`]);
    expect(await q(`select id from pool_stake_ledger where stake_id = $1 and kind = 'payout'`, [stakeId])).toHaveLength(1);
  });
});

describe('a team', () => {
  async function team(owner: string, policy = 'request') {
    const t = newId();
    await q('insert into teams (id, name, sport_id, created_by, join_policy) values ($1,$2,$3,$4,$5)', [t, 'Team', FOOTBALL, owner, policy]);
    await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'owner')`, [t, owner]);
    return t;
  }
  const roles = async (t: string) => (await q('select user_id, role from team_members where team_id = $1 order by user_id', [t])).map((r) => `${r['user_id'].slice(-1)}:${r['role']}`);

  it('asks once however often it is pressed, and is answered once', async () => {
    const t = await team(ORG);
    await Promise.all([1, 2, 3].map(() => teams.requestJoinTeam(svc, A, { teamId: t })));
    const reqs = await q('select id from team_join_requests where team_id = $1', [t]);
    expect(reqs).toHaveLength(1);
    const requestId = reqs[0]!['id'];
    const out = await Promise.allSettled([teams.respondJoinRequest(svc, ORG, { requestId, decision: 'accept' }), teams.respondJoinRequest(svc, ORG, { requestId, decision: 'decline' })]);
    expect(ok(out)).toBe(1);
    expect(why(out)).toEqual(['This request was already answered.']);
    expect(await told('team_join_answered')).toEqual([A]);
  });

  it('two owners leave at once: one stays, and a browser cannot go around it', async () => {
    const t = await team(ORG);
    await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'owner')`, [t, B]);
    const out = await Promise.allSettled([actions.removeMember(svc, ORG, { teamId: t, userId: ORG }), actions.removeMember(svc, B, { teamId: t, userId: B })]);
    expect(ok(out)).toBe(1);
    expect(why(out)[0]).toMatch(/last owner/);
    const left = (await q('select user_id from team_members where team_id = $1', [t])).map((r) => r['user_id'] as string);
    expect(left).toHaveLength(1);
    await as(db, 'authenticated', left[0]!, (run) => run('delete from team_members where team_id = $1', [t]));
    await expect(as(db, 'authenticated', left[0]!, (run) => run(`update team_members set role = 'player' where team_id = $1`, [t]))).rejects.toThrow(/not directly/);
    expect(await q('select 1 from team_members where team_id = $1', [t])).toHaveLength(1);
  });

  it('is handed over in one step, and is not deleted with a game ahead', async () => {
    const t = await team(ORG);
    const u = await team(C);
    await q(`insert into team_members (team_id, user_id, role) values ($1,$2,'player')`, [t, D]);
    await teams.transferOwnership(svc, ORG, { teamId: t, userId: D });
    expect(await roles(t)).toEqual(['1:captain', '5:owner']);
    const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    const ch = ((await actions.postChallenge(svc, C, { teamId: u, level: 'intermediate', windowStart: at(24), windowEnd: at(28), area: 'Woodlands', radiusKm: 10 } as never)) as { challenge: { id: string } }).challenge.id;
    await actions.acceptChallenge(svc, D, ch, t);
    await expect(actions.deleteTeam(svc, D, t)).rejects.toThrow(/still has a game to play/);
    const alone = await team(A);
    expect(await actions.deleteTeam(svc, A, alone)).toEqual({ state: 'deleted', teamId: alone });
  });
});
