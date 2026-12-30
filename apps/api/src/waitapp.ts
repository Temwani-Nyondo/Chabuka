import crypto from 'node:crypto';
import { isMinor } from './guardians.js';
import { recordSpectatorTickets, spectatorEventFor, spectatorTicketsStatus } from './spectators.js';
import { donationEventFor, donationsRefunded, recordDonation } from './donations.js';
import { confirmSponsorFromTicket, sponsorEventFor, sponsorTicketsRefunded } from './sponsorship.js';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ActionError, notifyUsers } from './actions.js';
import { canMove, outingType } from '@chabuka/shared';
import { change, commit } from './lifecycle.js';
import { notes } from './notes.js';
import { sellerCall } from './sellers.js';
import { followTicketing, leavePlace, takePlace } from './games.js';
import { confirmRaceFromTicket, raceForEvent, raceTicketsRefunded } from './races.js';
import { confirmGolfFromTicket, golfDayForEvent, golfTicketsRefunded } from './golfDays.js';
import { confirmPoolFromTicket, poolEventForEvent, poolTicketsRefunded } from './pool.js';
import { recordSale, saleOwner } from './sales.js';
import { confirmFeeFromTicket, feeTicketsRefunded, isFeeEvent } from './billing.js';

// Ticketed games: WaitApp's ticket engine sells, issues, scans and settles the
// tickets (the organiser's own WaitApp account is the payee). Chabuka links the
// account, creates the WaitApp event from a game, and listens for signed
// "ticket issued" notifications to keep the roster in step. No payment data
// ever reaches Chabuka.
//
// Env (API host only):
//   WAITAPP_BASE_URL        WaitApp origin (default https://waitapp.online)
//   WAITAPP_PARTNER_SECRET  shared secret, same value as WaitApp's
//                           CHABUKA_PARTNER_SECRET (>= 16 chars)
//   WAITAPP_TOKEN_KEY       base64 of 32 random bytes: encrypts stored tokens
//   APP_URL                 Chabuka web origin (already used for CORS)

const STATE_TTL_SECONDS = 15 * 60;
const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

export function baseUrl(): string {
  return (process.env.WAITAPP_BASE_URL || 'https://waitapp.online').replace(/\/+$/, '');
}

export function partnerSecret(): string {
  const s = process.env.WAITAPP_PARTNER_SECRET;
  if (!s || s.length < 16) throw new ActionError(503, 'Ticket sales are not set up yet.');
  return s;
}

function tokenKey(): Buffer {
  const raw = process.env.WAITAPP_TOKEN_KEY;
  const key = raw ? Buffer.from(raw, 'base64') : Buffer.alloc(0);
  if (key.length !== 32) throw new ActionError(503, 'Ticket sales are not set up yet.');
  return key;
}

// --- Token encryption (AES-256-GCM) ------------------------------------------

export function encryptToken(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', tokenKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}

export function decryptToken(stored: string): string {
  const [iv, tag, enc] = stored.split('.').map((p) => Buffer.from(p, 'base64'));
  if (!iv || !tag || !enc) throw new ActionError(500, 'Stored WaitApp link is unreadable.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', tokenKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

// --- Signed state for the link round trip -------------------------------------

function hmac(value: string): string {
  return crypto.createHmac('sha256', partnerSecret()).update(value).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function signState(userId: string, now = Date.now()): string {
  const exp = Math.floor(now / 1000) + STATE_TTL_SECONDS;
  const body = `${userId}.${exp}`;
  return `${body}.${hmac(body)}`;
}

export function verifyState(state: string, userId: string, now = Date.now()): boolean {
  const parts = state.split('.');
  if (parts.length !== 3) return false;
  const [uid, exp, sig] = parts as [string, string, string];
  if (uid !== userId || !/^\d+$/.test(exp)) return false;
  if (Number(exp) < Math.floor(now / 1000)) return false;
  return safeEqual(sig, hmac(`${uid}.${exp}`));
}

// --- Links ----------------------------------------------------------------------

export interface WaitAppLink {
  restaurantId: string;
  organiserName: string | null;
  currency: string | null;
}

export async function getLinkSummary(service: SupabaseClient, userId: string): Promise<WaitAppLink | null> {
  const { data, error } = await service
    .from('waitapp_links')
    .select('restaurant_id,organiser_name,currency')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new ActionError(500, 'Could not read the WaitApp link.');
  if (!data) return null;
  const row = data as { restaurant_id: string; organiser_name: string | null; currency: string | null };
  return { restaurantId: row.restaurant_id, organiserName: row.organiser_name, currency: row.currency };
}

async function getLinkToken(service: SupabaseClient, userId: string): Promise<string> {
  const { data, error } = await service.from('waitapp_links').select('token_enc').eq('user_id', userId).maybeSingle();
  if (error) throw new ActionError(500, 'Could not read the WaitApp link.');
  if (!data) throw new ActionError(409, 'Connect your WaitApp organiser account first.');
  return decryptToken((data as { token_enc: string }).token_enc);
}

/** Trades WaitApp's one-time code for the scoped token. The state must already have been checked. */
export async function exchangeCode(
  code: string,
  state: string,
  deps: { fetch?: typeof fetch } = {},
  /** Which of Chabuka's accounts this is for: a new link replaces only the old one with the same key. */
  linkKey?: string,
): Promise<{ token: string; restaurantId: string; organiserName: string | null; currency: string | null }> {
  const fetchImpl = deps.fetch ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl()}/api/partner/chabuka/connect/exchange`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-partner-secret': partnerSecret() },
      body: JSON.stringify({ code, state, ...(linkKey ? { linkKey } : {}) }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ActionError(502, 'Could not reach WaitApp. Try again.');
  }
  const data = (await res.json().catch(() => null)) as
    | { token?: string; restaurantId?: string; organiserName?: string; currency?: string; error?: string }
    | null;
  if (!res.ok || !data?.token || !data.restaurantId) {
    throw new ActionError(400, data?.error ?? 'WaitApp did not accept the link. Start again.');
  }
  return { token: data.token, restaurantId: data.restaurantId, organiserName: data.organiserName ?? null, currency: data.currency ?? null };
}

export async function completeLink(
  service: SupabaseClient,
  userId: string,
  code: string,
  state: string,
  deps: { fetch?: typeof fetch } = {},
  opts: { stateChecked?: boolean } = {},
): Promise<WaitAppLink> {
  if (!opts.stateChecked && !verifyState(state, userId)) throw new ActionError(400, 'That link request has expired. Start again.');
  const data = await exchangeCode(code, state, deps, `person:${userId}`);
  const { error } = await service.from('waitapp_links').upsert(
    {
      user_id: userId,
      restaurant_id: data.restaurantId,
      token_enc: encryptToken(data.token),
      organiser_name: data.organiserName,
      currency: data.currency,
    },
    { onConflict: 'user_id' },
  );
  if (error) throw new ActionError(500, 'Could not save the WaitApp link.');
  return { restaurantId: data.restaurantId, organiserName: data.organiserName, currency: data.currency };
}

export async function removeLink(service: SupabaseClient, userId: string): Promise<void> {
  const { error } = await service.from('waitapp_links').delete().eq('user_id', userId);
  if (error) throw new ActionError(500, 'Could not remove the WaitApp link.');
}

// --- What an outing must ask its buyers ----------------------------------------

let rulesCache: { at: number; rules: Record<string, unknown> } | null = null;

/** WaitApp's activity rules (which fields each kind uses, and what each requires). Kept for ten minutes. */
export async function activityRules(deps: { fetch?: typeof fetch; now?: Date } = {}): Promise<Record<string, unknown>> {
  const now = (deps.now ?? new Date()).getTime();
  if (rulesCache && now - rulesCache.at < 10 * 60_000) return rulesCache.rules;
  const fetchImpl = deps.fetch ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl()}/api/partner/chabuka/activity-rules`, {
      headers: { 'x-partner-secret': partnerSecret() },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ActionError(502, 'Could not reach WaitApp. Try again.');
  }
  const rules = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !Array.isArray(rules?.types)) throw new ActionError(502, 'Could not reach WaitApp. Try again.');
  rulesCache = { at: now, rules: rules! };
  return rules!;
}

// --- WaitApp's sport events (the other half of the calendar) -------------------

export interface WaitAppEvent {
  id: string;
  title: string;
  organiser: string;
  startsAt: string;
  place: string | null;
  city: string | null;
  fromPrice: number;
  currency: string;
  placesLeft: number | null;
  url: string;
}

let calendarCache: { at: number; events: WaitAppEvent[] } | null = null;

/**
 * Sport events of organisers connected to Chabuka, asked of WaitApp at most every five minutes. Cancelled and changed
 * events correct themselves on the next ask. When WaitApp cannot be reached the last answer stands (or nothing).
 */
export async function waitappCalendar(deps: { fetch?: typeof fetch; now?: Date } = {}): Promise<WaitAppEvent[]> {
  const now = (deps.now ?? new Date()).getTime();
  const coming = (list: WaitAppEvent[]) => list.filter((e) => new Date(e.startsAt).getTime() > now);
  if (calendarCache && now - calendarCache.at < 5 * 60_000) return coming(calendarCache.events);
  try {
    const res = await (deps.fetch ?? fetch)(`${baseUrl()}/api/partner/chabuka/sport-events`, {
      headers: { 'x-partner-secret': partnerSecret() },
      signal: AbortSignal.timeout(8_000),
    });
    const body = (await res.json().catch(() => null)) as { events?: WaitAppEvent[] } | null;
    if (!res.ok || !Array.isArray(body?.events)) throw new Error(`calendar ${res.status}`);
    calendarCache = { at: now, events: body!.events!.filter((e) => typeof e.url === 'string' && e.url.startsWith(`${baseUrl()}/`)) };
  } catch {
    // Try again in a minute rather than on every page view.
    calendarCache = { at: now - 4 * 60_000, events: calendarCache?.events ?? [] };
  }
  return coming(calendarCache.events);
}

// --- Creating the WaitApp event for a game ------------------------------------

export const ticketingInputSchema = z.object({
  matchId: z.string().uuid(),
  tiers: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(60),
        price: z.number().min(0).max(1_000_000),
        capacity: z.number().int().min(1).max(100000).optional(),
      }),
    )
    .min(1)
    .max(6),
  /** A hike, run or ride: what buyers are asked for. WaitApp owns the rules and checks them; this is passed on to it. */
  activity: z
    .object({
      type: z.enum(['outdoor_adventure', 'wellness']),
      difficulty: z.string().max(20).optional(),
      distanceKm: z.number().min(0.1).max(2000).optional(),
      meetingPoint: z
        .object({ name: z.string().trim().max(120).optional(), time: z.string().trim().max(40).optional(), lat: z.number().optional(), lng: z.number().optional() })
        .optional(),
      requirements: z.object({ emergencyContact: z.boolean().optional(), waiver: z.boolean().optional() }).optional(),
      waiverText: z.string().max(6000).optional(),
    })
    .optional(),
  /** "Also show on WaitApp": on unless switched off. A private game is never listed. */
  listed: z.boolean().optional(),
});
export type TicketingInput = z.infer<typeof ticketingInputSchema>;

type TicketStatus = 'draft' | 'pending_review' | 'on_sale' | 'cancelled';

function mapStatus(waitappStatus: string | undefined): TicketStatus {
  switch (waitappStatus) {
    case 'published':
      return 'on_sale';
    case 'pending_review':
      return 'pending_review';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'draft';
  }
}

interface MatchRow {
  crowd?: string;
  id: string;
  organiser_id: string;
  title: string;
  starts_at: string;
  capacity: number | null;
  kind: string;
  status: string;
  visibility?: string | null;
  sport_id: string | null;
  circle_id: string | null;
  venue_id: string | null;
  venue_name: string | null;
  area: string | null;
  lat: number | null;
  lng: number | null;
  notes: string | null;
}

async function loadOwnMatch(service: SupabaseClient, userId: string, matchId: string): Promise<MatchRow> {
  const { data, error } = await service
    .from('matches')
    .select('id,organiser_id,title,starts_at,capacity,kind,status,visibility,sport_id,circle_id,venue_id,venue_name,area,lat,lng,notes')
    .eq('id', matchId)
    .maybeSingle();
  if (error) throw new ActionError(500, 'Could not load the game.');
  const match = data as MatchRow | null;
  // Not found and not-yours look the same on purpose.
  if (!match || match.organiser_id !== userId) throw new ActionError(404, 'Game not found.');
  return match;
}

// One call to a WaitApp partner route with a given link token.
export async function callWithToken(
  token: string,
  path: string,
  init: { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown },
  deps: { fetch?: typeof fetch },
): Promise<{ status: number; data: Record<string, unknown> }> {
  const fetchImpl = deps.fetch ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl()}${path}`, {
      method: init.method,
      headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ActionError(502, 'Could not reach WaitApp. Try again.');
  }
  const data = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  return { status: res.status, data };
}

export async function waitappCall(
  service: SupabaseClient,
  userId: string,
  path: string,
  init: { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown },
  deps: { fetch?: typeof fetch } = {},
): Promise<{ status: number; data: Record<string, unknown> }> {
  const token = await getLinkToken(service, userId);
  const out = await callWithToken(token, path, init, deps);
  if (out.status === 401) {
    // The organiser removed the link on WaitApp's side: drop ours so the UI asks to reconnect.
    await removeLink(service, userId).catch(() => undefined);
    throw new ActionError(409, 'The WaitApp link is no longer valid. Connect your account again.');
  }
  return out;
}

// --- Venue links (the venue handshake) ------------------------------------------------
// A venue linked through "Take paid bookings online" carries its OWN token (venue_waitapp_links), scoped to its own WaitApp
// Bookable Venue account. Venues linked before that used the owner's personal link; they keep working through it until
// the owner reconnects. A dead venue token unlinks only that venue.

export async function venueLinkToken(service: SupabaseClient, venueId: string): Promise<string | null> {
  const { data, error } = await service.from('venue_waitapp_links').select('token_enc').eq('venue_id', venueId).maybeSingle();
  if (error) throw new ActionError(500, 'Could not read the venue link.');
  return data ? decryptToken((data as { token_enc: string }).token_enc) : null;
}

export async function removeVenueLink(service: SupabaseClient, venueId: string): Promise<void> {
  await service.from('venue_waitapp_links').delete().eq('venue_id', venueId);
  await service.from('venues').update({ waitapp_restaurant_id: null }).eq('id', venueId);
}

export async function venueCall(
  service: SupabaseClient,
  venue: { id: string; owner_id: string | null },
  path: string,
  init: { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown },
  deps: { fetch?: typeof fetch } = {},
): Promise<{ status: number; data: Record<string, unknown> }> {
  const token = await venueLinkToken(service, venue.id);
  if (!token) {
    if (!venue.owner_id) throw new ActionError(409, 'This venue does not take online bookings.');
    return waitappCall(service, venue.owner_id, path, init, deps);
  }
  const out = await callWithToken(token, path, init, deps);
  if (out.status === 401) {
    await removeVenueLink(service, venue.id).catch(() => undefined);
    throw new ActionError(409, 'The WaitApp link for this venue is no longer valid. The owner can turn paid bookings on again under Setup.');
  }
  return out;
}

export async function createTicketing(
  service: SupabaseClient,
  userId: string,
  input: TicketingInput,
  deps: { fetch?: typeof fetch; now?: Date } = {},
) {
  const match = await loadOwnMatch(service, userId, input.matchId);
  if (match.kind !== 'players') throw new ActionError(409, 'Only open player games can sell tickets.');
  // A ticket is bought on WaitApp, which cannot check who the buyer is.
  if (match.crowd === 'women' || match.crowd === 'men') throw new ActionError(409, `Tickets are not sold for ${match.crowd}-only games yet.`);
  if (match.status !== 'open' && match.status !== 'full') throw new ActionError(409, 'This game is not open.');
  if (new Date(match.starts_at) <= (deps.now ?? new Date())) throw new ActionError(409, 'The game has already started.');

  if (!input.activity && match.sport_id) {
    const { data } = await service.from('sports').select('name').eq('id', match.sport_id).maybeSingle();
    if (outingType((data as { name?: string } | null)?.name)) throw new ActionError(400, 'Say what people should know before they book.');
  }

  let venueName = match.venue_name;
  if (!venueName && match.venue_id) {
    const { data } = await service.from('venues').select('name').eq('id', match.venue_id).maybeSingle();
    venueName = (data as { name?: string } | null)?.name ?? null;
  }

  const { data: before } = await service.from('match_ticketing').select('waitapp_event_id').eq('match_id', match.id).maybeSingle();
  const { status, data } = await sellerCall(
    service,
    userId,
    { saleId: match.id, circleId: match.circle_id, alreadyOnSale: !!before },
    '/api/partner/chabuka/events',
    {
      method: 'POST',
      body: {
        chabukaMatchId: match.id,
        title: match.title,
        ...(match.notes ? { description: match.notes } : {}),
        date: match.starts_at,
        ...(venueName ? { venue: venueName } : {}),
        ...(match.area ? { city: match.area } : {}),
        ...(match.lat != null ? { lat: match.lat } : {}),
        ...(match.lng != null ? { lng: match.lng } : {}),
        ...(match.capacity != null ? { capacity: match.capacity } : {}),
        ...(input.activity ? { activity: input.activity } : {}),
        listed: input.listed !== false && match.visibility === 'public',
        // An outing's kind is its category on WaitApp; other sport is listed under Sports.
        ...(input.activity ? {} : { category: 'sports' }),
        tiers: input.tiers,
      },
    },
    deps,
  );
  if (status >= 400 || typeof data.eventId !== 'string') {
    throw new ActionError(status === 409 ? 409 : 400, typeof data.error === 'string' ? data.error : 'WaitApp could not create the ticketed event.');
  }

  const row = {
    match_id: match.id,
    waitapp_event_id: data.eventId,
    status: mapStatus(typeof data.status === 'string' ? data.status : undefined),
    checkout_url: String(data.checkoutUrl ?? ''),
    currency: String(data.currency ?? 'ZMW'),
    tiers: input.tiers.map((t) => ({ name: t.name, price: t.price })),
    updated_at: new Date().toISOString(),
  };
  const { error } = await service.from('match_ticketing').upsert(row, { onConflict: 'match_id' });
  if (error) throw new ActionError(500, 'Could not save the ticketing details.');
  return { ...row, soldCount: 0 };
}

// --- Roster sync --------------------------------------------------------------------

const refPattern = /^chabuka:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

async function resolveBuyer(service: SupabaseClient, ref: string | null, email: string): Promise<string | null> {
  const fromRef = ref ? refPattern.exec(ref)?.[1] : undefined;
  if (fromRef) {
    const { data } = await service.from('profiles').select('id').eq('id', fromRef).maybeSingle();
    if (data) return fromRef;
  }
  // Confirmed emails only (enforced inside the function).
  const { data } = await service.rpc('find_user_id_by_email', { p_email: email });
  return typeof data === 'string' ? data : null;
}

export interface IssuedTickets {
  matchId: string;
  paymentId: string;
  ticketIds: string[];
  tierName: string | null;
  buyerEmail: string;
  ref: string | null;
}

async function recount(service: SupabaseClient, matchId: string): Promise<void> {
  const countOf = async (statuses: string[]): Promise<number> => {
    const { count } = await service
      .from('ticket_orders')
      .select('ticket_id', { count: 'exact', head: true })
      .eq('match_id', matchId)
      .in('status', statuses);
    return count ?? 0;
  };
  const [sold, checkedIn, refunded] = await Promise.all([countOf(['valid', 'used']), countOf(['used']), countOf(['refunded'])]);
  await service
    .from('match_ticketing')
    .update({ sold_count: sold, checked_in_count: checkedIn, refunded_count: refunded, updated_at: new Date().toISOString() })
    .eq('match_id', matchId);
}

/** Idempotent: replaying the same tickets changes nothing. */
export async function applyTicketsIssued(service: SupabaseClient, t: IssuedTickets): Promise<{ userId: string | null }> {
  if (t.ticketIds.length === 0) return { userId: null };
  const userId = await resolveBuyer(service, t.ref, t.buyerEmail);
  const rows = t.ticketIds.map((id) => ({
    ticket_id: id,
    match_id: t.matchId,
    user_id: userId,
    // Stored lowercase so claims are an exact match, never a pattern.
    buyer_email: t.buyerEmail.trim().toLowerCase(),
    tier_name: t.tierName,
    payment_id: t.paymentId,
  }));
  const { error } = await service.from('ticket_orders').upsert(rows, { onConflict: 'ticket_id', ignoreDuplicates: true });
  if (error) throw new ActionError(500, 'Could not record the tickets.');
  // Paid for, so there is a place for them even if the game filled up in the meantime.
  // A ticket is not a way into an adults' game: it is recorded, and no place is taken for an under-18.
  if (userId && !(await isMinor(service, userId))) await takePlace(service, userId, t.matchId, { paid: true });
  await recount(service, t.matchId);
  return { userId };
}

// --- Webhook ------------------------------------------------------------------------

const envelopeSchema = z.object({ id: z.string().min(1), type: z.string(), data: z.record(z.string(), z.unknown()) });

const issuedSchema = z.object({
  eventId: z.string().min(1),
  chabukaMatchId: z.string().uuid().nullable(),
  paymentId: z.string().min(1),
  ticketIds: z.array(z.string().min(1)).max(50),
  tierName: z.string().nullable().optional(),
  buyer: z.object({ email: z.string().email() }),
  ref: z.string().nullable().optional(),
  /** What was paid (before WaitApp's fee) and in which currency: used to add up donations. */
  amount: z.number().nullable().optional(),
  currency: z.string().nullable().optional(),
});
const ticketsSchema = z.object({
  eventId: z.string().min(1),
  chabukaMatchId: z.string().uuid().nullable(),
  ticketIds: z.array(z.string().min(1)).min(1).max(50),
  /** Sent with refunds: the payment refunded (sponsorships are matched by payment). */
  paymentId: z.string().min(1).optional(),
});
const eventSchema = z.object({
  eventId: z.string().min(1),
  chabukaMatchId: z.string().uuid().nullable(),
  reason: z.string().nullable().optional(),
  newDate: z.string().optional(),
  refundChoiceDeadline: z.string().optional(),
});

export function verifyWebhookSignature(rawBody: string, timestamp: string, signature: string, now = Date.now()): boolean {
  if (!/^\d+$/.test(timestamp)) return false;
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > WEBHOOK_TOLERANCE_SECONDS) return false;
  const expected = crypto.createHmac('sha256', partnerSecret()).update(`${timestamp}.${rawBody}`).digest('hex');
  return safeEqual(expected, signature);
}

/** The webhook may only touch the game whose WaitApp event it names. */
async function requireTicketedMatch(service: SupabaseClient, matchId: string | null, eventId: string): Promise<string> {
  if (!matchId) throw new ActionError(404, 'Unknown game.');
  const { data: ticketing } = await service
    .from('match_ticketing')
    .select('waitapp_event_id')
    .eq('match_id', matchId)
    .maybeSingle();
  if (!ticketing || (ticketing as { waitapp_event_id: string }).waitapp_event_id !== eventId) {
    throw new ActionError(404, 'Unknown game.');
  }
  return matchId;
}

/** Whether this id is a game with tickets (and not a competition, season or other sale). */
async function isGameEvent(service: SupabaseClient, matchId: string | null): Promise<boolean> {
  if (!matchId) return false;
  const { data } = await service.from('match_ticketing').select('waitapp_event_id').eq('match_id', matchId).maybeSingle();
  return !!data;
}

/** Joined players of a game, for notifications. */
async function participantIds(service: SupabaseClient, matchId: string): Promise<string[]> {
  const { data } = await service.from('match_participants').select('user_id').eq('match_id', matchId).eq('status', 'joined');
  return ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
}

async function gameTitle(service: SupabaseClient, matchId: string): Promise<string> {
  const { data } = await service.from('matches').select('title').eq('id', matchId).maybeSingle();
  return (data as { title?: string } | null)?.title ?? 'your game';
}

/**
 * Applies a status to tickets and keeps the roster honest: a player whose
 * last live ticket is refunded leaves the game (and is told); other tickets
 * they hold keep their spot.
 */
export async function setTicketStatus(
  service: SupabaseClient,
  matchId: string,
  ticketIds: string[],
  status: 'used' | 'refunded' | 'cancelled',
): Promise<void> {
  // Only forward moves: a refunded ticket never goes back to used, and an
  // already-used ticket is never marked used twice.
  const from = status === 'used' ? ['valid'] : ['valid', 'used'];
  const { error } = await service
    .from('ticket_orders')
    .update({ status })
    .eq('match_id', matchId)
    .in('ticket_id', ticketIds)
    .in('status', from);
  if (error) throw new ActionError(500, 'Could not update the tickets.');

  if (status !== 'used') {
    // Everyone holding one of these tickets, not only those changed just now: a retry finishes what was cut short.
    const { data: holders } = await service.from('ticket_orders').select('user_id').eq('match_id', matchId).in('ticket_id', ticketIds);
    const affected = [...new Set(((holders ?? []) as { user_id: string | null }[]).map((r) => r.user_id).filter((u): u is string => !!u))];
    const title = await gameTitle(service, matchId);
    for (const uid of affected) {
      const { count } = await service
        .from('ticket_orders')
        .select('ticket_id', { count: 'exact', head: true })
        .eq('match_id', matchId)
        .eq('user_id', uid)
        .in('status', ['valid', 'used']);
      if ((count ?? 0) === 0) {
        const { changed } = await leavePlace(service, uid, matchId, { refunded: true });
        if (changed) await notifyUsers([uid], 'ticket_refunded', { matchId, title });
      }
    }
  }
  await recount(service, matchId);
}

export async function handleWebhook(
  service: SupabaseClient,
  rawBody: string,
  headers: { timestamp: string; signature: string },
): Promise<{ handled: boolean }> {
  if (!verifyWebhookSignature(rawBody, headers.timestamp, headers.signature)) {
    throw new ActionError(401, 'Bad signature.');
  }
  let envelope: z.infer<typeof envelopeSchema>;
  try {
    envelope = envelopeSchema.parse(JSON.parse(rawBody));
  } catch {
    throw new ActionError(400, 'Bad payload.');
  }

  switch (envelope.type) {
    // The yearly team or school fee (fees.ts).
    case 'fee.paid':
      return (await import('./fees.js')).applyFeePaid(service, envelope.data);
    case 'fee.refunded':
      return (await import('./fees.js')).applyFeeRefunded(service, envelope.data);
    case 'ticket.issued': {
      const data = issuedSchema.parse(envelope.data);
      // A membership fee or a gift to a team's, club's or circle's fundraiser (money.ts).
      const money = await import('./money.js');
      const moneyItem = await money.moneyItemForEvent(service, data.eventId);
      if (moneyItem) return money.recordMoney(service, moneyItem, { paymentId: data.paymentId, ticketIds: data.ticketIds, amount: data.amount ?? null, ref: data.ref ?? null });
      // Hours on a school's grounds (grounds.ts): ref "grounds:<requestId>".
      if (data.ref?.startsWith('grounds:')) {
        const grounds = await import('./grounds.js');
        await grounds.recordGroundsPayment(service, { eventId: data.eventId, paymentId: data.paymentId, ticketIds: data.ticketIds, amount: data.amount ?? null, ref: data.ref });
        return { handled: true };
      }
      // A race entry paid on WaitApp: the checkout carried ref "race:<entryId>".
      // A golf day entry paid on WaitApp: ref "golf:<entryId>".
      if (data.ref?.startsWith('golf:')) {
        return confirmGolfFromTicket(service, { eventId: data.eventId, paymentId: data.paymentId, ticketIds: data.ticketIds, ref: data.ref });
      }
      // An organiser fee: a school's season registration ("season:...") or a team's competition entry ("team:...").
      if (data.ref?.startsWith('season:') || data.ref?.startsWith('team:')) {
        return confirmFeeFromTicket(service, { eventId: data.eventId, paymentId: data.paymentId, ticketIds: data.ticketIds, ref: data.ref });
      }
      // A pool tournament entry: ref "pool:<entryId>".
      if (data.ref?.startsWith('pool:')) {
        return confirmPoolFromTicket(service, { eventId: data.eventId, paymentId: data.paymentId, ticketIds: data.ticketIds, ref: data.ref });
      }
      if (data.ref?.startsWith('race:')) {
        return confirmRaceFromTicket(service, { eventId: data.eventId, paymentId: data.paymentId, ticketIds: data.ticketIds, ref: data.ref, tierName: data.tierName ?? null });
      }
      // A sponsorship paid on WaitApp: ref "sponsor:<orderId>".
      if (data.ref?.startsWith('sponsor:')) {
        return confirmSponsorFromTicket(service, { eventId: data.eventId, paymentId: data.paymentId, ref: data.ref, amount: data.amount ?? null, currency: data.currency ?? null });
      }
      // A gift toward a cause event's goal.
      const donationFor = await donationEventFor(service, data.eventId);
      if (donationFor) {
        return recordDonation(service, donationFor, { paymentId: data.paymentId, ticketIds: data.ticketIds, amount: data.amount ?? null, currency: data.currency ?? null, ref: data.ref ?? null });
      }
      // Spectator tickets for a tournament: counted on the competition, not a game.
      const spectatorFor = await spectatorEventFor(service, data.eventId);
      if (spectatorFor) {
        return recordSpectatorTickets(service, spectatorFor, { paymentId: data.paymentId, ticketIds: data.ticketIds, tierName: data.tierName ?? null, buyerEmail: data.buyer.email });
      }
      const matchId = await requireTicketedMatch(service, data.chabukaMatchId, data.eventId);
      await applyTicketsIssued(service, {
        matchId,
        paymentId: data.paymentId,
        ticketIds: data.ticketIds,
        tierName: data.tierName ?? null,
        buyerEmail: data.buyer.email,
        ref: data.ref ?? null,
      });
      return { handled: true };
    }
    case 'ticket.used':
    case 'ticket.refunded': {
      const data = ticketsSchema.parse(envelope.data);
      const money = await import('./money.js');
      const moneyItem = await money.moneyItemForEvent(service, data.eventId);
      if (moneyItem) return envelope.type === 'ticket.refunded' ? money.moneyRefunded(service, moneyItem.id, data.ticketIds) : { handled: true };
      const grounds = await import('./grounds.js');
      if (await grounds.isGroundsSale(service, data.eventId)) {
        if (envelope.type === 'ticket.refunded') await grounds.groundsRefunded(service, data.eventId, data.ticketIds);
        return { handled: true };
      }
      const race = await raceForEvent(service, data.eventId);
      if (race) return envelope.type === 'ticket.refunded' ? raceTicketsRefunded(service, race, data.ticketIds) : { handled: true };
      const golfDay = await golfDayForEvent(service, data.eventId);
      if (golfDay) return envelope.type === 'ticket.refunded' ? golfTicketsRefunded(service, golfDay, data.ticketIds) : { handled: true };
      const poolEvent = await poolEventForEvent(service, data.eventId);
      if (poolEvent) return envelope.type === 'ticket.refunded' ? poolTicketsRefunded(service, poolEvent, data.ticketIds) : { handled: true };
      const sponsorComp = await sponsorEventFor(service, data.eventId);
      if (sponsorComp) return envelope.type === 'ticket.refunded' ? sponsorTicketsRefunded(service, sponsorComp, data.paymentId ? [data.paymentId] : []) : { handled: true };
      const donationComp = await donationEventFor(service, data.eventId);
      if (donationComp) return envelope.type === 'ticket.refunded' ? donationsRefunded(service, donationComp, data.ticketIds) : { handled: true };
      const spectatorComp = await spectatorEventFor(service, data.eventId);
      if (spectatorComp) return spectatorTicketsStatus(service, spectatorComp, data.ticketIds, envelope.type === 'ticket.used' ? 'used' : 'refunded');
      if (envelope.type === 'ticket.refunded') {
        const fee = await feeTicketsRefunded(service, data.eventId, data.ticketIds);
        if (fee) return fee;
      } else if (await isFeeEvent(service, data.eventId)) {
        return { handled: true };
      }
      const matchId = await requireTicketedMatch(service, data.chabukaMatchId, data.eventId);
      await setTicketStatus(service, matchId, data.ticketIds, envelope.type === 'ticket.used' ? 'used' : 'refunded');
      return { handled: true };
    }
    case 'event.published': {
      const data = eventSchema.parse(envelope.data);
      await recordSale(service, data.eventId, 'live');
      return { handled: true };
    }
    case 'event.cancelled': {
      const data = eventSchema.parse(envelope.data);
      if (!(await isGameEvent(service, data.chabukaMatchId))) {
        // Entries, fees, spectators, gifts, sponsors or grounds: no more pay links, and whoever runs it is told.
        const owner = await saleOwner(service, data.eventId);
        if (!owner) return { handled: false };
        await recordSale(service, data.eventId, 'cancelled');
        await notifyUsers(owner.who, 'sale_cancelled', owner.payload);
        return { handled: true };
      }
      const matchId = await requireTicketedMatch(service, data.chabukaMatchId, data.eventId);
      await followTicketing(service, matchId, { cancelled: data.reason ?? null });
      await service.from('match_ticketing').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('match_id', matchId);
      return { handled: true };
    }
    case 'event.postponed': {
      const data = eventSchema.parse(envelope.data);
      if (!(await isGameEvent(service, data.chabukaMatchId))) {
        const owner = await saleOwner(service, data.eventId);
        if (!owner) return { handled: false };
        await notifyUsers(owner.who, 'sale_moved', owner.payload);
        return { handled: true };
      }
      const matchId = await requireTicketedMatch(service, data.chabukaMatchId, data.eventId);
      if (!data.newDate || Number.isNaN(Date.parse(data.newDate))) throw new ActionError(400, 'Bad payload.');
      await followTicketing(service, matchId, { startsAt: new Date(data.newDate).toISOString(), refundChoiceDeadline: data.refundChoiceDeadline ?? null });
      return { handled: true };
    }
    case 'booking.accepted':
    case 'booking.paid':
    case 'booking.cancelled':
    case 'booking.declined':
      return applyBookingEvent(service, envelope.type, envelope.data);
    case 'booking.requested':
      return applyBookingRequested(service, envelope.data);
    default:
      return { handled: false };
  }
}

// --- Space bookings (a linked bookable venue) ---------------------------------------------

const bookingEventSchema = z.object({
  reservationId: z.string().min(1),
  partnerRef: z.string().nullable().optional(),
  depositDueBy: z.string().nullable().optional(),
});

/**
 * WaitApp says a booking made through Chabuka was accepted, paid or released. Keeps the player's booking row current
 * and tells the player (and, once paid, the venue owner). Only moves forward: a paid booking never goes back to
 * accepted if an older webhook arrives late, and a cancelled one stays cancelled.
 */
async function applyBookingEvent(
  service: SupabaseClient,
  type: 'booking.accepted' | 'booking.paid' | 'booking.cancelled' | 'booking.declined',
  rawData: Record<string, unknown>,
): Promise<{ handled: boolean }> {
  const data = bookingEventSchema.parse(rawData);
  const next =
    type === 'booking.paid' ? 'paid' : type === 'booking.cancelled' ? 'cancelled' : type === 'booking.declined' ? 'declined' : 'accepted';
  return change(async () => {
    const { data: row, error } = await service
      .from('waitapp_bookings')
      .select('id,venue_id,user_id,match_id,status,space_name,starts_at,version')
      .eq('waitapp_reservation_id', data.reservationId)
      .maybeSingle();
    if (error) throw new ActionError(500, 'Could not read the booking.');
    const booking = row as { id: string; venue_id: string; user_id: string | null; match_id: string | null; status: string; space_name: string; starts_at: string; version?: number } | null;
    if (!booking) return { handled: false };
    const rank: Record<string, number> = { pending: 0, accepted: 1, paid: 2, cancelled: 3, declined: 3 };
    // Same or older news than we already hold (a repeated or late webhook): nothing to do.
    if ((rank[next] ?? 0) <= (rank[booking.status] ?? 0) || !canMove('waitapp_bookings', booking.status, next)) return { handled: true };
    const { data: venue } = await service.from('venues').select('name,owner_id').eq('id', booking.venue_id).maybeSingle();
    const v = venue as { name: string; owner_id: string | null } | null;
    const payload = { bookingId: booking.id, venueId: booking.venue_id, title: v?.name ?? '', spaceName: booking.space_name, startsAt: booking.starts_at };
    // A game's space is now paid for: the players hear that the venue is secured.
    const players = next === 'paid' && booking.match_id ? (await participantIds(service, booking.match_id)).filter((id) => id !== booking.user_id) : [];
    await commit(service, {
      checks: [{ table: 'waitapp_bookings', id: booking.id, version: booking.version }],
      event: {
        entity: 'waitapp_bookings',
        entity_id: booking.id,
        type: next,
        data: notes(null, [
          // Bookings made on WaitApp itself have no Chabuka player to tell.
          { to: [booking.user_id], type: `space_booking_${next}`, payload },
          next === 'paid' && { to: [v?.owner_id], type: 'space_booking_paid_owner', payload },
          players.length > 0 && { to: players, type: 'game_venue_booked', payload: { matchId: booking.match_id, title: await gameTitle(service, booking.match_id!), venue: v?.name ?? '', spaceName: booking.space_name, startsAt: booking.starts_at } },
        ]),
      },
      writes: [{ op: 'update', table: 'waitapp_bookings', where: { id: booking.id }, set: { status: next, updated_at: new Date().toISOString(), ...(data.depositDueBy ? { deposit_due_by: data.depositDueBy } : {}) }, expect: 1 }],
    });
    return { handled: true };
  });
}

const bookingRequestedSchema = z.object({
  reservationId: z.string().min(1),
  restaurantId: z.string().min(1),
  typeId: z.string().min(1),
  spaceName: z.string().default('Space'),
  startsAt: z.string(),
  endsAt: z.string(),
  status: z.string().default('pending'),
  customerName: z.string().nullable().optional(),
  bookingCode: z.string().nullable().optional(),
  total: z.number().nullable().optional(),
  currency: z.string().nullable().optional(),
  instant: z.boolean().optional(),
  partnerRef: z.string().nullable().optional(),
});

/**
 * A booking was made on WaitApp's side (its /book page, the front desk, a walk-in) for a venue linked to Chabuka.
 * Store it so the Chabuka calendar and inbox show it, and tell the venue's managers. Bookings Chabuka made itself
 * already have a row and are skipped.
 */
async function applyBookingRequested(service: SupabaseClient, rawData: Record<string, unknown>): Promise<{ handled: boolean }> {
  const data = bookingRequestedSchema.parse(rawData);
  const { data: existing } = await service.from('waitapp_bookings').select('id').eq('waitapp_reservation_id', data.reservationId).maybeSingle();
  if (existing) return { handled: true };
  const { data: venueRow } = await service.from('venues').select('id,name,owner_id').eq('waitapp_restaurant_id', data.restaurantId).maybeSingle();
  const venue = venueRow as { id: string; name: string; owner_id: string | null } | null;
  if (!venue) return { handled: false };
  const status = data.status === 'accepted' || data.status === 'paid' ? data.status : 'pending';
  const { error } = await service.from('waitapp_bookings').insert({
    venue_id: venue.id,
    user_id: null,
    source: 'waitapp',
    customer_name: data.customerName ?? null,
    waitapp_reservation_id: data.reservationId,
    booking_code: data.bookingCode ?? null,
    space_id: data.typeId,
    space_name: data.spaceName,
    starts_at: data.startsAt,
    ends_at: data.endsAt,
    total: data.total ?? null,
    currency: data.currency ?? null,
    instant: data.instant === true,
    status,
  });
  if (error) throw new ActionError(500, 'Could not store the booking.');
  const { data: staff } = await service.from('venue_staff').select('user_id').eq('venue_id', venue.id);
  const managers = [venue.owner_id, ...((staff ?? []) as { user_id: string }[]).map((s) => s.user_id)].filter((x): x is string => !!x);
  if (status === 'pending') {
    await notifyUsers(managers, 'booking_requested', { venueId: venue.id, title: venue.name, startsAt: data.startsAt, weeks: 1, who: data.customerName ?? 'A guest', spaceName: data.spaceName, source: 'waitapp' });
  }
  return { handled: true };
}

// --- Refresh / reconcile ------------------------------------------------------------

export async function refreshTicketing(
  service: SupabaseClient,
  userId: string,
  matchId: string,
  deps: { fetch?: typeof fetch } = {},
) {
  await loadOwnMatch(service, userId, matchId);
  const { data: ticketing } = await service
    .from('match_ticketing')
    .select('waitapp_event_id')
    .eq('match_id', matchId)
    .maybeSingle();
  if (!ticketing) throw new ActionError(404, 'This game is not selling tickets.');
  const eventId = (ticketing as { waitapp_event_id: string }).waitapp_event_id;

  const { status, data } = await sellerCall(service, userId, { saleId: matchId, alreadyOnSale: true }, `/api/partner/chabuka/events/${encodeURIComponent(eventId)}`, { method: 'GET' }, deps);
  if (status >= 400) throw new ActionError(502, 'WaitApp could not report on this event.');

  const sales = Array.isArray(data.sales) ? (data.sales as Record<string, unknown>[]) : [];
  for (const s of sales) {
    const buyer = (s.buyer ?? {}) as { email?: string };
    const ticketIds = Array.isArray(s.ticketIds) ? (s.ticketIds as string[]) : [];
    if (!buyer.email || typeof s.paymentId !== 'string') continue;
    await applyTicketsIssued(service, {
      matchId,
      paymentId: s.paymentId,
      ticketIds,
      tierName: typeof s.tierName === 'string' ? s.tierName : null,
      buyerEmail: buyer.email,
      ref: typeof s.ref === 'string' ? s.ref : null,
    });
  }
  // Statuses (checked in / refunded) for every ticket WaitApp knows about.
  const tickets = Array.isArray(data.tickets) ? (data.tickets as { id?: string; status?: string }[]) : [];
  for (const status of ['used', 'refunded', 'cancelled'] as const) {
    const ids = tickets.filter((t) => t.status === status && typeof t.id === 'string').map((t) => t.id as string);
    if (ids.length > 0) await setTicketStatus(service, matchId, ids, status);
  }
  const { error } = await service
    .from('match_ticketing')
    .update({ status: mapStatus(typeof data.status === 'string' ? data.status : undefined), updated_at: new Date().toISOString() })
    .eq('match_id', matchId);
  if (error) throw new ActionError(500, 'Could not update the ticketing status.');
  const { data: row } = await service.from('match_ticketing').select('*').eq('match_id', matchId).maybeSingle();
  return row;
}

// --- Claiming tickets bought before signing up ---------------------------------------

export async function claimTickets(service: SupabaseClient, userId: string): Promise<{ claimed: number }> {
  const { data: userRes } = await service.auth.admin.getUserById(userId);
  const user = userRes?.user;
  // Only a confirmed email may claim: otherwise typing someone's address at signup would hand over their tickets.
  if (!user?.email || !user.email_confirmed_at) return { claimed: 0 };
  const { data: open } = await service
    .from('ticket_orders')
    .select('ticket_id,match_id')
    .is('user_id', null)
    .eq('buyer_email', user.email.trim().toLowerCase());
  const rows = (open ?? []) as { ticket_id: string; match_id: string }[];
  if (rows.length === 0) return { claimed: 0 };
  const { error } = await service
    .from('ticket_orders')
    .update({ user_id: userId })
    .in('ticket_id', rows.map((r) => r.ticket_id))
    .is('user_id', null);
  if (error) throw new ActionError(500, 'Could not attach your tickets.');
  const young = await isMinor(service, userId);
  for (const matchId of new Set(rows.map((r) => r.match_id))) {
    if (!young) await takePlace(service, userId, matchId, { paid: true });
  }
  return { claimed: rows.length };
}

