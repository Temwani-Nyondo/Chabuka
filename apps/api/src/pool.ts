import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import {
  challengePoolSchema,
  recordPoolResultSchema,
  createPoolEventSchema,
  enterPoolSchema,
  groupDraw,
  isDrawFormat,
  leagueRounds,
  poolCompetitionIdSchema,
  poolEntryIdSchema,
  poolMatchIdSchema,
  poolRatingChange,
  poolStandings,
  poolWinner,
  qualifiersToSeeds,
  reportFramesSchema,
  roundName,
  seedEntries as orderSeeds,
  updatePoolSettingsSchema,
} from '@chabuka/shared';
import type { DrawFormat, DrawTarget, PoolSettings } from '@chabuka/shared';
import { advanceMoves, correctionBlockedBy, decidesEvent, planRows } from './drawStore.js';
import { ActionError, notifyUsers } from './actions.js';
import { detailColumns } from './competitions.js';
import { courtLabels } from './courts.js';
import { isMinor } from './guardians.js';
import { refundStake, settleStake } from './stakes.js';
import { waitappCall } from './waitapp.js';

// Competitive pool (phase 3). Tournaments are competitions with kind 'pool': individual entries (a doubles entry names
// its partner), held 30 minutes while a paid entry is checked out on WaitApp (ref "pool:<entryId>"), then a draw by the
// organiser's chosen format. Every match is a race to N frames: a player reports the frames, the opponent confirms (or
// disputes), and the organiser can settle anything. Casual challenges between two players use the same matches with no
// competition. Finished singles matches between Chabuka players move both players' pool ratings.

const PENDING_HOLD_MS = 30 * 60_000;
type Deps = { now?: Date; fetch?: typeof fetch };

interface PoolRow {
  id: string;
  organiser_id: string;
  name: string;
  kind: string;
  status: string;
  area: string | null;
  location: string | null;
  description: string | null;
  banner_url: string | null;
  pool_settings: PoolSettings | null;
  waitapp_event_id: string | null;
  waitapp_checkout_url: string | null;
  registration_closes_at: string | null;
  [k: string]: unknown;
}

interface EntryRow {
  id: string;
  competition_id: string;
  user_id: string | null;
  guest_email: string | null;
  player_name: string;
  partner_name: string | null;
  status: 'pending_payment' | 'confirmed' | 'cancelled' | 'refunded';
  seed: number | null;
  paid_ref: string | null;
  ticket_ids: string[] | null;
  created_at: string;
}

interface MatchRow {
  id: string;
  competition_id: string | null;
  stage: 'knockout' | 'league' | 'group' | 'casual';
  round: number;
  slot: number;
  group_label: string | null;
  entry_a: string | null;
  entry_b: string | null;
  player_a: string | null;
  player_b: string | null;
  game: string;
  race_to: number;
  frames_a: number;
  frames_b: number;
  winner_side: 'a' | 'b' | null;
  status: 'proposed' | 'scheduled' | 'awaiting_confirmation' | 'finished' | 'disputed' | 'declined' | 'cancelled';
  reported_by: string | null;
  reported_at: string | null;
  confirmed_by: string | null;
  table_label: string | null;
  match_no: number | null;
  bracket: string | null;
  round_label: string | null;
  winner_to: DrawTarget | null;
  loser_to: DrawTarget | null;
  court_id: string | null;
  called_at: string | null;
  started_at: string | null;
  venue_id: string | null;
  starts_at: string | null;
  created_by: string | null;
}

export async function loadPool(svc: SupabaseClient, id: string): Promise<PoolRow & { pool_settings: PoolSettings }> {
  const { data } = await svc.from('competitions').select('*').eq('id', id).maybeSingle();
  const g = data as PoolRow | null;
  if (!g || g.kind !== 'pool' || !g.pool_settings) throw new ActionError(404, 'Pool tournament not found.');
  return g as PoolRow & { pool_settings: PoolSettings };
}

const requireOrganiser = (g: PoolRow, userId: string) => {
  if (g.organiser_id !== userId) throw new ActionError(403, 'Only the organiser can do that.');
};
const holding = (e: EntryRow, now: Date) => e.status === 'confirmed' || (e.status === 'pending_payment' && now.getTime() - new Date(e.created_at).getTime() < PENDING_HOLD_MS);

async function entriesOf(svc: SupabaseClient, id: string): Promise<EntryRow[]> {
  const { data } = await svc.from('pool_entries').select('*').eq('competition_id', id);
  return (data ?? []) as EntryRow[];
}

async function matchesOf(svc: SupabaseClient, id: string): Promise<MatchRow[]> {
  const { data } = await svc.from('pool_matches').select('*').eq('competition_id', id);
  return ((data ?? []) as MatchRow[]).sort((a, b) => a.round - b.round || a.slot - b.slot);
}

async function approvedVenue(svc: SupabaseClient, venueId: string | null | undefined): Promise<string | null> {
  if (!venueId) return null;
  const { data } = await svc.from('venues').select('name,status').eq('id', venueId).maybeSingle();
  const v = data as { name: string; status: string } | null;
  if (!v || v.status !== 'approved') throw new ActionError(409, 'That venue is not open on Chabuka yet.');
  return v.name;
}

// --- setup --------------------------------------------------------------------------------------------------------
export async function createPoolEvent(svc: SupabaseClient, userId: string, raw: unknown) {
  const parsed = createPoolEventSchema.safeParse(raw);
  if (!parsed.success) throw new ActionError(400, parsed.error.issues[0]?.message ?? 'Check the tournament.');
  const input = parsed.data;
  if (await isMinor(svc, userId)) throw new ActionError(403, 'An adult organises a pool tournament.');
  const venueName = await approvedVenue(svc, input.settings.venueId);
  const { data: sport } = await svc.from('sports').select('id').eq('name', 'pool').maybeSingle();
  if (!sport) throw new ActionError(503, 'Pool is not set up yet.');
  const id = crypto.randomUUID();
  const { error } = await svc.from('competitions').insert({
    id,
    organiser_id: userId,
    sport_id: (sport as { id: string }).id,
    name: input.name,
    kind: 'pool',
    format: input.settings.format,
    category: input.category,
    area: input.area,
    starts_on: input.settings.startsAt.slice(0, 10),
    max_entries: input.settings.fieldLimit,
    status: 'registration',
    requires_approval: false,
    pool_settings: input.settings,
    ...detailColumns({ ...input, location: input.location ?? venueName ?? undefined }),
  });
  if (error) throw new ActionError(500, 'Could not create the tournament.');
  return { competitionId: id };
}

export async function updatePoolSettings(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = updatePoolSettingsSchema.parse(raw);
  const g = await loadPool(svc, input.competitionId);
  requireOrganiser(g, userId);
  const s = g.pool_settings;
  const drawn = (await matchesOf(svc, g.id)).length > 0;
  const n = input.settings;
  if (drawn && (n.format !== s.format || n.raceTo !== s.raceTo || n.play !== s.play || n.game !== s.game)) {
    throw new ActionError(409, 'The draw is made: the game, format and race can no longer change.');
  }
  if (g.waitapp_event_id && n.entryFee !== s.entryFee) throw new ActionError(409, 'Paid entries are on sale: change the fee on WaitApp instead.');
  if (n.venueId !== s.venueId) await approvedVenue(svc, n.venueId);
  await svc.from('competitions').update({ pool_settings: n, max_entries: n.fieldLimit }).eq('id', g.id);
  return { state: 'saved' };
}

/** A paid tournament goes on sale on WaitApp (one ticket type, "Entry"). Free ones need nothing. */
export async function openPoolEntries(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const { competitionId } = poolCompetitionIdSchema.parse(raw);
  const g = await loadPool(svc, competitionId);
  requireOrganiser(g, userId);
  const s = g.pool_settings;
  if (s.entryFee <= 0) return { state: 'free', checkoutUrl: null };
  if (g.waitapp_event_id) return { state: 'open', checkoutUrl: g.waitapp_checkout_url };
  const { status, data } = await waitappCall(
    svc,
    userId,
    '/api/partner/chabuka/events',
    {
      method: 'POST',
      body: {
        chabukaMatchId: g.id,
        entryKind: 'pool',
        title: g.name,
        ...(g.description ? { description: g.description.slice(0, 1000) } : {}),
        date: s.startsAt,
        ...(g.location ? { venue: g.location.slice(0, 160) } : {}),
        ...(g.area ? { city: g.area } : {}),
        ...(g.banner_url ? { imageUrl: g.banner_url } : {}),
        capacity: s.fieldLimit,
        tiers: [{ name: 'Entry', price: s.entryFee, capacity: s.fieldLimit }],
      },
    },
    deps,
  );
  if (status >= 400 || typeof data['eventId'] !== 'string') {
    throw new ActionError(status === 409 ? 409 : 400, typeof data['error'] === 'string' ? (data['error'] as string) : 'WaitApp could not put the tournament on sale.');
  }
  // WaitApp sells in the organiser's own account currency (ZMW, MWK, KES...): keep it so Chabuka shows the same.
  const currency = typeof data['currency'] === 'string' && /^[A-Z]{3}$/.test(data['currency'] as string) ? (data['currency'] as string) : null;
  await svc
    .from('competitions')
    .update({ waitapp_event_id: data['eventId'], waitapp_checkout_url: String(data['checkoutUrl'] ?? ''), ...(currency ? { fee_currency: currency } : {}) })
    .eq('id', g.id);
  return { state: 'open', checkoutUrl: String(data['checkoutUrl'] ?? '') };
}

// --- entering -----------------------------------------------------------------------------------------------------
/** Enter a player. `userId` null = a guest entry made on WaitApp, identified by deps.guestEmail. Same rules apply. */
export async function enterPool(svc: SupabaseClient, userId: string | null, raw: unknown, deps: Deps & { guestEmail?: string } = {}) {
  const parsed = enterPoolSchema.safeParse(raw);
  if (!parsed.success) throw new ActionError(400, parsed.error.issues[0]?.message ?? 'Check the entry.');
  const input = parsed.data;
  const now = deps.now ?? new Date();
  const g = await loadPool(svc, input.competitionId);
  const s = g.pool_settings;
  if (g.status !== 'registration') throw new ActionError(409, 'Entries for this tournament are closed.');
  if (g.registration_closes_at && new Date(g.registration_closes_at) < now) throw new ActionError(409, 'Entries for this tournament have closed.');
  if (s.play === 'doubles' && !input.partnerName) throw new ActionError(400, 'This is a doubles tournament: add your partner.');
  if (s.adultsOnly && userId && (await isMinor(svc, userId, now))) throw new ActionError(403, 'This tournament is 18+.');
  const entries = await entriesOf(svc, g.id);
  if (entries.filter((e) => holding(e, now)).length >= s.fieldLimit) throw new ActionError(409, 'The field is full.');
  const guestEmail = userId ? null : (deps.guestEmail ?? '').trim().toLowerCase() || null;
  if (!userId && !guestEmail) throw new ActionError(400, 'An email is needed for a guest entry.');
  const sameOwner = (e: EntryRow) => (userId ? e.user_id === userId : !e.user_id && e.guest_email === guestEmail);
  if (entries.some((e) => sameOwner(e) && holding(e, now) && e.player_name.toLowerCase() === input.playerName.toLowerCase())) {
    throw new ActionError(409, `${input.playerName} is already entered.`);
  }
  const id = crypto.randomUUID();
  const free = s.entryFee <= 0;
  const { error } = await svc.from('pool_entries').insert({
    id,
    competition_id: g.id,
    user_id: userId,
    ...(guestEmail ? { guest_email: guestEmail, source: 'waitapp' } : {}),
    player_name: input.playerName,
    partner_name: s.play === 'doubles' ? input.partnerName ?? null : null,
    status: free ? 'confirmed' : 'pending_payment',
    ticket_ids: [],
    created_at: now.toISOString(),
  });
  if (error) throw new ActionError(500, 'Could not save the entry.');
  if (free) {
    await notifyUsers([userId], 'pool_entry_confirmed', { competitionId: g.id, title: g.name, player: input.playerName });
    return { state: 'confirmed', entryId: id, checkoutUrl: null };
  }
  if (!g.waitapp_checkout_url) {
    await svc.from('pool_entries').update({ status: 'cancelled' }).eq('id', id);
    throw new ActionError(409, 'Paid entry for this tournament is not open yet. Check back soon.');
  }
  const sep = g.waitapp_checkout_url.includes('?') ? '&' : '?';
  return {
    state: 'pending_payment',
    entryId: id,
    checkoutUrl: `${g.waitapp_checkout_url}${sep}cref=${encodeURIComponent(`pool:${id}`)}&qty=1`,
    holdMinutes: PENDING_HOLD_MS / 60_000,
  };
}

/** ticket.issued with ref "pool:<entryId>": the entry is paid. Idempotent on the payment id. */
export async function confirmPoolFromTicket(svc: SupabaseClient, t: { eventId: string; paymentId: string; ticketIds: string[]; ref: string }): Promise<{ handled: boolean }> {
  const entryId = /^pool:([0-9a-f-]{36})$/i.exec(t.ref)?.[1];
  if (!entryId) return { handled: false };
  const { data } = await svc.from('pool_entries').select('*').eq('id', entryId).maybeSingle();
  const entry = data as EntryRow | null;
  if (!entry) return { handled: false };
  const g = await loadPool(svc, entry.competition_id);
  if (g.waitapp_event_id !== t.eventId) throw new ActionError(400, 'That payment is for another event.');
  if (entry.paid_ref === t.paymentId || entry.status === 'refunded') return { handled: true };
  await svc.from('pool_entries').update({ paid_ref: t.paymentId, ticket_ids: t.ticketIds, status: 'confirmed' }).eq('id', entry.id);
  await notifyUsers([entry.user_id], 'pool_entry_confirmed', { competitionId: g.id, title: g.name, player: entry.player_name });
  return { handled: true };
}

export async function poolEventForEvent(svc: SupabaseClient, eventId: string): Promise<PoolRow | null> {
  const { data } = await svc.from('competitions').select('*').eq('waitapp_event_id', eventId).maybeSingle();
  const g = data as PoolRow | null;
  return g && g.kind === 'pool' ? g : null;
}

export async function poolTicketsRefunded(svc: SupabaseClient, g: PoolRow, ticketIds: string[]) {
  const hit = (await entriesOf(svc, g.id)).filter((e) => (e.ticket_ids ?? []).some((t) => ticketIds.includes(t)) && e.status !== 'refunded');
  for (const e of hit) {
    await svc.from('pool_entries').update({ status: 'refunded' }).eq('id', e.id);
    await notifyUsers([e.user_id], 'pool_entry_refunded', { competitionId: g.id, title: g.name, player: e.player_name });
  }
  return { handled: true };
}

export async function cancelPoolEntry(svc: SupabaseClient, userId: string, raw: unknown) {
  const { entryId } = poolEntryIdSchema.parse(raw);
  const { data } = await svc.from('pool_entries').select('*').eq('id', entryId).maybeSingle();
  const entry = data as EntryRow | null;
  if (!entry) throw new ActionError(404, 'Entry not found.');
  const g = await loadPool(svc, entry.competition_id);
  const organiser = g.organiser_id === userId;
  if (entry.user_id !== userId && !organiser) throw new ActionError(403, 'Only the player who entered or the organiser can cancel.');
  if (entry.status === 'cancelled' || entry.status === 'refunded') return { state: entry.status };
  if (g.status !== 'registration') throw new ActionError(409, 'The draw is made. Ask the organiser.');
  if (entry.paid_ref && !organiser) throw new ActionError(409, 'This entry is paid. Ask the organiser: refunds are handled on WaitApp under their policy.');
  await svc.from('pool_entries').update({ status: 'cancelled' }).eq('id', entry.id);
  if (organiser && entry.user_id !== userId) await notifyUsers([entry.user_id], 'pool_entry_cancelled', { competitionId: g.id, title: g.name, player: entry.player_name });
  return { state: 'cancelled' };
}

/** For WaitApp's entry form (entering from Discover without leaving WaitApp). */
export async function poolEntryForm(svc: SupabaseClient, id: string, now: Date) {
  const g = await loadPool(svc, id);
  const s = g.pool_settings;
  const taken = (await entriesOf(svc, g.id)).filter((e) => holding(e, now)).length;
  return {
    kind: 'pool' as const,
    competitionId: g.id,
    name: g.name,
    area: g.area,
    location: g.location,
    bannerUrl: g.banner_url,
    startsAt: s.startsAt,
    game: s.game,
    play: s.play,
    raceTo: s.raceTo,
    prizes: s.prizes ?? null,
    adultsOnly: s.adultsOnly,
    open: g.status === 'registration' && !(g.registration_closes_at && new Date(g.registration_closes_at) < now),
    closesAt: g.registration_closes_at,
    entryFee: s.entryFee,
    currency: (g['fee_currency'] as string | null) ?? 'ZMW',
    spotsLeft: Math.max(0, s.fieldLimit - taken),
  };
}

// --- the draw -----------------------------------------------------------------------------------------------------
async function ratingsOf(svc: SupabaseClient, ids: string[]): Promise<Map<string, { rating: number; played: number; won: number }>> {
  if (!ids.length) return new Map();
  const { data } = await svc.from('pool_ratings').select('user_id,rating,played,won').in('user_id', ids);
  return new Map(((data ?? []) as { user_id: string; rating: number; played: number; won: number }[]).map((r) => [r.user_id, r]));
}

/** Seeds, best first, by the organiser's method: ratings (unrated players last, in random order), random, or their own order. */
async function seedEntries(svc: SupabaseClient, entries: EntryRow[], s: PoolSettings): Promise<string[]> {
  const ratings = await ratingsOf(svc, entries.flatMap((e) => (e.user_id ? [e.user_id] : [])));
  const shuffled = orderSeeds(entries.map((e) => e.id), 'random', { random: () => crypto.randomInt(1_000_000_000) / 1_000_000_000 });
  const ratingOf = new Map(entries.map((e) => [e.id, e.user_id ? ratings.get(e.user_id)?.rating ?? 0 : 0]));
  const manual = [...entries].filter((e) => e.seed != null).sort((a, b) => (a.seed ?? 0) - (b.seed ?? 0)).map((e) => e.id);
  return orderSeeds(shuffled, s.seedingMethod, { ratings: ratingOf, manual, protectedSeeds: s.protectedSeeds, random: () => crypto.randomInt(1_000_000_000) / 1_000_000_000 });
}

function matchRow(g: PoolRow & { pool_settings: PoolSettings }, m: Partial<MatchRow>): Record<string, unknown> {
  return {
    id: crypto.randomUUID(),
    competition_id: g.id,
    game: g.pool_settings.game,
    race_to: g.pool_settings.raceTo,
    status: 'scheduled',
    frames_a: 0,
    frames_b: 0,
    venue_id: g.pool_settings.venueId ?? null,
    starts_at: g.pool_settings.startsAt,
    created_by: g.organiser_id,
    ...m,
  };
}

/**
 * The whole draw from seeds, from the shared plan: every match exists from the start with its number, bracket and where
 * its winner and loser go, so "Loser to #13" is always true and the deciding match ends the event.
 */
async function insertKnockout(svc: SupabaseClient, g: PoolRow & { pool_settings: PoolSettings }, seeds: string[], format: DrawFormat) {
  const s = g.pool_settings;
  const rows = planRows({ format, thirdPlace: s.thirdPlace, untilLast: s.secondChanceUntil }, seeds).map((p) =>
    matchRow(g, {
      stage: 'knockout',
      round: p.round,
      slot: p.slot,
      match_no: p.match_no,
      bracket: p.bracket,
      round_label: p.round_label,
      winner_to: p.winner_to,
      loser_to: p.loser_to,
      entry_a: p.a,
      entry_b: p.b,
    }),
  );
  if (rows.length) {
    const { error } = await svc.from('pool_matches').insert(rows);
    if (error) throw new ActionError(500, 'Could not save the draw.');
  }
}

/** The draw the organiser would get now, without saving it. Random draws are made again on confirm. */
export async function previewPoolDraw(svc: SupabaseClient, userId: string, raw: unknown) {
  const { competitionId } = poolCompetitionIdSchema.parse(raw);
  const g = await loadPool(svc, competitionId);
  requireOrganiser(g, userId);
  const confirmed = (await entriesOf(svc, g.id)).filter((e) => e.status === 'confirmed');
  const seeds = await seedEntries(svc, confirmed, g.pool_settings);
  const nameOf = new Map(confirmed.map((e) => [e.id, e.partner_name ? `${e.player_name} & ${e.partner_name}` : e.player_name]));
  const f = g.pool_settings.format;
  const matches = isDrawFormat(f) && seeds.length >= 2 ? planRows({ format: f, thirdPlace: g.pool_settings.thirdPlace, untilLast: g.pool_settings.secondChanceUntil }, seeds) : [];
  return {
    seeds: seeds.map((id, i) => ({ seed: i + 1, entryId: id, name: nameOf.get(id) ?? 'Player' })),
    matches: matches.map((m) => ({ ...m, aName: m.a ? nameOf.get(m.a) ?? null : null, bName: m.b ? nameOf.get(m.b) ?? null : null })),
    note: g.pool_settings.seedingMethod === 'random' ? 'A random draw is made again when you confirm.' : null,
  };
}

/** The organiser's own seed order. Switches seeding to manual. */
export async function setPoolSeeds(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ competitionId: z.string().uuid(), order: z.array(z.string().uuid()).max(128) }).parse(raw);
  const g = await loadPool(svc, input.competitionId);
  requireOrganiser(g, userId);
  if ((await matchesOf(svc, g.id)).length > 0) throw new ActionError(409, 'The draw is made: redo it from the draw screen.');
  const confirmed = (await entriesOf(svc, g.id)).filter((e) => e.status === 'confirmed').map((e) => e.id);
  const order = orderSeeds(confirmed, 'manual', { manual: input.order });
  for (const [i, id] of order.entries()) await svc.from('pool_entries').update({ seed: i + 1 }).eq('id', id);
  if (g.pool_settings.seedingMethod !== 'manual') {
    await svc.from('competitions').update({ pool_settings: { ...g.pool_settings, seedingMethod: 'manual' } }).eq('id', g.id);
  }
  return { state: 'saved' };
}

/** Makes the draw from confirmed entries, by the organiser's format. Can be redone until a match is played. */
export async function drawPool(svc: SupabaseClient, userId: string, raw: unknown) {
  const { competitionId } = poolCompetitionIdSchema.parse(raw);
  const g = await loadPool(svc, competitionId);
  requireOrganiser(g, userId);
  const existing = await matchesOf(svc, g.id);
  if (existing.some((m) => m.status === 'finished' || m.status === 'awaiting_confirmation')) throw new ActionError(409, 'Matches have been played: the draw is final.');
  const confirmed = (await entriesOf(svc, g.id)).filter((e) => e.status === 'confirmed');
  if (confirmed.length < 2) throw new ActionError(409, 'At least two confirmed players are needed for a draw.');
  await svc.from('pool_matches').delete().eq('competition_id', g.id);
  const seeds = await seedEntries(svc, confirmed, g.pool_settings);
  for (const [i, id] of seeds.entries()) await svc.from('pool_entries').update({ seed: i + 1 }).eq('id', id);
  const s = g.pool_settings;
  if (isDrawFormat(s.format)) {
    await insertKnockout(svc, g, seeds, s.format);
  } else if (s.format === 'round_robin') {
    const rows = leagueRounds(seeds).map((p, i) => matchRow(g, { stage: 'league', round: p.round, slot: i + 1, entry_a: p.home, entry_b: p.away }));
    await svc.from('pool_matches').insert(rows);
  } else {
    const groups = groupDraw(seeds, Math.max(1, Math.round(seeds.length / s.groupSize)));
    const rows: Record<string, unknown>[] = [];
    for (const [label, ids] of groups) {
      leagueRounds(ids).forEach((p, i) => rows.push(matchRow(g, { stage: 'group', group_label: label, round: p.round, slot: i + 1, entry_a: p.home, entry_b: p.away })));
    }
    await svc.from('pool_matches').insert(rows);
  }
  await svc.from('competitions').update({ status: 'live' }).eq('id', g.id);
  const userIds = confirmed.map((e) => e.user_id);
  await notifyUsers(userIds, 'pool_draw_made', { competitionId: g.id, title: g.name });
  return { state: 'drawn', players: confirmed.length };
}

/** Groups then knockout: once every group match is finished, the top players go into the knockout. */
export async function startPoolKnockout(svc: SupabaseClient, userId: string, raw: unknown) {
  const { competitionId } = poolCompetitionIdSchema.parse(raw);
  const g = await loadPool(svc, competitionId);
  requireOrganiser(g, userId);
  if (g.pool_settings.format !== 'groups_knockout') throw new ActionError(409, 'This tournament has no group stage.');
  const matches = await matchesOf(svc, g.id);
  if (matches.some((m) => m.stage === 'knockout')) throw new ActionError(409, 'The knockout has started.');
  const groupMatches = matches.filter((m) => m.stage === 'group');
  if (!groupMatches.length || groupMatches.some((m) => m.status !== 'finished')) throw new ActionError(409, 'Finish every group match first.');
  const labels = [...new Set(groupMatches.map((m) => m.group_label ?? 'A'))].sort();
  const tables = new Map<string, string[]>();
  for (const label of labels) {
    const ms = groupMatches.filter((m) => (m.group_label ?? 'A') === label);
    const ids = [...new Set(ms.flatMap((m) => [m.entry_a, m.entry_b]).filter((x): x is string => !!x))];
    const table = poolStandings(ids, ms.map((m) => ({ a: m.entry_a, b: m.entry_b, framesA: m.frames_a, framesB: m.frames_b, winner: m.winner_side })));
    tables.set(label, table.map((r) => r.id));
  }
  await insertKnockout(svc, g, qualifiersToSeeds(tables, g.pool_settings.advancePerGroup), 'knockout');
  return { state: 'knockout_started' };
}

// --- results ------------------------------------------------------------------------------------------------------
async function loadMatch(svc: SupabaseClient, id: string): Promise<MatchRow> {
  const { data } = await svc.from('pool_matches').select('*').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Match not found.');
  return data as MatchRow;
}

/** The Chabuka accounts on each side of a match (tournament entries or casual players). */
async function sidesOf(svc: SupabaseClient, m: MatchRow): Promise<{ a: string | null; b: string | null }> {
  if (!m.competition_id) return { a: m.player_a, b: m.player_b };
  const ids = [m.entry_a, m.entry_b].filter((x): x is string => !!x);
  const { data } = ids.length ? await svc.from('pool_entries').select('id,user_id').in('id', ids) : { data: [] };
  const userOf = new Map(((data ?? []) as { id: string; user_id: string | null }[]).map((e) => [e.id, e.user_id]));
  return { a: m.entry_a ? userOf.get(m.entry_a) ?? null : null, b: m.entry_b ? userOf.get(m.entry_b) ?? null : null };
}

async function organiserOf(svc: SupabaseClient, m: MatchRow): Promise<string | null> {
  if (!m.competition_id) return null;
  const { data } = await svc.from('competitions').select('organiser_id').eq('id', m.competition_id).maybeSingle();
  return (data as { organiser_id?: string } | null)?.organiser_id ?? null;
}

async function applyRatings(svc: SupabaseClient, winnerId: string, loserId: string) {
  const r = await ratingsOf(svc, [winnerId, loserId]);
  const w = r.get(winnerId) ?? { rating: 1200, played: 0, won: 0 };
  const l = r.get(loserId) ?? { rating: 1200, played: 0, won: 0 };
  const change = poolRatingChange(w, l);
  const at = new Date().toISOString();
  await svc.from('pool_ratings').upsert({ user_id: winnerId, rating: w.rating + change.winner, played: w.played + 1, won: w.won + 1, updated_at: at }, { onConflict: 'user_id' });
  await svc.from('pool_ratings').upsert({ user_id: loserId, rating: l.rating + change.loser, played: l.played + 1, won: l.won, updated_at: at }, { onConflict: 'user_id' });
}

/**
 * A result is final: record it, move ratings, and move the winner (and in double elimination or second chance, the
 * loser) on through the draw, or finish the tournament. A correction re-routes the draw but leaves ratings alone.
 */
async function finish(svc: SupabaseClient, m: MatchRow, framesA: number, framesB: number, winner: 'a' | 'b', by: string, correction = false) {
  await svc
    .from('pool_matches')
    .update({ frames_a: framesA, frames_b: framesB, winner_side: winner, status: 'finished', confirmed_by: by })
    .eq('id', m.id);
  if (!correction) {
    const sides = await sidesOf(svc, m);
    const singles = !m.competition_id || (await loadPool(svc, m.competition_id)).pool_settings.play === 'singles';
    const winnerUser = winner === 'a' ? sides.a : sides.b;
    const loserUser = winner === 'a' ? sides.b : sides.a;
    if (singles && winnerUser && loserUser) await applyRatings(svc, winnerUser, loserUser);
    // A casual match with a money stake (switched off until the legal checks are done): pay out the pot.
    if (!m.competition_id) await settleStake(svc, m.id, winnerUser);
  }
  if (!m.competition_id || m.stage !== 'knockout') return;
  const g = await loadPool(svc, m.competition_id);
  const knockout = (await matchesOf(svc, g.id)).filter((x) => x.stage === 'knockout');
  const winnerEntry = winner === 'a' ? m.entry_a : m.entry_b;
  const loserEntry = winner === 'a' ? m.entry_b : m.entry_a;
  if (winnerEntry) {
    for (const mv of advanceMoves(m, knockout, winnerEntry, loserEntry)) {
      await svc.from('pool_matches').update({ [mv.side === 'a' ? 'entry_a' : 'entry_b']: mv.entrant }).eq('id', mv.id);
    }
    // Both players of a next match are known: tell them who they play.
    try {
      for (const id of new Set(advanceMoves(m, knockout, winnerEntry, loserEntry).map((mv) => mv.id))) {
        const next = await loadMatch(svc, id);
        if (!next.entry_a || !next.entry_b || next.status !== 'scheduled') continue;
        const { data: es } = await svc.from('pool_entries').select('id,user_id,player_name').in('id', [next.entry_a, next.entry_b]);
        const rows = (es ?? []) as { id: string; user_id: string | null; player_name: string }[];
        const nm = (eid: string) => rows.find((r) => r.id === eid)?.player_name ?? '';
        await notifyUsers(rows.map((r) => r.user_id).filter((u): u is string => !!u), 'next_opponent', { competitionId: g.id, matchId: next.id, pool: true, matchNo: next.match_no, a: nm(next.entry_a), b: nm(next.entry_b) });
      }
    } catch {
      /* a notification must never undo a result */
    }
  }
  if (decidesEvent(m) && !correction) {
    await svc.from('competitions').update({ status: 'finished' }).eq('id', g.id);
    const { data: champion } = winnerEntry ? await svc.from('pool_entries').select('player_name,partner_name').eq('id', winnerEntry).maybeSingle() : { data: null };
    const c = champion as { player_name: string; partner_name: string | null } | null;
    const confirmed = (await entriesOf(svc, g.id)).filter((e) => e.status === 'confirmed').map((e) => e.user_id);
    await notifyUsers([g.organiser_id, ...confirmed], 'pool_tournament_won', {
      competitionId: g.id,
      title: g.name,
      winner: c ? (c.partner_name ? `${c.player_name} & ${c.partner_name}` : c.player_name) : 'The winner',
    });
  }
}

/** A match scored on a court board is over: record the frames as final (the organiser's word, no confirmation wait). */
export async function finishPoolFromBoard(svc: SupabaseClient, matchId: string, framesA: number, framesB: number, by: string) {
  const m = await loadMatch(svc, matchId);
  if (m.status === 'finished') throw new ActionError(409, 'This match already has a result.');
  const winner = poolWinner(framesA, framesB, m.race_to);
  if (!winner) throw new ActionError(409, `It's a race to ${m.race_to}: the match is not decided yet.`);
  await finish(svc, m, framesA, framesB, winner, by);
}

/** A player in the match (or the organiser) reports the frames. The organiser's word is final; a player's waits for the opponent. */
export async function reportFrames(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = reportFramesSchema.parse(raw);
  const m = await loadMatch(svc, input.matchId);
  const organiserId = await organiserOf(svc, m);
  // The organiser can correct a finished tournament result while the matches it fed are unplayed.
  if (m.status === 'finished' && m.competition_id && organiserId === userId) {
    const winnerFix = poolWinner(input.framesA, input.framesB, m.race_to);
    if (!winnerFix) throw new ActionError(400, `It's a race to ${m.race_to}: one side must have exactly ${m.race_to} frames and the other fewer.`);
    const blocked = correctionBlockedBy(m, (await matchesOf(svc, m.competition_id)).filter((x) => x.stage === 'knockout'));
    if (m.stage === 'knockout' && blocked != null) throw new ActionError(409, `Match #${blocked} is already played; this result can no longer change.`);
    await finish(svc, m, input.framesA, input.framesB, winnerFix, userId, true);
    return { state: 'finished' };
  }
  if (!['scheduled', 'awaiting_confirmation', 'disputed'].includes(m.status)) throw new ActionError(409, 'This match is not open for a result.');
  if (m.competition_id && (!m.entry_a || !m.entry_b)) throw new ActionError(409, 'Both players are not known yet.');
  const winner = poolWinner(input.framesA, input.framesB, m.race_to);
  if (!winner) throw new ActionError(400, `It's a race to ${m.race_to}: one side must have exactly ${m.race_to} frames and the other fewer.`);
  const sides = await sidesOf(svc, m);
  const organiser = await organiserOf(svc, m);
  if (organiser === userId) {
    await finish(svc, m, input.framesA, input.framesB, winner, userId);
    return { state: 'finished' };
  }
  if (userId !== sides.a && userId !== sides.b) throw new ActionError(403, 'Only the players or the organiser can report this result.');
  const opponent = userId === sides.a ? sides.b : sides.a;
  // No account on the other side (a guest entry): the organiser confirms instead.
  await svc
    .from('pool_matches')
    .update({ frames_a: input.framesA, frames_b: input.framesB, winner_side: winner, status: 'awaiting_confirmation', reported_by: userId, reported_at: new Date().toISOString() })
    .eq('id', m.id);
  await notifyUsers([opponent ?? organiser], 'pool_result_to_confirm', { matchId: m.id, competitionId: m.competition_id, score: `${input.framesA}-${input.framesB}` });
  return { state: 'awaiting_confirmation' };
}

export async function confirmFrames(svc: SupabaseClient, userId: string, raw: unknown) {
  const { matchId } = poolMatchIdSchema.parse(raw);
  const m = await loadMatch(svc, matchId);
  if (m.status !== 'awaiting_confirmation' || !m.winner_side) throw new ActionError(409, 'There is no result waiting for confirmation.');
  const sides = await sidesOf(svc, m);
  const organiser = await organiserOf(svc, m);
  const opponent = m.reported_by === sides.a ? sides.b : sides.a;
  if (userId !== organiser && (userId === m.reported_by || userId !== opponent)) throw new ActionError(403, 'The other player (or the organiser) confirms the result.');
  await finish(svc, m, m.frames_a, m.frames_b, m.winner_side, userId);
  return { state: 'finished' };
}

export async function disputeFrames(svc: SupabaseClient, userId: string, raw: unknown) {
  const { matchId } = poolMatchIdSchema.parse(raw);
  const m = await loadMatch(svc, matchId);
  if (m.status !== 'awaiting_confirmation') throw new ActionError(409, 'There is no result waiting for confirmation.');
  const sides = await sidesOf(svc, m);
  const opponent = m.reported_by === sides.a ? sides.b : sides.a;
  if (userId !== opponent) throw new ActionError(403, 'Only the other player can dispute the result.');
  await svc.from('pool_matches').update({ status: 'disputed' }).eq('id', m.id);
  const organiser = await organiserOf(svc, m);
  await notifyUsers([organiser ?? m.reported_by], 'pool_result_disputed', { matchId: m.id, competitionId: m.competition_id });
  return { state: 'disputed' };
}

// --- casual challenges --------------------------------------------------------------------------------------------
export async function challengePlayer(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = challengePoolSchema.parse(raw);
  if (input.opponentId === userId) throw new ActionError(400, 'Pick someone else to play.');
  if (await isMinor(svc, userId)) throw new ActionError(403, 'Pool challenges are for adults.');
  if (await isMinor(svc, input.opponentId)) throw new ActionError(403, 'You can only challenge adults.');
  const { data: opp } = await svc.from('profiles').select('id').eq('id', input.opponentId).maybeSingle();
  if (!opp) throw new ActionError(404, 'Player not found.');
  if (input.venueId) await approvedVenue(svc, input.venueId);
  const id = crypto.randomUUID();
  const { error } = await svc.from('pool_matches').insert({
    id,
    competition_id: null,
    stage: 'casual',
    player_a: userId,
    player_b: input.opponentId,
    game: input.game,
    race_to: input.raceTo,
    status: 'proposed',
    starts_at: input.startsAt ?? null,
    venue_id: input.venueId ?? null,
    created_by: userId,
  });
  if (error) throw new ActionError(500, 'Could not send the challenge.');
  await notifyUsers([input.opponentId], 'pool_challenge', { matchId: id, raceTo: input.raceTo, game: input.game });
  return { matchId: id, state: 'proposed' };
}

/**
 * "Save this result" from the quick scoreboard: a game already played between two people is filed as a casual match
 * waiting for the other player to confirm. Nothing counts toward ratings until they do, exactly like a reported result.
 */
export async function recordCasualResult(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = recordPoolResultSchema.parse(raw);
  if (input.opponentId === userId) throw new ActionError(400, 'Pick someone else you played.');
  const winner = poolWinner(input.framesMine, input.framesTheirs, input.raceTo);
  if (!winner) throw new ActionError(400, `It's a race to ${input.raceTo}: one side must have exactly ${input.raceTo} frames and the other fewer.`);
  if (await isMinor(svc, userId)) throw new ActionError(403, 'Pool results are for adults.');
  if (await isMinor(svc, input.opponentId)) throw new ActionError(403, 'You can only save a result against an adult.');
  const { data: opp } = await svc.from('profiles').select('id').eq('id', input.opponentId).maybeSingle();
  if (!opp) throw new ActionError(404, 'Player not found.');
  const id = crypto.randomUUID();
  const { error } = await svc.from('pool_matches').insert({
    id,
    competition_id: null,
    stage: 'casual',
    player_a: userId,
    player_b: input.opponentId,
    game: input.game,
    race_to: input.raceTo,
    status: 'awaiting_confirmation',
    frames_a: input.framesMine,
    frames_b: input.framesTheirs,
    winner_side: winner,
    reported_by: userId,
    reported_at: new Date().toISOString(),
    created_by: userId,
  });
  if (error) throw new ActionError(500, 'Could not save the result.');
  await notifyUsers([input.opponentId], 'pool_result_to_confirm', { matchId: id, competitionId: null, score: `${input.framesMine}-${input.framesTheirs}` });
  return { matchId: id, state: 'awaiting_confirmation' };
}

/** People worth offering when saving a result: those you share a circle with and those you have played before. */
export async function poolOpponents(svc: SupabaseClient, userId: string) {
  const ids = new Set<string>();
  const { data: mine } = await svc.from('circle_members').select('circle_id').eq('user_id', userId);
  const circleIds = ((mine ?? []) as { circle_id: string }[]).map((r) => r.circle_id);
  if (circleIds.length > 0) {
    const { data: mates } = await svc.from('circle_members').select('user_id').in('circle_id', circleIds);
    for (const r of (mates ?? []) as { user_id: string }[]) ids.add(r.user_id);
  }
  const { data: played } = await svc.from('pool_matches').select('player_a,player_b').or(`player_a.eq.${userId},player_b.eq.${userId}`).limit(100);
  for (const r of (played ?? []) as { player_a: string | null; player_b: string | null }[]) {
    if (r.player_a) ids.add(r.player_a);
    if (r.player_b) ids.add(r.player_b);
  }
  ids.delete(userId);
  const list = [...ids].slice(0, 60);
  if (list.length === 0) return { players: [] as { id: string; name: string }[] };
  const { data: profiles } = await svc.from('profiles').select('id,name').in('id', list);
  const out: { id: string; name: string }[] = [];
  for (const p of (profiles ?? []) as { id: string; name: string | null }[]) {
    if (await isMinor(svc, p.id)) continue;
    out.push({ id: p.id, name: p.name ?? 'Player' });
  }
  return { players: out.sort((a, b) => a.name.localeCompare(b.name)) };
}

export async function respondChallenge(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = poolMatchIdSchema.extend({ accept: z.boolean() }).parse(raw);
  const m = await loadMatch(svc, input.matchId);
  if (m.stage !== 'casual' || m.status !== 'proposed') throw new ActionError(409, 'This challenge is no longer open.');
  if (m.player_b !== userId) throw new ActionError(403, 'Only the player challenged can answer.');
  await svc.from('pool_matches').update({ status: input.accept ? 'scheduled' : 'declined' }).eq('id', m.id);
  if (!input.accept) await refundStake(svc, m.id);
  await notifyUsers([m.player_a], input.accept ? 'pool_challenge_accepted' : 'pool_challenge_declined', { matchId: m.id });
  return { state: input.accept ? 'scheduled' : 'declined' };
}

export async function cancelChallenge(svc: SupabaseClient, userId: string, raw: unknown) {
  const { matchId } = poolMatchIdSchema.parse(raw);
  const m = await loadMatch(svc, matchId);
  if (m.stage !== 'casual') throw new ActionError(409, 'Tournament matches are run by the organiser.');
  if (m.player_a !== userId && m.player_b !== userId) throw new ActionError(403, 'Not your match.');
  if (m.status === 'finished') throw new ActionError(409, 'This match is finished.');
  await svc.from('pool_matches').update({ status: 'cancelled' }).eq('id', m.id);
  await refundStake(svc, m.id);
  await notifyUsers([m.player_a === userId ? m.player_b : m.player_a], 'pool_challenge_cancelled', { matchId: m.id });
  return { state: 'cancelled' };
}

// --- views --------------------------------------------------------------------------------------------------------
async function namesOf(svc: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const { data } = await svc.from('profiles').select('id,name').in('id', unique);
  return new Map(((data ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, p.name ?? 'Player']));
}

/** The tournament page: settings, the field, the draw or tables, and what this viewer can do. */
export async function poolView(svc: SupabaseClient, userId: string, id: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const g = await loadPool(svc, id);
  const s = g.pool_settings;
  const entries = (await entriesOf(svc, g.id)).filter((e) => holding(e, now) || e.status === 'confirmed');
  const matches = await matchesOf(svc, g.id);
  const label = (e: EntryRow | undefined) => (e ? (e.partner_name ? `${e.player_name} & ${e.partner_name}` : e.player_name) : 'To be decided');
  const byId = new Map(entries.map((e) => [e.id, e]));
  const knockout = matches.filter((m) => m.stage === 'knockout');
  const rounds = knockout.length ? Math.max(...knockout.map((m) => m.round), Math.ceil(Math.log2(Math.max(2, entries.filter((e) => e.status === 'confirmed').length)))) : 0;
  const tableFor = (ms: MatchRow[]) => {
    const ids = [...new Set(ms.flatMap((m) => [m.entry_a, m.entry_b]).filter((x): x is string => !!x))];
    return poolStandings(ids, ms.map((m) => ({ a: m.entry_a, b: m.entry_b, framesA: m.frames_a, framesB: m.frames_b, winner: m.winner_side }))).map((r) => ({ ...r, name: label(byId.get(r.id)) }));
  };
  const groups = [...new Set(matches.filter((m) => m.stage === 'group').map((m) => m.group_label ?? 'A'))].sort();
  const mine = entries.filter((e) => e.user_id === userId);
  const courtName = new Map((await courtLabels(svc, g.id)).map((c) => [c.id, c.label]));
  return {
    id: g.id,
    name: g.name,
    status: g.status,
    area: g.area,
    location: g.location,
    description: g.description,
    bannerUrl: g.banner_url,
    settings: s,
    currency: (g['fee_currency'] as string | null) ?? 'ZMW',
    organiser: g.organiser_id === userId,
    checkoutOpen: !!g.waitapp_checkout_url || s.entryFee <= 0,
    spotsLeft: Math.max(0, s.fieldLimit - entries.filter((e) => holding(e, now)).length),
    entries: entries.map((e) => ({ id: e.id, name: label(e), status: e.status, seed: e.seed, mine: e.user_id === userId })),
    myEntries: mine.map((e) => ({ id: e.id, status: e.status })),
    matches: matches.map((m) => ({
      id: m.id,
      stage: m.stage,
      round: m.round,
      roundName: m.round_label ?? (m.stage === 'knockout' && rounds ? roundName(m.round, rounds) : m.stage === 'group' ? `Group ${m.group_label ?? 'A'}` : `Round ${m.round}`),
      matchNo: m.match_no,
      bracket: m.bracket,
      winnerTo: m.winner_to,
      loserTo: m.loser_to,
      entryA: m.entry_a,
      entryB: m.entry_b,
      courtId: m.court_id,
      court: m.court_id ? courtName.get(m.court_id) ?? null : null,
      calledAt: m.called_at,
      startedAt: m.started_at,
      startsAt: m.starts_at,
      slot: m.slot,
      group: m.group_label,
      a: m.entry_a ? label(byId.get(m.entry_a)) : 'To be decided',
      b: m.entry_b ? label(byId.get(m.entry_b)) : 'To be decided',
      framesA: m.frames_a,
      framesB: m.frames_b,
      winner: m.winner_side,
      status: m.status,
      table: m.table_label,
      mine: mine.some((e) => e.id === m.entry_a || e.id === m.entry_b),
      reportedByMe: m.reported_by === userId,
    })),
    league: s.format === 'round_robin' ? tableFor(matches.filter((m) => m.stage === 'league')) : null,
    groups: groups.map((gl) => ({ label: gl, table: tableFor(matches.filter((m) => m.stage === 'group' && (m.group_label ?? 'A') === gl)) })),
  };
}

/** A player's pool: rating, open challenges, results to confirm, and recent matches. */
export async function myPool(svc: SupabaseClient, userId: string) {
  const [{ data: rating }, { data: asA }, { data: asB }, { data: myEntries }] = await Promise.all([
    svc.from('pool_ratings').select('rating,played,won').eq('user_id', userId).maybeSingle(),
    svc.from('pool_matches').select('*').eq('player_a', userId),
    svc.from('pool_matches').select('*').eq('player_b', userId),
    svc.from('pool_entries').select('id,competition_id,status').eq('user_id', userId),
  ]);
  const casual = [...((asA ?? []) as MatchRow[]), ...((asB ?? []) as MatchRow[])];
  const names = await namesOf(svc, casual.flatMap((m) => [m.player_a ?? '', m.player_b ?? '']));
  const compIds = [...new Set(((myEntries ?? []) as { competition_id: string }[]).map((e) => e.competition_id))];
  const { data: comps } = compIds.length ? await svc.from('competitions').select('id,name,status,pool_settings').in('id', compIds) : { data: [] };
  return {
    rating: (rating as { rating: number; played: number; won: number } | null) ?? { rating: 1200, played: 0, won: 0 },
    challenges: casual
      .filter((m) => m.status !== 'cancelled' && m.status !== 'declined')
      .sort((a, b) => String(b.starts_at ?? '').localeCompare(String(a.starts_at ?? '')))
      .slice(0, 30)
      .map((m) => {
        const iAmA = m.player_a === userId;
        return {
          id: m.id,
          opponent: names.get((iAmA ? m.player_b : m.player_a) ?? '') ?? 'Player',
          iAmA,
          game: m.game,
          raceTo: m.race_to,
          status: m.status,
          framesA: m.frames_a,
          framesB: m.frames_b,
          winner: m.winner_side,
          startsAt: m.starts_at,
          incoming: m.status === 'proposed' && m.player_b === userId,
          toConfirm: m.status === 'awaiting_confirmation' && m.reported_by !== userId,
        };
      }),
    tournaments: ((comps ?? []) as { id: string; name: string; status: string; pool_settings: PoolSettings | null }[]).map((c) => ({
      id: c.id,
      name: c.name,
      status: c.status,
      startsAt: c.pool_settings?.startsAt ?? null,
    })),
  };
}

export async function poolLeaderboard(svc: SupabaseClient) {
  const { data } = await svc.from('pool_ratings').select('user_id,rating,played,won').gte('played', 3).order('rating', { ascending: false }).limit(50);
  const rows = (data ?? []) as { user_id: string; rating: number; played: number; won: number }[];
  // Names through the public view, so a minor (in a junior event) shows only as first name and initial.
  const { data: people } = rows.length ? await svc.from('public_profiles').select('id,name').in('id', rows.map((r) => r.user_id)) : { data: [] };
  const name = new Map(((people ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, p.name ?? 'Player']));
  return { players: rows.map((r, i) => ({ rank: i + 1, userId: r.user_id, name: name.get(r.user_id) ?? 'Player', rating: r.rating, played: r.played, won: r.won })) };
}
