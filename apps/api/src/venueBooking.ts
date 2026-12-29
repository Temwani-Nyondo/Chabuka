import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  slotRun,
  sportsForSpace,
  addClosureSchema,
  beyondDaysAhead,
  daySlots,
  openSlots,
  cancelSpaceBookingSchema,
  checkInSpaceBookingSchema,
  closuresAsBookings,
  computeSpaceSlots,
  deleteSpaceSchema,
  firstFreeUnit,
  holdBookingsSchema,
  holdDates,
  holdEndMinutes,
  MAX_HOLD_BOOKINGS,
  openWindowFor,
  overlaps,
  removeClosureSchema,
  removeVenueStaffSchema,
  requestSpaceSchema,
  respondSpaceBookingSchema,
  setHoursSchema,
  unitIdsFor,
  upsertSpaceSchema,
  venueInstant,
  venueInviteClaimSchema,
  venueInviteSchema,
  venueStaffSchema,
  venueTime,
  venueYmd,
  zoneOr,
  addDaysYmd,
  walkInBookingSchema,
  type Hold,
  type HoldResult,
  weeklyDates,
  type SpaceSlot,
  type UnitBooking,
  type WeeklyHours,
  teeSlots,
  type SlotType,
  currencyFor,
} from '@chabuka/shared';
import type { TeeConfig } from '@chabuka/shared';
import { ActionError, notifyUsers, ticketCode } from './actions.js';
import { change, commit, follows, versionOf } from './lifecycle.js';
import type { Write } from './lifecycle.js';
import { notes } from './notes.js';
import type { Told } from './notes.js';
import { venueCall } from './waitapp.js';
import { isMinor, refuseUnlessCrowd } from './guardians.js';
import { holdOpenGames, makeBookingGames, venueLost, type BookingPlan } from './bookingGames.js';
import { changeMatch } from './games.js';

// Venue booking, Phase 4. One booking model, two homes:
//  - native: a Chabuka-only venue. Spaces, opening hours, closures and bookings live in Chabuka's tables. No money:
//    bookings are free or "pay at the venue".
//  - linked: the venue connected a WaitApp Bookable Venue account. WaitApp holds spaces, hours, closures, bookings and
//    the money; every read and write below goes to WaitApp's partner API with the venue OWNER's link token (staff act
//    through the owner's link, and a token can only ever reach its own venue).
// Both answer the same calls with the same shapes, so the web never needs to know which home a venue uses.
// All writes use the service client after the checks here (owner, or staff for day-to-day booking work).

type Deps = { fetch?: typeof fetch; now?: Date };

export interface VenueRow {
  /** The venue's own clock and country; anything stored before these existed is Zambia. */
  time_zone?: string | null;
  country_code?: string | null;
  id: string;
  name: string;
  owner_id: string | null;
  status: string;
  sports: string[] | null;
  opening_hours: WeeklyHours | null;
  waitapp_restaurant_id: string | null;
}

/** A space as the web sees it, whichever home it lives in. */
export interface SpaceView {
  id: string;
  name: string;
  sports: string[];
  surface: string | null;
  size_note: string | null;
  unit_count: number;
  hourly_price: number | null;
  currency: string | null;
  booking_mode: 'request' | 'instant';
  photos: string[];
  active: boolean;
  waitapp_type_id: string | null;
  /** Golf: 'tee' spaces are sold as tee times (see teeSlots). */
  booking_kind?: 'hourly' | 'tee';
  tee?: TeeConfig | null;
  /** Named slot types; empty = booked by the hour. */
  sessions: SlotType[];
  min_notice_min: number;
  max_days_ahead: number | null;
}

const isTee = (s: Pick<SpaceView, 'booking_kind' | 'tee'> | undefined): s is SpaceView & { tee: TeeConfig } => s?.booking_kind === 'tee' && !!s.tee;

export interface ClosureView {
  id: string;
  space_id: string | null;
  starts_at: string;
  ends_at: string;
  reason: string | null;
}

/** A booking on the owner's calendar. `status` is normalised across both homes. */
export interface CalBooking {
  id: string;
  spaceId: string | null;
  unitNo: number | null;
  startsAt: string;
  endsAt: string;
  status: 'requested' | 'confirmed' | 'declined' | 'cancelled';
  paid: boolean;
  awaitingPayment: boolean;
  who: string;
  phone: string | null;
  code: string | null;
  source: 'chabuka' | 'waitapp' | 'walk_in';
  groupId: string | null;
  teamId: string | null;
  matchId: string | null;
  fixtureId: string | null;
  note: string | null;
  amount: number | null;
  currency: string | null;
  checkedIn: boolean;
  /** The slot type booked, and who it is for. */
  sessionName: string | null;
  purpose: 'team' | 'open' | 'private' | null;
  /** Tee times: golfers on this booking. */
  players?: number;
}

const LIVE = ['requested', 'confirmed'];
/** How far ahead anybody can ask, whatever the venue has set. */
const MAX_AHEAD_DAYS = 366;

export async function loadVenueRow(svc: SupabaseClient, venueId: string): Promise<VenueRow> {
  const { data, error } = await svc
    .from('venues')
    .select('id,name,owner_id,status,sports,opening_hours,waitapp_restaurant_id,time_zone,country_code')
    .eq('id', venueId)
    .maybeSingle();
  if (error) throw new ActionError(500, 'Could not load the venue.');
  if (!data) throw new ActionError(404, 'Venue not found.');
  const v = data as VenueRow;
  return { ...v, opening_hours: (v.opening_hours ?? {}) as WeeklyHours, sports: v.sports ?? [] };
}

export const isLinked = (v: VenueRow) => !!v.waitapp_restaurant_id && !!v.owner_id;

export async function isVenueManager(svc: SupabaseClient, venue: VenueRow, userId: string): Promise<boolean> {
  if (venue.owner_id === userId) return true;
  const { data } = await svc.from('venue_staff').select('user_id').eq('venue_id', venue.id).eq('user_id', userId).maybeSingle();
  return !!data;
}

export async function requireVenueManager(svc: SupabaseClient, venueId: string, userId: string): Promise<VenueRow> {
  const venue = await loadVenueRow(svc, venueId);
  if (!(await isVenueManager(svc, venue, userId))) throw new ActionError(403, 'Only the venue owner or its staff can do that.');
  return venue;
}

async function requireOwner(svc: SupabaseClient, venueId: string, userId: string): Promise<VenueRow> {
  const venue = await loadVenueRow(svc, venueId);
  if (venue.owner_id !== userId) throw new ActionError(403, 'Only the venue owner can do that.');
  return venue;
}

// --- WaitApp plumbing ------------------------------------------------------------------

async function wa(
  svc: SupabaseClient,
  venue: VenueRow,
  path: string,
  init: { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown },
  deps: Deps,
): Promise<Record<string, unknown>> {
  const { status, data } = await venueCall(svc, venue, `/api/partner/chabuka${path}`, init, deps);
  if (init.method !== 'GET') calendarCache.clear();
  if (status === 403) {
    if (venue.owner_id) await notifyUsers([venue.owner_id], 'waitapp_reconnect_needed', { venueId: venue.id, title: venue.name }).catch(() => undefined);
    throw new ActionError(409, 'Reconnect WaitApp to manage this venue from Chabuka. The venue owner can do it under Setup.');
  }
  if (status >= 400) {
    const message = typeof data['error'] === 'string' ? (data['error'] as string) : 'WaitApp could not do that. Try again.';
    throw new ActionError(status === 409 || status === 400 || status === 404 ? status : 502, message);
  }
  return data;
}

interface WaSpace {
  id: string;
  name: string;
  description?: string | null;
  price?: number | null;
  currency?: string | null;
  bookingMode?: string;
  unitCount?: number;
  image?: string | null;
  images?: string[];
  isActive?: boolean;
  sessions?: SlotType[];
  minNoticeMinutes?: number;
  maxDaysAhead?: number | null;
}

function fromWaSpace(s: WaSpace, venue: VenueRow): SpaceView {
  return {
    id: s.id,
    name: s.name,
    sports: venue.sports ?? [],
    surface: null,
    size_note: s.description ?? null,
    unit_count: Math.max(1, Number(s.unitCount ?? 1)),
    hourly_price: s.price == null ? null : Number(s.price),
    currency: s.currency ?? null,
    booking_mode: s.bookingMode === 'instant' ? 'instant' : 'request',
    photos: Array.isArray(s.images) ? s.images : s.image ? [s.image] : [],
    active: s.isActive !== false,
    waitapp_type_id: s.id,
    sessions: Array.isArray(s.sessions) ? s.sessions : [],
    min_notice_min: Number(s.minNoticeMinutes ?? 0),
    max_days_ahead: s.maxDaysAhead ?? null,
  };
}

interface WaBooking {
  id: string;
  typeId: string;
  unitId?: string | null;
  unitNo?: number | null;
  startsAt: string;
  endsAt: string;
  status: string; // pending | accepted | paid | rejected | cancelled | completed
  customerName?: string | null;
  customerPhone?: string | null;
  bookingCode?: string | null;
  total?: number | null;
  currency?: string | null;
  source?: string | null;
  walkIn?: boolean;
  paymentDue?: boolean;
  partner?: { ref?: string | null; groupId?: string | null; matchId?: string | null; teamId?: string | null; fixtureId?: string | null } | null;
  note?: string | null;
  checkedIn?: boolean;
  sessionName?: string | null;
}

function fromWaBooking(b: WaBooking): CalBooking {
  const s = b.status;
  const status: CalBooking['status'] =
    s === 'pending' ? 'requested' : s === 'rejected' ? 'declined' : s === 'cancelled' ? 'cancelled' : 'confirmed';
  return {
    id: b.id,
    spaceId: b.typeId,
    unitNo: b.unitNo ?? null,
    startsAt: b.startsAt,
    endsAt: b.endsAt,
    status,
    paid: s === 'paid' || s === 'completed',
    awaitingPayment: b.paymentDue === true,
    who: b.customerName ?? 'Guest',
    phone: b.customerPhone ?? null,
    code: b.bookingCode ?? null,
    source: b.walkIn ? 'walk_in' : b.partner?.ref ? 'chabuka' : 'waitapp',
    groupId: b.partner?.groupId ?? null,
    teamId: b.partner?.teamId ?? null,
    matchId: b.partner?.matchId ?? null,
    fixtureId: b.partner?.fixtureId ?? null,
    note: b.note ?? null,
    amount: b.total ?? null,
    currency: b.currency ?? null,
    checkedIn: !!b.checkedIn,
    sessionName: b.sessionName ?? null,
    purpose: null,
  };
}

// --- Native reads ----------------------------------------------------------------------

async function nativeSpaces(svc: SupabaseClient, venueId: string, includeInactive = false): Promise<SpaceView[]> {
  const { data, error } = await svc.from('venue_spaces').select('*').eq('venue_id', venueId).order('sort');
  if (error) throw new ActionError(500, 'Could not load the spaces.');
  return ((data ?? []) as (SpaceView & { hourly_price: number | string | null })[])
    .filter((s) => includeInactive || s.active)
    .map((s) => ({
      ...s,
      hourly_price: s.hourly_price == null ? null : Number(s.hourly_price),
      photos: s.photos ?? [],
      sports: s.sports ?? [],
      sessions: s.sessions ?? [],
      min_notice_min: s.min_notice_min ?? 0,
      max_days_ahead: s.max_days_ahead ?? null,
    }));
}

async function nativeClosures(svc: SupabaseClient, venueId: string, fromIso: string, toIso: string): Promise<ClosureView[]> {
  const { data, error } = await svc
    .from('venue_closures')
    .select('id,space_id,starts_at,ends_at,reason')
    .eq('venue_id', venueId)
    .lt('starts_at', toIso)
    .gt('ends_at', fromIso);
  if (error) throw new ActionError(500, 'Could not load closures.');
  return (data ?? []) as ClosureView[];
}

interface NativeBookingRow {
  id: string;
  venue_id: string;
  space_id: string | null;
  unit_no: number | null;
  starts_at: string | null;
  ends_at: string | null;
  status: string;
  requester_id: string;
  source: string;
  guest_name: string | null;
  guest_phone: string | null;
  group_id: string | null;
  team_id: string | null;
  match_id: string | null;
  fixture_id: string | null;
  note: string | null;
  pay_at_venue_amount: number | string | null;
  currency: string | null;
  checked_in_at: string | null;
  players?: number | null;
  session_name?: string | null;
  purpose?: CalBooking['purpose'];
  plan?: BookingPlan | null;
}

async function nativeBookings(svc: SupabaseClient, venueId: string, fromIso: string, toIso: string): Promise<NativeBookingRow[]> {
  const { data, error } = await svc
    .from('bookings')
    .select('*')
    .eq('venue_id', venueId)
    .lt('starts_at', toIso)
    .gt('ends_at', fromIso);
  if (error) throw new ActionError(500, 'Could not load bookings.');
  return ((data ?? []) as NativeBookingRow[]).filter((b) => b.space_id && b.starts_at && b.ends_at);
}

/** Every row, a page at a time: a venue with a year of repeat bookings has more than one answer holds. */
async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new ActionError(500, 'Could not load bookings.');
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

async function namesFor(svc: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return map;
  const { data } = await svc.from('profiles').select('id,name').in('id', unique);
  for (const p of (data ?? []) as { id: string; name: string | null }[]) map.set(p.id, p.name ?? 'Player');
  return map;
}

async function teamNames(svc: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return map;
  const { data } = await svc.from('teams').select('id,name').in('id', unique);
  for (const t of (data ?? []) as { id: string; name: string }[]) map.set(t.id, t.name);
  return map;
}

function toCal(b: NativeBookingRow, names: Map<string, string>, withPhone: boolean): CalBooking {
  const walkIn = b.source === 'owner';
  return {
    id: b.id,
    spaceId: b.space_id,
    unitNo: b.unit_no,
    startsAt: b.starts_at!,
    endsAt: b.ends_at!,
    status: (['requested', 'confirmed', 'declined', 'cancelled'].includes(b.status) ? b.status : 'cancelled') as CalBooking['status'],
    paid: false,
    awaitingPayment: false,
    who: b.guest_name ?? (walkIn ? 'Guest' : (names.get(b.requester_id) ?? 'Player')),
    phone: withPhone ? b.guest_phone : null,
    code: null,
    source: walkIn ? 'walk_in' : 'chabuka',
    groupId: b.group_id,
    teamId: b.team_id,
    matchId: b.match_id,
    fixtureId: b.fixture_id,
    note: b.note,
    amount: b.pay_at_venue_amount == null ? null : Number(b.pay_at_venue_amount),
    currency: b.currency,
    checkedIn: !!b.checked_in_at,
    sessionName: b.session_name ?? null,
    purpose: b.purpose ?? null,
    players: b.players ?? 1,
  };
}

const zoneOf = (venue: VenueRow) => zoneOr(venue.time_zone);

function rangeIso(from: string, days: number, zone: string): { fromIso: string; toIso: string } {
  return { fromIso: venueInstant(from, '00:00', zone).toISOString(), toIso: venueInstant(addDaysYmd(from, days), '00:00', zone).toISOString() };
}

// --- Public reads (both homes) -------------------------------------------------------------

export async function listSpaces(svc: SupabaseClient, venueId: string, deps: Deps = {}) {
  const venue = await loadVenueRow(svc, venueId);
  if (isLinked(venue)) {
    const data = await wa(svc, venue, '/spaces', { method: 'GET' }, deps);
    const v = (data['venue'] ?? {}) as { operatingHours?: WeeklyHours | null; bookingPage?: string | null };
    const spaces = (Array.isArray(data['spaces']) ? (data['spaces'] as WaSpace[]) : []).map((s) => fromWaSpace(s, venue));
    return { linked: true, timeZone: zoneOf(venue), hours: v.operatingHours ?? {}, bookingPage: v.bookingPage ?? null, spaces };
  }
  return { linked: false, timeZone: zoneOf(venue), hours: venue.opening_hours ?? {}, bookingPage: null, spaces: await nativeSpaces(svc, venue.id) };
}

export interface AvailabilityView {
  date: string;
  closed: boolean;
  bookingMode: 'request' | 'instant';
  price: number | null;
  currency: string | null;
  linked: boolean;
  slots: SpaceSlot[];
  /** Tee sheets: price is per player and slots' unitsFree are spots left. */
  tee?: TeeConfig;
  /** Slot types: each slot carries its own type, length and price. */
  typed?: boolean;
  minNoticeMin?: number;
  maxDaysAhead?: number | null;
}

async function nativeAvailability(svc: SupabaseClient, venue: VenueRow, space: SpaceView, date: string, now: Date): Promise<AvailabilityView> {
  const window = openWindowFor(date, venue.opening_hours);
  const { fromIso, toIso } = rangeIso(date, 1, zoneOf(venue));
  if (isTee(space)) {
    const rows = (await nativeBookings(svc, venue.id, fromIso, toIso)).filter((b) => b.space_id === space.id && b.status === 'confirmed');
    const closures = (await nativeClosures(svc, venue.id, fromIso, toIso)).filter((c) => !c.space_id || c.space_id === space.id);
    return {
      date,
      closed: window === null,
      bookingMode: 'request',
      price: space.tee.pricePerPlayer ?? null,
      currency: space.currency ?? currencyFor(venue.country_code),
      linked: false,
      tee: space.tee,
      slots: teeSlots({
        timeZone: zoneOf(venue),
        date,
        window,
        tee: space.tee,
        bookings: rows.map((b) => ({ startsAt: b.starts_at!, players: b.players ?? 1 })),
        closures: closures.map((c) => ({ startsAt: c.starts_at, endsAt: c.ends_at })),
        now,
      }),
    };
  }
  const units = unitIdsFor(space.unit_count);
  const rows = (await nativeBookings(svc, venue.id, fromIso, toIso)).filter((b) => b.space_id === space.id && b.status === 'confirmed');
  const bookings: UnitBooking[] = [];
  for (const b of rows) {
    // A confirmed booking always has a unit; older rows without one block unit 1.
    bookings.push({ unitId: String(b.unit_no ?? 1), startsAt: b.starts_at!, endsAt: b.ends_at! });
  }
  const closures = await nativeClosures(svc, venue.id, fromIso, toIso);
  const view = {
    date,
    closed: window === null,
    bookingMode: 'request' as const,
    price: space.hourly_price,
    currency: space.currency,
    linked: false,
    minNoticeMin: space.min_notice_min,
    maxDaysAhead: space.max_days_ahead,
  };
  if (space.sessions.length) {
    const mine = closures.filter((c) => !c.space_id || c.space_id === space.id).map((c) => ({ startsAt: c.starts_at, endsAt: c.ends_at, reason: c.reason }));
    const all = daySlots({ date, window, types: space.sessions, unitIds: units, bookings, closures: mine, now, minNoticeMin: space.min_notice_min, maxDaysAhead: space.max_days_ahead, timeZone: zoneOf(venue) });
    return { ...view, typed: true, price: null, slots: openSlots(all) };
  }
  bookings.push(...closuresAsBookings(closures, space.id, units));
  // Too far ahead offers nothing; short notice is the same rule as "already passed", just later.
  const soonest = new Date(now.getTime() + space.min_notice_min * 60_000);
  return { ...view, slots: beyondDaysAhead(date, space.max_days_ahead, now, zoneOf(venue)) ? [] : computeSpaceSlots({ date, window, unitIds: units, bookings, now: soonest, timeZone: zoneOf(venue) }) };
}

export async function getAvailability(svc: SupabaseClient, venueId: string, spaceId: string, date: string, deps: Deps = {}): Promise<AvailabilityView> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ActionError(400, 'Choose a date.');
  const venue = await loadVenueRow(svc, venueId);
  if (venue.status !== 'approved') throw new ActionError(409, 'This venue is not open for bookings yet.');
  if (isLinked(venue)) {
    const data = await wa(svc, venue, `/availability?typeId=${encodeURIComponent(spaceId)}&date=${date}`, { method: 'GET' }, deps);
    return {
      date,
      closed: data['closed'] === true,
      bookingMode: data['bookingMode'] === 'instant' ? 'instant' : 'request',
      price: data['typed'] !== true && typeof data['basePrice'] === 'number' ? (data['basePrice'] as number) : null,
      currency: typeof data['currency'] === 'string' ? (data['currency'] as string) : null,
      linked: true,
      typed: data['typed'] === true,
      minNoticeMin: Number(data['minNoticeMinutes'] ?? 0),
      maxDaysAhead: typeof data['maxDaysAhead'] === 'number' ? (data['maxDaysAhead'] as number) : null,
      slots: Array.isArray(data['slots']) ? (data['slots'] as SpaceSlot[]) : [],
    };
  }
  const space = (await nativeSpaces(svc, venue.id)).find((s) => s.id === spaceId);
  if (!space) throw new ActionError(404, 'That space is not available.');
  return nativeAvailability(svc, venue, space, date, deps.now ?? new Date());
}

// --- Owner reads ------------------------------------------------------------------------

export interface CalendarView {
  timeZone?: string;
  linked: boolean;
  hours: WeeklyHours;
  spaces: SpaceView[];
  closures: ClosureView[];
  bookings: CalBooking[];
  teams: Record<string, string>;
}

export async function getCalendar(svc: SupabaseClient, userId: string, venueId: string, from: string, days: number, deps: Deps = {}): Promise<CalendarView> {
  const venue = await requireVenueManager(svc, venueId, userId);
  return readCalendar(svc, venue, from, days, deps);
}

/** A venue's spaces, hours, closures and bookings, with names. Callers must check who is asking before passing any of it on. */
export async function readCalendar(svc: SupabaseClient, venue: VenueRow, from: string, days: number, deps: Deps = {}): Promise<CalendarView> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new ActionError(400, 'Choose a start date.');
  const span = Math.min(Math.max(1, days), 31);
  if (isLinked(venue)) {
    const data = await wa(svc, venue, `/calendar?from=${from}&days=${span}`, { method: 'GET' }, deps);
    const bookings = (Array.isArray(data['bookings']) ? (data['bookings'] as WaBooking[]) : []).map(fromWaBooking);
    const closures = (Array.isArray(data['closures']) ? (data['closures'] as { id: string; typeId?: string | null; startsAt: string; endsAt: string; reason?: string | null }[]) : []).map(
      (c) => ({ id: c.id, space_id: c.typeId ?? null, starts_at: c.startsAt, ends_at: c.endsAt, reason: c.reason ?? null }),
    );
    const teams = await teamNames(svc, bookings.map((b) => b.teamId ?? ''));
    return {
      linked: true,
      timeZone: zoneOf(venue),
      hours: (data['hours'] ?? {}) as WeeklyHours,
      spaces: (Array.isArray(data['spaces']) ? (data['spaces'] as WaSpace[]) : []).map((s) => fromWaSpace(s, venue)),
      closures,
      bookings,
      teams: Object.fromEntries(teams),
    };
  }
  const { fromIso, toIso } = rangeIso(from, span, zoneOf(venue));
  const rows = await nativeBookings(svc, venue.id, fromIso, toIso);
  const names = await namesFor(svc, rows.map((r) => r.requester_id));
  const teams = await teamNames(svc, rows.map((r) => r.team_id ?? ''));
  return {
    linked: false,
    timeZone: zoneOf(venue),
    hours: venue.opening_hours ?? {},
    spaces: await nativeSpaces(svc, venue.id, true),
    closures: await nativeClosures(svc, venue.id, fromIso, toIso),
    bookings: rows.map((r) => toCal(r, names, true)),
    teams: Object.fromEntries(teams),
  };
}

// A linked venue's calendar is a call to WaitApp; someone browsing a month must not repeat it for every tap. Anything we
// send to WaitApp clears it, so a booking shows at once.
const calendarCache = new Map<string, { at: number; view: Promise<CalendarView> }>();
const CALENDAR_FRESH_MS = 20_000;

export function cachedCalendar(svc: SupabaseClient, venue: VenueRow, from: string, days: number, deps: Deps = {}): Promise<CalendarView> {
  if (!isLinked(venue) || deps.fetch) return readCalendar(svc, venue, from, days, deps);
  const key = `${venue.id}:${from}:${days}`;
  const hit = calendarCache.get(key);
  if (hit && Date.now() - hit.at < CALENDAR_FRESH_MS) return hit.view;
  if (calendarCache.size > 500) calendarCache.clear();
  const view = readCalendar(svc, venue, from, days, deps);
  calendarCache.set(key, { at: Date.now(), view });
  view.catch(() => calendarCache.delete(key));
  return view;
}

export interface RequestCard {
  key: string;
  groupId: string | null;
  bookingIds: string[];
  who: string;
  team: string | null;
  spaceId: string | null;
  spaceName: string;
  weekday: number;
  start: string;
  end: string;
  dates: string[];
  clashes: string[]; // dates that clash with a confirmed booking or closure
  note: string | null;
  matchId: string | null;
  fixtureId: string | null;
  source: CalBooking['source'];
  sessionName: string | null;
  purpose: CalBooking['purpose'];
}

/** Everything the request list is worked out from. A request shows however far ahead it is. */
async function requestsBook(svc: SupabaseClient, venue: VenueRow, now: Date, deps: Deps) {
  if (!isLinked(venue)) {
    const nowIso = now.toISOString();
    const far = '9999-12-31T00:00:00.000Z';
    const data = await allRows<NativeBookingRow>((a, b) => svc.from('bookings').select('*').eq('venue_id', venue.id).in('status', LIVE).gt('ends_at', nowIso).order('id').range(a, b));
    const rows = data.filter((b) => b.space_id && b.starts_at && b.ends_at);
    const names = await namesFor(svc, rows.map((r) => r.requester_id));
    return {
      cal: { spaces: await nativeSpaces(svc, venue.id, true) },
      all: rows.map((r) => toCal(r, names, true)),
      closures: await nativeClosures(svc, venue.id, nowIso, far),
      teams: Object.fromEntries(await teamNames(svc, rows.map((r) => r.team_id ?? ''))),
    };
  }
  // WaitApp answers 31 days at a time: the next two windows, and any later one holding a request made from here.
  const from = venueYmd(now, zoneOf(venue));
  const cal = await readCalendar(svc, venue, from, 31, deps);
  const starts = new Set([addDaysYmd(from, 31)]);
  const { data: waiting } = await svc.from('waitapp_bookings').select('starts_at').eq('venue_id', venue.id).eq('status', 'pending').gt('starts_at', venueInstant(addDaysYmd(from, 62), '00:00', zoneOf(venue)).toISOString());
  for (const w of (waiting ?? []) as { starts_at: string }[]) {
    const days = Math.round((Date.parse(`${venueYmd(w.starts_at, zoneOf(venue))}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
    starts.add(addDaysYmd(from, Math.floor(days / 31) * 31));
  }
  const more = await Promise.all([...starts].slice(0, 12).map((d) => readCalendar(svc, venue, d, 31, deps).catch(() => null)));
  const views = [cal, ...more.filter((v): v is CalendarView => !!v)];
  return {
    cal,
    all: views.flatMap((v) => v.bookings),
    closures: views.flatMap((v) => v.closures),
    teams: Object.assign({}, ...views.map((v) => v.teams)) as Record<string, string>,
  };
}

/** Waiting requests from now on, block bookings folded into one card, with clashes flagged. */
export async function getRequests(svc: SupabaseClient, userId: string, venueId: string, deps: Deps = {}): Promise<RequestCard[]> {
  const now = deps.now ?? new Date();
  const venue = await requireVenueManager(svc, venueId, userId);
  const zone = zoneOf(venue);
  const { cal, all, closures, teams } = await requestsBook(svc, venue, now, deps);
  const spaceName = new Map(cal.spaces.map((s) => [s.id, s.name]));
  const unitsOf = new Map(cal.spaces.map((s) => [s.id, s.unit_count]));
  const waiting = all.filter((b) => b.status === 'requested' && new Date(b.endsAt).getTime() > now.getTime());
  const groups = new Map<string, CalBooking[]>();
  for (const b of waiting) {
    const key = b.groupId ?? b.id;
    groups.set(key, [...(groups.get(key) ?? []), b]);
  }
  const cards: RequestCard[] = [];
  for (const [key, list] of groups) {
    list.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    const first = list[0]!;
    const clashes: string[] = [];
    for (const b of list) {
      const confirmed = all.filter((x) => x.status === 'confirmed' && x.spaceId === b.spaceId && overlaps(x.startsAt, x.endsAt, b.startsAt, b.endsAt)).length;
      const closed = closures.some((c) => (!c.space_id || c.space_id === b.spaceId) && overlaps(c.starts_at, c.ends_at, b.startsAt, b.endsAt));
      if (closed || confirmed >= (unitsOf.get(b.spaceId ?? '') ?? 1)) clashes.push(venueYmd(b.startsAt, zone));
    }
    cards.push({
      key,
      groupId: first.groupId,
      bookingIds: list.map((b) => b.id),
      who: first.who,
      team: first.teamId ? (teams[first.teamId] ?? null) : null,
      spaceId: first.spaceId,
      spaceName: spaceName.get(first.spaceId ?? '') ?? 'Space',
      weekday: new Date(venueInstant(venueYmd(first.startsAt, zone), '00:00', zone).getTime() + 12 * 3_600_000).getUTCDay(),
      start: venueTime(first.startsAt, zone),
      end: venueTime(first.endsAt, zone),
      dates: list.map((b) => venueYmd(b.startsAt, zone)),
      clashes,
      note: first.note,
      matchId: first.matchId,
      fixtureId: first.fixtureId,
      source: first.source,
      sessionName: first.sessionName,
      purpose: first.purpose,
    });
  }
  return cards.sort((a, b) => (a.dates[0] ?? '').localeCompare(b.dates[0] ?? ''));
}

export async function getToday(svc: SupabaseClient, userId: string, venueId: string, deps: Deps = {}) {
  const zone = zoneOf(await loadVenueRow(svc, venueId));
  const today = venueYmd(deps.now ?? new Date(), zone);
  const cal = await getCalendar(svc, userId, venueId, today, 1, deps);
  return {
    date: today,
    timeZone: zone,
    linked: cal.linked,
    spaces: cal.spaces,
    bookings: cal.bookings.filter((b) => b.status === 'confirmed').sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
    teams: cal.teams,
  };
}

export async function getStats(svc: SupabaseClient, userId: string, venueId: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const zone = zoneOf(await loadVenueRow(svc, venueId));
  const today = venueYmd(now, zone);
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  const weekStart = addDaysYmd(today, -((dow + 6) % 7)); // Monday
  const cal = await getCalendar(svc, userId, venueId, addDaysYmd(weekStart, -21), 28, deps);
  const hoursOf = (b: CalBooking) => (new Date(b.endsAt).getTime() - new Date(b.startsAt).getTime()) / 3_600_000;
  const inWeek = (b: CalBooking, start: string) => {
    const d = venueYmd(b.startsAt, zone);
    return d >= start && d < addDaysYmd(start, 7);
  };
  const confirmed = cal.bookings.filter((b) => b.status === 'confirmed');
  const thisWeek = confirmed.filter((b) => inWeek(b, weekStart)).reduce((n, b) => n + hoursOf(b), 0);
  const lastWeek = confirmed.filter((b) => inWeek(b, addDaysYmd(weekStart, -7))).reduce((n, b) => n + hoursOf(b), 0);
  // Open hours this week across all units, for a fill rate.
  let openHours = 0;
  for (let i = 0; i < 7; i += 1) {
    const w = openWindowFor(addDaysYmd(weekStart, i), cal.hours);
    if (!w) continue;
    const perUnit = (w.close - w.open) / 60;
    for (const s of cal.spaces.filter((x) => x.active)) openHours += perUnit * s.unit_count;
  }
  const byHour = new Map<string, number>();
  for (const b of confirmed) {
    const h = venueTime(b.startsAt, zone);
    byHour.set(h, (byHour.get(h) ?? 0) + 1);
  }
  const busiest = [...byHour.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([hour, count]) => ({ hour, count }));
  const waiting = cal.bookings.filter((b) => b.status === 'requested' && new Date(b.startsAt) > now).length;
  return { weekStart, thisWeekHours: thisWeek, lastWeekHours: lastWeek, openHours, fillRate: openHours > 0 ? thisWeek / openHours : 0, waiting, busiest };
}

// --- Setup: spaces, hours, closures ------------------------------------------------------------

export async function upsertSpace(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = upsertSpaceSchema.parse(raw);
  const venue = await requireVenueManager(svc, input.venueId, userId);
  if (input.bookingKind === 'tee') {
    if (!input.tee) throw new ActionError(400, 'Set the tee interval, players per tee time and price.');
    if (isLinked(venue)) throw new ActionError(409, 'Tee times stay on Chabuka for now. Unlink WaitApp to sell tee times, or keep this venue hourly.');
  }
  if (input.bookingKind === 'tee' && input.sessions?.length) throw new ActionError(400, 'Tee sheets do not use slot types.');
  const rules = {
    ...(input.sessions !== undefined ? { sessions: input.sessions } : {}),
    ...(input.minNoticeMin !== undefined ? { minNoticeMinutes: input.minNoticeMin } : {}),
    ...(input.maxDaysAhead !== undefined ? { maxDaysAhead: input.maxDaysAhead } : {}),
  };
  if (isLinked(venue)) {
    const data = await wa(
      svc,
      venue,
      '/spaces',
      {
        method: 'PUT',
        body: {
          ...(input.spaceId ? { id: input.spaceId } : {}),
          ...rules,
          name: input.name,
          description: [input.surface, input.sizeNote].filter(Boolean).join(', ') || null,
          unitCount: input.unitCount,
          basePrice: input.hourlyPrice ?? 0,
          ...(input.currency ? { currency: input.currency } : {}),
          bookingMode: input.bookingMode,
          images: input.photos,
          isActive: input.active,
        },
      },
      deps,
    );
    return { state: 'saved', spaceId: String(data['id'] ?? input.spaceId ?? '') };
  }
  if (input.bookingMode === 'instant') {
    throw new ActionError(400, 'Instant booking needs payment up front. Link your WaitApp account to use it.');
  }
  // Charging for a slot type needs the currency even when the hourly price is empty.
  const priced = (input.hourlyPrice ?? 0) > 0 || !!input.sessions?.some((t) => (t.price ?? 0) > 0);
  const row = {
    venue_id: venue.id,
    name: input.name,
    ...(input.sessions !== undefined ? { sessions: input.sessions } : {}),
    ...(input.minNoticeMin !== undefined ? { min_notice_min: input.minNoticeMin } : {}),
    ...(input.maxDaysAhead !== undefined ? { max_days_ahead: input.maxDaysAhead } : {}),
    sports: input.sports,
    surface: input.surface || null,
    size_note: input.sizeNote || null,
    unit_count: input.unitCount,
    hourly_price: input.hourlyPrice ?? null,
    currency: priced ? (input.currency ?? currencyFor(venue.country_code)) : null,
    booking_mode: 'request',
    photos: input.photos,
    active: input.active,
    booking_kind: input.bookingKind,
    tee: input.bookingKind === 'tee' ? input.tee : null,
    ...(input.bookingKind === 'tee' ? { currency: input.tee?.pricePerPlayer ? (input.currency ?? currencyFor(venue.country_code)) : null, hourly_price: null } : {}),
    updated_at: new Date().toISOString(),
  };
  if (input.spaceId) {
    const { data: existing } = await svc.from('venue_spaces').select('id,venue_id').eq('id', input.spaceId).maybeSingle();
    if (!existing || (existing as { venue_id: string }).venue_id !== venue.id) throw new ActionError(404, 'Space not found.');
    const moved = input.bookingKind === 'tee' ? [] : await refit(svc, input.spaceId, input.unitCount, deps.now ?? new Date());
    const { error } = await svc.from('venue_spaces').update(row).eq('id', input.spaceId);
    if (error) throw new ActionError(500, 'Could not save the space.');
    for (const m of moved) {
      const { error: moveError } = await svc.from('bookings').update({ unit_no: m.unit }).eq('id', m.id);
      if (moveError) throw new ActionError(500, 'Saved, but a booking could not be moved to another unit. Save again.');
    }
    return { state: 'saved', spaceId: input.spaceId };
  }
  const { data: count } = await svc.from('venue_spaces').select('id').eq('venue_id', venue.id);
  const { data, error } = await svc
    .from('venue_spaces')
    .insert({ ...row, sort: ((count ?? []) as unknown[]).length })
    .select('id')
    .single();
  if (error) throw new ActionError(500, 'Could not add the space.');
  return { state: 'created', spaceId: (data as { id: string }).id };
}

/**
 * With fewer units, every confirmed booking ahead still needs one. Returns the bookings that move to another unit, or
 * refuses when more are booked at once than there would be units.
 */
async function refit(svc: SupabaseClient, spaceId: string, units: number, now: Date): Promise<{ id: string; unit: number }[]> {
  const data = await allRows<{ id: string; unit_no: number | null; starts_at: string; ends_at: string }>((a, b) =>
    svc.from('bookings').select('id,unit_no,starts_at,ends_at').eq('space_id', spaceId).eq('status', 'confirmed').gt('ends_at', now.toISOString()).order('id').range(a, b));
  const rows = data.sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  if (!rows.some((r) => (r.unit_no ?? 1) > units)) return [];
  const freeAt = Array.from({ length: units }, () => 0);
  const moved: { id: string; unit: number }[] = [];
  for (const r of rows) {
    const from = Date.parse(r.starts_at);
    const own = (r.unit_no ?? 1) - 1;
    const at = own < units && freeAt[own]! <= from ? own : freeAt.findIndex((t) => t <= from);
    if (at < 0) throw new ActionError(409, `More than ${units} ${units === 1 ? 'booking is' : 'bookings are'} confirmed for the same time ahead. Cancel the extra ones first, or keep more units.`);
    freeAt[at] = Date.parse(r.ends_at);
    if (at !== own) moved.push({ id: r.id, unit: at + 1 });
  }
  return moved;
}

export async function deleteSpace(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = deleteSpaceSchema.parse(raw);
  const venue = await requireVenueManager(svc, input.venueId, userId);
  if (isLinked(venue)) {
    // WaitApp never deletes a space with history: it is switched off instead.
    await wa(svc, venue, '/spaces', { method: 'PUT', body: { id: input.spaceId, isActive: false } }, deps);
    return { state: 'hidden' };
  }
  const now = (deps.now ?? new Date()).toISOString();
  const { data: future } = await svc.from('bookings').select('id,status').eq('space_id', input.spaceId).gt('ends_at', now);
  if (((future ?? []) as { status: string }[]).some((b) => LIVE.includes(b.status))) {
    throw new ActionError(409, 'This space has upcoming bookings. Cancel them or switch the space off instead.');
  }
  const { error } = await svc.from('venue_spaces').delete().eq('id', input.spaceId).eq('venue_id', venue.id);
  if (error) throw new ActionError(500, 'Could not delete the space.');
  return { state: 'deleted' };
}

export async function setHours(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = setHoursSchema.parse(raw);
  const venue = await requireVenueManager(svc, input.venueId, userId);
  for (const [day, h] of Object.entries(input.hours)) {
    if (!h || h.closed) continue;
    const [oh, om] = h.open.split(':').map(Number) as [number, number];
    const [ch, cm] = h.close.split(':').map(Number) as [number, number];
    const close = ch * 60 + cm === 0 ? 1440 : ch * 60 + cm;
    if (close <= oh * 60 + om) throw new ActionError(400, `Closing time on ${day} must be after opening time.`);
  }
  if (isLinked(venue)) {
    await wa(svc, venue, '/hours', { method: 'PUT', body: { operatingHours: input.hours } }, deps);
  }
  // Native keeps its own copy too, so unlinking later starts from the latest hours.
  const { error } = await svc.from('venues').update({ opening_hours: input.hours }).eq('id', venue.id);
  if (error) throw new ActionError(500, 'Could not save the opening hours.');
  return { state: 'saved' };
}

export async function addClosure(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = addClosureSchema.parse(raw);
  const venue = await requireVenueManager(svc, input.venueId, userId);
  if (isLinked(venue)) {
    const data = await wa(
      svc,
      venue,
      '/closures',
      {
        method: 'POST',
        body: { typeId: input.spaceId ?? null, startsAt: input.startsAt, endsAt: input.endsAt, reason: input.reason, cancelBookings: input.cancelBookings },
      },
      deps,
    );
    return { state: 'closed', closureId: String(data['id'] ?? ''), cancelled: Number(data['cancelled'] ?? 0) };
  }
  if (input.spaceId) {
    const { data: s } = await svc.from('venue_spaces').select('id,venue_id').eq('id', input.spaceId).maybeSingle();
    if (!s || (s as { venue_id: string }).venue_id !== venue.id) throw new ActionError(404, 'Space not found.');
  }
  return change(async () => {
  const spaces = input.spaceId ? [input.spaceId] : (await nativeSpaces(svc, venue.id, true)).map((s) => s.id);
  // Counted as a change to each space it closes, so nobody confirms a booking into it at the same moment.
  const checks = await Promise.all(spaces.map(async (id) => ({ table: 'venue_spaces', id, version: await versionOf(svc, 'venue_spaces', id), touch: true })));
  const hit = (await nativeBookings(svc, venue.id, input.startsAt, input.endsAt)).filter(
    (b) => LIVE.includes(b.status) && (!input.spaceId || b.space_id === input.spaceId),
  );
  if (hit.length > 0 && !input.cancelBookings) {
    throw new ActionError(
      409,
      `${hit.length} booking${hit.length === 1 ? ' falls' : 's fall'} inside this closure. Choose to cancel them (the players are told why), or pick other times.`,
    );
  }
  const id = crypto.randomUUID();
  const off = await cancelWork(svc, hit, `Closed: ${input.reason}`, true, venue);
  await commit(svc, {
    checks,
    event: { entity: 'venues', entity_id: venue.id, type: 'closure', actor_id: userId, data: { closureId: id, ...notes(userId, off.told) } },
    writes: [
      { op: 'insert', table: 'venue_closures', row: { id, venue_id: venue.id, space_id: input.spaceId ?? null, starts_at: input.startsAt, ends_at: input.endsAt, reason: input.reason, created_by: userId } },
      ...off.writes,
    ],
  });
  return { state: 'closed', closureId: id, cancelled: hit.length };
  });
}

export async function removeClosure(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = removeClosureSchema.parse(raw);
  const venue = await requireVenueManager(svc, input.venueId, userId);
  if (isLinked(venue)) {
    await wa(svc, venue, `/closures?id=${encodeURIComponent(input.closureId)}`, { method: 'DELETE' }, deps);
    return { state: 'removed' };
  }
  const { error } = await svc.from('venue_closures').delete().eq('id', input.closureId).eq('venue_id', venue.id);
  if (error) throw new ActionError(500, 'Could not remove the closure.');
  return { state: 'removed' };
}

// --- Bookings --------------------------------------------------------------------------

function windowFor(date: string, startTime: string, hours: number, zone: string): { startsAt: string; endsAt: string } {
  const startsAt = venueInstant(date, startTime, zone).toISOString();
  return { startsAt, endsAt: new Date(new Date(startsAt).getTime() + hours * 3_600_000).toISOString() };
}

/** The offered slot a request names: a start time and, on slot-type spaces, which type. */
function slotFor(av: AvailabilityView, startTime: string, sessionId?: string): SpaceSlot | undefined {
  return av.slots.find((s) => s.start === startTime && (!av.typed || s.sessionId === sessionId));
}

function fits(av: AvailabilityView, startTime: string, hours: number, players = 1, sessionId?: string, count = 1): boolean {
  if (av.closed) return false;
  if (av.typed) return slotRun(av.slots, slotFor(av, startTime, sessionId)?.sessionId, startTime, count).length === count;
  const slot = av.slots.find((s) => s.start === startTime);
  if (!slot) return false;
  return av.tee ? slot.unitsFree >= players : slot.maxHours >= hours;
}

const hhmm = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Why a single requested time can't be booked, in words a player can act on (not just "no longer free"). */
function whyNotFree(av: AvailabilityView, venue: VenueRow, date: string, startTime: string, hours: number, now: Date): string {
  if (av.closed) return 'The venue is closed that day. Pick another day.';
  if (venueInstant(date, startTime, zoneOf(venue)).getTime() <= now.getTime()) return 'That time has already passed. Pick a later one.';
  if (beyondDaysAhead(date, av.maxDaysAhead, new Date(), zoneOf(venue))) return `This venue takes bookings up to ${av.maxDaysAhead} days ahead.`;
  const notice = av.minNoticeMin ?? 0;
  if (notice > 0 && venueInstant(date, startTime, zoneOf(venue)).getTime() < Date.now() + notice * 60_000) {
    const need = notice >= 60 && notice % 60 === 0 ? `${notice / 60} ${notice === 60 ? 'hour' : 'hours'}` : `${notice} minutes`;
    return `This venue needs ${need} notice. Pick a later time.`;
  }
  if (av.typed) return 'That slot is no longer free. Pick another time.';
  const window = venue.opening_hours && !isLinked(venue) ? openWindowFor(date, venue.opening_hours) : null;
  const [h, m] = startTime.split(':').map(Number);
  const start = (h ?? 0) * 60 + (m ?? 0);
  if (window && (start < window.open || start >= window.close)) return `The venue is open ${hhmm(window.open)} to ${hhmm(window.close)} that day.`;
  if (window && !av.tee && start + hours * 60 > window.close) return `The venue closes at ${hhmm(window.close)}, so the latest a ${hours}-hour booking can start is ${hhmm(window.close - hours * 60)}.`;
  const slot = av.slots.find((s) => s.start === startTime);
  if (slot && av.tee && slot.unitsFree > 0) return `Only ${slot.unitsFree} ${slot.unitsFree === 1 ? 'place is' : 'places are'} left at that tee time.`;
  if (slot && !av.tee && slot.maxHours > 0) return `Only ${slot.maxHours} ${slot.maxHours === 1 ? 'hour is' : 'hours are'} free from ${startTime}.`;
  return 'That time is already taken. Pick another time.';
}

/** A tee time is one interval long; anything else runs for its hours. */
function teeWindow(date: string, startTime: string, tee: TeeConfig, zone: string): { startsAt: string; endsAt: string } {
  const startsAt = venueInstant(date, startTime, zone).toISOString();
  return { startsAt, endsAt: new Date(new Date(startsAt).getTime() + tee.intervalMin * 60_000).toISOString() };
}

/** Golfers already confirmed at this tee time (excluding one booking being re-checked). */
async function teePlayersAt(svc: SupabaseClient, venue: VenueRow, spaceId: string, startsAt: string, endsAt: string, ignoreId?: string): Promise<number> {
  const rows = (await nativeBookings(svc, venue.id, startsAt, endsAt)).filter(
    (b) => b.space_id === spaceId && b.status === 'confirmed' && b.id !== ignoreId && new Date(b.starts_at!).getTime() === new Date(startsAt).getTime(),
  );
  return rows.reduce((n, b) => n + (b.players ?? 1), 0);
}

export async function walkInBooking(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = walkInBookingSchema.parse(raw);
  const venue = await requireVenueManager(svc, input.venueId, userId);
  if (isLinked(venue)) {
    const data = await wa(
      svc,
      venue,
      '/bookings/walk-in',
      {
        method: 'POST',
        body: {
          typeId: input.spaceId,
          date: input.date,
          startTime: input.startTime,
          hours: input.hours,
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          customerName: input.guestName,
          ...(input.guestPhone ? { customerPhone: input.guestPhone } : {}),
          ...(input.note ? { note: input.note } : {}),
        },
      },
      deps,
    );
    return { state: 'confirmed', bookingId: String(data['reservationId'] ?? ''), code: data['bookingCode'] ?? null };
  }
  return change(async () => {
  const version = await versionOf(svc, 'venue_spaces', input.spaceId);
  const space = (await nativeSpaces(svc, venue.id, true)).find((s) => s.id === input.spaceId);
  if (!space) throw new ActionError(404, 'Space not found.');
  const id = crypto.randomUUID();
  // Finding a free unit and taking it are one step: two phones at the front desk can't both get the last one.
  const save = (row: Record<string, unknown>) =>
    commit(svc, {
      checks: [{ table: 'venue_spaces', id: space.id, version, touch: true }],
      event: { entity: 'bookings', entity_id: id, type: 'walk_in', actor_id: userId },
      writes: [{ op: 'insert', table: 'bookings', row: { id, ...row } }],
    });
  if (isTee(space)) {
    const players = input.players ?? 1;
    const { startsAt, endsAt } = teeWindow(input.date, input.startTime, space.tee, zoneOf(venue));
    const av = await nativeAvailability(svc, venue, space, input.date, deps.now ?? new Date());
    if (!fits(av, input.startTime, 0, players)) throw new ActionError(409, 'That tee time is full, closed or not on the tee sheet.');
    const price = space.tee.pricePerPlayer ? space.tee.pricePerPlayer * players : null;
    await save({
        venue_id: venue.id, space_id: space.id, unit_no: 1, starts_at: startsAt, ends_at: endsAt, requested_starts_at: startsAt,
        requester_id: userId, status: 'confirmed', source: 'owner', guest_name: input.guestName, guest_phone: input.guestPhone || null,
        note: input.note || null, players, pay_at_venue_amount: price, currency: price ? (space.currency ?? currencyFor(venue.country_code)) : null,
        decided_by: userId, decided_at: new Date().toISOString(),
      });
    return { state: 'confirmed', bookingId: id, unit: 1 };
  }
  // The venue books its own space at the time it chooses; the slot type sets the length and price.
  const type = space.sessions.length ? space.sessions.find((t) => t.id === input.sessionId) : undefined;
  if (space.sessions.length && !type) throw new ActionError(400, 'Choose what is being booked.');
  const { startsAt, endsAt } = windowFor(input.date, input.startTime, type ? type.minutes / 60 : input.hours, zoneOf(venue));
  const price = type ? type.price : space.hourly_price != null ? space.hourly_price * input.hours : null;
  const unit = await freeUnitNative(svc, venue, space, startsAt, endsAt);
  if (!unit) throw new ActionError(409, 'Every unit of this space is taken or closed at that time.');
  await save({
      venue_id: venue.id,
      space_id: space.id,
      unit_no: Number(unit),
      starts_at: startsAt,
      ends_at: endsAt,
      requested_starts_at: startsAt,
      requester_id: userId,
      status: 'confirmed',
      source: 'owner',
      guest_name: input.guestName,
      guest_phone: input.guestPhone || null,
      note: input.note || null,
      pay_at_venue_amount: price,
      currency: space.currency,
      ...(type ? { session_name: type.name } : {}),
      decided_by: userId,
      decided_at: new Date().toISOString(),
    });
  return { state: 'confirmed', bookingId: id, unit: Number(unit) };
  });
}

/**
 * Bookings the venue already has: one day or many, under the name of whoever has it. A date that is taken or closed is
 * left out and said so; the rest are booked together. `dryRun` answers the same without saving.
 */
export async function holdBookings(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = holdBookingsSchema.parse(raw);
  const venue = await requireVenueManager(svc, input.venueId, userId);
  if (isLinked(venue)) throw new ActionError(409, 'This venue takes its bookings on WaitApp, so add them there.');
  const now = deps.now ?? new Date();
  const zone = zoneOf(venue);

  const lines = input.holds.map((hold) => ({
    hold,
    windows: holdDates(hold).map((date) => {
      const startsAt = venueInstant(date, hold.startTime, zone).toISOString();
      const [h, m] = hold.startTime.split(':').map(Number) as [number, number];
      const minutes = holdEndMinutes(hold.endTime) - (h * 60 + m);
      return { date, startsAt, endsAt: new Date(Date.parse(startsAt) + minutes * 60_000).toISOString() };
    }),
  }));
  const ahead = lines.flatMap((l) => l.windows).filter((w) => Date.parse(w.endsAt) > now.getTime());
  if (ahead.length > MAX_HOLD_BOOKINGS) throw new ActionError(400, `That is ${ahead.length} bookings at once. Add up to ${MAX_HOLD_BOOKINGS} at a time: send fewer lines or shorter repeats.`);
  const first = ahead.reduce((a, w) => (w.startsAt < a ? w.startsAt : a), ahead[0]?.startsAt ?? now.toISOString());
  const last = ahead.reduce((a, w) => (w.endsAt > a ? w.endsAt : a), first);

  return change(async () => {
    const spaces = await nativeSpaces(svc, venue.id, true);
    // Read first, so a booking made while this is being worked out sends it round again.
    const used = [...new Set(input.holds.map((h) => h.spaceId))].filter((id) => spaces.some((s) => s.id === id));
    const checks = await Promise.all(used.map(async (id) => ({ table: 'venue_spaces', id, version: await versionOf(svc, 'venue_spaces', id), touch: true })));
    const booked = (
      await allRows<NativeBookingRow>((a, b) => svc.from('bookings').select('*').eq('venue_id', venue.id).eq('status', 'confirmed').lt('starts_at', last).gt('ends_at', first).order('id').range(a, b))
    ).filter((b) => b.space_id && b.starts_at && b.ends_at);
    const closures = await nativeClosures(svc, venue.id, first, last);
    const bySpace = new Map<string, { startsAt: string; endsAt: string; unitId: string; owner: string | null }[]>();
    const takenIn = (spaceId: string) => {
      let list = bySpace.get(spaceId);
      if (!list) {
        list = booked
          .filter((b) => b.space_id === spaceId)
          .map((b) => ({ unitId: String(b.unit_no ?? 1), startsAt: b.starts_at!, endsAt: b.ends_at!, owner: b.source === 'owner' ? (b.guest_name ?? '').toLowerCase() : null }));
        bySpace.set(spaceId, list);
      }
      return list;
    };

    const writes: Write[] = [];
    const groups: Write[] = [];
    let firstId = '';
    const results = lines.map(({ hold, windows }, index): HoldResult => {
      const out: HoldResult = { index, dates: 0, taken: [], already: 0, past: 0 };
      const space = spaces.find((s) => s.id === hold.spaceId);
      if (!space) return { ...out, problem: 'That space is no longer there.' };
      if (isTee(space)) return { ...out, problem: 'Tee times are booked one at a time, from the calendar.' };
      const units = unitIdsFor(space.unit_count);
      const taken = takenIn(space.id);
      const closed = closuresAsBookings(closures, space.id, units);
      const rows: Record<string, unknown>[] = [];
      for (const w of windows) {
        if (Date.parse(w.endsAt) <= now.getTime()) {
          out.past += 1;
          continue;
        }
        // Sending the same list twice must not fill a second court with the same person.
        if (taken.some((t) => t.owner === hold.name.toLowerCase() && Date.parse(t.startsAt) === Date.parse(w.startsAt) && Date.parse(t.endsAt) === Date.parse(w.endsAt))) {
          out.already += 1;
          continue;
        }
        const unit = firstFreeUnit(units, [...taken, ...closed], w.startsAt, w.endsAt);
        if (!unit) {
          out.taken.push(w.date);
          continue;
        }
        taken.push({ unitId: unit, startsAt: w.startsAt, endsAt: w.endsAt, owner: hold.name.toLowerCase() });
        rows.push(holdRow(venue, space.id, userId, hold, w, Number(unit)));
      }
      out.dates = rows.length;
      if (rows.length === 0) return out;
      // One name for the whole run, so it can be ended in one go.
      const groupId = rows.length > 1 ? crypto.randomUUID() : null;
      if (groupId) {
        const weeks = Math.min(53, Math.max(1, Math.ceil((Date.parse(String(rows.at(-1)!['ends_at'])) - Date.parse(String(rows[0]!['starts_at']))) / (7 * 86_400_000))));
        groups.push({ op: 'insert', table: 'booking_groups', row: { id: groupId, venue_id: venue.id, requester_id: userId, weeks, note: hold.note || null } });
        for (const r of rows) r['group_id'] = groupId;
      }
      firstId ||= String(rows[0]!['id']);
      writes.push({ op: 'insert', table: 'bookings', rows });
      return out;
    });

    const made = results.reduce((n, r) => n + r.dates, 0);
    if (!input.dryRun && made > 0) {
      await commit(svc, { checks, event: { entity: 'bookings', entity_id: firstId, type: 'hold', actor_id: userId, data: { count: made } }, writes: [...groups, ...writes] });
    }
    return { state: input.dryRun ? 'checked' : 'saved', made, results };
  });
}

function holdRow(venue: VenueRow, spaceId: string, userId: string, hold: Hold, w: { startsAt: string; endsAt: string }, unit: number): Record<string, unknown> {
  return {
    id: crypto.randomUUID(),
    venue_id: venue.id,
    space_id: spaceId,
    unit_no: unit,
    starts_at: w.startsAt,
    ends_at: w.endsAt,
    requested_starts_at: w.startsAt,
    requester_id: userId,
    status: 'confirmed',
    source: 'owner',
    guest_name: hold.name,
    guest_phone: hold.phone || null,
    note: hold.note || null,
    decided_by: userId,
    decided_at: new Date().toISOString(),
  };
}

async function freeUnitNative(svc: SupabaseClient, venue: VenueRow, space: SpaceView, startsAt: string, endsAt: string, ignoreId?: string): Promise<string | null> {
  const units = unitIdsFor(space.unit_count);
  const rows = (await nativeBookings(svc, venue.id, startsAt, endsAt)).filter(
    (b) => b.space_id === space.id && b.status === 'confirmed' && b.id !== ignoreId,
  );
  const taken: UnitBooking[] = rows.map((b) => ({ unitId: String(b.unit_no ?? 1), startsAt: b.starts_at!, endsAt: b.ends_at! }));
  taken.push(...closuresAsBookings(await nativeClosures(svc, venue.id, startsAt, endsAt), space.id, units));
  return firstFreeUnit(units, taken, startsAt, endsAt);
}

async function checkLinks(svc: SupabaseClient, userId: string, input: { teamId?: string; matchId?: string; fixtureId?: string; competitionId?: string }) {
  if (input.competitionId) {
    const { data } = await svc.from('competitions').select('organiser_id,org_id,league_id,status').eq('id', input.competitionId).maybeSingle();
    if (!data) throw new ActionError(404, 'Competition not found.');
    if ((data as { status?: string }).status === 'cancelled') throw new ActionError(409, 'This event was cancelled, so it cannot book a venue.');
    const { isEventAdmin } = await import('./competitions.js');
    if (!(await isEventAdmin(svc, data as { organiser_id: string; org_id: string | null }, userId))) throw new ActionError(403, 'Only the event organisers can book the venue for it.');
  }
  if (input.teamId) {
    const { data } = await svc.from('team_members').select('user_id').eq('team_id', input.teamId).eq('user_id', userId).maybeSingle();
    if (!data) throw new ActionError(403, 'You can only book for a team you are in.');
  }
  if (input.matchId) {
    const { data } = await svc.from('matches').select('organiser_id').eq('id', input.matchId).maybeSingle();
    if (!data || (data as { organiser_id: string }).organiser_id !== userId) throw new ActionError(403, 'Only the game organiser can book a venue for it.');
  }
  if (input.fixtureId) {
    const { data } = await svc.from('fixtures').select('competition_id,home_team_id,away_team_id').eq('id', input.fixtureId).maybeSingle();
    const f = data as { competition_id: string; home_team_id: string | null; away_team_id: string | null } | null;
    if (!f) throw new ActionError(404, 'Fixture not found.');
    const { data: comp } = await svc.from('competitions').select('organiser_id,org_id,league_id,status').eq('id', f.competition_id).maybeSingle();
    if ((comp as { status?: string } | null)?.status === 'cancelled') throw new ActionError(409, 'This event was cancelled, so it cannot book a venue.');
    const { isEventAdmin } = await import('./competitions.js');
    let ok = !!comp && (await isEventAdmin(svc, comp as { organiser_id: string; org_id: string | null }, userId));
    if (!ok) {
      const teams = [f.home_team_id, f.away_team_id].filter((t): t is string => !!t);
      if (teams.length > 0) {
        const { data: m } = await svc.from('team_members').select('role').in('team_id', teams).eq('user_id', userId);
        ok = ((m ?? []) as { role: string }[]).some((r) => r.role === 'captain' || r.role === 'owner');
      }
    }
    if (!ok) throw new ActionError(403, 'Only the organiser or a captain can book a venue for this fixture.');
  }
}

/** Who a booking is for, checked before anything is sent. Null when it is only a booking. */
async function planFor(svc: SupabaseClient, userId: string, input: ReturnType<typeof requestSpaceSchema.parse>): Promise<{ purpose: 'team' | 'open' | 'private'; plan: BookingPlan | null } | null> {
  // A booking for a game or fixture that already exists says who it is for by that.
  if (!input.purpose || input.matchId || input.fixtureId || input.competitionId) return null;
  const g = input.game ?? {};
  const common = { ...(g.level ? { level: g.level } : {}), ...(g.title ? { title: g.title } : {}) };
  if (input.purpose === 'team') {
    if (!input.teamId) throw new ActionError(400, 'Choose the team.');
    // It messages everyone, so it is the owner's or a captain's to do.
    const { data } = await svc.from('team_members').select('role').eq('team_id', input.teamId).eq('user_id', userId).maybeSingle();
    const role = (data as { role: string } | null)?.role;
    if (role !== 'owner' && role !== 'captain') throw new ActionError(403, 'Only the team owner or a captain can book for the team.');
    const kind = g.kind ?? 'training';
    if (kind === 'match' && g.opponentTeamId) {
      if (g.opponentTeamId === input.teamId) throw new ActionError(400, 'A team cannot play itself.');
      const { data: teams } = await svc.from('teams').select('id,sport_id').in('id', [input.teamId, g.opponentTeamId]);
      const list = (teams ?? []) as { id: string; sport_id: string }[];
      if (list.length !== 2) throw new ActionError(404, 'That team was not found.');
      if (list[0]!.sport_id !== list[1]!.sport_id) throw new ActionError(409, 'That team plays a different sport.');
    }
    return { purpose: 'team', plan: { kind, teamId: input.teamId, ...(kind === 'match' && g.opponentTeamId ? { opponentTeamId: g.opponentTeamId } : {}), ...common } };
  }
  if (input.purpose === 'private' && !g.invite) return { purpose: 'private', plan: null };
  if (!g.sportId) throw new ActionError(400, 'Choose the sport.');
  if (input.purpose === 'open') {
    if (!g.capacity) throw new ActionError(400, 'How many players?');
    await refuseUnlessCrowd(svc, userId, g.crowd, "Under-18s don't host open games on Chabuka.");
    if (g.circleId) {
      const { data } = await svc.from('circle_members').select('removed_at').eq('circle_id', g.circleId).eq('user_id', userId).maybeSingle();
      if (!data || (data as { removed_at: string | null }).removed_at) throw new ActionError(403, 'You can only share a game to a circle you are in.');
    }
  }
  const kind = input.purpose === 'open' ? 'open' : 'private';
  return { purpose: input.purpose, plan: { kind, sportId: g.sportId, ...(g.capacity ? { capacity: g.capacity } : {}), ...(kind === 'open' && g.circleId ? { circleId: g.circleId } : {}), ...(kind === 'open' && g.crowd ? { crowd: g.crowd } : {}), ...common } };
}

/** A padel court is not booked for football: the game's or the team's sport must be one the space is for. */
async function refuseWrongSport(svc: SupabaseClient, venue: VenueRow, spaceId: string, plan: BookingPlan, deps: Deps): Promise<void> {
  let sportId = plan.sportId;
  if (!sportId && plan.teamId) {
    const { data } = await svc.from('teams').select('sport_id').eq('id', plan.teamId).maybeSingle();
    sportId = (data as { sport_id?: string } | null)?.sport_id;
  }
  if (!sportId) return;
  const space = (await listSpaces(svc, venue.id, deps)).spaces.find((s) => s.id === spaceId);
  const { data } = await svc.from('sports').select('id,name');
  const catalogue = (data ?? []) as { id: string; name: string }[];
  if (!space || !catalogue.length) return;
  if (!sportsForSpace(catalogue, space.sports, venue.sports).some((s) => s.id === sportId)) throw new ActionError(409, `${space.name} is not for that sport.`);
}

/**
 * A player asks for a space, once or every week for N weeks. Weeks that are taken or closed are reported back first;
 * the player sends again with skipTaken to request only the free weeks.
 */
export async function requestSpace(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = requestSpaceSchema.parse(raw);
  const venue = await loadVenueRow(svc, input.venueId);
  if (venue.status !== 'approved') throw new ActionError(409, 'This venue is not open for bookings yet.');
  await checkLinks(svc, userId, input);
  const who = await planFor(svc, userId, input);
  if (who?.plan) await refuseWrongSport(svc, venue, input.spaceId, who.plan, deps);
  const teamId = who?.purpose === 'team' || !who ? (input.teamId ?? null) : null;
  const dates = weeklyDates(input.date, input.weeks);
  const free: string[] = [];
  const taken: string[] = [];
  const today = venueYmd(deps.now ?? new Date(), zoneOf(venue));
  if (input.date > addDaysYmd(today, MAX_AHEAD_DAYS)) throw new ActionError(409, 'Bookings open up to a year ahead.');
  for (const d of dates) {
    const av = await getAvailability(svc, venue.id, input.spaceId, d, deps);
    if (av.tee && !input.players) throw new ActionError(400, 'How many golfers?');
    if (av.typed && !input.sessionId) throw new ActionError(400, 'Choose what you are booking.');
    if (av.typed && input.count > 1 && isLinked(venue)) throw new ActionError(400, 'At this venue, book one slot at a time.');
    (fits(av, input.startTime, input.hours, input.players ?? 1, input.sessionId, input.count) ? free : taken).push(d);
  }
  if (free.length === 0) {
    if (dates.length > 1) throw new ActionError(409, 'None of those weeks are free at that time.');
    const av = await getAvailability(svc, venue.id, input.spaceId, input.date, deps);
    if (av.typed && input.count > 1) throw new ActionError(409, `${input.count} slots in a row are not free from ${input.startTime}. Pick fewer, or another time.`);
    throw new ActionError(409, whyNotFree(av, venue, input.date, input.startTime, input.hours, deps.now ?? new Date()));
  }
  if (taken.length > 0 && !input.skipTaken) return { state: 'needs_confirm', free, taken };

  let groupId: string | null = null;
  const group = free.length > 1 ? { id: crypto.randomUUID(), venue_id: venue.id, requester_id: userId, weeks: free.length, note: input.note || null } : null;
  if (group) groupId = group.id;
  const { data: me } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
  const myName = input.name ?? (me as { name?: string | null } | null)?.name ?? 'A player';

  if (isLinked(venue)) {
    if (!input.name || !input.phone) throw new ActionError(400, 'Add your name and phone number for the venue.');
    const spaceName = (await listSpaces(svc, venue.id, deps)).spaces.find((s) => s.id === input.spaceId)?.name ?? 'Space';
    if (group) {
      const { error } = await svc.from('booking_groups').insert(group);
      if (error) throw new ActionError(500, 'Could not save the booking.');
    }
    const made: { id: string; date: string; status: string; checkoutUrl: string | null }[] = [];
    const failed: string[] = [];
    for (const d of free) {
      try {
        const data = await wa(
          svc,
          venue,
          '/bookings',
          {
            method: 'POST',
            body: {
              typeId: input.spaceId,
              date: d,
              startTime: input.startTime,
              hours: input.hours,
              ...(input.sessionId ? { sessionId: input.sessionId } : {}),
              customerName: input.name,
              customerPhone: input.phone,
              chabukaUserId: userId,
              partnerRef: { groupId, matchId: input.matchId ?? null, teamId, fixtureId: input.fixtureId ?? null, competitionId: input.competitionId ?? null },
              ...(input.note ? { note: input.note } : {}),
            },
          },
          deps,
        );
        const facility = (data['facility'] ?? {}) as { startsAt?: string; endsAt?: string };
        const deposit = (data['deposit'] ?? null) as { dueBy?: string } | null;
        const { startsAt, endsAt } = windowFor(d, input.startTime, input.hours, zoneOf(venue));
        const sessionName = typeof data['sessionName'] === 'string' ? (data['sessionName'] as string) : null;
        const status = data['status'] === 'accepted' ? 'accepted' : 'pending';
        const { data: saved } = await svc
          .from('waitapp_bookings')
          .insert({
            venue_id: venue.id,
            user_id: userId,
            match_id: input.matchId ?? null,
            team_id: teamId,
            ...(who ? { purpose: who.purpose, plan: who.plan } : {}),
            fixture_id: input.fixtureId ?? null,
            competition_id: input.competitionId ?? null,
            group_id: groupId,
            source: 'chabuka',
            customer_name: input.name,
            waitapp_reservation_id: String(data['reservationId'] ?? ''),
            booking_code: typeof data['bookingCode'] === 'string' ? data['bookingCode'] : null,
            space_id: input.spaceId,
            space_name: spaceName,
            ...(sessionName ? { session_name: sessionName } : {}),
            starts_at: facility.startsAt ?? startsAt,
            ends_at: facility.endsAt ?? endsAt,
            total: typeof data['total'] === 'number' ? data['total'] : null,
            currency: typeof data['currency'] === 'string' ? data['currency'] : null,
            instant: data['instant'] === true,
            status,
            checkout_url: typeof data['checkoutUrl'] === 'string' ? data['checkoutUrl'] : null,
            deposit_due_by: deposit?.dueBy ?? null,
          })
          .select('id')
          .single();
        made.push({ id: (saved as { id: string } | null)?.id ?? '', date: d, status, checkoutUrl: status === 'accepted' && typeof data['checkoutUrl'] === 'string' ? (data['checkoutUrl'] as string) : null });
      } catch {
        failed.push(d);
      }
    }
    if (made.length === 0) throw new ActionError(409, 'The venue could not take that booking. Try another time.');
    // A free instant space is certain at once; anything else waits for the venue or the payment.
    for (const m of made) if (m.id && m.status === 'accepted') await makeBookingGames(svc, 'waitapp_bookings', m.id).catch((err) => console.error('booking game', err instanceof Error ? err.message : 'unknown'));
    if (venue.owner_id) {
      await notifyUsers([venue.owner_id], 'booking_requested', { venueId: venue.id, title: venue.name, startsAt: windowFor(free[0]!, input.startTime, input.hours, zoneOf(venue)).startsAt, weeks: made.length, who: myName, groupId });
    }
    return { state: 'requested', linked: true, groupId, made, failed, taken };
  }

  const space = (await nativeSpaces(svc, venue.id)).find((s) => s.id === input.spaceId)!;
  const tee = isTee(space) ? space.tee : null;
  const players = tee ? (input.players ?? 1) : null;
  const teePrice = tee?.pricePerPlayer && players ? tee.pricePerPlayer * players : null;
  // The price and length come from the venue's slot type, never from the request.
  const type = !tee && space.sessions.length ? space.sessions.find((t) => t.id === input.sessionId) : undefined;
  if (!tee && space.sessions.length && !type) throw new ActionError(409, 'That slot type has changed. Refresh and choose again.');
  const hours = type ? (type.minutes * input.count) / 60 : input.hours;
  const price = tee ? teePrice : type ? (type.price ?? 0) * input.count || null : space.hourly_price != null && space.hourly_price > 0 ? space.hourly_price * hours : null;
  const rows = free.map((d) => {
    const { startsAt, endsAt } = tee ? teeWindow(d, input.startTime, tee, zoneOf(venue)) : windowFor(d, input.startTime, hours, zoneOf(venue));
    return {
      id: crypto.randomUUID(),
      venue_id: venue.id,
      space_id: space.id,
      starts_at: startsAt,
      ends_at: endsAt,
      requested_starts_at: startsAt,
      requester_id: userId,
      status: 'requested',
      source: 'player',
      // A booking made without signing in carries the name and number typed for it, which the venue should see.
      guest_name: input.name ?? null,
      guest_phone: input.phone ?? null,
      group_id: groupId,
      team_id: teamId,
      ...(who ? { purpose: who.purpose, plan: who.plan } : {}),
      match_id: input.matchId ?? null,
      fixture_id: input.fixtureId ?? null,
      competition_id: input.competitionId ?? null,
      note: input.note || null,
      pay_at_venue_amount: price,
      currency: price ? (space.currency ?? currencyFor(venue.country_code)) : null,
      ...(type ? { session_name: type.name } : {}),
      ...(players ? { players } : {}),
    };
  });
  const managers = await managerIds(svc, venue);
  await change(async () => {
    const version = await versionOf(svc, 'venue_spaces', space.id);
    // Pressing Send twice asks once.
    const { data: mine } = await svc.from('bookings').select('id').eq('space_id', space.id).eq('requester_id', userId).eq('status', 'requested').in('starts_at', rows.map((r) => r.starts_at));
    if ((mine ?? []).length) throw new ActionError(409, 'You have already asked for this time. The venue will answer.');
    await commit(svc, {
      checks: [{ table: 'venue_spaces', id: space.id, version, touch: true }],
      event: {
        entity: 'bookings',
        entity_id: rows[0]!.id,
        type: 'request',
        actor_id: userId,
        data: notes(null, [{ to: managers, type: 'booking_requested', payload: { venueId: venue.id, title: venue.name, startsAt: rows[0]!.starts_at, weeks: rows.length, who: myName, spaceName: space.name, groupId } }]),
      },
      writes: [...(group ? [{ op: 'insert' as const, table: 'booking_groups', row: group }] : []), { op: 'insert', table: 'bookings', rows }],
    });
  });
  return { state: 'requested', linked: false, groupId, made: rows.map((r, i) => ({ id: r.id, date: free[i]!, status: 'pending', checkoutUrl: null })), failed: [], taken };
}

async function managerIds(svc: SupabaseClient, venue: VenueRow): Promise<string[]> {
  const { data } = await svc.from('venue_staff').select('user_id').eq('venue_id', venue.id);
  return [...new Set([venue.owner_id, ...((data ?? []) as { user_id: string }[]).map((s) => s.user_id)].filter((x): x is string => !!x))];
}

/** Owner or staff answer one request or a whole block. free_only confirms what still fits and declines the rest. */
export async function respondSpaceBooking(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = respondSpaceBookingSchema.parse(raw);
  const venue = await requireVenueManager(svc, input.venueId, userId);
  const now = deps.now ?? new Date();

  if (isLinked(venue)) {
    let ids: string[] = [];
    if (input.groupId) {
      const { data } = await svc.from('waitapp_bookings').select('waitapp_reservation_id,status,starts_at').eq('group_id', input.groupId).eq('venue_id', venue.id);
      ids = ((data ?? []) as { waitapp_reservation_id: string; status: string; starts_at: string }[])
        .filter((r) => r.status === 'pending' && new Date(r.starts_at) > now)
        .map((r) => r.waitapp_reservation_id);
    } else if (input.bookingId) ids = [input.bookingId];
    let confirmed = 0;
    let declined = 0;
    for (const id of ids) {
      const decision = input.decision === 'confirm' ? 'accept' : 'decline';
      try {
        await wa(svc, venue, `/bookings/${encodeURIComponent(id)}/respond`, { method: 'POST', body: { decision, ...(input.note ? { note: input.note } : {}) } }, deps);
        if (decision === 'accept') confirmed += 1;
        else declined += 1;
        await svc.from('waitapp_bookings').update({ status: decision === 'accept' ? 'accepted' : 'declined', updated_at: new Date().toISOString() }).eq('waitapp_reservation_id', id).eq('status', 'pending');
      } catch (err) {
        if (input.decision === 'confirm' && input.mode === 'free_only') {
          await wa(svc, venue, `/bookings/${encodeURIComponent(id)}/respond`, { method: 'POST', body: { decision: 'decline', note: 'That week is already taken.' } }, deps).catch(() => undefined);
          declined += 1;
        } else throw err;
      }
    }
    // WaitApp tells the player (with the payment link) and sends booking.* webhooks back to us. With nothing to pay,
    // its "accepted" is old news by then, so any game is made now.
    if (confirmed > 0) {
      const { data: done } = await svc.from('waitapp_bookings').select('id').in('waitapp_reservation_id', ids).eq('status', 'accepted');
      for (const r of (done ?? []) as { id: string }[]) await makeBookingGames(svc, 'waitapp_bookings', r.id).catch((err) => console.error('booking game', err instanceof Error ? err.message : 'unknown'));
    }
    return { state: 'answered', confirmed, declined };
  }

  return change(async () => {
    const q = svc.from('bookings').select('*').eq('venue_id', venue.id);
    const { data } = await (input.groupId ? q.eq('group_id', input.groupId) : q.eq('id', input.bookingId!));
    let rows = (data ?? []) as NativeBookingRow[];
    rows = rows.filter((r) => r.status === 'requested' && r.space_id && r.ends_at && new Date(r.ends_at) > now);
    if (rows.length === 0) throw new ActionError(409, 'There is nothing waiting to answer here.');
    const spaceIds = [...new Set(rows.map((r) => r.space_id!))];
    const checks = await Promise.all(spaceIds.map(async (id) => ({ table: 'venue_spaces', id, version: await versionOf(svc, 'venue_spaces', id), touch: true })));
    const stamp = { decided_by: userId, decided_at: new Date().toISOString(), owner_note: input.note || null };
    // Each one still has to be waiting when this saves: two staff answering together, only the first answer counts.
    const answer = (r: NativeBookingRow, set: Record<string, unknown>): Write => ({ op: 'update', table: 'bookings', where: { id: r.id, status: 'requested' }, set: { ...stamp, ...set }, expect: 1 });
    const told = (payload: Record<string, unknown>) => notes(userId, [{ to: [rows[0]!.requester_id], type: 'booking_answered', payload: { venueId: venue.id, title: venue.name, note: input.note ?? null, startsAt: rows[0]!.starts_at, ...payload } }]);

    if (input.decision === 'decline') {
      await commit(svc, {
        event: { entity: 'bookings', entity_id: rows[0]!.id, type: 'decline', actor_id: userId, data: told({ decision: 'decline', confirmed: 0, declined: rows.length }) },
        writes: rows.map((r) => answer(r, { status: 'declined' })),
      });
      return { state: 'answered', confirmed: 0, declined: rows.length };
    }

    const spaces = await nativeSpaces(svc, venue.id, true);
    const plan: { row: NativeBookingRow; unit: string | null }[] = [];
    for (const r of rows.sort((a, b) => a.starts_at!.localeCompare(b.starts_at!))) {
      const space = spaces.find((s) => s.id === r.space_id);
      if (space && isTee(space)) {
        // A tee time holds up to playersPerSlot golfers across all its bookings (earlier confirmations in this batch count).
        const already = await teePlayersAt(svc, venue, space.id, r.starts_at!, r.ends_at!, r.id);
        const inBatch = plan.filter((p) => p.unit && p.row.space_id === space.id && p.row.starts_at === r.starts_at).reduce((n, p) => n + (p.row.players ?? 1), 0);
        plan.push({ row: r, unit: already + inBatch + (r.players ?? 1) <= space.tee.playersPerSlot ? '1' : null });
        continue;
      }
      plan.push({ row: r, unit: space ? await freeUnitNative(svc, venue, space, r.starts_at!, r.ends_at!, r.id) : null });
    }
    const clashing = plan.filter((p) => !p.unit);
    if (clashing.length > 0 && (input.mode === 'all' || clashing.length === plan.length)) {
      throw new ActionError(409, plan.length === 1 ? 'That time is no longer free. Decline this request, or free the time first.' : `${clashing.length} of these ${plan.length} times are no longer free. Accept the free ones instead, or decline.`);
    }
    const confirmed = plan.length - clashing.length;
    await commit(svc, {
      checks,
      event: { entity: 'bookings', entity_id: rows[0]!.id, type: 'confirm', actor_id: userId, data: told({ decision: 'confirm', confirmed, declined: clashing.length }) },
      writes: plan.flatMap((p): Write[] =>
        p.unit
          ? [
              answer(p.row, { status: 'confirmed', unit_no: Number(p.unit) }),
              { op: 'insert', table: 'tickets', row: { id: crypto.randomUUID(), booking_id: p.row.id, user_id: p.row.requester_id, code: ticketCode(), status: 'issued' } },
            ]
          : [answer(p.row, { status: 'declined', owner_note: input.note || 'That time is already taken.' })],
      ),
    });
    return { state: 'answered', confirmed, declined: clashing.length };
  });
}

/** Calling bookings off: the writes, and who hears. Someone answering the same booking at this moment sends it round again. */
async function cancelWork(svc: SupabaseClient, rows: NativeBookingRow[], reason: string | null, byVenue: boolean, venue: VenueRow): Promise<{ writes: Write[]; told: Told[] }> {
  if (rows.length === 0) return { writes: [], told: [] };
  const writes: Write[] = [
    ...rows.map((r): Write => ({ op: 'update', table: 'bookings', where: { id: r.id, status: r.status }, set: { status: 'cancelled', cancelled_reason: reason }, expect: 1 })),
    { op: 'update', table: 'tickets', where: { booking_id: rows.map((r) => r.id), status: 'issued' }, set: { status: 'cancelled' } },
  ];
  if (byVenue) writes.push(...(await holdOpenGames(svc, rows.flatMap((r) => (r.match_id ? [r.match_id] : [])))));
  if (!byVenue) return { writes, told: [{ to: await managerIds(svc, venue), type: 'booking_cancelled_by_player', payload: { venueId: venue.id, title: venue.name, count: rows.length, startsAt: rows[0]?.starts_at ?? null } }] };
  const byPlayer = new Map<string, NativeBookingRow[]>();
  for (const r of rows.filter((x) => x.source !== 'owner')) byPlayer.set(r.requester_id, [...(byPlayer.get(r.requester_id) ?? []), r]);
  return {
    writes,
    told: [
      ...[...byPlayer].map(([player, list]) => ({ to: [player], type: 'booking_cancelled_by_venue', payload: { venueId: venue.id, title: venue.name, count: list.length, reason, startsAt: list[0]!.starts_at } })),
      ...(await venueLost(svc, rows.flatMap((r) => (r.match_id ? [r.match_id] : [])), venue.name, null)),
    ],
  };
}

/** The player cancels a booking or the rest of a block; the venue can cancel too (the player is told why). */
export async function cancelSpaceBooking(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = cancelSpaceBookingSchema.parse(raw);
  const now = deps.now ?? new Date();
  // Linked bookings live in waitapp_bookings; cancelling goes through WaitApp so refunds follow its rules.
  type WaRow = { id: string; venue_id: string; user_id: string | null; waitapp_reservation_id: string; status: string; starts_at: string; match_id?: string | null; plan?: BookingPlan | null };
  const isUuid = (s: string) => /^[0-9a-f-]{36}$/i.test(s);
  let waRows: WaRow[] = [];
  if (input.groupId) {
    const { data } = await svc.from('waitapp_bookings').select('*').eq('group_id', input.groupId);
    waRows = (data ?? []) as WaRow[];
  } else {
    if (isUuid(input.bookingId!)) {
      const { data } = await svc.from('waitapp_bookings').select('*').eq('id', input.bookingId!);
      waRows = (data ?? []) as WaRow[];
    }
    if (waRows.length === 0) {
      const { data } = await svc.from('waitapp_bookings').select('*').eq('waitapp_reservation_id', input.bookingId!);
      waRows = (data ?? []) as WaRow[];
    }
  }
  const linkedRows = waRows.filter((r) => ['pending', 'accepted', 'paid'].includes(r.status) && new Date(r.starts_at) > now);
  // A booking made on WaitApp's side that Chabuka has no row for: the venue can still cancel it from its calendar.
  if (linkedRows.length === 0 && input.venueId && input.bookingId && !isUuid(input.bookingId)) {
    const venue = await requireVenueManager(svc, input.venueId, userId);
    if (!isLinked(venue)) throw new ActionError(404, 'Booking not found.');
    await wa(svc, venue, `/bookings/${encodeURIComponent(input.bookingId)}/cancel`, { method: 'POST', body: { reason: input.reason ?? null, by: 'venue' } }, deps);
    return { state: 'cancelled', count: 1 };
  }
  if (linkedRows.length > 0) {
    const venue = await loadVenueRow(svc, linkedRows[0]!.venue_id);
    const mine = linkedRows.every((r) => r.user_id === userId);
    if (!mine && !(await isVenueManager(svc, venue, userId))) throw new ActionError(403, 'Only the person who booked or the venue can cancel it.');
    for (const r of linkedRows) {
      // Noted first: WaitApp's own message about this can arrive before its answer does.
      await svc.from('waitapp_bookings').update({ cancelled_by: mine ? 'guest' : 'venue' }).eq('id', r.id);
      try {
        await wa(svc, venue, `/bookings/${encodeURIComponent(r.waitapp_reservation_id)}/cancel`, { method: 'POST', body: { reason: input.reason ?? null, by: mine ? 'guest' : 'venue' } }, deps);
      } catch (err) {
        await svc.from('waitapp_bookings').update({ cancelled_by: null }).eq('id', r.id);
        throw err;
      }
      await svc.from('waitapp_bookings').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', r.id).in('status', ['pending', 'accepted', 'paid']);
    }
    if (mine && input.cancelGame) await cancelBookingGames(svc, userId, linkedRows);
    if (!mine) {
      const games = linkedRows.flatMap((r) => (r.match_id ? [r.match_id] : []));
      for (const n of await venueLost(svc, games, venue.name, userId)) await notifyUsers(n.to, n.type, n.payload);
      const writes = await holdOpenGames(svc, games);
      if (writes.length) await commit(svc, { writes });
    }
    return { state: 'cancelled', count: linkedRows.length };
  }
  if (!input.groupId && !isUuid(input.bookingId!)) throw new ActionError(404, 'Booking not found.');
  const done = await change(async () => {
  const q = input.groupId ? svc.from('bookings').select('*').eq('group_id', input.groupId) : svc.from('bookings').select('*').eq('id', input.bookingId!);
  const { data } = await q;
  const rows = ((data ?? []) as NativeBookingRow[]).filter((r) => LIVE.includes(r.status) && (!r.starts_at || new Date(r.starts_at) > now));
  if (rows.length === 0) throw new ActionError(409, 'There is nothing left to cancel.');
  const venue = await loadVenueRow(svc, rows[0]!.venue_id);
  const mine = rows.every((r) => r.requester_id === userId && r.source !== 'owner');
  const manager = await isVenueManager(svc, venue, userId);
  if (!mine && !manager) throw new ActionError(403, 'Only the person who booked or the venue can cancel it.');
  const off = await cancelWork(svc, rows, input.reason ?? null, !mine, venue);
  await commit(svc, { event: { entity: 'bookings', entity_id: rows[0]!.id, type: 'cancel', actor_id: userId, data: { count: rows.length, ...notes(userId, off.told) } }, writes: off.writes });
  return { state: 'cancelled', count: rows.length, mine, rows };
  });
  if (done.mine && input.cancelGame) await cancelBookingGames(svc, userId, done.rows);
  return { state: done.state, count: done.count };
}

/** Calls off the games these bookings made (never a game that existed before the booking). */
async function cancelBookingGames(svc: SupabaseClient, userId: string, rows: { match_id?: string | null; plan?: BookingPlan | null }[]) {
  for (const r of rows) {
    if (!r.match_id || !r.plan) continue;
    await changeMatch(svc, userId, { matchId: r.match_id, status: 'cancelled', reason: 'The booking was cancelled' }).catch((err) => console.error('cancel booking game', err instanceof Error ? err.message : 'unknown'));
  }
}

// A cancelled event no longer wants the places it asked for: the venue is told. Confirmed bookings are left to the
// organiser, since money or a deposit may hang on them.
follows('competitions:cancel', [
  {
    name: 'venue-requests',
    run: async (svc: SupabaseClient, e) => {
      const now = Date.now();
      const { data: fx } = await svc.from('fixtures').select('id').eq('competition_id', e.entity_id);
      const fixtureIds = ((fx ?? []) as { id: string }[]).map((f) => f.id);
      for (const [table, who, waiting] of [['bookings', 'requester_id', 'requested'], ['waitapp_bookings', 'user_id', 'pending']] as const) {
        const rows: Record<string, string>[] = [];
        rows.push(...(((await svc.from(table).select('*').eq('competition_id', e.entity_id).eq('status', waiting)).data ?? []) as Record<string, string>[]));
        if (fixtureIds.length) rows.push(...(((await svc.from(table).select('*').in('fixture_id', fixtureIds).eq('status', waiting)).data ?? []) as Record<string, string>[]));
        for (const r of new Map(rows.map((x) => [x['id'], x])).values()) {
          if (Date.parse(r['starts_at']!) <= now || !r[who]) continue;
          await cancelSpaceBooking(svc, r[who]!, { bookingId: r['id']!, reason: 'The event was cancelled' });
        }
      }
    },
  },
]);

export async function checkInSpaceBooking(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = checkInSpaceBookingSchema.parse(raw);
  const venue = await requireVenueManager(svc, input.venueId, userId);
  if (isLinked(venue)) throw new ActionError(409, 'This venue checks people in on WaitApp. Use the WaitApp scanner.');
  return change(async () => {
  const version = await versionOf(svc, 'bookings', input.bookingId);
  const { data } = await svc.from('bookings').select('id,venue_id,status,checked_in_at,starts_at').eq('id', input.bookingId).maybeSingle();
  const b = data as { id: string; venue_id: string; status: string; checked_in_at: string | null; starts_at?: string | null } | null;
  if (!b || b.venue_id !== venue.id) throw new ActionError(404, 'Booking not found.');
  if (b.status !== 'confirmed') throw new ActionError(409, 'Only a confirmed booking can be checked in.');
  if (b.checked_in_at) return { state: 'already_checked_in' };
  if (b.starts_at && venueYmd(b.starts_at, zoneOf(venue)) > venueYmd(new Date(), zoneOf(venue))) throw new ActionError(409, 'Check in opens on the day of the booking.');
  await commit(svc, {
    checks: [{ table: 'bookings', id: b.id, version }],
    event: { entity: 'bookings', entity_id: b.id, type: 'check_in', actor_id: userId },
    writes: [
      { op: 'update', table: 'bookings', where: { id: b.id }, set: { checked_in_at: new Date().toISOString() } },
      { op: 'update', table: 'tickets', where: { booking_id: b.id, status: 'issued' }, set: { status: 'used' } },
    ],
  });
  return { state: 'checked_in' };
  });
}

// --- Staff --------------------------------------------------------------------------------

export async function addStaff(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = venueStaffSchema.parse(raw);
  const venue = await requireOwner(svc, input.venueId, userId);
  const { data: list } = await svc.auth.admin.listUsers({ page: 1, perPage: 1000 });
  const match = (list?.users ?? []).find((u) => (u.email ?? '').toLowerCase() === input.email.toLowerCase());
  if (!match) throw new ActionError(404, 'No Chabuka account uses that email yet. Ask them to sign up first.');
  if (match.id === venue.owner_id) throw new ActionError(409, 'That is you: the owner can already do everything.');
  const { error } = await svc.from('venue_staff').upsert({ venue_id: venue.id, user_id: match.id, role: 'manager', added_by: userId });
  if (error) throw new ActionError(500, 'Could not add them.');
  await notifyUsers([match.id], 'venue_staff_added', { venueId: venue.id, title: venue.name });
  return { state: 'added', userId: match.id };
}

export async function removeStaff(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = removeVenueStaffSchema.parse(raw);
  const venue = await requireOwner(svc, input.venueId, userId);
  const { error } = await svc.from('venue_staff').delete().eq('venue_id', venue.id).eq('user_id', input.userId);
  if (error) throw new ActionError(500, 'Could not remove them.');
  return { state: 'removed' };
}

export async function listStaff(svc: SupabaseClient, userId: string, venueId: string) {
  const venue = await requireVenueManager(svc, venueId, userId);
  const { data } = await svc.from('venue_staff').select('user_id,role,created_at').eq('venue_id', venue.id);
  const rows = (data ?? []) as { user_id: string; role: string; created_at: string }[];
  const names = await namesFor(svc, [...rows.map((r) => r.user_id), venue.owner_id ?? '']);
  return {
    owner: venue.owner_id ? { userId: venue.owner_id, name: names.get(venue.owner_id) ?? 'Owner' } : null,
    staff: rows.map((r) => ({ userId: r.user_id, name: names.get(r.user_id) ?? 'Manager', role: r.role, since: r.created_at })),
    canManageStaff: venue.owner_id === userId,
  };
}

// --- Manager links ------------------------------------------------------------------------

const INVITE_DAYS = 14;
const appBase = () => (process.env['APP_URL'] ?? 'https://chabuka.waitapp.online').replace(/\/$/, '');

/** The owner's link for a manager who may not have an account yet. One person, once. */
export async function createManagerInvite(svc: SupabaseClient, userId: string, raw: unknown, deps: { now?: Date } = {}) {
  const input = venueInviteSchema.parse(raw);
  const venue = await requireOwner(svc, input.venueId, userId);
  const now = deps.now ?? new Date();
  const code = `V-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const expires = new Date(now.getTime() + INVITE_DAYS * 24 * 3600 * 1000);
  const { error } = await svc.from('venue_invites').insert({ code, venue_id: venue.id, invited_by: userId, expires_at: expires.toISOString() });
  if (error) throw new ActionError(500, 'Could not make the link. Try again.');
  return { code, url: `${appBase()}/venue/join/${code}`, expiresAt: expires.toISOString() };
}

type InviteRow = { venue_id: string; expires_at: string; used_by: string | null };

async function inviteRow(svc: SupabaseClient, code: string): Promise<InviteRow | null> {
  const { data } = await svc.from('venue_invites').select('venue_id,expires_at,used_by').eq('code', code).maybeSingle();
  return data as InviteRow | null;
}

export async function managerInvitePreview(svc: SupabaseClient, code: string, deps: { now?: Date } = {}) {
  const row = await inviteRow(svc, code);
  if (!row) return { state: 'not_found' as const };
  if (row.used_by) return { state: 'used' as const };
  if (new Date(row.expires_at).getTime() < (deps.now ?? new Date()).getTime()) return { state: 'expired' as const };
  const venue = await loadVenueRow(svc, row.venue_id);
  return { state: 'open' as const, venueName: venue.name };
}

export async function claimManagerInvite(svc: SupabaseClient, userId: string, raw: unknown, deps: { now?: Date } = {}) {
  const { code } = venueInviteClaimSchema.parse(raw);
  const now = deps.now ?? new Date();
  const row = await inviteRow(svc, code);
  if (!row) throw new ActionError(404, 'That link was not found.');
  if (row.used_by && row.used_by !== userId) throw new ActionError(409, 'That link was already used.');
  const venue = await loadVenueRow(svc, row.venue_id);
  // Opening it again after joining just takes them to the venue.
  if (row.used_by === userId) return { venueId: venue.id };
  if (new Date(row.expires_at).getTime() < now.getTime()) throw new ActionError(410, 'That link expired. Ask for a new one.');
  if (await isMinor(svc, userId, now)) throw new ActionError(403, 'Venue managers are adults.');
  if (venue.owner_id !== userId) {
    // Taken before anything is given, so two people opening it at once cannot both become managers.
    const { data: taken, error: takeError } = await svc.from('venue_invites').update({ used_by: userId, used_at: now.toISOString() }).eq('code', code).is('used_by', null).select('code');
    if (takeError) throw new ActionError(500, 'Could not add you. Try again.');
    if (!(taken ?? []).length) throw new ActionError(409, 'That link was already used.');
    const { error } = await svc.from('venue_staff').upsert({ venue_id: venue.id, user_id: userId, role: 'manager', added_by: venue.owner_id }, { onConflict: 'venue_id,user_id' });
    if (error) {
      await svc.from('venue_invites').update({ used_by: null, used_at: null }).eq('code', code);
      throw new ActionError(500, 'Could not add you. Try again.');
    }
    if (venue.owner_id) await notifyUsers([venue.owner_id], 'venue_staff_added', { venueId: venue.id, title: venue.name });
  }
  return { venueId: venue.id };
}

/** Venues the user owns or helps run, for "My venues". */
export async function myVenues(svc: SupabaseClient, userId: string) {
  const { data: owned } = await svc.from('venues').select('id,name,area,status,photos,waitapp_restaurant_id').eq('owner_id', userId);
  const { data: staffRows } = await svc.from('venue_staff').select('venue_id').eq('user_id', userId);
  const staffIds = ((staffRows ?? []) as { venue_id: string }[]).map((r) => r.venue_id);
  let managed: unknown[] = [];
  if (staffIds.length > 0) {
    const { data } = await svc.from('venues').select('id,name,area,status,photos,waitapp_restaurant_id').in('id', staffIds);
    managed = data ?? [];
  }
  type Row = { id: string; name: string; area: string | null; status: string; photos: string[] | null; waitapp_restaurant_id: string | null };
  const all = [
    ...((owned ?? []) as Row[]).map((v) => ({ ...v, role: 'owner' as const })),
    ...(managed as Row[]).map((v) => ({ ...v, role: 'manager' as const })),
  ];
  const out = [];
  for (const v of all) {
    const { data: waiting } = await svc.from('bookings').select('id,starts_at').eq('venue_id', v.id).eq('status', 'requested');
    const now = Date.now();
    const pending = ((waiting ?? []) as { starts_at: string | null }[]).filter((b) => !b.starts_at || new Date(b.starts_at).getTime() > now).length;
    out.push({ id: v.id, name: v.name, area: v.area, status: v.status, photo: v.photos?.[0] ?? null, linked: !!v.waitapp_restaurant_id, role: v.role, waiting: pending });
  }
  return out;
}

/** My bookings across both homes, newest first. */
export async function myBookings(svc: SupabaseClient, userId: string) {
  const { data: native } = await svc.from('bookings').select('*').eq('requester_id', userId).eq('source', 'player').order('created_at', { ascending: false }).limit(100);
  const rows = ((native ?? []) as (NativeBookingRow & { created_at?: string })[]).filter((r) => r.space_id && r.starts_at);
  const venueIds = [...new Set(rows.map((r) => r.venue_id))];
  const spaceIds = [...new Set(rows.map((r) => r.space_id!))];
  const vNames = new Map<string, string>();
  const sNames = new Map<string, string>();
  if (venueIds.length) {
    const { data } = await svc.from('venues').select('id,name').in('id', venueIds);
    for (const v of (data ?? []) as { id: string; name: string }[]) vNames.set(v.id, v.name);
  }
  if (spaceIds.length) {
    const { data } = await svc.from('venue_spaces').select('id,name').in('id', spaceIds);
    for (const s of (data ?? []) as { id: string; name: string }[]) sNames.set(s.id, s.name);
  }
  const ids = rows.map((r) => r.id);
  const codes = new Map<string, string>();
  if (ids.length) {
    const { data } = await svc.from('tickets').select('booking_id,code,status').in('booking_id', ids);
    for (const t of (data ?? []) as { booking_id: string; code: string; status: string }[]) if (t.status !== 'cancelled') codes.set(t.booking_id, t.code);
  }
  const { data: waRows } = await svc.from('waitapp_bookings').select('*').eq('user_id', userId).order('starts_at', { ascending: false }).limit(100);
  const waList = (waRows ?? []) as {
    id: string;
    venue_id: string;
    space_name: string;
    starts_at: string;
    ends_at: string;
    status: string;
    booking_code: string | null;
    total: number | string | null;
    currency: string | null;
    checkout_url: string | null;
    group_id: string | null;
    match_id?: string | null;
  }[];
  for (const v of waList) if (!vNames.has(v.venue_id)) vNames.set(v.venue_id, '');
  const missing = waList.map((w) => w.venue_id).filter((id) => !vNames.get(id));
  if (missing.length) {
    const { data } = await svc.from('venues').select('id,name').in('id', [...new Set(missing)]);
    for (const v of (data ?? []) as { id: string; name: string }[]) vNames.set(v.id, v.name);
  }
  const list = [
    ...rows.map((r) => ({
      id: r.id,
      home: 'chabuka' as const,
      venueId: r.venue_id,
      venueName: vNames.get(r.venue_id) ?? 'Venue',
      spaceName: sNames.get(r.space_id!) ?? 'Space',
      startsAt: r.starts_at!,
      endsAt: r.ends_at!,
      status: r.status,
      code: codes.get(r.id) ?? null,
      groupId: r.group_id,
      payLine: r.pay_at_venue_amount != null ? `${r.currency ?? ''} ${Number(r.pay_at_venue_amount)} at the venue`.trim() : null,
      amount: null as number | null,
      currency: null as string | null,
      checkoutUrl: null as string | null,
      matchId: (r as { match_id?: string | null }).match_id ?? null,
    })),
    ...waList.map((w) => ({
      id: w.id,
      home: 'waitapp' as const,
      matchId: w.match_id ?? null,
      venueId: w.venue_id,
      venueName: vNames.get(w.venue_id) ?? 'Venue',
      spaceName: w.space_name,
      startsAt: w.starts_at,
      endsAt: w.ends_at,
      status: w.status === 'pending' ? 'requested' : w.status === 'accepted' || w.status === 'paid' ? 'confirmed' : w.status,
      code: w.booking_code,
      groupId: w.group_id,
      payLine: w.total != null ? `${w.currency ?? ''} ${Number(w.total)}${w.status === 'paid' ? ', paid' : ''}`.trim() : null,
      amount: w.total != null ? Number(w.total) : null,
      currency: w.currency ?? null,
      checkoutUrl: w.status === 'accepted' ? w.checkout_url : null,
    })),
  ];
  return list.sort((a, b) => b.startsAt.localeCompare(a.startsAt));
}

// --- Linking: copy to WaitApp, pull back ---------------------------------------------------------

/**
 * After the owner links a WaitApp Bookable Venue: copy Chabuka's spaces, hours, closures and future confirmed bookings
 * across so nothing is lost, then WaitApp is the calendar. Best effort per item; returns what moved.
 */
export async function copyVenueToWaitApp(svc: SupabaseClient, venue: VenueRow, deps: Deps = {}) {
  const now = (deps.now ?? new Date()).toISOString();
  const result = { spaces: 0, closures: 0, bookings: 0, failed: 0 };
  const spaces = (await nativeSpaces(svc, venue.id, true)).filter((s) => !isTee(s));
  const map = new Map<string, string>();
  for (const s of spaces) {
    try {
      const data = await wa(
        svc,
        venue,
        '/spaces',
        {
          method: 'PUT',
          body: {
            ...(s.waitapp_type_id ? { id: s.waitapp_type_id } : {}),
            name: s.name,
            description: [s.surface, s.size_note].filter(Boolean).join(', ') || null,
            unitCount: s.unit_count,
            basePrice: s.hourly_price ?? 0,
            ...(s.currency ? { currency: s.currency } : {}),
            bookingMode: 'request',
            images: s.photos,
            isActive: s.active,
            sessions: s.sessions,
            minNoticeMinutes: s.min_notice_min,
            maxDaysAhead: s.max_days_ahead,
          },
        },
        deps,
      );
      const typeId = String(data['id'] ?? '');
      if (typeId) {
        map.set(s.id, typeId);
        await svc.from('venue_spaces').update({ waitapp_type_id: typeId }).eq('id', s.id);
        result.spaces += 1;
      }
    } catch {
      result.failed += 1;
    }
  }
  if (venue.opening_hours && Object.keys(venue.opening_hours).length > 0) {
    await wa(svc, venue, '/hours', { method: 'PUT', body: { operatingHours: venue.opening_hours } }, deps).catch(() => {
      result.failed += 1;
    });
  }
  const far = new Date(Date.now() + 365 * 86_400_000).toISOString();
  for (const c of await nativeClosures(svc, venue.id, now, far)) {
    try {
      await wa(svc, venue, '/closures', { method: 'POST', body: { typeId: c.space_id ? (map.get(c.space_id) ?? null) : null, startsAt: c.starts_at, endsAt: c.ends_at, reason: c.reason ?? 'Closed', cancelBookings: false } }, deps);
      result.closures += 1;
    } catch {
      result.failed += 1;
    }
  }
  const future = (await nativeBookings(svc, venue.id, now, far)).filter((b) => b.status === 'confirmed' && b.space_id && map.has(b.space_id));
  const names = await namesFor(svc, future.map((b) => b.requester_id));
  for (const b of future) {
    try {
      const hours = Math.max(1, Math.round((new Date(b.ends_at!).getTime() - new Date(b.starts_at!).getTime()) / 3_600_000));
      await wa(
        svc,
        venue,
        '/bookings/walk-in',
        {
          method: 'POST',
          body: {
            typeId: map.get(b.space_id!),
            date: venueYmd(b.starts_at!, zoneOf(venue)),
            startTime: venueTime(b.starts_at!, zoneOf(venue)),
            hours,
            // A slot-type booking keeps its own length and price.
            ...(b.session_name
              ? { minutes: Math.round((new Date(b.ends_at!).getTime() - new Date(b.starts_at!).getTime()) / 60_000), total: Number(b.pay_at_venue_amount ?? 0), sessionName: b.session_name }
              : {}),
            customerName: b.guest_name ?? (b.source === 'owner' ? 'Guest' : (names.get(b.requester_id) ?? 'Chabuka player')),
            ...(b.guest_phone ? { customerPhone: b.guest_phone } : {}),
            note: 'Booked on Chabuka before the venue linked WaitApp. Pay at the venue.',
            ...(b.source !== 'owner' ? { chabukaUserId: b.requester_id } : {}),
          },
        },
        deps,
      );
      result.bookings += 1;
    } catch {
      result.failed += 1;
    }
  }
  return result;
}

/** Brings the WaitApp venue's pictures here when this venue has none of its own. Returns how many it took. */
export async function pullVenuePhotos(svc: SupabaseClient, venue: VenueRow, deps: Deps = {}): Promise<number> {
  const { data: row } = await svc.from('venues').select('photos').eq('id', venue.id).maybeSingle();
  if (((row as { photos?: string[] | null } | null)?.photos ?? []).length > 0) return 0;
  const data = await wa(svc, venue, '/spaces', { method: 'GET' }, deps);
  const photos = (((data['venue'] ?? {}) as { photos?: unknown }).photos ?? []) as unknown[];
  const urls = photos.filter((p): p is string => typeof p === 'string' && /^https?:\/\//.test(p)).slice(0, 8);
  if (urls.length === 0) return 0;
  await svc.from('venues').update({ photos: urls }).eq('id', venue.id);
  return urls.length;
}

/** After unlinking: refresh Chabuka's own spaces and hours from WaitApp so the venue keeps working here. */
export async function pullVenueFromWaitApp(svc: SupabaseClient, venue: VenueRow, deps: Deps = {}) {
  const data = await wa(svc, venue, '/spaces', { method: 'GET' }, deps);
  const hours = ((data['venue'] ?? {}) as { operatingHours?: WeeklyHours | null }).operatingHours ?? null;
  const remote = Array.isArray(data['spaces']) ? (data['spaces'] as WaSpace[]) : [];
  const local = await nativeSpaces(svc, venue.id, true);
  let pulled = 0;
  for (const [i, s] of remote.entries()) {
    const view = fromWaSpace(s, venue);
    const row = {
      venue_id: venue.id,
      name: view.name.slice(0, 60),
      unit_count: Math.min(20, view.unit_count),
      hourly_price: view.hourly_price,
      currency: view.currency,
      booking_mode: 'request',
      photos: view.photos.slice(0, 6),
      active: true,
      waitapp_type_id: s.id,
      sessions: view.sessions,
      min_notice_min: view.min_notice_min,
      max_days_ahead: view.max_days_ahead,
      updated_at: new Date().toISOString(),
    };
    const existing = local.find((l) => l.waitapp_type_id === s.id);
    if (existing) await svc.from('venue_spaces').update(row).eq('id', existing.id);
    else await svc.from('venue_spaces').insert({ ...row, sports: venue.sports ?? [], sort: local.length + i });
    pulled += 1;
  }
  if (hours) await svc.from('venues').update({ opening_hours: hours }).eq('id', venue.id);
  await pullVenuePhotos(svc, venue, deps).catch(() => 0);
  return { spaces: pulled };
}
