import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError, notifyUsers } from './actions.js';
import { isMinor } from './guardians.js';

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
  /** Send money to a player (winnings or a refund). */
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
  const { data: row, error } = await svc
    .from('pool_stakes')
    .insert({
      match_id: m.id,
      amount: input.amount,
      currency: 'ZMW',
      rake_pct: cfg.rakePct,
      status: held ? 'held' : 'offered',
      offered_by: userId,
      hold_reason: held ? 'Same two players, many stakes this week' : null,
      created_at: now.toISOString(),
    })
    .select('id')
    .single();
  if (error || !row) throw new ActionError(500, 'Could not offer the stake.');
  const opponent = userId === m.player_a ? m.player_b : m.player_a;
  if (!held) await notifyUsers([opponent], 'pool_stake_offered', { matchId: m.id, amount: input.amount });
  return { stakeId: (row as { id: string }).id, state: held ? 'held' : 'offered' };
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
  await svc.from('pool_stakes').update({ status: 'funding' }).eq('id', stake.id);
  return { state: 'pending', checkoutUrl: out.checkoutUrl ?? null };
}

/** A confirmed payment in (from the provider's webhook). Idempotent per player. Both in = the pot is locked. */
export async function recordDeposit(svc: SupabaseClient, input: { stakeId: string; userId: string; providerRef: string }, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const { data } = await svc.from('pool_stakes').select('*').eq('id', input.stakeId).maybeSingle();
  const stake = data as StakeRow | null;
  if (!stake) throw new ActionError(404, 'Stake not found.');
  const rows = await ledger(svc, stake.id);
  if (!rows.some((l) => l.kind === 'deposit' && l.user_id === input.userId)) {
    await svc.from('pool_stake_ledger').insert({ stake_id: stake.id, user_id: input.userId, kind: 'deposit', amount: Number(stake.amount), provider_ref: input.providerRef, created_at: now.toISOString() });
  }
  // A payment that lands after the stake was called off goes straight back.
  if (stake.status === 'cancelled' || stake.status === 'refunded') {
    await refundAll(svc, stake, deps);
    return { state: 'refunded' };
  }
  const deposits = new Set([...rows.filter((l) => l.kind === 'deposit').map((l) => l.user_id), input.userId]);
  if (deposits.size >= 2) {
    await svc.from('pool_stakes').update({ status: 'locked', locked_at: now.toISOString() }).eq('id', stake.id);
    return { state: 'locked' };
  }
  await svc.from('pool_stakes').update({ status: 'funding' }).eq('id', stake.id);
  return { state: 'funding' };
}

async function refundAll(svc: SupabaseClient, stake: StakeRow, deps: Deps) {
  const provider = deps.provider === undefined ? NO_PROVIDER : deps.provider;
  const rows = await ledger(svc, stake.id);
  for (const d of rows.filter((l) => l.kind === 'deposit' && l.user_id)) {
    if (rows.some((l) => l.kind === 'refund' && l.user_id === d.user_id)) continue;
    const sent = provider ? await provider.payout({ userId: d.user_id!, amount: Number(d.amount), currency: stake.currency, ref: `stake-refund:${stake.id}${d.user_id}` }) : { providerRef: 'pending-manual' };
    await svc.from('pool_stake_ledger').insert({ stake_id: stake.id, user_id: d.user_id, kind: 'refund', amount: Number(d.amount), provider_ref: sent.providerRef });
  }
  await svc.from('pool_stakes').update({ status: 'refunded' }).eq('id', stake.id);
}

/** The match is called off (cancelled, declined) or the stake never locked in time: everything paid in goes back. */
export async function refundStake(svc: SupabaseClient, matchId: string, deps: Deps = {}) {
  const stake = await loadStakeForMatch(svc, matchId);
  if (!stake || stake.status === 'settled' || stake.status === 'refunded') return { state: stake?.status ?? 'none' };
  if (!(await ledger(svc, stake.id)).some((l) => l.kind === 'deposit')) {
    await svc.from('pool_stakes').update({ status: 'cancelled' }).eq('id', stake.id);
    return { state: 'cancelled' };
  }
  await refundAll(svc, stake, deps);
  return { state: 'refunded' };
}

/**
 * The result is final: pay the winner the pot minus Chabuka's cut. Only a locked pot is paid out; a match without a
 * stake (or one not fully paid in) settles nothing and refunds whatever was paid.
 */
export async function settleStake(svc: SupabaseClient, matchId: string, winnerUserId: string | null, deps: Deps = {}) {
  const stake = await loadStakeForMatch(svc, matchId);
  if (!stake) return { state: 'none' };
  if (stake.status !== 'locked') return refundStake(svc, matchId, deps);
  if (!winnerUserId) throw new ActionError(409, 'No winner to pay.');
  const provider = deps.provider === undefined ? NO_PROVIDER : deps.provider;
  const { payout, rake } = splitPot(Number(stake.amount), Number(stake.rake_pct));
  const rows = await ledger(svc, stake.id);
  if (!rows.some((l) => l.kind === 'payout')) {
    const sent = provider ? await provider.payout({ userId: winnerUserId, amount: payout, currency: stake.currency, ref: `stake-win:${stake.id}` }) : { providerRef: 'pending-manual' };
    await svc.from('pool_stake_ledger').insert({ stake_id: stake.id, user_id: winnerUserId, kind: 'payout', amount: payout, provider_ref: sent.providerRef });
    if (rake > 0) await svc.from('pool_stake_ledger').insert({ stake_id: stake.id, user_id: null, kind: 'rake', amount: rake });
  }
  await svc.from('pool_stakes').update({ status: 'settled', settled_at: (deps.now ?? new Date()).toISOString() }).eq('id', stake.id);
  await notifyUsers([winnerUserId], 'pool_stake_won', { matchId, amount: payout });
  return { state: 'settled', payout, rake };
}

/** For checks and audits: money in must equal money out (payouts, Chabuka's cut, refunds) once a stake is closed. */
export async function stakeBalance(svc: SupabaseClient, stakeId: string): Promise<{ in: number; out: number }> {
  const rows = await ledger(svc, stakeId);
  const sum = (k: string[]) => round2(rows.filter((r) => k.includes(r.kind)).reduce((a, r) => a + Number(r.amount), 0));
  return { in: sum(['deposit']), out: sum(['payout', 'rake', 'refund']) };
}
