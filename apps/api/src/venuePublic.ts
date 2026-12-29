import type { SupabaseClient } from '@supabase/supabase-js';
import {
  addDaysYmd,
  beyondDaysAhead,
  computeSpaceSlots,
  closuresAsBookings,
  dayLoad,
  daySlots,
  hourlySlotType,
  openWindowFor,
  overlaps,
  unitIdsFor,
  venueInstant,
  venueTime,
  venueYmd,
  zoneOr,
  DEFAULT_COUNTRY,
  DEFAULT_ZONE,
  type DayLoad,
  type DaySlot,
  type UnitBooking,
  type WeeklyHours,
} from '@chabuka/shared';
import { ActionError } from './actions.js';
import { cachedCalendar, isLinked, listSpaces, loadVenueRow } from './venueBooking.js';
import type { CalBooking, ClosureView, SpaceView, VenueRow } from './venueBooking.js';

// What anyone may see of a venue, signed in or not: hours, spaces, and every slot with its state. It reads what the
// venue's own calendar reads and hands on none of the names, phone numbers or notes. A booking is only "booked", unless
// it is the viewer's own or it belongs to an open game the organiser made public.

type Deps = { fetch?: typeof fetch; now?: Date };

export interface PublicGame {
  id: string;
  title: string;
  sport: string | null;
  startsAt: string;
  /** Null is no limit. */
  capacity: number | null;
  placesLeft: number | null;
  level: string | null;
}

export interface PublicSlot extends DaySlot {
  /** Booked by the viewer. */
  mine?: boolean;
  /** An open game playing in this slot, which anyone can join. */
  game?: PublicGame;
  /** By-the-hour spaces: the longest booking that fits from this start. */
  maxHours?: number;
}

export interface PublicDay {
  date: string;
  closed: boolean;
  load: DayLoad;
  slots: PublicSlot[];
}

async function approvedVenue(svc: SupabaseClient, venueId: string): Promise<VenueRow> {
  const venue = await loadVenueRow(svc, venueId);
  if (venue.status !== 'approved') throw new ActionError(404, 'Venue not found.');
  return venue;
}

/** Open games at this venue that anyone may join, soonest first. */
async function openGames(svc: SupabaseClient, venueId: string, now: Date): Promise<PublicGame[]> {
  const { data } = await svc
    .from('matches')
    .select('id,title,sport_id,starts_at,capacity,level,status,visibility,kind')
    .eq('venue_id', venueId)
    .eq('visibility', 'public')
    .in('status', ['open', 'full', 'game_on'])
    .gte('starts_at', now.toISOString())
    .order('starts_at')
    .limit(60);
  const rows = ((data ?? []) as { id: string; title: string; sport_id: string; starts_at: string; capacity: number | null; level: string | null; kind: string }[]).filter((m) => m.kind === 'players');
  if (!rows.length) return [];
  const [{ data: joined }, { data: sports }] = await Promise.all([
    svc.from('match_participants').select('match_id,status').in('match_id', rows.map((r) => r.id)),
    svc.from('sports').select('id,name').in('id', [...new Set(rows.map((r) => r.sport_id))]),
  ]);
  const count = new Map<string, number>();
  for (const p of (joined ?? []) as { match_id: string; status: string }[]) {
    if (p.status === 'joined') count.set(p.match_id, (count.get(p.match_id) ?? 0) + 1);
  }
  const sportName = new Map(((sports ?? []) as { id: string; name: string }[]).map((s) => [s.id, s.name]));
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    sport: sportName.get(r.sport_id) ?? null,
    startsAt: r.starts_at,
    capacity: r.capacity,
    placesLeft: r.capacity == null ? null : Math.max(0, r.capacity - (count.get(r.id) ?? 0)),
    level: r.level,
  }));
}

export async function publicVenue(svc: SupabaseClient, venueId: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const venue = await approvedVenue(svc, venueId);
  const { data: row, error: rowError } = await svc.from('venues').select('id,name,area,lat,lng,sports,facility_types,price_note,contact,photos,owner_id').eq('id', venueId).single();
  if (rowError || !row) throw new ActionError(503, 'Could not load the venue. Try again.');
  const info = row as { id: string; name: string; area: string | null; lat: number | null; lng: number | null; sports: string[] | null; facility_types: string[] | null; price_note: string | null; contact: string | null; photos: string[] | null; owner_id: string | null };
  // A linked venue's spaces live on WaitApp. If that is unreachable the venue still shows, just without booking.
  const listed = await listSpaces(svc, venueId, deps).catch(() => null);
  const { data: closures } = isLinked(venue)
    ? { data: null }
    : await svc.from('venue_closures').select('id,space_id,starts_at,ends_at,reason').eq('venue_id', venueId).gt('ends_at', now.toISOString()).order('starts_at').limit(20);
  const linkedClosures = isLinked(venue) ? (await cachedCalendar(svc, venue, venueYmd(now, zoneOr(venue.time_zone)), 31, deps).catch(() => null))?.closures : null;
  return {
    venue: {
      id: info.id,
      name: info.name,
      area: info.area,
      lat: info.lat,
      lng: info.lng,
      sports: info.sports ?? [],
      facilityTypes: info.facility_types ?? [],
      priceNote: info.price_note,
      contact: info.contact,
      photos: info.photos ?? [],
      claimed: !!info.owner_id,
      timeZone: zoneOr(venue.time_zone),
      countryCode: venue.country_code ?? DEFAULT_COUNTRY,
    },
    linked: isLinked(venue),
    hours: (listed?.hours ?? venue.opening_hours ?? {}) as WeeklyHours,
    closures: ((closures ?? linkedClosures ?? []) as ClosureView[]).filter((c) => new Date(c.ends_at) > now),
    spaces: (listed?.spaces ?? [])
      .filter((s) => s.active)
      // Only what a player needs: nothing about how the venue set the space up elsewhere.
      .map(({ waitapp_type_id: _w, ...s }) => s),
    games: await openGames(svc, venueId, now),
  };
}

/** Every slot of one space on one day, whatever way the space is sold. */
export function spaceDay(space: SpaceView, date: string, hours: WeeklyHours, bookings: CalBooking[], closures: ClosureView[], now: Date, zone: string = DEFAULT_ZONE): PublicSlot[] {
  const window = openWindowFor(date, hours);
  if (!window) return [];
  const units = unitIdsFor(space.unit_count);
  const held = bookings.filter((b) => b.spaceId === space.id && b.status === 'confirmed');
  const mine = closures.filter((c) => !c.space_id || c.space_id === space.id).map((c) => ({ startsAt: c.starts_at, endsAt: c.ends_at, reason: c.reason }));

  if (space.booking_kind === 'tee' && space.tee) {
    const tee = space.tee;
    const out: PublicSlot[] = [];
    for (let min = window.open; min <= window.close && min < 1440; min += tee.intervalMin) {
      const startsAt = new Date(venueInstant(date, '00:00', zone).getTime() + min * 60_000).toISOString();
      const endsAt = new Date(new Date(startsAt).getTime() + tee.intervalMin * 60_000).toISOString();
      const closure = mine.find((c) => overlaps(c.startsAt, c.endsAt, startsAt, endsAt));
      const taken = held.filter((b) => new Date(b.startsAt).getTime() === new Date(startsAt).getTime()).reduce((n, b) => n + (b.players ?? 1), 0);
      const left = closure ? 0 : Math.max(0, tee.playersPerSlot - taken);
      const state = new Date(startsAt).getTime() <= now.getTime() ? 'past' : closure ? 'closed' : left === 0 ? 'booked' : left === 1 ? 'last' : 'free';
      out.push({
        key: `tee@${venueTime(startsAt, zone)}`, sessionId: 'tee', name: 'Tee time', minutes: tee.intervalMin, price: tee.pricePerPlayer ?? null,
        start: venueTime(startsAt, zone), end: venueTime(endsAt, zone), startsAt, endsAt, units: tee.playersPerSlot, unitsFree: left, state, reason: closure?.reason ?? null,
      });
    }
    return out;
  }

  const taken: UnitBooking[] = held.map((b) => ({ unitId: String(b.unitNo ?? 1), startsAt: b.startsAt, endsAt: b.endsAt }));
  const typed = space.sessions.length > 0;
  const slots: PublicSlot[] = daySlots({
    date,
    window,
    types: typed ? space.sessions : [hourlySlotType(window, space.hourly_price)],
    unitIds: units,
    bookings: taken,
    closures: mine,
    now,
    minNoticeMin: space.min_notice_min,
    maxDaysAhead: space.max_days_ahead,
    timeZone: zone,
  });
  if (typed) return slots;
  // By the hour: how many hours one unit stays free from each start.
  const soonest = new Date(now.getTime() + space.min_notice_min * 60_000);
  const runs = beyondDaysAhead(date, space.max_days_ahead, now, zone)
    ? []
    : computeSpaceSlots({ date, window, unitIds: units, bookings: [...taken, ...closuresAsBookings(closures, space.id, units)], now: soonest, timeZone: zone });
  const longest = new Map(runs.map((r) => [r.start, r.maxHours]));
  return slots.map((s) => ({ ...s, name: '', maxHours: longest.get(s.start) ?? 0 }));
}

export async function publicCalendar(svc: SupabaseClient, venueId: string, spaceId: string, from: string, days: number, viewerId: string | null, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const venue = await approvedVenue(svc, venueId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new ActionError(400, 'Choose a start date.');
  const span = Math.min(Math.max(1, days), 31);
  const cal = await cachedCalendar(svc, venue, from, span, deps);
  const space = cal.spaces.find((s) => s.id === spaceId && s.active);
  if (!space) throw new ActionError(404, 'That space is not available.');
  const here = cal.bookings.filter((b) => b.spaceId === space.id && b.status === 'confirmed');
  // Games made after a WaitApp booking are known only here.
  if (isLinked(venue) && here.length) {
    const { data } = await svc.from('waitapp_bookings').select('waitapp_reservation_id,match_id').eq('venue_id', venueId).in('waitapp_reservation_id', here.map((b) => b.id));
    const made = new Map(((data ?? []) as { waitapp_reservation_id: string; match_id: string | null }[]).map((r) => [r.waitapp_reservation_id, r.match_id]));
    for (const b of here) b.matchId ??= made.get(b.id) ?? null;
  }

  // Which of these are the viewer's: by our own records, never by anything the browser sends.
  const mine = new Set<string>();
  if (viewerId && here.length) {
    if (isLinked(venue)) {
      const { data } = await svc.from('waitapp_bookings').select('waitapp_reservation_id').eq('venue_id', venueId).eq('user_id', viewerId);
      for (const r of (data ?? []) as { waitapp_reservation_id: string }[]) mine.add(r.waitapp_reservation_id);
    } else {
      const { data } = await svc.from('bookings').select('id').eq('venue_id', venueId).eq('requester_id', viewerId).eq('source', 'player').eq('status', 'confirmed');
      for (const r of (data ?? []) as { id: string }[]) mine.add(r.id);
    }
  }
  const games = new Map((await openGames(svc, venueId, now)).map((g) => [g.id, g]));

  const out: PublicDay[] = [];
  for (let i = 0; i < span; i += 1) {
    const date = addDaysYmd(from, i);
    const slots = spaceDay(space, date, cal.hours, cal.bookings, cal.closures, now, zoneOr(venue.time_zone)).map((slot) => {
      const touching = here.filter((b) => overlaps(b.startsAt, b.endsAt, slot.startsAt, slot.endsAt));
      const game = touching.map((b) => (b.matchId ? games.get(b.matchId) : undefined)).find(Boolean);
      return {
        ...slot,
        ...(touching.some((b) => mine.has(b.id)) ? { mine: true } : {}),
        ...(game ? { game } : {}),
      };
    });
    out.push({ date, closed: openWindowFor(date, cal.hours) === null, load: dayLoad(slots), slots });
  }
  return { spaceId: space.id, today: venueYmd(now, zoneOr(venue.time_zone)), timeZone: zoneOr(venue.time_zone), days: out };
}
