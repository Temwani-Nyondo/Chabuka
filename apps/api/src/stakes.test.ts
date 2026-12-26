import { describe, expect, it, vi } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';

vi.mock('./actions.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./actions.js')>();
  return { ...real, notifyUsers: async () => undefined };
});
const st = await import('./stakes.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = id(1);
const B = id(2);
const KID = id(3);
const UNVERIFIED = id(4);
const MATCH = id(10);
const NOW = new Date('2026-11-27T12:00:00Z');

function world() {
  const names = ['profiles', 'pool_matches', 'pool_stakes', 'pool_stake_ledger'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  let n = 100;
  const client = {
    from: (table: string) =>
      new FakeQuery(t[table]!, (x) => {
        if (!x['id']) x['id'] = id(n++);
        return String(x['id']);
      }),
  };
  const verified = '2026-11-01T00:00:00Z';
  t['profiles']!.set(A, { id: A, account_kind: 'adult', birth_year: 1990, stakes_verified_at: verified });
  t['profiles']!.set(B, { id: B, account_kind: 'adult', birth_year: 1992, stakes_verified_at: verified });
  t['profiles']!.set(KID, { id: KID, account_kind: 'child', birth_date: '2012-01-01', stakes_verified_at: verified });
  t['profiles']!.set(UNVERIFIED, { id: UNVERIFIED, account_kind: 'adult', birth_year: 1990 });
  t['pool_matches']!.set(MATCH, { id: MATCH, stage: 'casual', status: 'scheduled', player_a: A, player_b: B, winner_side: null });
  const paid: { userId: string; amount: number; ref: string }[] = [];
  const provider = {
    collect: async (i: { userId: string }) => ({ providerRef: `in-${i.userId}` }),
    payout: async (i: { userId: string; amount: number; ref: string }) => {
      paid.push({ userId: i.userId, amount: i.amount, ref: i.ref });
      return { providerRef: `out-${paid.length}` };
    },
  };
  const on = { enabled: true, provider, now: NOW, config: { rakePct: 10, maxStake: 500, dailyMax: 1000, pairWeeklyLimit: 3 } };
  return { t, svc: withRpc(client) as never, on, paid };
}

describe('switched off', () => {
  it('refuses everything while disabled, and with no payment provider connected', async () => {
    const w = world();
    await expect(st.offerStake(w.svc, A, { matchId: MATCH, amount: 50 })).rejects.toThrow(/not available/);
    await expect(st.offerStake(w.svc, A, { matchId: MATCH, amount: 50 }, { enabled: true })).rejects.toThrow(/not available/);
    expect(st.stakesAvailable()).toBe(false);
  });
});

describe('the pot', () => {
  it("splits the pot: the winner gets it less Chabuka's cut, rounded in the player's favour", () => {
    expect(st.splitPot(50, 10)).toEqual({ pot: 100, payout: 90, rake: 10 });
    expect(st.splitPot(33.33, 10)).toEqual({ pot: 66.66, payout: 60, rake: 6.66 });
  });

  it('both pay in, the pot locks, the result pays the winner, and money in equals money out', async () => {
    const w = world();
    const { stakeId } = await st.offerStake(w.svc, A, { matchId: MATCH, amount: 50 }, w.on);
    expect(await st.payIn(w.svc, A, { matchId: MATCH }, w.on)).toEqual({ state: 'funding' });
    expect(await st.payIn(w.svc, B, { matchId: MATCH }, w.on)).toEqual({ state: 'locked' });
    expect(await st.payIn(w.svc, B, { matchId: MATCH }, w.on)).toEqual({ state: 'already_paid' });
    const out = await st.settleStake(w.svc, MATCH, B, w.on);
    expect(out).toMatchObject({ state: 'settled', payout: 90, rake: 10 });
    expect(w.paid).toEqual([{ userId: B, amount: 90, ref: `stake-win:${stakeId}` }]);
    expect(await st.stakeBalance(w.svc, stakeId)).toEqual({ in: 100, out: 100 });
    // Settling again pays nothing more.
    await st.settleStake(w.svc, MATCH, B, w.on);
    expect(w.paid).toHaveLength(1);
  });

  it('a match called off before the pot locks refunds what was paid in, in full', async () => {
    const w = world();
    const { stakeId } = await st.offerStake(w.svc, A, { matchId: MATCH, amount: 40 }, w.on);
    await st.payIn(w.svc, A, { matchId: MATCH }, w.on);
    expect(await st.refundStake(w.svc, MATCH, w.on)).toEqual({ state: 'refunded' });
    expect(w.paid).toEqual([{ userId: A, amount: 40, ref: `stake-refund:${stakeId}${A}` }]);
    expect(await st.stakeBalance(w.svc, stakeId)).toEqual({ in: 40, out: 40 });
  });
});

describe('who and how much', () => {
  it('adults with a verified identity only', async () => {
    const w = world();
    w.t['pool_matches']!.set(MATCH, { ...w.t['pool_matches']!.get(MATCH)!, player_b: KID });
    await expect(st.offerStake(w.svc, A, { matchId: MATCH, amount: 50 }, w.on)).rejects.toThrow(/adults only/);
    w.t['pool_matches']!.set(MATCH, { ...w.t['pool_matches']!.get(MATCH)!, player_b: UNVERIFIED });
    await expect(st.offerStake(w.svc, A, { matchId: MATCH, amount: 50 }, w.on)).rejects.toThrow(/verified identity/);
  });

  it('a stake over the per-match limit is refused', async () => {
    const w = world();
    await expect(st.offerStake(w.svc, A, { matchId: MATCH, amount: 600 }, w.on)).rejects.toThrow(/most you can stake/);
  });

  it('the same two players staking again and again in a week is held for review', async () => {
    const w = world();
    for (let i = 0; i < 3; i += 1) {
      const mid = id(20 + i);
      w.t['pool_matches']!.set(mid, { id: mid, stage: 'casual', status: 'finished', player_a: A, player_b: B });
      w.t['pool_stakes']!.set(id(40 + i), { id: id(40 + i), match_id: mid, amount: 10, status: 'settled', created_at: '2026-11-26T12:00:00Z' });
    }
    expect((await st.offerStake(w.svc, A, { matchId: MATCH, amount: 10 }, w.on)).state).toBe('held');
  });
});
