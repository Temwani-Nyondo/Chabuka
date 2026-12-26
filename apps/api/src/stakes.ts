import { placeOf } from './place.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError } from './actions.js';
import { isMinor } from './guardians.js';
import { DbError, change, commit, versionOf } from './lifecycle.js';
import type { Json, Write } from './lifecycle.js';
import { notes } from './notes.js';
import type { Told } from './notes.js';

// Pool money games (phase 6), BUILT SWITCHED OFF.
//
// Two adult, identity-checked players put the same stake on a casual pool match. Each pays in; once both have, the pot
// is locked. When the result is final (confirmed by the opponent, or settled by an organiser) the winner is paid the
// pot minus Chabuka's cut. A stake that never locks, or a match that is cancelled, is refunded in full. Every movement
// is a ledger row, and money in always equals payouts + cut + refunds.
//
// Real money only moves through a StakeProvider, and none is connected: until a legal opinion, any licence needed and
// the payment provider's written approval are in place, POOL_STAKES_ENABLED stays off and every action refuses.

export interface StakeProvider {
  /** Start a payment of `amount` from the player; returns a checkout link (paid later, by webhook) or an immediate reference. */
  collect(input: { userId: string; amount: number; currency: string; ref: string }): Promise<{ checkoutUrl?: string; providerRef?: string }>;
  /** Send money to a player (winnings or a refund). `ref` never changes for one payment: sending it again must not pay again. */
  payout(input: { userId: string; amount: number; currency: string; ref: string }): Promise<{ providerRef: string }>;
}

type Deps = { now?: Date; enabled?: boolean; provider?: StakeProvider | null; config?: Partial<StakeConfig> };

interface StakeConfig {
  rakePct: number;
  maxStake: number;
  dailyMax: number;
  /** How many stakes the same two players may have in seven days before new ones are held for review. */
  pairWeeklyLimit: number;
}

function config(deps: Deps): StakeConfig {
  const num = (name: string, fallback: number) => {
    const v = Number(process.env[name]);
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  return {
    rakePct: deps.config?.rakePct ?? num('POOL_STAKE_RAKE_PCT', 10),
    maxStake: deps.config?.maxStake ?? num('POOL_STAKE_MAX', 500),
    dailyMax: deps.config?.dailyMax ?? num('POOL_STAKE_DAILY_MAX', 1000),
    pairWeeklyLimit: deps.config?.pairWeeklyLimit ?? num('POOL_STAKE_PAIR_WEEKLY', 3),
  };
}

/** No provider is connected in this build: real money cannot move until one is added (after the legal checks). */
const NO_PROVIDER: StakeProvider | null = null;

function gate(deps: Deps): StakeProvider {
  const enabled = deps.enabled ?? /^(1|true|yes)$/i.test(process.env['POOL_STAKES_ENABLED'] ?? '');
  const provider = deps.provider === undefined ? NO_PROVIDER : deps.provider;
  if (!enabled || !provider) throw new ActionError(403, 'Money games are not available on Chabuka yet.');
  return provider;
}

export function stakesAvailable(deps: Deps = {}): boolean {
  try {
    gate(deps);
    return true;
  } catch {
    return false;
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The pot split for a winner: what they get and Chabuka's cut. Pure; the cut is rounded down to the ngwee. */
export function splitPot(amount: number, rakePct: number): { pot: number; payout: number; rake: number } {
  const pot = round2(amount * 2);
  const rake = Math.floor(pot * rakePct) / 100;
  return { pot, payout: round2(pot - rake), rake: round2(rake) };
}

interface StakeRow {
  id: string;
  match_id: string;
  amount: number | string;
  currency: string;
  rake_pct: number | string;
  status: 'offered' | 'funding' | 'locked' | 'settled' | 'refunded' | 'cancelled' | 'held';
  offered_by: string;
  created_at: string;
}

interface MatchRow {
  id: string;
  stage: string;
  status: string;
  player_a: string | null;
  player_b: string | null;
  winner_side: 'a' | 'b' | null;
}

async function loadStakeForMatch(svc: SupabaseClient, matchId: string): Promise<StakeRow | null> {
  const { data } = await svc.from('pool_stakes').select('*').eq('match_id', matchId).maybeSingle();
  return (data as StakeRow | null) ?? null;
}

async function ledger(svc: SupabaseClient, stakeId: string) {
  const { data } = await svc.from('pool_stake_ledger').select('user_id,kind,amount').eq('stake_id', stakeId);
  return (data ?? []) as { user_id: string | null; kind: 'deposit' | 'payout' | 'rake' | 'refund'; amount: number | string }[];
}

/** Every casual match a player is in (either side). */
async function matchesOf(svc: SupabaseClient, userId: string): Promise<{ id: string; player_a: string | null; player_b: string | null }[]> {
  const [{ data: a }, { data: b }] = await Promise.all([
    svc.from('pool_matches').select('id,player_a,player_b').eq('player_a', userId),
    svc.from('pool_matches').select('id,player_a,player_b').eq('player_b', userId),
  ]);
  return [...((a ?? []) as { id: string; player_a: string | null; player_b: string | null }[]), ...((b ?? []) as { id: string; player_a: string | null; player_b: string | null }[])];
}

async function requireVerifiedAdult(svc: SupabaseClient, userId: string, now: Date) {
  if (await isMinor(svc, userId, now)) throw new ActionError(403, 'Money games are for adults only.');
  const { data } = await svc.from('profiles').select('stakes_verified_at').eq('id', userId).maybeSingle();
  if (!(data as { stakes_verified_at?: string | null } | null)?.stakes_verified_at) {
    throw new ActionError(403, 'Both players need a verified identity for money games.');
  }
}

/** Offer a stake on a casual challenge. The opponent accepts by paying in. */
export async function offerStake(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  gate(deps);
  const input = z.object({ matchId: z.string().uuid(), amount: z.number().positive().max(1_000_000) }).parse(raw);
  const now = deps.now ?? new Date();
  const cfg = config(deps);
  const matchVersion = await versionOf(svc, 'pool_matches', input.matchId);
  const { data } = await svc.from('pool_matches').select('id,stage,status,player_a,player_b,winner_side').eq('id', input.matchId).maybeSingle();
  const m = data as MatchRow | null;
  if (!m || m.stage !== 'casual') throw new ActionError(404, 'Stakes are only for casual challenges.');
  if (m.status !== 'proposed' && m.status !== 'scheduled') throw new ActionError(409, 'This match is no longer open for a stake.');
  if (userId !== m.player_a && userId !== m.player_b) throw new ActionError(403, 'Only the two players can put a stake on it.');
  if (await loadStakeForMatch(svc, m.id)) throw new ActionError(409, 'This match already has a stake.');
  for (const p of [m.player_a, m.player_b]) if (p) await requireVerifiedAdult(svc, p, now);
  if (input.amount > cfg.maxStake) throw new ActionError(400, `The most you can stake on one match is ${cfg.maxStake}.`);
  // Daily limit per player: today's stakes on matches they play in.
  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  for (const p of [m.player_a!, m.player_b!]) {
    const ids = (await matchesOf(svc, p)).map((x) => x.id).filter((id) => id !== m.id);
    const { data: recent } = ids.length ? await svc.from('pool_stakes').select('amount,status,created_at').in('match_id', ids).gte('created_at', since) : { data: [] };
    const total = ((recent ?? []) as { amount: number | string; status: string }[]).filter((s) => s.status !== 'cancelled' && s.status !== 'refunded').reduce((a, s) => a + Number(s.amount), 0);
    if (total + input.amount > cfg.dailyMax) throw new ActionError(409, 'That would go over the daily limit for money games.');
  }
  // Unusual pattern: the same two players staking again and again in a week is held for a person to look at.
  const week = new Date(now.getTime() - 7 * 24 * 3600 * 1000).toISOString();
  const pairIds = (await matchesOf(svc, m.player_a!))
    .filter((x) => x.id !== m.id && (x.player_a === m.player_b || x.player_b === m.player_b))
    .map((x) => x.id);
  const { data: pairStakes } = pairIds.length ? await svc.from('pool_stakes').select('id').in('match_id', pairIds).gte('created_at', week) : { data: [] };
  const held = ((pairStakes ?? []) as unknown[]).length >= cfg.pairWeeklyLimit;
  const id = crypto.randomUUID();
  const opponent = userId === m.player_a ? m.player_b : m.player_a;
  try {
    await commit(svc, {
      checks: [{ table: 'pool_matches', id: m.id, version: matchVersion }],
      event: { entity: 'pool_stakes', entity_id: id, type: 'offer', actor_id: userId, data: notes(userId, [!held && { to: [opponent], type: 'pool_stake_offered', payload: { matchId: m.id, amount: input.amount } }]) },
      writes: [
        {
          op: 'insert',
          table: 'pool_stakes',
          row: {
            id,
            match_id: m.id,
            amount: input.amount,
            currency: (await placeOf(svc, 'profiles', userId)).currency,
            rake_pct: cfg.rakePct,
            status: held ? 'held' : 'offered',
            offered_by: userId,
            hold_reason: held ? 'Same two players, many stakes this week' : null,
            created_at: now.toISOString(),
          },
        },
      ],
    });
  } catch (err) {
    if (err instanceof DbError && err.code === '23505') throw new ActionError(409, 'This match already has a stake.');
    throw err;
  }
  return { stakeId: id, state: held ? 'held' : 'offered' };
}

/** A player pays their share in. Through the provider: a checkout link, confirmed later by recordDeposit. */
export async function payIn(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const provider = gate(deps);
  const { matchId } = z.object({ matchId: z.string().uuid() }).parse(raw);
  const stake = await loadStakeForMatch(svc, matchId);
  if (!stake) throw new ActionError(404, 'No stake on this match.');
  const { data } = await svc.from('pool_matches').select('player_a,player_b').eq('id', matchId).maybeSingle();
  const m = data as { player_a: string | null; player_b: string | null } | null;
  if (!m || (userId !== m.player_a && userId !== m.player_b)) throw new ActionError(403, 'Only the two players pay in.');
  // Already paid (even if the pot has since locked): say so rather than refuse.
  if ((await ledger(svc, stake.id)).some((l) => l.kind === 'deposit' && l.user_id === userId)) return { state: 'already_paid' };
  if (stake.status !== 'offered' && stake.status !== 'funding') throw new ActionError(409, 'This stake is not taking payments.');
  const out = await provider.collect({ userId, amount: Number(stake.amount), currency: stake.currency, ref: `stake:${stake.id}${userId}` });
  if (out.providerRef) return recordDeposit(svc, { stakeId: stake.id, userId, providerRef: out.providerRef }, deps);
  return { state: 'pending', checkoutUrl: out.checkoutUrl ?? null };
}

/** One change to a stake: its status and its money rows together, against the stake as it was read. */
async function saveStake(svc: SupabaseClient, s: { stake: StakeRow; version: number | null }, type: string, set: Json, rows: Json[], told: Told[] = []) {
  const writes: Write[] = [{ op: 'update', table: 'pool_stakes', where: { id: s.stake.id }, set, expect: 1 }];
  if (rows.length) writes.push({ op: 'insert', table: 'pool_stake_ledger', rows: rows.map((r) => ({ stake_id: s.stake.id, ...r })) });
  await commit(svc, {
    checks: [{ table: 'pool_stakes', id: s.stake.id, version: s.version, touch: true }],
    event: { entity: 'pool_stakes', entity_id: s.stake.id, type, data: { matchId: s.stake.match_id, ...notes(null, told) } },
    writes,
  });
}

/**
 * Send whatever the ledger says is owed and not yet sent. The row is written before the money moves, and carries the
 * provider's reference once it has: if this stops halfway, running it again sends the same payment under the same ref.
 */
async function sendOwed(svc: SupabaseClient, stake: StakeRow, deps: Deps) {
  const provider = deps.provider === undefined ? NO_PROVIDER : deps.provider;
  const { data } = await svc.from('pool_stake_ledger').select('*').eq('stake_id', stake.id);
  for (const l of (data ?? []) as { id: string; user_id: string | null; kind: string; amount: number | string; provider_ref: string | null }[]) {
    if ((l.kind !== 'payout' && l.kind !== 'refund') || !l.user_id || l.provider_ref) continue;
    const ref = l.kind === 'payout' ? `stake-win:${stake.id}` : `stake-refund:${stake.id}${l.user_id}`;
    const sent = provider ? await provider.payout({ userId: l.user_id, amount: Number(l.amount), currency: stake.currency, ref }) : { providerRef: 'pending-manual' };
    const { error } = await svc.from('pool_stake_ledger').update({ provider_ref: sent.providerRef }).eq('id', l.id);
    if (error) throw new Error(`could not record a payment that was sent: ${error.message}`);
  }
}

async function stakeNow(svc: SupabaseClient, id: string): Promise<{ stake: StakeRow; version: number | null } | null> {
  const version = await versionOf(svc, 'pool_stakes', id);
  const { data } = await svc.from('pool_stakes').select('*').eq('id', id).maybeSingle();
  return data ? { stake: data as StakeRow, version } : null;
}

/** Everything paid in goes back. */
const refundRows = (rows: { user_id: string | null; kind: string; amount: number | string }[]): Json[] =>
  rows
    .filter((l) => l.kind === 'deposit' && l.user_id && !rows.some((r) => r.kind === 'refund' && r.user_id === l.user_id))
    .map((d) => ({ user_id: d.user_id, kind: 'refund', amount: Number(d.amount) }));

/** A confirmed payment in (from the provider's webhook). Idempotent per player. Both in = the pot is locked. */
export async function recordDeposit(svc: SupabaseClient, input: { stakeId: string; userId: string; providerRef: string }, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const out = await change(async () => {
    const s = await stakeNow(svc, input.stakeId);
    if (!s) throw new ActionError(404, 'Stake not found.');
    const { stake } = s;
    const rows = await ledger(svc, stake.id);
    const again = rows.some((l) => l.kind === 'deposit' && l.user_id === input.userId);
    const closed = stake.status === 'cancelled' || stake.status === 'refunded';
    if (again) return { stake, state: stake.status, closed };
    const deposit = { user_id: input.userId, kind: 'deposit' as const, amount: Number(stake.amount), provider_ref: input.providerRef, created_at: now.toISOString() };
    // A payment that lands after the stake was called off goes straight back.
    if (closed) {
      await saveStake(svc, s, 'deposit_late', {}, [deposit, ...refundRows([...rows, deposit])]);
      return { stake, state: 'refunded', closed };
    }
    const both = new Set([...rows.filter((l) => l.kind === 'deposit').map((l) => l.user_id), input.userId]).size >= 2;
    await saveStake(svc, s, 'deposit', both ? { status: 'locked', locked_at: now.toISOString() } : { status: 'funding' }, [deposit]);
    return { stake, state: both ? 'locked' : 'funding', closed };
  });
  if (out.closed) await sendOwed(svc, out.stake, deps);
  return { state: out.state };
}

/** The match is called off (cancelled, declined) or the stake never locked in time: everything paid in goes back. */
export async function refundStake(svc: SupabaseClient, matchId: string, deps: Deps = {}) {
  const found = await loadStakeForMatch(svc, matchId);
  if (!found) return { state: 'none' };
  const out = await change(async () => {
    const s = (await stakeNow(svc, found.id))!;
    if (s.stake.status === 'settled' || s.stake.status === 'refunded' || s.stake.status === 'cancelled') return s.stake;
    const rows = await ledger(svc, s.stake.id);
    const status = rows.some((l) => l.kind === 'deposit') ? ('refunded' as const) : ('cancelled' as const);
    await saveStake(svc, s, 'refund', { status }, refundRows(rows));
    return { ...s.stake, status };
  });
  await sendOwed(svc, out, deps);
  return { state: out.status };
}

/**
 * The result is final: pay the winner the pot minus Chabuka's cut. Only a locked pot is paid out; a match without a
 * stake (or one not fully paid in) settles nothing and refunds whatever was paid. Safe to run again: what is owed is
 * decided once, and only what has not gone out is sent.
 */
export async function settleStake(svc: SupabaseClient, matchId: string, winnerUserId: string | null, deps: Deps = {}) {
  const found = await loadStakeForMatch(svc, matchId);
  if (!found) return { state: 'none' };
  const { payout, rake } = splitPot(Number(found.amount), Number(found.rake_pct));
  const settled = await change(async () => {
    const s = (await stakeNow(svc, found.id))!;
    if (s.stake.status === 'settled') return true;
    if (s.stake.status !== 'locked') return false;
    if (!winnerUserId) throw new ActionError(409, 'No winner to pay.');
    await saveStake(
      svc,
      s,
      'settle',
      { status: 'settled', settled_at: (deps.now ?? new Date()).toISOString() },
      [{ user_id: winnerUserId, kind: 'payout', amount: payout }, ...(rake > 0 ? [{ user_id: null, kind: 'rake', amount: rake }] : [])],
      [{ to: [winnerUserId], type: 'pool_stake_won', payload: { matchId, amount: payout } }],
    );
    return true;
  });
  if (!settled) return refundStake(svc, matchId, deps);
  await sendOwed(svc, found, deps);
  return { state: 'settled', payout, rake };
}

/** For checks and audits: money in must equal money out (payouts, Chabuka's cut, refunds) once a stake is closed. */
export async function stakeBalance(svc: SupabaseClient, stakeId: string): Promise<{ in: number; out: number }> {
  const rows = await ledger(svc, stakeId);
  const sum = (k: string[]) => round2(rows.filter((r) => k.includes(r.kind)).reduce((a, r) => a + Number(r.amount), 0));
  return { in: sum(['deposit']), out: sum(['payout', 'rake', 'refund']) };
}
