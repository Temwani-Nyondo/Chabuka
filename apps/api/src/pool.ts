import { currencyFor } from '@chabuka/shared';
import { requireOnlinePayments } from './billing.js';
import { maskedEntryNames } from './roster.js';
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
  poolStandings,
  poolAwardSchema,
  poolWentBy,
  poolWinner,
  qualifiersToSeeds,
  reportFramesSchema,
  roundStartsAt,
  roundName,
  seedEntries as orderSeeds,
  updatePoolSettingsSchema,
} from '@chabuka/shared';
import type { DrawFormat, DrawTarget, PoolResultKind, PoolSettings } from '@chabuka/shared';
import { startsIn } from './poolStarts.js';
import { NEW_RATING, keepRating, ratingsOf } from './poolRatings.js';
import type { Rating } from './poolRatings.js';
import { POOL_PLACES, movePlaces } from './drawPlaces.js';
import type { PlaceRow } from './drawPlaces.js';
import { decidesEvent, planRows } from './drawStore.js';
import { ActionError, notifyUsers } from './actions.js';
import { detailColumns } from './competitions.js';
import { courtLabels } from './courts.js';
import { boardInUse, moveGame } from './games.js';
import type { GameBoard } from './games.js';
import { applyChange, change, commit, follows, versionOf } from './lifecycle.js';
import { ENTRY_TRIES, cancelEntry, entriesRefunded, entryPaid, saveEntry } from './entries.js';
import type { Check, Json, LifecycleEvent, Write } from './lifecycle.js';
import { isMinor } from './guardians.js';
import { refundStake, settleStake } from './stakes.js';
import { sellerCall } from './sellers.js';
import { closeSales, saleEnd, salesOf } from './sales.js';
import { DEFAULT_ZONE } from '@chabuka/shared';
import { notes } from './notes.js';

// Competitive pool (phase 3). Tournaments are competitions with kind 'pool': individual entries (a doubles entry names
// its partner), held 30 minutes while a paid entry is checked out on WaitApp (ref "pool:<entryId>"), then a draw by the
// organiser's chosen format. Every match is a race to N frames: a player reports the frames, the opponent confirms (or
// disputes), and the organiser can settle anything. Casual challenges between two players use the same matches with no
// competition. Finished singles matches between Chabuka players move both players' pool ratings.

const PENDING_HOLD_MS = 30 * 60_000;
type Deps = { now?: Date; fetch?: typeof fetch };

export interface PoolRow {
  id: string;
  org_id?: string | null;
  circle_id?: string | null;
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

export interface EntryRow {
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
  typed?: boolean;
  added_by?: string | null;
  claim_by?: string | null;
  cash_paid_at?: string | null;
  head_start?: number;
  created_at: string;
  version?: number | null;
}

export interface MatchRow {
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
  result_kind?: PoolResultKind;
  start_a?: number | null;
  start_b?: number | null;
}

export async function loadPool(svc: SupabaseClient, id: string): Promise<PoolRow & { pool_settings: PoolSettings }> {
  const { data } = await svc.from('competitions').select('*').eq('id', id).maybeSingle();
  const g = data as PoolRow | null;
  if (!g || g.kind !== 'pool' || !g.pool_settings) throw new ActionError(404, 'Pool tournament not found.');
  return g as PoolRow & { pool_settings: PoolSettings };
}

export const requireOrganiser = (g: PoolRow, userId: string) => {
  if (g.organiser_id !== userId) throw new ActionError(403, 'Only the organiser can do that.');
};
export function refuseCancelled(g: PoolRow) {
  if (g.status === 'cancelled') throw new ActionError(409, 'This tournament was cancelled.');
}
export const holding = (e: EntryRow, now: Date) => e.status === 'confirmed' || (e.status === 'pending_payment' && now.getTime() - new Date(e.created_at).getTime() < PENDING_HOLD_MS);

export async function entriesOf(svc: SupabaseClient, id: string): Promise<EntryRow[]> {
  const { data } = await svc.from('pool_entries').select('*').eq('competition_id', id);
  return (data ?? []) as EntryRow[];
}

export async function matchesOf(svc: SupabaseClient, id: string): Promise<MatchRow[]> {
  const { data } = await svc.from('pool_matches').select('*').eq('competition_id', id);
  return ((data ?? []) as MatchRow[]).sort((a, b) => a.round - b.round || a.slot - b.slot);
}

export async function approvedVenue(svc: SupabaseClient, venueId: string | null | undefined): Promise<string | null> {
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
  refuseCancelled(g);
  const s = g.pool_settings;
  const drawn = (await matchesOf(svc, g.id)).length > 0;
  const n = input.settings;
  if (drawn && (n.format !== s.format || n.raceTo !== s.raceTo || n.play !== s.play || n.game !== s.game || (n.legs ?? 1) !== (s.legs ?? 1) || (n.roundEveryDays ?? 0) !== (s.roundEveryDays ?? 0))) {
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
  refuseCancelled(g);
  const s = g.pool_settings;
  if (s.entryFee <= 0) return { state: 'free', checkoutUrl: null };
  if (g.waitapp_event_id) return { state: 'open', checkoutUrl: g.waitapp_checkout_url };
  await requireOnlinePayments(svc, userId);
  const { status, data } = await sellerCall(
    svc,
    userId,
    { saleId: g.id, orgId: g.org_id, circleId: g.circle_id },
    '/api/partner/chabuka/events',
    {
      method: 'POST',
      body: {
        chabukaMatchId: g.id,
        entryKind: 'pool',
        title: g.name,
        ...(g.description ? { description: g.description.slice(0, 1000) } : {}),
        date: s.startsAt,
        endDate: saleEnd(s.startsAt, s.startsAt, DEFAULT_ZONE),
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
  return change(async () => {
  const version = await versionOf(svc, 'competitions', input.competitionId);
  const g = await loadPool(svc, input.competitionId);
  const s = g.pool_settings;
  if (g.status !== 'registration') throw new ActionError(409, 'Entries for this tournament are closed.');
  if (g.registration_closes_at && new Date(g.registration_closes_at) < now) throw new ActionError(409, 'Entries for this tournament have closed.');
  if (poolWentBy(g.status, s.startsAt, now.getTime())) throw new ActionError(409, 'The date of this tournament has passed.');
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
  if (!free && !g.waitapp_checkout_url) throw new ActionError(409, 'Paid entry for this tournament is not open yet. Check back soon.');
  const row = {
    id,
    competition_id: g.id,
    user_id: userId,
    ...(guestEmail ? { guest_email: guestEmail, source: 'waitapp' } : {}),
    player_name: input.playerName,
    partner_name: s.play === 'doubles' ? input.partnerName ?? null : null,
    status: free ? 'confirmed' : 'pending_payment',
    ticket_ids: [],
    created_at: now.toISOString(),
  };
  await saveEntry(svc, 'pool_entries', { id: g.id, version }, userId, row, free ? { told: [{ to: [userId], type: 'pool_entry_confirmed', payload: { competitionId: g.id, title: g.name, player: input.playerName } }] } : {});
  if (free) return { state: 'confirmed', entryId: id, checkoutUrl: null };
  const sep = g.waitapp_checkout_url!.includes('?') ? '&' : '?';
  return {
    state: 'pending_payment',
    entryId: id,
    checkoutUrl: `${g.waitapp_checkout_url}${sep}cref=${encodeURIComponent(`pool:${id}`)}&qty=1`,
    holdMinutes: PENDING_HOLD_MS / 60_000,
  };
  }, ENTRY_TRIES);
}

/** ticket.issued with ref "pool:<entryId>": the entry is paid. Idempotent on the payment id. */
export async function confirmPoolFromTicket(svc: SupabaseClient, t: { eventId: string; paymentId: string; ticketIds: string[]; ref: string }): Promise<{ handled: boolean }> {
  const entryId = /^pool:([0-9a-f-]{36})$/i.exec(t.ref)?.[1];
  if (!entryId) return { handled: false };
  return entryPaid<EntryRow>(
    svc,
    'pool_entries',
    entryId,
    t,
    (e) => e.player_name,
    async (e) => {
      const g = await loadPool(svc, e.competition_id);
      if (g.waitapp_event_id !== t.eventId) throw new ActionError(400, 'That payment is for another event.');
      return g;
    },
    async (entry, g) => ({ told: [{ to: [entry.user_id], type: 'pool_entry_confirmed', payload: { competitionId: g.id, title: g.name, player: entry.player_name } }] }),
  );
}

export async function poolEventForEvent(svc: SupabaseClient, eventId: string): Promise<PoolRow | null> {
  const { data } = await svc.from('competitions').select('*').eq('waitapp_event_id', eventId).maybeSingle();
  const g = data as PoolRow | null;
  return g && g.kind === 'pool' ? g : null;
}

export async function poolTicketsRefunded(svc: SupabaseClient, g: PoolRow, ticketIds: string[]) {
  const hit = (await entriesOf(svc, g.id)).filter((e) => (e.ticket_ids ?? []).some((t) => ticketIds.includes(t)) && e.status !== 'refunded');
  return entriesRefunded(svc, 'pool_entries', hit, 'pool_entry_refunded', (e) => ({ competitionId: g.id, title: g.name, player: e.player_name }));
}

export async function cancelPoolEntry(svc: SupabaseClient, userId: string, raw: unknown) {
  const { entryId } = poolEntryIdSchema.parse(raw);
  return cancelEntry<EntryRow>(svc, 'pool_entries', userId, entryId, () => new ActionError(404, 'Entry not found.'), async (entry) => {
    const g = await loadPool(svc, entry.competition_id);
    const organiser = g.organiser_id === userId;
    if (entry.user_id !== userId && !organiser) throw new ActionError(403, 'Only the player who entered or the organiser can cancel.');
    // A cancelled tournament has no draw left to protect.
    if (g.status !== 'registration' && g.status !== 'cancelled' && entry.status !== 'cancelled' && entry.status !== 'refunded') throw new ActionError(409, 'The draw is made. Ask the organiser.');
    if (entry.paid_ref && !organiser && entry.status === 'confirmed') throw new ActionError(409, 'This entry is paid. Ask the organiser: refunds are handled on WaitApp under their policy.');
    if (organiser) return { told: { to: [entry.user_id], type: 'pool_entry_cancelled', payload: { competitionId: g.id, title: g.name, player: entry.player_name } } };
    return { told: entry.status === 'confirmed' && g.status !== 'cancelled' ? { to: [g.organiser_id], type: 'entry_pulled_out', payload: { competitionId: g.id, title: g.name, who: entry.player_name, kind: 'pool' } } : null };
  });
}

/** The organiser calls the tournament off: unplayed matches close, played results stand, and entrants are told. */
export async function cancelPool(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const { competitionId } = poolCompetitionIdSchema.parse(raw);
  const before = await loadPool(svc, competitionId);
  requireOrganiser(before, userId);
  if (before.status !== 'cancelled' && before.status !== 'finished') await closeSales(svc, userId, salesOf(before as unknown as Record<string, unknown>), deps);
  return change(async () => {
    const version = await versionOf(svc, 'competitions', competitionId);
    const g = await loadPool(svc, competitionId);
    requireOrganiser(g, userId);
    if (g.status === 'cancelled') return { state: 'cancelled' };
    if (g.status === 'finished') throw new ActionError(409, 'This tournament is already over.');
    const open = (await matchesOf(svc, g.id)).filter((m) => ['scheduled', 'awaiting_confirmation', 'disputed'].includes(m.status));
    const people = (await entriesOf(svc, g.id)).filter((e) => e.status === 'confirmed' || e.status === 'pending_payment').map((e) => e.user_id);
    await commit(svc, {
      checks: [{ table: 'competitions', id: g.id, version }],
      event: { entity: 'competitions', entity_id: g.id, type: 'pool_cancel', actor_id: userId, data: notes(userId, [{ to: people, type: 'competition_cancelled', payload: { competitionId: g.id, name: g.name, kind: 'pool' } }]) },
      writes: [
        { op: 'update', table: 'competitions', where: { id: g.id }, set: { status: 'cancelled' }, expect: 1 },
        ...open.map((m) => ({ op: 'update' as const, table: 'pool_matches', where: { id: m.id }, set: { status: 'cancelled' } })),
      ],
    });
    return { state: 'cancelled' };
  });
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
    open: g.status === 'registration' && !poolWentBy(g.status, s.startsAt, now.getTime()) && !(g.registration_closes_at && new Date(g.registration_closes_at) < now),
    closesAt: g.registration_closes_at,
    entryFee: s.entryFee,
    currency: (g['fee_currency'] as string | null) ?? currencyFor(g['country_code'] as string | null),
    spotsLeft: Math.max(0, s.fieldLimit - taken),
  };
}

// --- the draw -----------------------------------------------------------------------------------------------------
/** Seeds, best first, by the organiser's method: ratings (unrated players last, in random order), random, or their own order. */
async function seedEntries(svc: SupabaseClient, entries: EntryRow[], s: PoolSettings): Promise<string[]> {
  const ratings = await ratingsOf(svc, entries.flatMap((e) => (e.user_id ? [e.user_id] : [])), s.game);
  const shuffled = orderSeeds(entries.map((e) => e.id), 'random', { random: () => crypto.randomInt(1_000_000_000) / 1_000_000_000 });
  const ratingOf = new Map(entries.map((e) => [e.id, e.user_id ? ratings.get(e.user_id)?.rating ?? 0 : 0]));
  const manual = [...entries].filter((e) => e.seed != null).sort((a, b) => (a.seed ?? 0) - (b.seed ?? 0)).map((e) => e.id);
  return orderSeeds(shuffled, s.seedingMethod, { ratings: ratingOf, manual, protectedSeeds: s.protectedSeeds, random: () => crypto.randomInt(1_000_000_000) / 1_000_000_000 });
}

export function matchRow(g: PoolRow & { pool_settings: PoolSettings }, m: Partial<MatchRow>): Record<string, unknown> {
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
const knockoutRows = (g: PoolRow & { pool_settings: PoolSettings }, seeds: string[], format: DrawFormat): Record<string, unknown>[] =>
  planRows({ format, thirdPlace: g.pool_settings.thirdPlace, untilLast: g.pool_settings.secondChanceUntil }, seeds).map((p) =>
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
const seedWrites = (order: string[]): Write[] => order.map((id, i) => ({ op: 'update', table: 'pool_entries', where: { id }, set: { seed: i + 1 } }));
const versionIn = (g: PoolRow) => (g['version'] as number | undefined) ?? null;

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
  refuseCancelled(g);
  if ((await matchesOf(svc, g.id)).length > 0) throw new ActionError(409, 'The draw is made: redo it from the draw screen.');
  const confirmed = (await entriesOf(svc, g.id)).filter((e) => e.status === 'confirmed').map((e) => e.id);
  const order = orderSeeds(confirmed, 'manual', { manual: input.order });
  await applyChange(svc, {
    checks: [{ table: 'competitions', id: g.id, version: versionIn(g) }],
    writes: [...seedWrites(order), { op: 'update', table: 'competitions', where: { id: g.id }, set: { pool_settings: { ...g.pool_settings, seedingMethod: 'manual' } } }],
  });
  return { state: 'saved' };
}

/** Makes the draw from confirmed entries, by the organiser's format. Can be redone until a match is played. The old draw goes and the new one arrives in one change. */
export async function drawPool(svc: SupabaseClient, userId: string, raw: unknown) {
  const { competitionId } = poolCompetitionIdSchema.parse(raw);
  return change(async () => {
    const g = await loadPool(svc, competitionId);
    requireOrganiser(g, userId);
    if (g.status === 'cancelled' || g.status === 'finished') throw new ActionError(409, 'This tournament is over.');
    const existing = await matchesOf(svc, g.id);
    if (existing.some((m) => ['finished', 'awaiting_confirmation', 'disputed'].includes(m.status))) throw new ActionError(409, 'Matches have been played: the draw is final.');
    if (existing.length) {
      const { data: boards } = await svc.from('scoreboards').select('*').in('pool_match_id', existing.map((m) => m.id));
      if (((boards ?? []) as GameBoard[]).some((b) => boardInUse(b))) throw new ActionError(409, 'A match is being scored right now: the draw is final.');
    }
    const confirmed = (await entriesOf(svc, g.id)).filter((e) => e.status === 'confirmed');
    if (confirmed.length < 2) throw new ActionError(409, 'At least two confirmed players are needed for a draw.');
    const seeds = await seedEntries(svc, confirmed, g.pool_settings);
    const s = g.pool_settings;
    let rows: Record<string, unknown>[] = [];
    if (isDrawFormat(s.format)) {
      rows = knockoutRows(g, seeds, s.format);
    } else if (s.format === 'round_robin') {
      rows = leagueRounds(seeds, s.legs ?? 1).map((p, i) => matchRow(g, { stage: 'league', round: p.round, starts_at: roundStartsAt(s, p.round), slot: i + 1, entry_a: p.home, entry_b: p.away }));
    } else {
      for (const [label, ids] of groupDraw(seeds, Math.max(1, Math.round(seeds.length / s.groupSize)))) {
        leagueRounds(ids).forEach((p, i) => rows.push(matchRow(g, { stage: 'group', group_label: label, round: p.round, slot: i + 1, entry_a: p.home, entry_b: p.away })));
      }
    }
    await commit(svc, {
      checks: [{ table: 'competitions', id: g.id, version: versionIn(g), touch: true }],
      event: { entity: 'competitions', entity_id: g.id, type: 'pool_draw', actor_id: userId, data: { redrawn: existing.length > 0, matches: rows.length } },
      writes: [
        ...(existing.length ? ([{ op: 'delete', table: 'pool_matches', where: { competition_id: g.id } }] satisfies Write[]) : []),
        ...seedWrites(seeds),
        { op: 'insert', table: 'pool_matches', rows },
        ...(g.status === 'registration' ? ([{ op: 'update', table: 'competitions', where: { id: g.id }, set: { status: 'live' }, expect: 1 }] satisfies Write[]) : []),
      ],
    });
    return { state: 'drawn', players: confirmed.length };
  });
}

follows('competitions:pool_draw', [
  {
    name: 'people',
    run: async (svc, e) => {
      const g = await loadPool(svc, e.entity_id);
      await notifyUsers((await entriesOf(svc, g.id)).filter((x) => x.status === 'confirmed').map((x) => x.user_id), 'pool_draw_made', { competitionId: g.id, title: g.name });
    },
  },
]);

/** Groups then knockout: once every group match is finished, the top players go into the knockout. */
export async function startPoolKnockout(svc: SupabaseClient, userId: string, raw: unknown) {
  const { competitionId } = poolCompetitionIdSchema.parse(raw);
  return change(async () => {
    const g = await loadPool(svc, competitionId);
    requireOrganiser(g, userId);
    if (g.pool_settings.format !== 'groups_knockout') throw new ActionError(409, 'This tournament has no group stage.');
    if (g.status !== 'live') throw new ActionError(409, 'This tournament is not running.');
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
    const rows = knockoutRows(g, qualifiersToSeeds(tables, g.pool_settings.advancePerGroup), 'knockout');
    await commit(svc, {
      checks: [{ table: 'competitions', id: g.id, version: versionIn(g), touch: true }],
      event: { entity: 'competitions', entity_id: g.id, type: 'pool_knockout', actor_id: userId, data: { matches: rows.length } },
      writes: [{ op: 'insert', table: 'pool_matches', rows }],
    });
    return { state: 'knockout_started' };
  });
}

// --- results ------------------------------------------------------------------------------------------------------
async function loadMatch(svc: SupabaseClient, id: string): Promise<MatchRow> {
  const { data } = await svc.from('pool_matches').select('*').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Match not found.');
  return data as MatchRow;
}

/** The frames each side starts on: fixed once the match has been reported, otherwise from the players' own starts. */
async function startsOf(svc: SupabaseClient, m: MatchRow): Promise<{ a: number; b: number }> {
  if (m.start_a != null || m.start_b != null || !m.competition_id) return startsIn(m, () => 0);
  const ids = [m.entry_a, m.entry_b].filter((x): x is string => !!x);
  const { data } = ids.length ? await svc.from('pool_entries').select('id,head_start').in('id', ids) : { data: [] };
  const of = new Map(((data ?? []) as { id: string; head_start?: number }[]).map((e) => [e.id, e.head_start ?? 0]));
  return startsIn(m, (id) => of.get(id) ?? 0);
}
/** Kept on the match only when somebody has a start. */
const pinned = (n: { a: number; b: number }) => (n.a || n.b ? { start_a: n.a, start_b: n.b } : {});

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

/** What a match did to the two players' ratings in its game, kept in step with its result. */
const keepRatings = (svc: SupabaseClient, matchId: string): Promise<void> =>
  keepRating(svc, async () => {
    const m = await loadMatch(svc, matchId);
    const sides = await sidesOf(svc, m);
    // A match given to someone, or played with a start, says nothing about how good either player is.
    const level = (m.result_kind ?? 'played') === 'played' && !m.start_a && !m.start_b;
    const counts = m.status === 'finished' && level && (!m.competition_id || (await loadPool(svc, m.competition_id)).pool_settings.play === 'singles');
    const [winner, loser] = m.winner_side === 'a' ? [sides.a, sides.b] : [sides.b, sides.a];
    return { source: { match_id: matchId }, game: m.game, winner: counts ? winner ?? null : null, loser: counts ? loser ?? null : null };
  });

interface FramesResult {
  a: number;
  b: number;
  source: 'manual' | 'scoreboard' | 'auto';
  replace?: boolean;
  endBoard?: boolean;
  /** Given to one side: they never came (walkover), or stopped part way (retired). */
  award?: { kind: 'walkover' | 'retired'; winner: 'a' | 'b' };
  boardVersion?: number | null;
  /** Looks again at the match as it is when it is saved; throws to refuse. */
  guard?: (m: MatchRow) => void;
}

const OPEN_FOR_RESULT = ['scheduled', 'awaiting_confirmation', 'disputed'];
const startLine = (n: { a: number; b: number }) => (n.a ? `The first player starts on ${n.a}.` : `The second player starts on ${n.b}.`);
const notDecided = (raceTo: number) => `It's a race to ${raceTo}: one side must have exactly ${raceTo} frames and the other fewer.`;

interface PoolEvent {
  g: PoolRow & { pool_settings: PoolSettings };
  version: number | null;
  matches: (MatchRow & { version?: number | null })[];
}
async function poolEvent(svc: SupabaseClient, m: MatchRow): Promise<PoolEvent | null> {
  if (!m.competition_id) return null;
  const g = await loadPool(svc, m.competition_id);
  return { g, version: (g['version'] as number | undefined) ?? null, matches: await matchesOf(svc, g.id) };
}
const placeRow = (m: MatchRow & { version?: number | null }): PlaceRow => ({ ...m, a: m.entry_a, b: m.entry_b, version: m.version ?? null, reported: m.status !== 'scheduled' });
const winnerEntry = (m: MatchRow) => (m.status !== 'finished' ? null : m.winner_side === 'a' ? m.entry_a : m.entry_b);
const movePlayers = (svc: SupabaseClient, e: PoolEvent, m: MatchRow, was: string | null, now: string | null) =>
  movePlaces(svc, POOL_PLACES, placeRow(m), e.matches.filter((x) => x.stage === 'knockout').map(placeRow), was, now);

/** Is the tournament decided once `mine` stands as given? */
function poolOver(e: PoolEvent, mine: MatchRow): boolean {
  const rows = e.matches.map((x) => (x.id === mine.id ? mine : x));
  const knockout = rows.filter((x) => x.stage === 'knockout');
  if (knockout.length) return knockout.some((x) => decidesEvent(x) && x.status === 'finished');
  return e.g.pool_settings.format === 'round_robin' && rows.every((x) => x.status === 'finished' || x.status === 'cancelled');
}
const poolStatus = (e: PoolEvent, isOver: boolean): Write[] =>
  isOver && e.g.status === 'live'
    ? [{ op: 'update', table: 'competitions', where: { id: e.g.id }, set: { status: 'finished' }, expect: 1 }]
    : !isOver && e.g.status === 'finished'
      ? [{ op: 'update', table: 'competitions', where: { id: e.g.id }, set: { status: 'live' }, expect: 1 }]
      : [];

/**
 * The one way a pool match gets its final result: the frames, the places it fills in the draw, its scoreboard and the
 * end of the tournament are one change. Ratings and any stake follow from it, once.
 */
export async function recordFrames(svc: SupabaseClient, actor: string | null, matchId: string, r: FramesResult) {
  return moveGame(svc, { table: 'pool_matches', id: matchId, actor }, async (row, board) => {
    const m = row as unknown as MatchRow;
    r.guard?.(m);
    const kind: PoolResultKind = r.award?.kind ?? 'played';
    const starts = await startsOf(svc, m);
    const winner = r.award ? r.award.winner : poolWinner(r.a, r.b, m.race_to);
    if (!winner) throw new ActionError(400, notDecided(m.race_to));
    if (kind === 'retired' && (r.a >= m.race_to || r.b >= m.race_to)) throw new ActionError(400, 'Someone had already won at that score. Enter it as a normal result.');
    if (kind !== 'walkover' && (r.a < starts.a || r.b < starts.b)) throw new ActionError(400, startLine(starts));
    const e = await poolEvent(svc, m);
    if (e?.g.status === 'cancelled') throw new ActionError(409, 'This tournament was cancelled.');
    if (e && (!m.entry_a || !m.entry_b)) throw new ActionError(409, 'Both players are not known yet.');
    const had = m.status === 'finished';
    if (had && m.frames_a === r.a && m.frames_b === r.b && m.winner_side === winner && (m.result_kind ?? 'played') === kind) return null;
    if (had && (!e || r.source !== 'manual' || !r.replace)) throw new ActionError(409, `This match already has a result: ${m.frames_a}-${m.frames_b}.`);
    if (!had && !OPEN_FOR_RESULT.includes(m.status)) throw new ActionError(409, 'This match is not open for a result.');
    if (kind === 'walkover' && boardInUse(board)) throw new ActionError(409, 'This match has started. If a player stopped, say they retired.');
    if (r.source === 'manual' && boardInUse(board) && !r.endBoard && (board.home_score !== r.a || board.away_score !== r.b)) {
      throw new ActionError(409, `The scoreboard for this match says ${board.home_score}-${board.away_score}. Use that score, or say yours replaces it.`);
    }
    const set = { frames_a: r.a, frames_b: r.b, winner_side: winner, status: 'finished' as const, confirmed_by: actor, result_kind: kind, ...(kind === 'walkover' ? {} : pinned(starts)) };
    const after = { ...m, ...set };
    const places = e && m.stage === 'knockout' ? await movePlayers(svc, e, m, winnerEntry(m), winnerEntry(after)) : { checks: [], writes: [], matches: [] };
    const isOver = !!e && poolOver(e, after);
    return {
      type: had ? 'correct' : 'finish',
      set,
      board: !board || (had && board.closed_reason) ? null : { to: 'closed', reason: r.source === 'manual' ? 'manual_result' : 'result' },
      boardVersion: r.boardVersion,
      checks: [...(e ? [{ table: 'competitions', id: e.g.id, version: e.version, touch: true }] : []), ...places.checks],
      writes: [...places.writes, ...(e ? poolStatus(e, isOver) : [])],
      data: { home: r.a, away: r.b, source: r.source, ...(kind === 'played' ? {} : { kind }), next: places.matches, ...(had ? { oldHome: m.frames_a, oldAway: m.frames_b } : {}), ...(isOver && e?.g.status === 'live' ? { over: true } : {}) },
      result: 'finished' as const,
    };
  });
}

/** Withdraw a result (a scoreboard undone after it was confirmed, or the organiser taking it back). */
export async function reopenFrames(svc: SupabaseClient, actor: string | null, matchId: string, opts: { boardSet?: Json; boardVersion?: number | null; writes?: Write[]; checks?: Check[] } = {}) {
  return moveGame(svc, { table: 'pool_matches', id: matchId, actor }, async (row, board) => {
    const m = row as unknown as MatchRow;
    if (m.status !== 'finished') throw new ActionError(409, 'This match has no result to withdraw.');
    const e = await poolEvent(svc, m);
    if (!e) throw new ActionError(409, 'Both players agreed this result, so it stands.');
    if (m.stage === 'group' && e.matches.some((x) => x.stage === 'knockout')) throw new ActionError(409, 'The knockout has been drawn from these results. Correct the score instead.');
    const places = m.stage === 'knockout' ? await movePlayers(svc, e, m, winnerEntry(m), null) : { checks: [], writes: [] };
    return {
      type: 'reopen',
      set: { status: 'scheduled', frames_a: 0, frames_b: 0, winner_side: null, confirmed_by: null, reported_by: null, reported_at: null, result_kind: 'played', ...(board ? {} : { start_a: null, start_b: null }) },
      board: board ? { to: 'unposted', set: opts.boardSet ?? {} } : null,
      boardVersion: opts.boardVersion,
      checks: [{ table: 'competitions', id: e.g.id, version: e.version, touch: true }, ...places.checks, ...(opts.checks ?? [])],
      writes: [...places.writes, ...poolStatus(e, false), ...(opts.writes ?? [])],
      data: { oldHome: m.frames_a, oldAway: m.frames_b },
      result: 'reopened' as const,
    };
  });
}

/** The organiser takes a tournament result back. */
export async function withdrawFrames(svc: SupabaseClient, userId: string, raw: unknown) {
  const { matchId } = poolMatchIdSchema.parse(raw);
  if ((await organiserOf(svc, await loadMatch(svc, matchId))) !== userId) throw new ActionError(403, 'Only the organiser can withdraw a result.');
  await reopenFrames(svc, userId, matchId);
  return { state: 'scheduled' };
}

/** The organiser gives a match to one side: the other player never came, or stopped part way. */
export async function awardMatch(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = poolAwardSchema.parse(raw);
  const m = await loadMatch(svc, input.matchId);
  if (!m.competition_id) throw new ActionError(409, 'Only tournament matches can be given to someone.');
  if ((await organiserOf(svc, m)) !== userId) throw new ActionError(403, 'Only the organiser can do that.');
  let [a, b] = input.winner === 'a' ? [m.race_to, 0] : [0, m.race_to];
  if (input.kind === 'retired') {
    const [{ data }, starts] = await Promise.all([svc.from('scoreboards').select('home_score,away_score').eq('pool_match_id', m.id).maybeSingle(), startsOf(svc, m)]);
    const board = data as { home_score: number; away_score: number } | null;
    a = input.framesA ?? board?.home_score ?? starts.a;
    b = input.framesB ?? board?.away_score ?? starts.b;
  }
  await recordFrames(svc, userId, m.id, { a, b, source: 'manual', replace: true, endBoard: true, award: { kind: input.kind, winner: input.winner } });
  return { state: 'finished' };
}

/** A player in the match (or the organiser) reports the frames. The organiser's word is final; a player's waits for the opponent. */
export async function reportFrames(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = reportFramesSchema.parse(raw);
  const first = await loadMatch(svc, input.matchId);
  const [organiser, sides] = await Promise.all([organiserOf(svc, first), sidesOf(svc, first)]);
  if (organiser === userId) {
    await recordFrames(svc, userId, first.id, { a: input.framesA, b: input.framesB, source: 'manual', ...(input.replace ? { replace: true } : {}), ...(input.endBoard ? { endBoard: true } : {}) });
    return { state: 'finished' };
  }
  if (userId !== sides.a && userId !== sides.b) throw new ActionError(403, 'Only the players or the organiser can report this result.');
  const opponent = userId === sides.a ? sides.b : sides.a;
  const out = await moveGame<'awaiting_confirmation' | 'agreed'>(svc, { table: 'pool_matches', id: first.id, actor: userId }, async (row, board) => {
    const m = row as unknown as MatchRow;
    if (!OPEN_FOR_RESULT.includes(m.status)) throw new ActionError(409, 'This match is not open for a result.');
    if (m.competition_id && (!m.entry_a || !m.entry_b)) throw new ActionError(409, 'Both players are not known yet.');
    const winner = poolWinner(input.framesA, input.framesB, m.race_to);
    if (!winner) throw new ActionError(400, notDecided(m.race_to));
    const starts = await startsOf(svc, m);
    if (input.framesA < starts.a || input.framesB < starts.b) throw new ActionError(400, startLine(starts));
    if (boardInUse(board)) throw new ActionError(409, `This match is being scored on its table (${board.home_score}-${board.away_score}). The result comes from there.`);
    // The other player already reported exactly this: they agree, so it is final.
    if (m.status === 'awaiting_confirmation' && m.reported_by === opponent && opponent && m.frames_a === input.framesA && m.frames_b === input.framesB) return { type: 'agree', set: {}, result: 'agreed' as const };
    return {
      type: 'report',
      set: { frames_a: input.framesA, frames_b: input.framesB, winner_side: winner, status: 'awaiting_confirmation', reported_by: userId, reported_at: new Date().toISOString(), ...pinned(starts) },
      // No account on the other side (a guest entry): the organiser confirms instead.
      data: { home: input.framesA, away: input.framesB, tell: opponent ?? organiser },
      result: 'awaiting_confirmation' as const,
    };
  });
  if (out.result === 'agreed') return confirmFrames(svc, userId, { matchId: first.id });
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
  await recordFrames(svc, userId, m.id, {
    a: m.frames_a,
    b: m.frames_b,
    source: 'manual',
    endBoard: true,
    guard: (now) => {
      if (now.status !== 'awaiting_confirmation' || now.frames_a !== m.frames_a || now.frames_b !== m.frames_b) throw new ActionError(409, 'The reported score has changed. Check it again.');
    },
  });
  return { state: 'finished' };
}

export async function disputeFrames(svc: SupabaseClient, userId: string, raw: unknown) {
  const { matchId } = poolMatchIdSchema.parse(raw);
  const sides = await sidesOf(svc, await loadMatch(svc, matchId));
  await moveGame(svc, { table: 'pool_matches', id: matchId, actor: userId }, (row) => {
    const m = row as unknown as MatchRow;
    if (m.status !== 'awaiting_confirmation') throw new ActionError(409, 'There is no result waiting for confirmation.');
    if (userId !== (m.reported_by === sides.a ? sides.b : sides.a)) throw new ActionError(403, 'Only the other player can dispute the result.');
    return { type: 'dispute', set: { status: 'disputed' }, data: { reportedBy: m.reported_by }, result: 'disputed' as const };
  });
  return { state: 'disputed' };
}

const poolNow = async (svc: SupabaseClient, e: LifecycleEvent): Promise<MatchRow | null> => {
  const { data } = await svc.from('pool_matches').select('*').eq('id', e.entity_id).maybeSingle();
  return (data as MatchRow | null) ?? null;
};

const poolRatings = { name: 'ratings', run: (svc: SupabaseClient, e: LifecycleEvent) => keepRatings(svc, e.entity_id) };

follows(['pool_matches:finish', 'pool_matches:correct'], [
  poolRatings,
  {
    // A casual match with a money stake (switched off until the legal checks are done): pay out the pot.
    name: 'stake',
    run: async (svc, e) => {
      const m = await poolNow(svc, e);
      if (!m || m.competition_id || m.status !== 'finished') return;
      const sides = await sidesOf(svc, m);
      await settleStake(svc, m.id, m.winner_side === 'a' ? sides.a : sides.b);
    },
  },
  {
    // Both players of a later match are now known: tell them who they play.
    name: 'next',
    run: async (svc, e) => {
      for (const id of (e.data['next'] as string[] | undefined) ?? []) {
        const next = await loadMatch(svc, id);
        if (!next.entry_a || !next.entry_b || next.status !== 'scheduled') continue;
        const { data: es } = await svc.from('pool_entries').select('id,user_id,player_name').in('id', [next.entry_a, next.entry_b]);
        const rows = (es ?? []) as { id: string; user_id: string | null; player_name: string }[];
        const nm = (eid: string) => rows.find((r) => r.id === eid)?.player_name ?? '';
        await notifyUsers(rows.map((r) => r.user_id), 'next_opponent', { competitionId: next.competition_id, matchId: next.id, pool: true, matchNo: next.match_no, a: nm(next.entry_a), b: nm(next.entry_b) });
      }
    },
  },
  {
    name: 'over',
    run: async (svc, e) => {
      const m = e.data['over'] ? await poolNow(svc, e) : null;
      if (!m?.competition_id) return;
      const g = await loadPool(svc, m.competition_id);
      if (g.status !== 'finished') return;
      const all = await matchesOf(svc, g.id);
      const decider = all.find((x) => x.stage === 'knockout' && decidesEvent(x) && x.status === 'finished');
      const champion = decider
        ? winnerEntry(decider)
        : poolStandings([...new Set(all.flatMap((x) => [x.entry_a, x.entry_b]).filter((x): x is string => !!x))], all.map((x) => ({ a: x.entry_a, b: x.entry_b, framesA: x.frames_a, framesB: x.frames_b, winner: x.winner_side })))[0]?.id;
      const confirmed = (await entriesOf(svc, g.id)).filter((x) => x.status === 'confirmed');
      const c = confirmed.find((x) => x.id === champion);
      await notifyUsers([g.organiser_id, ...confirmed.map((x) => x.user_id)], 'pool_tournament_won', {
        competitionId: g.id,
        title: g.name,
        winner: c ? (c.partner_name ? `${c.player_name} & ${c.partner_name}` : c.player_name) : 'The winner',
      });
    },
  },
]);
follows('pool_matches:reopen', [poolRatings]);
/** A typed name turned out to be someone with an account: the matches they played under it count for their rating. */
follows('pool_entries:linked', [
  {
    name: 'ratings',
    run: async (svc, e) => {
      const [a, b] = await Promise.all((['entry_a', 'entry_b'] as const).map((side) => svc.from('pool_matches').select('*').eq(side, e.entity_id).eq('status', 'finished')));
      for (const m of ([...(a!.data ?? []), ...(b!.data ?? [])] as MatchRow[]).sort((x, y) => String(x.reported_at ?? '').localeCompare(String(y.reported_at ?? '')) || x.round - y.round || x.slot - y.slot)) await keepRatings(svc, m.id);
    },
  },
]);
follows('pool_matches:report', [
  {
    name: 'people',
    run: async (svc, e) => {
      const m = await poolNow(svc, e);
      if (m?.status === 'awaiting_confirmation') await notifyUsers([e.data['tell'] as string | null], 'pool_result_to_confirm', { matchId: m.id, competitionId: m.competition_id, score: `${String(e.data['home'])}-${String(e.data['away'])}` });
    },
  },
]);
follows('pool_matches:dispute', [
  {
    // In a tournament the organiser settles it; the player who reported it hears either way.
    name: 'people',
    run: async (svc, e) => {
      const m = await poolNow(svc, e);
      if (m) await notifyUsers([await organiserOf(svc, m), e.data['reportedBy'] as string | null], 'pool_result_disputed', { matchId: m.id, competitionId: m.competition_id });
    },
  },
]);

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
  await moveGame(svc, { table: 'pool_matches', id: input.matchId, actor: userId }, (row) => {
    const m = row as unknown as MatchRow;
    if (m.stage !== 'casual' || m.status !== 'proposed') throw new ActionError(409, 'This challenge is no longer open.');
    if (m.player_b !== userId) throw new ActionError(403, 'Only the player challenged can answer.');
    return { type: input.accept ? 'accept' : 'decline', set: { status: input.accept ? 'scheduled' : 'declined' }, data: { tell: m.player_a }, result: 'answered' };
  });
  return { state: input.accept ? 'scheduled' : 'declined' };
}

export async function cancelChallenge(svc: SupabaseClient, userId: string, raw: unknown) {
  const { matchId } = poolMatchIdSchema.parse(raw);
  await moveGame(svc, { table: 'pool_matches', id: matchId, actor: userId }, (row, board) => {
    const m = row as unknown as MatchRow;
    if (m.stage !== 'casual') throw new ActionError(409, 'Tournament matches are run by the organiser.');
    if (m.player_a !== userId && m.player_b !== userId) throw new ActionError(403, 'Not your match.');
    if (m.status === 'finished') throw new ActionError(409, 'This match is finished.');
    if (m.status === 'cancelled') return null;
    // Someone has said how it ended: settle that first, rather than making the result disappear.
    if (m.status === 'awaiting_confirmation' && m.reported_by !== userId) throw new ActionError(409, 'A result has been reported. Confirm or dispute it.');
    return { type: 'cancel', set: { status: 'cancelled' }, board: board ? { to: 'closed', reason: 'cancelled' } : null, data: { tell: m.player_a === userId ? m.player_b : m.player_a }, result: 'cancelled' };
  });
  return { state: 'cancelled' };
}

follows(['pool_matches:accept', 'pool_matches:decline', 'pool_matches:cancel'], [
  { name: 'stake', run: async (svc, e) => void (e.type === 'accept' || (await refundStake(svc, e.entity_id))) },
  {
    name: 'people',
    run: (_svc, e) => notifyUsers([e.data['tell'] as string | null], e.type === 'accept' ? 'pool_challenge_accepted' : e.type === 'decline' ? 'pool_challenge_declined' : 'pool_challenge_cancelled', { matchId: e.entity_id }),
  },
]);

// --- views --------------------------------------------------------------------------------------------------------
async function namesOf(svc: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const { data } = await svc.from('profiles').select('id,name').in('id', unique);
  return new Map(((data ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, p.name ?? 'Player']));
}

/** The rankings this tournament counts towards. */
async function rankingsWith(svc: SupabaseClient, id: string): Promise<{ id: string; name: string }[]> {
  const { data } = await svc.from('pool_ranking_events').select('ranking_id').eq('competition_id', id);
  const ids = ((data ?? []) as { ranking_id: string }[]).map((x) => x.ranking_id);
  if (!ids.length) return [];
  const { data: rows } = await svc.from('pool_rankings').select('id,name').in('id', ids);
  return (rows ?? []) as { id: string; name: string }[];
}

/** The tournament page: settings, the field, the draw or tables, and what this viewer can do. */
export async function poolView(svc: SupabaseClient, userId: string | null, id: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const g = await loadPool(svc, id);
  if (!userId && g['visibility'] === 'private') throw new ActionError(404, 'Pool tournament not found.');
  const s = g.pool_settings;
  const organiser = !!userId && g.organiser_id === userId;
  const found = (await entriesOf(svc, g.id)).filter((e) => holding(e, now) || e.status === 'confirmed');
  // Children's names are shortened for everyone but the organiser, their guardians and themselves.
  const entries = organiser ? found : await maskedEntryNames(svc, found, 'player_name', userId);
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
  const mine = entries.filter((e) => !!userId && e.user_id === userId);
  const startOf = (eid: string) => byId.get(eid)?.head_start ?? 0;
  const [ratings, askers] = organiser
    ? await Promise.all([ratingsOf(svc, entries.flatMap((e) => (e.user_id ? [e.user_id] : [])), s.game), namesOf(svc, entries.flatMap((e) => (e.claim_by ? [e.claim_by] : [])))])
    : [new Map<string, { rating: number }>(), new Map<string, string>()];
  const played = matches.some((m) => m.status === 'finished');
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
    currency: (g['fee_currency'] as string | null) ?? currencyFor(g['country_code'] as string | null),
    organiser,
    signedIn: !!userId,
    rankings: await rankingsWith(svc, g.id),
    /** Its date came and went without a draw. */
    wentBy: poolWentBy(g.status, s.startsAt, now.getTime()),
    onSale: !!g.waitapp_event_id,
    checkoutOpen: !!g.waitapp_checkout_url || s.entryFee <= 0,
    spotsLeft: Math.max(0, s.fieldLimit - entries.filter((e) => holding(e, now)).length),
    entries: entries.map((e) => ({
      id: e.id,
      name: label(e),
      status: e.status,
      seed: e.seed,
      mine: !!userId && e.user_id === userId,
      start: e.head_start ?? 0,
      // A typed name nobody has taken: "that's me".
      open: !!e.typed && !e.user_id,
      asked: !!userId && e.claim_by === userId,
      ...(organiser
        ? { typed: !!e.typed, paid: e.paid_ref ? ('online' as const) : e.cash_paid_at ? ('cash' as const) : null, claim: e.claim_by ? askers.get(e.claim_by) ?? 'Someone' : null, rating: e.user_id ? ratings.get(e.user_id)?.rating ?? null : null }
        : {}),
    })),
    myEntries: mine.map((e) => ({ id: e.id, status: e.status })),
    matches: matches.map((m) => ({
      id: m.id,
      raceTo: m.race_to,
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
      kind: m.result_kind ?? ('played' as const),
      startA: startsIn(m, startOf).a,
      startB: startsIn(m, startOf).b,
      status: m.status,
      table: m.table_label,
      mine: mine.some((e) => e.id === m.entry_a || e.id === m.entry_b),
      reportedByMe: !!userId && m.reported_by === userId,
    })),
    /** Everyone's record in this tournament, whatever the format (a league has its table instead). */
    players: played && s.format !== 'round_robin' ? tableFor(matches.filter((m) => m.status === 'finished')) : null,
    league: s.format === 'round_robin' ? tableFor(matches.filter((m) => m.stage === 'league')) : null,
    groups: groups.map((gl) => ({ label: gl, table: tableFor(matches.filter((m) => m.stage === 'group' && (m.group_label ?? 'A') === gl)) })),
  };
}

/** A player's pool: rating, open challenges, results to confirm, and recent matches. */
export async function myPool(svc: SupabaseClient, userId: string) {
  const [{ data: rated }, { data: asA }, { data: asB }, { data: myEntries }] = await Promise.all([
    svc.from('pool_ratings').select('game,rating,played,won').eq('user_id', userId),
    svc.from('pool_matches').select('*').eq('player_a', userId),
    svc.from('pool_matches').select('*').eq('player_b', userId),
    svc.from('pool_entries').select('id,competition_id,status').eq('user_id', userId),
  ]);
  const ratings = ((rated ?? []) as (Rating & { game: string })[]).filter((r) => r.played > 0).sort((x, y) => y.played - x.played);
  const casual = [...((asA ?? []) as MatchRow[]), ...((asB ?? []) as MatchRow[])];
  const names = await namesOf(svc, casual.flatMap((m) => [m.player_a ?? '', m.player_b ?? '']));
  const compIds = [...new Set(((myEntries ?? []) as { competition_id: string }[]).map((e) => e.competition_id))];
  type Mine = { id: string; name: string; status: string; organiser_id: string; pool_settings: PoolSettings | null };
  const [{ data: entered }, { data: run }] = await Promise.all([
    compIds.length ? svc.from('competitions').select('id,name,status,organiser_id,pool_settings').in('id', compIds) : Promise.resolve({ data: [] }),
    svc.from('competitions').select('id,name,status,organiser_id,pool_settings').eq('kind', 'pool').eq('organiser_id', userId),
  ]);
  const comps = [...new Map([...((entered ?? []) as Mine[]), ...((run ?? []) as Mine[])].map((c) => [c.id, c])).values()]
    .filter((c) => c.status !== 'cancelled')
    .sort((x, y) => String(y.pool_settings?.startsAt ?? '').localeCompare(String(x.pool_settings?.startsAt ?? '')))
    .slice(0, 30);
  return {
    /** One for each game they play, the most played first. `rating` is that first one. */
    ratings,
    rating: ratings[0] ?? NEW_RATING,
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
    tournaments: comps.map((c) => ({
      id: c.id,
      name: c.name,
      status: c.status,
      startsAt: c.pool_settings?.startsAt ?? null,
      wentBy: poolWentBy(c.status, c.pool_settings?.startsAt),
      runs: c.organiser_id === userId,
    })),
  };
}
