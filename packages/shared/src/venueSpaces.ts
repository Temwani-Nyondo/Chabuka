import { clockIn, dayIn, DEFAULT_ZONE, instantIn } from './places.js';
import { z } from 'zod';

// --- Venue spaces (Phase 4): one booking model shared with WaitApp ----------------------
//
// A venue has spaces (Pitch 1, Court A, Hall). A space has `unitCount` interchangeable units, an hourly price and a
// booking mode. The venue has weekly opening hours and closures. Free start times are worked out live, on the hour.
// This is the same model WaitApp's Bookable Venue uses (roomFacilityTypes kind "facility" + operatingHours), and
// computeSpaceSlots / openWindowFor below are ports of WaitApp's lib/utils/spaceSlots.ts and facilityBooking.ts with the
// same test cases, so a Chabuka-only venue and a WaitApp-linked venue offer players exactly the same times.
// Closures are applied by turning them into bookings on every unit they cover, so the slot rule itself never changes.

// A venue's clock is its own: every function here takes the venue's time zone, and means Zambia without one.

export const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type DayKey = (typeof DAY_KEYS)[number];
export const DAY_LABELS: Record<DayKey, string> = {
  sun: 'Sunday',
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
};

/** Same shape as WaitApp's OperatingHours, so linking copies it as is. Empty = always open. */
export type WeeklyHours = Partial<Record<DayKey, { open: string; close: string; closed?: boolean }>>;

const pad = (n: number) => String(n).padStart(2, '0');
const hhmm = (min: number) => `${pad(Math.floor(min / 60) % 24)}:${pad(min % 60)}`;
const HOUR = 3_600_000;

function toMinutes(v: string | undefined): number | null {
  if (!v || !/^\d{1,2}:\d{2}$/.test(v)) return null;
  const [h, m] = v.split(':').map(Number) as [number, number];
  return h * 60 + m;
}

/** The instant of a venue-local date and time. */
export function venueInstant(ymd: string, time = '00:00', zone: string = DEFAULT_ZONE): Date {
  return instantIn(ymd, time, zone);
}

/** The venue-local date (YYYY-MM-DD) of an instant. */
export function venueYmd(at: Date | string, zone: string = DEFAULT_ZONE): string {
  return dayIn(at, zone);
}

/** The venue-local time (HH:MM) of an instant. */
export function venueTime(at: Date | string, zone: string = DEFAULT_ZONE): string {
  return clockIn(at, zone);
}

export function addDaysYmd(ymd: string, days: number): string {
  const [y, mo, d] = ymd.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, mo - 1, d + days));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export function weekdayOf(ymd: string): number {
  const [y, mo, d] = ymd.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

/**
 * The open window for a venue-local day, in minutes since local midnight, or null when closed that day.
 * No hours set at all means always open. A close of "00:00" or "24:00" means midnight at the end of the day.
 */
export function openWindowFor(ymd: string, hours: WeeklyHours | null | undefined): { open: number; close: number } | null {
  if (!hours || Object.keys(hours).length === 0) return { open: 0, close: 1440 };
  const cfg = hours[DAY_KEYS[weekdayOf(ymd)]!];
  if (!cfg || cfg.closed) return null;
  const open = toMinutes(cfg.open);
  let close = toMinutes(cfg.close);
  if (open == null || close == null) return { open: 0, close: 1440 };
  if (close === 0 || close === 1440) close = 1440;
  return { open, close };
}

export interface UnitBooking {
  unitId: string;
  startsAt: string;
  endsAt: string;
}

export interface SpaceSlot {
  start: string; // HH:MM venue-local
  startsAt: string; // ISO
  maxHours: number; // longest booking that fits from this start
  unitsFree: number; // units free for at least one hour from this start
  // Spaces with slot types: the slot's own length and price (maxHours is 0).
  sessionId?: string;
  name?: string;
  minutes?: number;
  price?: number | null;
  end?: string;
}

export interface SpaceSlotInput {
  date: string;
  window: { open: number; close: number } | null;
  unitIds: string[];
  bookings: UnitBooking[];
  stepMinutes?: number;
  maxHoursCap?: number;
  now?: Date;
  timeZone?: string;
}

export interface TeeSlotInput {
  date: string;
  window: { open: number; close: number } | null;
  tee: TeeConfig;
  /** Confirmed tee bookings that day (players each). */
  bookings: { startsAt: string; players: number }[];
  closures: { startsAt: string; endsAt: string }[];
  now?: Date;
  timeZone?: string;
}

/**
 * Tee times for one day: every `intervalMin` from opening to the last tee time (closing), with the spots left. A tee
 * time inside a closure, in the past, or full is left out. `unitsFree` carries the spots left so the same slot shape
 * serves pitches and tee sheets; `maxHours` is 0 for a tee time.
 */
export function teeSlots(input: TeeSlotInput): SpaceSlot[] {
  const { date, window, tee } = input;
  if (!window) return [];
  const now = (input.now ?? new Date()).getTime();
  const dayStart = venueInstant(date, '00:00', input.timeZone).getTime();
  const out: SpaceSlot[] = [];
  for (let min = window.open; min <= window.close; min += tee.intervalMin) {
    const startMs = dayStart + min * 60_000;
    if (startMs <= now) continue;
    const endMs = startMs + tee.intervalMin * 60_000;
    if (input.closures.some((c) => new Date(c.startsAt).getTime() < endMs && new Date(c.endsAt).getTime() > startMs)) continue;
    const booked = input.bookings.filter((b) => new Date(b.startsAt).getTime() === startMs).reduce((n, b) => n + (b.players || 1), 0);
    const left = tee.playersPerSlot - booked;
    if (left <= 0) continue;
    out.push({ start: hhmm(min), startsAt: new Date(startMs).toISOString(), maxHours: 0, unitsFree: left });
  }
  return out;
}

/** Free start times for one space on one day (port of WaitApp's computeSpaceSlots). */
export function computeSpaceSlots(input: SpaceSlotInput): SpaceSlot[] {
  const { date, window, unitIds, bookings } = input;
  if (!window || unitIds.length === 0) return [];
  const step = Math.max(15, input.stepMinutes ?? 60);
  const cap = Math.max(1, input.maxHoursCap ?? 8);
  const now = (input.now ?? new Date()).getTime();
  const dayStart = venueInstant(date, '00:00', input.timeZone).getTime();
  const slots: SpaceSlot[] = [];
  for (let min = window.open; min + 60 <= window.close; min += step) {
    const startMs = dayStart + min * 60_000;
    if (startMs <= now) continue;
    const room = Math.min(cap, Math.floor((window.close - min) / 60));
    let best = 0;
    let freeNow = 0;
    for (const unit of unitIds) {
      const mine = bookings.filter((b) => b.unitId === unit);
      let hours = 0;
      while (hours < room) {
        const a = startMs + hours * HOUR;
        const b = a + HOUR;
        if (mine.some((x) => new Date(x.startsAt).getTime() < b && new Date(x.endsAt).getTime() > a)) break;
        hours += 1;
      }
      if (hours >= 1) freeNow += 1;
      best = Math.max(best, hours);
    }
    if (best >= 1) slots.push({ start: hhmm(min), startsAt: new Date(startMs).toISOString(), maxHours: best, unitsFree: freeNow });
  }
  return slots;
}

/** The first unit free for the whole window, or null. */
export function firstFreeUnit(unitIds: string[], bookings: UnitBooking[], startsAt: string, endsAt: string): string | null {
  const a = new Date(startsAt).getTime();
  const b = new Date(endsAt).getTime();
  for (const unit of unitIds) {
    const clash = bookings.some(
      (x) => x.unitId === unit && new Date(x.startsAt).getTime() < b && new Date(x.endsAt).getTime() > a,
    );
    if (!clash) return unit;
  }
  return null;
}

export function unitIdsFor(unitCount: number): string[] {
  return Array.from({ length: Math.max(1, unitCount) }, (_, i) => String(i + 1));
}

export interface ClosureLike {
  space_id: string | null;
  starts_at: string;
  ends_at: string;
}

/** Closures that cover a space (its own, or venue-wide), as bookings on every unit. */
export function closuresAsBookings(closures: ClosureLike[], spaceId: string, unitIds: string[]): UnitBooking[] {
  const out: UnitBooking[] = [];
  for (const c of closures) {
    if (c.space_id && c.space_id !== spaceId) continue;
    for (const unitId of unitIds) out.push({ unitId, startsAt: c.starts_at, endsAt: c.ends_at });
  }
  return out;
}

export const overlaps = (aStart: string, aEnd: string, bStart: string, bEnd: string) =>
  new Date(aStart).getTime() < new Date(bEnd).getTime() && new Date(aEnd).getTime() > new Date(bStart).getTime();

/** The same local date in each of the next `weeks` weeks, starting with `ymd`. */
export function weeklyDates(ymd: string, weeks: number): string[] {
  return Array.from({ length: Math.max(1, weeks) }, (_, i) => addDaysYmd(ymd, i * 7));
}

export type CellState = 'free' | 'partly' | 'requested' | 'booked' | 'closed' | 'past' | 'shut';

export interface CellBooking {
  id: string;
  unit_no: number | null;
  starts_at: string;
  ends_at: string;
  status: string; // requested | confirmed | ...
}

export interface HourCell {
  start: string;
  startsAt: string;
  state: CellState;
  booked: number;
  requested: number;
  units: number;
  bookingIds: string[];
  closed: boolean;
  /** Every unit is taken for the whole hour: nothing can be added. */
  full: boolean;
  /** The first stretch of the hour with a unit free, as "18:30". Null when full. */
  freeFrom: string | null;
  freeTo: string | null;
}

/** One space's hours for the owner calendar. `shut` = outside opening hours. */
export function hourCells(input: {
  date: string;
  hours: WeeklyHours | null | undefined;
  spaceId: string;
  unitCount: number;
  bookings: CellBooking[];
  closures: ClosureLike[];
  fromHour?: number;
  toHour?: number;
  now?: Date;
  timeZone?: string;
}): HourCell[] {
  const window = openWindowFor(input.date, input.hours);
  const units = Math.max(1, input.unitCount);
  const now = (input.now ?? new Date()).getTime();
  const from = input.fromHour ?? (window ? Math.floor(window.open / 60) : 8);
  const to = input.toHour ?? (window ? Math.ceil(window.close / 60) : 22);
  const out: HourCell[] = [];
  for (let h = from; h < to; h += 1) {
    const startsAt = venueInstant(input.date, `${pad(h)}:00`, input.timeZone).toISOString();
    const endsAt = new Date(new Date(startsAt).getTime() + HOUR).toISOString();
    const inHours = !!window && h * 60 >= window.open && (h + 1) * 60 <= window.close;
    const closed = input.closures.some(
      (c) => (!c.space_id || c.space_id === input.spaceId) && overlaps(c.starts_at, c.ends_at, startsAt, endsAt),
    );
    const touching = input.bookings.filter((b) => overlaps(b.starts_at, b.ends_at, startsAt, endsAt));
    // Measured piece by piece: a booking of half an hour takes half the hour, not all of it.
    const confirmed = touching.filter((b) => b.status === 'confirmed').map((b) => [new Date(b.starts_at).getTime(), new Date(b.ends_at).getTime()] as const);
    const first = new Date(startsAt).getTime();
    const last = new Date(endsAt).getTime();
    const cuts = [...new Set([first, last, ...confirmed.flat().filter((t) => t > first && t < last)])].sort((a, b) => a - b);
    let booked = 0;
    let free: [number, number] | null = null;
    for (let i = 0; i < cuts.length - 1; i += 1) {
      const at = cuts[i]!;
      const taken = confirmed.filter(([s, e]) => s <= at && e > at).length;
      booked = Math.max(booked, taken);
      if (taken >= units) continue;
      if (!free) free = [at, cuts[i + 1]!];
      else if (free[1] === at) free[1] = cuts[i + 1]!;
    }
    const full = !free;
    const clock = (t: number) => {
      const min = h * 60 + Math.round((t - first) / 60_000);
      return `${pad(Math.floor(min / 60) % 24)}:${pad(min % 60)}`;
    };
    const requested = touching.filter((b) => b.status === 'requested').length;
    let state: CellState;
    if (closed) state = 'closed';
    else if (full) state = 'booked';
    else if (requested > 0 && booked + requested >= units) state = 'requested';
    else if (new Date(startsAt).getTime() <= now) state = 'past';
    else if (!inHours) state = 'shut';
    else if (booked > 0 || requested > 0) state = 'partly';
    else state = 'free';
    out.push({ start: `${pad(h)}:00`, startsAt, state, booked, requested, units, bookingIds: touching.map((b) => b.id), closed, full, freeFrom: free ? clock(free[0]) : null, freeTo: free ? clock(free[1]) : null });
  }
  return out;
}

// --- Slot types -------------------------------------------------------------------------
//
// A space may sell named slot types instead of plain hours: a fixed length, one price for the whole slot, and the days and
// times it runs ("Evening 5-a-side", 90 minutes, Mon to Fri 17:00 to 22:00). Peak prices are just two types with different
// hours. Types may overlap: the first booking takes the unit and the other type loses that time. WaitApp's
// lib/utils/slotTypes.ts is a port of this block with the same test cases, so both apps offer and price the same slots.

export const START_STEPS = [0, 15, 30, 60] as const; // 0 = back to back

/** Minutes since midnight of a closing time, where "00:00" and "24:00" both mean the end of the day. */
function endMinutes(v: string): number {
  const m = toMinutes(v) ?? 1440;
  return m === 0 ? 1440 : m;
}

export const slotTypeSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
    name: z.string().trim().min(1, 'Name the slot type').max(40),
    minutes: z.number().int().min(15).max(720).multipleOf(15),
    /** For the whole slot. Null or 0 is free. */
    price: z.number().min(0).max(1_000_000).nullable(),
    days: z.array(z.enum(DAY_KEYS)).min(1, 'Choose at least one day'),
    from: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time'),
    to: z.string().regex(/^([01]\d|2[0-4]):[0-5]\d$/, 'Choose a time'),
    everyMin: z.union([z.literal(0), z.literal(15), z.literal(30), z.literal(60)]),
  })
  .refine((v) => endMinutes(v.to) - (toMinutes(v.from) ?? 0) >= v.minutes, { message: 'The hours are shorter than one slot.' });
export type SlotType = z.infer<typeof slotTypeSchema>;

export const slotTypesSchema = z
  .array(slotTypeSchema)
  .max(20)
  .refine((v) => new Set(v.map((t) => t.id)).size === v.length, { message: 'Two slot types share an id.' });

export type SlotState = 'free' | 'last' | 'booked' | 'closed' | 'past' | 'soon' | 'far';

export interface DaySlot {
  /** Unique within a day: slot type and start time. */
  key: string;
  sessionId: string;
  name: string;
  minutes: number;
  price: number | null;
  start: string;
  end: string;
  startsAt: string;
  endsAt: string;
  units: number;
  unitsFree: number;
  state: SlotState;
  /** Why it is closed, as the venue wrote it. */
  reason: string | null;
}

export interface DaySlotsInput {
  date: string;
  window: { open: number; close: number } | null;
  types: SlotType[];
  unitIds: string[];
  /** Confirmed bookings only. */
  bookings: UnitBooking[];
  /** Closures that cover this space (its own and venue-wide). */
  closures?: { startsAt: string; endsAt: string; reason?: string | null }[];
  now?: Date;
  minNoticeMin?: number;
  maxDaysAhead?: number | null;
  timeZone?: string;
}

/** True when `date` is further ahead than the venue takes bookings. */
export function beyondDaysAhead(date: string, maxDaysAhead: number | null | undefined, now: Date = new Date(), zone: string = DEFAULT_ZONE): boolean {
  return maxDaysAhead != null && date > addDaysYmd(venueYmd(now, zone), maxDaysAhead);
}

/** Every slot the space sells on a day, with its state. Slots that can't be booked are kept so a busy day looks busy. */
export function daySlots(input: DaySlotsInput): DaySlot[] {
  const { date, window, unitIds, bookings } = input;
  if (!window || unitIds.length === 0) return [];
  const now = (input.now ?? new Date()).getTime();
  const notice = Math.max(0, input.minNoticeMin ?? 0) * 60_000;
  const far = beyondDaysAhead(date, input.maxDaysAhead, input.now ?? new Date(), input.timeZone);
  const dayStart = venueInstant(date, '00:00', input.timeZone).getTime();
  const day = DAY_KEYS[weekdayOf(date)]!;
  const out: DaySlot[] = [];
  for (const t of input.types) {
    if (!t.days.includes(day)) continue;
    const step = t.everyMin || t.minutes;
    const last = Math.min(endMinutes(t.to), window.close) - t.minutes;
    for (let min = toMinutes(t.from) ?? 0; min <= last; min += step) {
      if (min < window.open) continue;
      const startMs = dayStart + min * 60_000;
      const endMs = startMs + t.minutes * 60_000;
      const startsAt = new Date(startMs).toISOString();
      const endsAt = new Date(endMs).toISOString();
      const closure = (input.closures ?? []).find((c) => overlaps(c.startsAt, c.endsAt, startsAt, endsAt));
      const unitsFree = closure ? 0 : unitIds.filter((u) => !bookings.some((b) => b.unitId === u && overlaps(b.startsAt, b.endsAt, startsAt, endsAt))).length;
      let state: SlotState;
      if (startMs <= now) state = 'past';
      else if (closure) state = 'closed';
      else if (unitsFree === 0) state = 'booked';
      else if (startMs < now + notice) state = 'soon';
      else if (far) state = 'far';
      else state = unitsFree === 1 && unitIds.length > 1 ? 'last' : 'free';
      out.push({
        key: `${t.id}@${hhmm(min)}`,
        sessionId: t.id,
        name: t.name,
        minutes: t.minutes,
        price: t.price,
        start: hhmm(min),
        end: hhmm(min + t.minutes),
        startsAt,
        endsAt,
        units: unitIds.length,
        unitsFree,
        state,
        reason: closure?.reason ?? null,
      });
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start) || a.minutes - b.minutes || a.name.localeCompare(b.name));
}

export const isBookable = (s: Pick<DaySlot, 'state'>) => s.state === 'free' || s.state === 'last';

/** The bookable slots, in the shape every availability answer uses. */
export function openSlots(slots: DaySlot[]): SpaceSlot[] {
  return slots
    .filter(isBookable)
    .map((s) => ({ start: s.start, startsAt: s.startsAt, maxHours: 0, unitsFree: s.unitsFree, sessionId: s.sessionId, name: s.name, minutes: s.minutes, price: s.price, end: s.end }));
}

/** Slot-type spaces: the free slots that follow on from `startTime` back to back, that one included. */
export function slotRun<T extends { start: string; end?: string; sessionId?: string }>(free: T[], sessionId: string | undefined, startTime: string, max = 8): T[] {
  const run: T[] = [];
  let next: string | undefined = startTime;
  while (run.length < max) {
    const slot: T | undefined = free.find((s) => s.sessionId === sessionId && s.start === next);
    if (!slot) break;
    run.push(slot);
    next = slot.end;
  }
  return run;
}

/**
 * The sports that can be played on a space: the ones it names, else the venue's. A name that matches nothing in the
 * catalogue counts for nothing, so a typing slip never leaves nothing to choose.
 */
export function sportsForSpace<T extends { name: string }>(catalogue: T[], spaceSports: string[] | null | undefined, venueSports: string[] | null | undefined): T[] {
  for (const names of [spaceSports, venueSports]) {
    const wanted = new Set((names ?? []).map((n) => n.trim().toLowerCase()));
    const found = catalogue.filter((s) => wanted.has(s.name.toLowerCase()));
    if (found.length) return found;
  }
  return catalogue;
}

/** A space without slot types, shown as one-hour slots at its hourly price. */
export function hourlySlotType(window: { open: number; close: number }, hourlyPrice: number | null): SlotType {
  return { id: 'hour', name: '', minutes: 60, price: hourlyPrice, days: [...DAY_KEYS], from: hhmm(window.open), to: window.close >= 1440 ? '24:00' : hhmm(window.close), everyMin: 60 };
}

export type DayLoad = 'plenty' | 'some' | 'almost' | 'full' | 'closed' | 'past';

/** How free a day is, for the calendar. */
export function dayLoad(slots: DaySlot[]): DayLoad {
  if (slots.length === 0 || slots.every((s) => s.state === 'closed')) return 'closed';
  const ahead = slots.filter((s) => s.state !== 'past' && s.state !== 'closed');
  if (ahead.length === 0) return 'past';
  const share = ahead.filter(isBookable).length / ahead.length;
  if (share === 0) return 'full';
  if (share <= 0.25) return 'almost';
  return share <= 0.6 ? 'some' : 'plenty';
}

export interface OpenStatus {
  open: boolean;
  /** Open with no hours set, or around the clock. */
  always: boolean;
  /** When open: the time it closes today (HH:MM). */
  closesAt: string | null;
  /** When closed: the next opening, within a week. */
  next: { ymd: string; time: string } | null;
}

/** "Open now, closes 22:00" or "Closed, opens 08:00 tomorrow", from the weekly hours and venue-wide closures. */
export function openStatus(hours: WeeklyHours | null | undefined, closures: ClosureLike[] = [], now: Date = new Date(), zone: string = DEFAULT_ZONE): OpenStatus {
  const whole = closures.filter((c) => !c.space_id);
  const closedAt = (ms: number) => whole.find((c) => new Date(c.starts_at).getTime() <= ms && new Date(c.ends_at).getTime() > ms);
  const today = venueYmd(now, zone);
  const nowMs = now.getTime();
  for (let i = 0; i <= 7; i += 1) {
    const ymd = addDaysYmd(today, i);
    const w = openWindowFor(ymd, hours);
    if (!w) continue;
    const start = venueInstant(ymd, '00:00', zone).getTime();
    const opens = start + w.open * 60_000;
    const shuts = start + w.close * 60_000;
    if (shuts <= nowMs) continue;
    const at = Math.max(opens, nowMs);
    const closure = closedAt(at);
    if (closure) {
      const reopens = new Date(closure.ends_at).getTime();
      if (reopens < shuts) return { open: false, always: false, closesAt: null, next: { ymd: venueYmd(new Date(reopens), zone), time: venueTime(new Date(reopens), zone) } };
      continue;
    }
    if (opens <= nowMs) {
      const always = !hours || Object.keys(hours).length === 0;
      return { open: true, always, closesAt: always ? null : hhmm(w.close), next: null };
    }
    return { open: false, always: false, closesAt: null, next: { ymd, time: hhmm(w.open) } };
  }
  return { open: false, always: false, closesAt: null, next: null };
}

/** The cheapest thing the space sells, for "from K300". Null when anything on it is free or unpriced. */
export function fromPrice(space: { hourly_price?: number | null; sessions?: SlotType[] | null }): number | null {
  if (space.sessions?.length) {
    const prices = space.sessions.map((t) => t.price ?? 0);
    return Math.min(...prices) || null;
  }
  return space.hourly_price || null;
}

// --- Rows -----------------------------------------------------------------------------

export const BOOKING_MODES = ['request', 'instant'] as const;
export type BookingMode = (typeof BOOKING_MODES)[number];

/**
 * Golf (G2): a space is sold either by the hour (pitches, courts, halls) or as a tee sheet: start times every
 * `intervalMin` minutes, up to `playersPerSlot` golfers each, priced per player and paid at the course. The venue's
 * closing time is its last tee time.
 */
export const SPACE_KINDS = ['hourly', 'tee'] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

export const teeConfigSchema = z.object({
  intervalMin: z.number().int().min(6).max(20),
  playersPerSlot: z.number().int().min(1).max(4),
  pricePerPlayer: z.number().min(0).max(1_000_000).nullable().optional(),
});
export type TeeConfig = z.infer<typeof teeConfigSchema>;

export const venueSpaceSchema = z.object({
  id: z.string().uuid(),
  venue_id: z.string().uuid(),
  name: z.string(),
  sports: z.array(z.string()).default([]),
  surface: z.string().nullable().optional(),
  size_note: z.string().nullable().optional(),
  unit_count: z.number().int().positive().default(1),
  hourly_price: z.coerce.number().nonnegative().nullable().optional(),
  currency: z.string().nullable().optional(),
  booking_mode: z.enum(BOOKING_MODES).default('request'),
  photos: z.array(z.string()).default([]),
  sort: z.number().int().default(0),
  active: z.boolean().default(true),
  waitapp_type_id: z.string().nullable().optional(),
  booking_kind: z.enum(SPACE_KINDS).default('hourly'),
  tee: teeConfigSchema.nullable().optional(),
  sessions: z.array(slotTypeSchema).default([]),
  min_notice_min: z.number().int().nonnegative().default(0),
  max_days_ahead: z.number().int().positive().nullable().optional(),
});
export type VenueSpace = z.infer<typeof venueSpaceSchema>;

export const venueClosureSchema = z.object({
  id: z.string(),
  venue_id: z.string().uuid(),
  space_id: z.string().nullable().optional(),
  starts_at: z.string(),
  ends_at: z.string(),
  reason: z.string().nullable().optional(),
});
export type VenueClosure = z.infer<typeof venueClosureSchema>;

// --- Inputs ---------------------------------------------------------------------------

const uuid = z.string().uuid();
/** True for a date that is on the calendar: 30 February is refused, not moved to March. */
export function isRealDate(ymd: string): boolean {
  const t = new Date(`${ymd}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === ymd;
}
const ymdSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date').refine(isRealDate, 'That date does not exist.');
/** Digits with the usual punctuation: the venue has to be able to ring it. */
const PHONE = /^\+?[\d\s().-]+$/;
const isPhone = (v: string) => PHONE.test(v) && v.replace(/\D/g, '').length >= 6;
const phoneSchema = z.string().trim().min(6, 'Enter a phone number.').max(30).refine(isPhone, 'Enter a phone number.');
const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time');

// partialRecord: a venue may list only the days it opens (a missing day is closed, like WaitApp's operatingHours).
export const weeklyHoursSchema = z.partialRecord(
  z.enum(DAY_KEYS),
  z.object({ open: timeSchema, close: z.string().regex(/^([01]\d|2[0-4]):[0-5]\d$/), closed: z.boolean().optional() }),
);

export const upsertSpaceSchema = z.object({
  venueId: uuid,
  spaceId: uuid.optional(),
  name: z.string().trim().min(1, 'Name the space').max(60),
  sports: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
  surface: z.string().trim().max(40).optional(),
  sizeNote: z.string().trim().max(60).optional(),
  unitCount: z.number().int().min(1).max(20).default(1),
  hourlyPrice: z.number().min(0).max(1_000_000).nullable().optional(),
  currency: z.string().trim().length(3).optional(),
  bookingMode: z.enum(BOOKING_MODES).default('request'),
  photos: z.array(z.string().url().max(500)).max(6).default([]),
  active: z.boolean().default(true),
  bookingKind: z.enum(SPACE_KINDS).default('hourly'),
  tee: teeConfigSchema.optional(),
  /** Left out = unchanged. An empty list goes back to booking by the hour. */
  sessions: slotTypesSchema.optional(),
  minNoticeMin: z.number().int().min(0).max(10_080).optional(),
  maxDaysAhead: z.number().int().min(1).max(365).nullable().optional(),
});
export type UpsertSpaceInput = z.infer<typeof upsertSpaceSchema>;

export const deleteSpaceSchema = z.object({ venueId: uuid, spaceId: uuid });
export type DeleteSpaceInput = z.infer<typeof deleteSpaceSchema>;

export const setHoursSchema = z.object({ venueId: uuid, hours: weeklyHoursSchema });
export type SetHoursInput = z.infer<typeof setHoursSchema>;

export const addClosureSchema = z
  .object({
    venueId: uuid,
    spaceId: z.string().min(1).max(80).optional(),
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    reason: z.string().trim().min(1, 'Give a reason players will see').max(120),
    cancelBookings: z.boolean().default(false),
  })
  .refine((v) => new Date(v.endsAt).getTime() > new Date(v.startsAt).getTime(), { message: 'The closure must end after it starts.' });
export type AddClosureInput = z.infer<typeof addClosureSchema>;

export const removeClosureSchema = z.object({ venueId: uuid, closureId: z.string().min(1).max(80) });
export type RemoveClosureInput = z.infer<typeof removeClosureSchema>;

export const walkInBookingSchema = z.object({
  venueId: uuid,
  spaceId: z.string().min(1).max(80),
  date: ymdSchema,
  startTime: timeSchema,
  hours: z.number().int().min(1).max(12).default(1),
  /** Spaces with slot types: which one (it sets the length and price). */
  sessionId: z.string().min(1).max(40).optional(),
  /** Tee times: how many golfers. */
  players: z.number().int().min(1).max(4).optional(),
  guestName: z.string().trim().min(2, 'Who is it for?').max(80),
  guestPhone: z.string().trim().max(30).refine((v) => !v || isPhone(v), 'Enter a phone number.').optional(),
  note: z.string().trim().max(200).optional(),
});
export type WalkInBookingInput = z.infer<typeof walkInBookingSchema>;

export const requestSpaceSchema = z.object({
  venueId: uuid,
  spaceId: z.string().min(1).max(80),
  date: ymdSchema,
  startTime: timeSchema,
  hours: z.number().int().min(1).max(8).default(1),
  sessionId: z.string().min(1).max(40).optional(),
  /** Slot types: how many back-to-back slots, so two hours of a 30-minute slot is 4. */
  count: z.number().int().min(1).max(8).default(1),
  /** Tee times: how many golfers (the tee time's length is the venue's interval, so `hours` is ignored). */
  players: z.number().int().min(1).max(4).optional(),
  weeks: z.number().int().min(1).max(12).default(1),
  teamId: uuid.optional(),
  matchId: uuid.optional(),
  fixtureId: uuid.optional(),
  /** Booked for a whole event (several spaces and days): the event's organisers can do this. */
  competitionId: uuid.optional(),
  note: z.string().trim().max(300).optional(),
  // Linked (WaitApp) venues need a contact for the venue; native venues use the profile.
  name: z.string().trim().min(2).max(80).optional(),
  phone: phoneSchema.optional(),
  // Who it is for. Once the venue confirms: a team hears and says if they are in, an open game goes public, and a
  // private booking stays private.
  purpose: z.enum(['team', 'open', 'private']).optional(),
  game: z
    .object({
      /** Team bookings: a training session or a match. */
      kind: z.enum(['training', 'match']).optional(),
      opponentTeamId: uuid.optional(),
      sportId: uuid.optional(),
      capacity: z.number().int().min(2).max(100).optional(),
      level: z.enum(['recreational', 'intermediate', 'competitive']).optional(),
      circleId: uuid.optional(),
      /** Open games: who it is for. */
      crowd: z.enum(['adults', 'women', 'men']).optional(),
      title: z.string().trim().max(80).optional(),
      /** Private bookings: make a private game so people can be invited. */
      invite: z.boolean().optional(),
    })
    .optional(),
  // Send even though some weeks are taken (the player saw the list and agreed).
  skipTaken: z.boolean().default(false),
});
export type RequestSpaceInput = z.infer<typeof requestSpaceSchema>;

export const respondSpaceBookingSchema = z
  .object({
    venueId: uuid,
    bookingId: z.string().min(1).max(80).optional(),
    groupId: uuid.optional(),
    decision: z.enum(['confirm', 'decline']),
    mode: z.enum(['all', 'free_only']).default('free_only'),
    note: z.string().trim().max(300).optional(),
  })
  .refine((v) => Boolean(v.bookingId || v.groupId), { message: 'Pick a booking.' });
export type RespondSpaceBookingInput = z.infer<typeof respondSpaceBookingSchema>;

export const cancelSpaceBookingSchema = z
  .object({
    // Sent by the venue's own screens: on a WaitApp-linked venue the calendar's ids are WaitApp booking ids.
    venueId: uuid.optional(),
    bookingId: z.string().min(1).max(80).optional(),
    groupId: uuid.optional(),
    reason: z.string().trim().max(200).optional(),
    /** The booker also calls off the game the booking made. */
    cancelGame: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.bookingId || v.groupId), { message: 'Pick a booking.' });
export type CancelSpaceBookingInput = z.infer<typeof cancelSpaceBookingSchema>;

export const checkInSpaceBookingSchema = z.object({ venueId: uuid, bookingId: z.string().min(1).max(80) });
export type CheckInSpaceBookingInput = z.infer<typeof checkInSpaceBookingSchema>;

export const venueStaffSchema = z.object({ venueId: uuid, email: z.string().trim().email().max(120) });
export type VenueStaffInput = z.infer<typeof venueStaffSchema>;
export const removeVenueStaffSchema = z.object({ venueId: uuid, userId: uuid });
export const venueInviteSchema = z.object({ venueId: uuid });
export const venueInviteClaimSchema = z.object({ code: z.string().trim().min(4).max(40) });
export type RemoveVenueStaffInput = z.infer<typeof removeVenueStaffSchema>;

/** Price line for players. Native venues never take money: the venue collects it. */
export function priceLine(space: { hourly_price?: number | null; currency?: string | null }, hours: number, linked: boolean): string | null {
  if (space.hourly_price == null || space.hourly_price <= 0) return 'Free';
  const total = space.hourly_price * hours;
  const amount = `${space.currency ?? ''} ${total.toLocaleString('en', { maximumFractionDigits: 2 })}`.trim();
  return linked ? `${amount}, paid through WaitApp` : `${amount}, pay at the venue`;
}

/** Booking without an account: the slot, and how to reach the person. Private bookings only. */
export const guestBookingSchema = z.object({
  venueId: uuid,
  spaceId: z.string().min(1).max(80),
  date: ymdSchema,
  startTime: timeSchema,
  hours: z.number().int().min(1).max(8).default(1),
  sessionId: z.string().min(1).max(40).optional(),
  /** Slot types: how many back-to-back slots, so two hours of a 30-minute slot is 4. */
  count: z.number().int().min(1).max(8).default(1),
  players: z.number().int().min(1).max(4).optional(),
  weeks: z.number().int().min(1).max(12).default(1),
  note: z.string().trim().max(300).optional(),
  email: z.string().trim().toLowerCase().email().max(120),
  name: z.string().trim().min(2).max(80),
  phone: phoneSchema,
  ageConfirmed: z.literal(true, { message: 'You need to be 13 or older to book.' }),
});
export type GuestBookingInput = z.infer<typeof guestBookingSchema>;
