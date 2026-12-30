import { placeOf } from './place.js';
import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  autoGroups,
  buildFlightsSchema,
  claimScorerSchema,
  createGolfDaySchema,
  enterGolfDaySchema,
  golfEntryIdSchema,
  golfLeaderboard,
  planFlights,
  playingHandicap,
  publishGolfResultsSchema,
  saveGolfScoresSchema,
  setSideResultSchema,
  updateGolfDaySettingsSchema,
} from '@chabuka/shared';
import type { GolfDaySettings, HoleScores } from '@chabuka/shared';
import { StaleError, change, commit, versionOf } from './lifecycle.js';
import { notes } from './notes.js';
import { ENTRY_TRIES, cancelEntry, entriesRefunded, entryPaid, saveEntry } from './entries.js';
import { ActionError } from './actions.js';
import { detailColumns } from './competitions.js';
import { getCourse, roundsFromGolfDay } from './golf.js';
import type { CourseView } from './golf.js';
import { sellerCall } from './sellers.js';
import { saleEnd } from './sales.js';
import { DEFAULT_ZONE } from '@chabuka/shared';
import { refusePast } from './pastDates.js';

// Golf days (G3) and their scoring (G4). Modelled on races (races.ts): a competition row with kind 'golf_day', individual
// entries held for 30 minutes while a paid entry is checked out on WaitApp (ref "golf:<entryId>"), flights of up to four,
// then hole-by-hole scores kept by one scorer per flight with the organiser able to correct anything until results are
// published.

const PENDING_HOLD_MS = 30 * 60_000;
type Deps = { now?: Date; fetch?: typeof fetch };

/** Scores can be entered from this long before the first tee time. */
const SCORING_OPENS_BEFORE_MS = 30 * 60_000;

interface GolfDayRow {
  id: string;
  organiser_id: string;
  sport_id: string;
  name: string;
  kind: string;
  status: string;
  area: string | null;
  location: string | null;
  starts_on: string;
  description: string | null;
  banner_url: string | null;
  circle_id?: string | null;
  org_id?: string | null;
  golf_settings: GolfDaySettings | null;
  golf_results_published_at: string | null;
  waitapp_event_id: string | null;
  waitapp_checkout_url: string | null;
  registration_closes_at: string | null;
  [k: string]: unknown;
}

interface EntryRow {
  id: string;
  competition_id: string;
  /** Null for a guest entry made on WaitApp (no Chabuka account): see guest_email. */
  user_id: string | null;
  guest_email?: string | null;
  player_name: string;
  handicap_index: number | string;
  phone: string | null;
  status: 'pending_payment' | 'confirmed' | 'cancelled' | 'refunded';
  flight_id: string | null;
  paid_ref: string | null;
  ticket_ids: string[] | null;
  checked_in_at: string | null;
  created_at: string;
}

interface FlightRow {
  id: string;
  competition_id: string;
  label: string;
  tee_time: string | null;
  start_hole: number;
  sort: number;
  scorer_entry_id: string | null;
}

export async function loadGolfDay(svc: SupabaseClient, id: string): Promise<GolfDayRow & { golf_settings: GolfDaySettings }> {
  const { data } = await svc.from('competitions').select('*').eq('id', id).maybeSingle();
  const g = data as GolfDayRow | null;
  if (!g || g.kind !== 'golf_day' || !g.golf_settings) throw new ActionError(404, 'Golf day not found.');
  return g as GolfDayRow & { golf_settings: GolfDaySettings };
}

const requireOrganiser = (g: GolfDayRow, userId: string) => {
  if (g.organiser_id !== userId) throw new ActionError(403, 'Only the organiser can do that.');
};

function refuseCancelled(g: GolfDayRow) {
  if (g.status === 'cancelled') throw new ActionError(409, 'This golf day was cancelled.');
}

/** A side contest is played on a hole the course has. */
function checkContestHoles(contests: { hole: number }[], holes: number) {
  const beyond = contests.find((c) => c.hole > holes);
  if (beyond) throw new ActionError(400, `This course has ${holes} holes: there is no hole ${beyond.hole} for a side contest.`);
}

const hcp = (e: Pick<EntryRow, 'handicap_index'>) => Number(e.handicap_index);
const holding = (e: EntryRow, now: Date) => e.status === 'confirmed' || (e.status === 'pending_payment' && now.getTime() - new Date(e.created_at).getTime() < PENDING_HOLD_MS);

async function entriesOf(svc: SupabaseClient, golfDayId: string): Promise<EntryRow[]> {
  const { data } = await svc.from('golf_entries').select('*').eq('competition_id', golfDayId);
  return (data ?? []) as EntryRow[];
}

async function flightsOf(svc: SupabaseClient, golfDayId: string): Promise<FlightRow[]> {
  const { data } = await svc.from('golf_flights').select('*').eq('competition_id', golfDayId).order('sort');
  return ((data ?? []) as FlightRow[]).sort((a, b) => a.sort - b.sort);
}

/** The course must be one the organiser can use: a course at an approved venue, or one they entered themselves. */
async function usableCourse(svc: SupabaseClient, userId: string, courseId: string): Promise<CourseView> {
  const course = await getCourse(svc, courseId);
  if (course.venueId) {
    const { data } = await svc.from('venues').select('status').eq('id', course.venueId).maybeSingle();
    if ((data as { status?: string } | null)?.status !== 'approved') throw new ActionError(409, 'That course is not open yet.');
  } else {
    const { data } = await svc.from('golf_courses').select('created_by').eq('id', courseId).maybeSingle();
    if ((data as { created_by?: string } | null)?.created_by !== userId) throw new ActionError(403, 'Pick a course on Chabuka or one you entered.');
  }
  return course;
}

// --- Setup ------------------------------------------------------------------------------------------

export async function createGolfDay(svc: SupabaseClient, userId: string, raw: unknown) {
  const parsed = createGolfDaySchema.safeParse(raw);
  if (!parsed.success) throw new ActionError(400, parsed.error.issues[0]?.message ?? 'Check the golf day.');
  const input = parsed.data;
  input.settings.currency ??= (await placeOf(svc, 'profiles', userId)).currency;
  const course = await usableCourse(svc, userId, input.settings.courseId);
  checkContestHoles(input.settings.sideContests, course.holes);
  const { data: sport } = await svc.from('sports').select('id').eq('name', 'golf').maybeSingle();
  if (!sport) throw new ActionError(503, 'Golf is not set up yet.');
  const id = crypto.randomUUID();
  const { error } = await svc.from('competitions').insert({
    id,
    organiser_id: userId,
    sport_id: (sport as { id: string }).id,
    name: input.name,
    kind: 'golf_day',
    format: 'golf',
    category: input.category,
    area: input.area,
    starts_on: input.settings.firstTeeAt.slice(0, 10),
    max_entries: input.settings.fieldLimit,
    status: 'registration',
    requires_approval: false,
    golf_settings: input.settings,
    ...detailColumns({ ...input, location: input.location ?? course.name }),
  });
  if (error) throw new ActionError(500, 'Could not create the golf day.');
  return { competitionId: id };
}

export async function updateGolfDaySettings(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = updateGolfDaySettingsSchema.parse(raw);
  const g = await loadGolfDay(svc, input.competitionId);
  requireOrganiser(g, userId);
  refuseCancelled(g);
  if (input.settings.firstTeeAt !== g.golf_settings.firstTeeAt) refusePast(input.settings.firstTeeAt, 'the golf day');
  checkContestHoles(input.settings.sideContests, (await getCourse(svc, input.settings.courseId)).holes);
  if (input.settings.courseId !== g.golf_settings.courseId) {
    const entries = await entriesOf(svc, g.id);
    const { data } = entries.length ? await svc.from('golf_scores').select('entry_id').in('entry_id', entries.map((e) => e.id)).limit(1) : { data: [] };
    if ((data ?? []).length) throw new ActionError(409, 'Scores are already in: the course can no longer change.');
    await usableCourse(svc, userId, input.settings.courseId);
  }
  if (g.waitapp_event_id && input.settings.entryFee !== g.golf_settings.entryFee) {
    throw new ActionError(409, 'Paid entries are on sale: change the fee on WaitApp instead.');
  }
  await svc.from('competitions').update({ golf_settings: input.settings, max_entries: input.settings.fieldLimit }).eq('id', g.id);
  return { state: 'saved' };
}

/** A paid golf day goes on sale on WaitApp (one ticket type, "Entry"). Free ones need nothing. */
export async function openGolfEntries(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const { competitionId } = publishGolfResultsSchema.parse(raw);
  const g = await loadGolfDay(svc, competitionId);
  requireOrganiser(g, userId);
  refuseCancelled(g);
  const s = g.golf_settings;
  if (s.entryFee <= 0) return { state: 'free', checkoutUrl: null };
  if (g.waitapp_event_id) return { state: 'open', checkoutUrl: g.waitapp_checkout_url };
  const { status, data } = await sellerCall(
    svc,
    userId,
    { saleId: g.id, orgId: g.org_id, circleId: g.circle_id },
    '/api/partner/chabuka/events',
    {
      method: 'POST',
      body: {
        chabukaMatchId: g.id,
        // Tickets for this event are only sold through an entry (WaitApp refuses a bare ticket without one).
        entryKind: 'golf_day',
        title: g.name,
        ...(g.description ? { description: g.description.slice(0, 1000) } : {}),
        date: s.firstTeeAt,
        endDate: saleEnd(s.firstTeeAt, s.firstTeeAt, DEFAULT_ZONE),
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
    throw new ActionError(status === 409 ? 409 : 400, typeof data['error'] === 'string' ? (data['error'] as string) : 'WaitApp could not put the golf day on sale.');
  }
  await svc.from('competitions').update({ waitapp_event_id: data['eventId'], waitapp_checkout_url: String(data['checkoutUrl'] ?? '') }).eq('id', g.id);
  return { state: 'open', checkoutUrl: String(data['checkoutUrl'] ?? '') };
}

// --- Entering ---------------------------------------------------------------------------------------

/** Enter a golfer. `userId` null = a guest entry made on WaitApp, identified by deps.guestEmail. Same rules apply. */
export async function enterGolfDay(svc: SupabaseClient, userId: string | null, raw: unknown, deps: Deps & { guestEmail?: string } = {}) {
  const parsed = enterGolfDaySchema.safeParse(raw);
  if (!parsed.success) throw new ActionError(400, parsed.error.issues[0]?.message ?? 'Check the entry.');
  const input = parsed.data;
  const now = deps.now ?? new Date();
  return change(async () => {
  const version = await versionOf(svc, 'competitions', input.competitionId);
  const g = await loadGolfDay(svc, input.competitionId);
  const s = g.golf_settings;
  if (g.status !== 'registration') throw new ActionError(409, 'Entries for this golf day are closed.');
  if (g.registration_closes_at && new Date(g.registration_closes_at) < now) throw new ActionError(409, 'Entries for this golf day have closed.');
  if (input.handicapIndex > s.maxHandicap) throw new ActionError(409, `This golf day takes handicaps up to ${s.maxHandicap}.`);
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
  if (!free && !g.waitapp_checkout_url) throw new ActionError(409, 'Paid entry for this golf day is not open yet. Check back soon.');
  const row = {
    id,
    competition_id: g.id,
    user_id: userId,
    ...(guestEmail ? { guest_email: guestEmail, source: 'waitapp' } : {}),
    player_name: input.playerName,
    handicap_index: input.handicapIndex,
    phone: input.phone,
    status: free ? 'confirmed' : 'pending_payment',
    ticket_ids: [] as string[],
    created_at: now.toISOString(),
  };
  await saveEntry(svc, 'golf_entries', { id: g.id, version }, userId, row, free ? { told: [{ to: [userId], type: 'golf_entry_confirmed', payload: { competitionId: g.id, title: g.name, player: input.playerName } }] } : {});
  if (free) return { state: 'confirmed', entryId: id, checkoutUrl: null };
  const sep = g.waitapp_checkout_url!.includes('?') ? '&' : '?';
  const checkoutUrl = `${g.waitapp_checkout_url}${sep}cref=${encodeURIComponent(`golf:${id}`)}&qty=1`;
  return { state: 'pending_payment', entryId: id, checkoutUrl, holdMinutes: PENDING_HOLD_MS / 60_000 };
  }, ENTRY_TRIES);
}

/** ticket.issued with ref "golf:<entryId>": the entry is paid. Idempotent on the payment id. */
export async function confirmGolfFromTicket(svc: SupabaseClient, t: { eventId: string; paymentId: string; ticketIds: string[]; ref: string }): Promise<{ handled: boolean }> {
  const entryId = /^golf:([0-9a-f-]{36})$/i.exec(t.ref)?.[1];
  if (!entryId) return { handled: false };
  return entryPaid<EntryRow>(
    svc,
    'golf_entries',
    entryId,
    t,
    (e) => e.player_name,
    async (e) => {
      const g = await loadGolfDay(svc, e.competition_id);
      if (g.waitapp_event_id !== t.eventId) throw new ActionError(400, 'That payment is for another event.');
      return g;
    },
    async (entry, g) => ({ told: [{ to: [entry.user_id], type: 'golf_entry_confirmed', payload: { competitionId: g.id, title: g.name, player: entry.player_name } }] }),
  );
}

/** The WaitApp event behind a golf day, if `eventId` is one. */
export async function golfDayForEvent(svc: SupabaseClient, eventId: string): Promise<GolfDayRow | null> {
  const { data } = await svc.from('competitions').select('*').eq('waitapp_event_id', eventId).maybeSingle();
  const g = data as GolfDayRow | null;
  return g && g.kind === 'golf_day' ? g : null;
}

export async function golfTicketsRefunded(svc: SupabaseClient, g: GolfDayRow, ticketIds: string[]) {
  const hit = (await entriesOf(svc, g.id)).filter((e) => (e.ticket_ids ?? []).some((t) => ticketIds.includes(t)) && e.status !== 'refunded');
  return entriesRefunded(svc, 'golf_entries', hit, 'golf_entry_refunded', (e) => ({ competitionId: g.id, title: g.name, player: e.player_name }), { flight_id: null });
}

export async function cancelGolfEntry(svc: SupabaseClient, userId: string, raw: unknown) {
  const { entryId } = golfEntryIdSchema.parse(raw);
  return cancelEntry<EntryRow>(svc, 'golf_entries', userId, entryId, () => new ActionError(404, 'Entry not found.'), async (entry) => {
    const g = await loadGolfDay(svc, entry.competition_id);
    const organiser = g.organiser_id === userId;
    if (entry.user_id !== userId && !organiser) throw new ActionError(403, 'Only the player who entered or the organiser can cancel.');
    if (entry.paid_ref && !organiser && entry.status === 'confirmed') throw new ActionError(409, 'This entry is paid. Ask the organiser: refunds are handled on WaitApp under their policy.');
    if (!organiser && g.golf_results_published_at) throw new ActionError(409, 'Results are published, so your entry is part of the record.');
    if (organiser) return { told: { to: [entry.user_id], type: 'golf_entry_cancelled', payload: { competitionId: g.id, title: g.name, player: entry.player_name } } };
    return { told: entry.status === 'confirmed' ? { to: [g.organiser_id], type: 'entry_pulled_out', payload: { competitionId: g.id, title: g.name, who: entry.player_name, kind: 'golf' } } : null };
  }, { flight_id: null });
}

// --- Flights ----------------------------------------------------------------------------------------

export async function buildFlights(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = buildFlightsSchema.parse(raw);
  return change(async () => {
  const version = await versionOf(svc, 'competitions', input.competitionId);
  const g = await loadGolfDay(svc, input.competitionId);
  requireOrganiser(g, userId);
  refuseCancelled(g);
  if (g.golf_results_published_at) throw new ActionError(409, 'Results are published.');
  const course = await getCourse(svc, g.golf_settings.courseId);
  // Only confirmed (paid or free) players are grouped; a payment still in progress joins when it lands.
  const confirmed = (await entriesOf(svc, g.id)).filter((e) => e.status === 'confirmed');
  const ids = new Set(confirmed.map((e) => e.id));
  let groups: string[][];
  if (input.mode === 'manual') {
    groups = input.groups ?? [];
    const seen = new Set<string>();
    for (const grp of groups) {
      for (const id of grp) {
        if (!ids.has(id)) throw new ActionError(400, 'Every player in a flight must have a confirmed entry.');
        if (seen.has(id)) throw new ActionError(400, 'A player can only be in one flight.');
        seen.add(id);
      }
    }
  } else {
    groups = autoGroups(confirmed.map((e) => ({ id: e.id, handicapIndex: hcp(e) })));
  }
  if (!groups.length) throw new ActionError(409, 'No confirmed players to group yet.');
  const plan = planFlights(groups, g.golf_settings, course.holes);
  const byId = new Map(confirmed.map((e) => [e.id, e]));
  const made = plan.map((f, i) => ({
    id: crypto.randomUUID(),
    sort: i,
    entryIds: f.entryIds,
    label: f.label,
    teeTime: f.teeTime,
    startHole: f.startHole,
    players: f.entryIds.map((e) => byId.get(e)?.player_name ?? 'Player'),
  }));
  // The new flights replace the old ones in one step: nobody opens a golf day with half its flights.
  await commit(svc, {
    checks: [{ table: 'competitions', id: g.id, version, touch: true }],
    event: {
      entity: 'competitions',
      entity_id: g.id,
      type: 'flights_built',
      actor_id: userId,
      data: notes(
        null,
        input.notify
          ? made.map((f) => ({ to: f.entryIds.map((e) => byId.get(e)?.user_id), type: 'golf_flight', payload: { competitionId: g.id, title: g.name, flight: f.label, teeTime: f.teeTime, startHole: f.startHole, players: f.players } }))
          : [],
      ),
    },
    writes: [
      { op: 'update', table: 'golf_entries', where: { competition_id: g.id }, set: { flight_id: null } },
      { op: 'delete', table: 'golf_flights', where: { competition_id: g.id } },
      { op: 'insert', table: 'golf_flights', rows: made.map((f) => ({ id: f.id, competition_id: g.id, label: f.label, tee_time: f.teeTime, start_hole: f.startHole ?? 1, sort: f.sort })) },
      ...made.map((f) => ({ op: 'update' as const, table: 'golf_entries', where: { id: f.entryIds }, set: { flight_id: f.id } })),
    ],
  });
  return { state: 'built', flights: made.map(({ id, label, teeTime, startHole, players }) => ({ id, label, teeTime, startHole, players })) };
  });
}

// --- Scoring (G4) -----------------------------------------------------------------------------------

/** A player in a flight takes the card for the whole flight (only while no one else has it). */
export async function claimScorer(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = claimScorerSchema.parse(raw);
  const g = await loadGolfDay(svc, input.competitionId);
  refuseCancelled(g);
  if (g.golf_results_published_at) throw new ActionError(409, 'Results are published.');
  const flight = (await flightsOf(svc, g.id)).find((f) => f.id === input.flightId);
  if (!flight) throw new ActionError(404, 'Flight not found.');
  const mine = (await entriesOf(svc, g.id)).find((e) => e.flight_id === flight.id && e.user_id === userId && e.status === 'confirmed');
  if (!mine && g.organiser_id !== userId) throw new ActionError(403, 'Only a player in this flight can keep its card.');
  if (flight.scorer_entry_id && flight.scorer_entry_id !== mine?.id && g.organiser_id !== userId) throw new ActionError(409, 'Someone in your flight is already keeping the card.');
  if (mine && flight.scorer_entry_id !== mine.id) {
    // Two players reaching for the card: the first has it.
    await commit(svc, { writes: [{ op: 'update', table: 'golf_flights', where: { id: flight.id, scorer_entry_id: flight.scorer_entry_id ?? null }, set: { scorer_entry_id: mine.id }, expect: 1 }] }).catch((err) => {
      throw err instanceof StaleError ? new ActionError(409, 'Someone in your flight is already keeping the card.') : err;
    });
  }
  return { state: 'scorer', flightId: flight.id };
}

export async function saveGolfScores(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = saveGolfScoresSchema.parse(raw);
  const g = await loadGolfDay(svc, input.competitionId);
  refuseCancelled(g);
  if (g.golf_results_published_at) throw new ActionError(409, 'Results are published: scores are locked.');
  // Scoring opens shortly before the first tee time. Earlier, a stray score would mark the day live, close entries
  // and take it off listings days ahead.
  const opensAt = new Date(g.golf_settings.firstTeeAt).getTime() - SCORING_OPENS_BEFORE_MS;
  if ((deps.now ?? new Date()).getTime() < opensAt) {
    throw new ActionError(409, 'Scoring opens on the day, 30 minutes before the first tee time.');
  }
  const course = await getCourse(svc, g.golf_settings.courseId);
  const entries = await entriesOf(svc, g.id);
  const flights = await flightsOf(svc, g.id);
  const organiser = g.organiser_id === userId;
  const byId = new Map(entries.map((e) => [e.id, e]));
  for (const sc of input.scores) {
    const e = byId.get(sc.entryId);
    if (!e || e.status !== 'confirmed') throw new ActionError(404, 'That player is not in this golf day.');
    if (sc.holeNo > course.holes) throw new ActionError(400, `This course has ${course.holes} holes.`);
    if (organiser) continue;
    const flight = flights.find((f) => f.id === e.flight_id);
    const scorer = flight?.scorer_entry_id ? byId.get(flight.scorer_entry_id) : null;
    // The flight's scorer keeps everyone's card; before anyone claims it, a player may enter their own.
    const allowed = scorer ? scorer.user_id === userId : e.user_id === userId;
    if (!allowed) throw new ActionError(403, scorer ? 'Your flight\'s scorer keeps the card.' : 'You can only enter your own score until someone keeps the flight\'s card.');
  }
  const at = (deps.now ?? new Date()).toISOString();
  // The same hole twice in one go: the last one stands.
  const rows = new Map(input.scores.map((sc) => [`${sc.entryId}:${sc.holeNo}`, { entry_id: sc.entryId, hole_no: sc.holeNo, strokes: sc.strokes, entered_by: userId, updated_at: at }]));
  const { error } = await svc.from('golf_scores').upsert([...rows.values()], { onConflict: 'entry_id,hole_no' });
  if (error) throw new ActionError(500, 'Could not save the scores.');
  if (g.status === 'registration') await svc.from('competitions').update({ status: 'live' }).eq('id', g.id).eq('status', 'registration');
  return { state: 'saved', count: input.scores.length };
}

export async function setSideResult(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = setSideResultSchema.parse(raw);
  const g = await loadGolfDay(svc, input.competitionId);
  requireOrganiser(g, userId);
  refuseCancelled(g);
  if (!g.golf_settings.sideContests.some((c) => c.type === input.type && c.hole === input.hole)) throw new ActionError(400, 'That contest is not part of this golf day.');
  if (input.entryId) {
    const e = (await entriesOf(svc, g.id)).find((x) => x.id === input.entryId && x.status === 'confirmed');
    if (!e) throw new ActionError(404, 'That player is not in this golf day.');
  }
  await svc
    .from('golf_side_results')
    .upsert({ competition_id: g.id, type: input.type, hole: input.hole, entry_id: input.entryId, note: input.note || null }, { onConflict: 'competition_id,type,hole' });
  return { state: 'saved' };
}

export async function publishGolfResults(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const { competitionId } = publishGolfResultsSchema.parse(raw);
  const g = await loadGolfDay(svc, competitionId);
  requireOrganiser(g, userId);
  if (g.golf_results_published_at) return { state: 'published' };
  const at = (deps.now ?? new Date()).toISOString();
  if (g.status === 'cancelled') throw new ActionError(409, 'This golf day was cancelled.');
  const confirmed = (await entriesOf(svc, g.id)).filter((e) => e.status === 'confirmed');
  // Publishing ends the day for good, so there has to be something to publish.
  const { data: anyScore } = confirmed.length ? await svc.from('golf_scores').select('entry_id').in('entry_id', confirmed.map((e) => e.id)).limit(1) : { data: [] };
  const { data: sideRows } = await svc.from('golf_side_results').select('entry_id').eq('competition_id', g.id);
  const sideWon = ((sideRows ?? []) as { entry_id: string | null }[]).some((r) => r.entry_id);
  if (!(anyScore ?? []).length && !sideWon) throw new ActionError(409, 'There are no scores yet. Enter the cards before publishing results.');
  if (new Date(at).getTime() < new Date(g.golf_settings.firstTeeAt).getTime() - SCORING_OPENS_BEFORE_MS) throw new ActionError(409, 'Results can be published once the golf day has started.');
  const users = [...new Set(confirmed.map((e) => e.user_id).filter((u): u is string => !!u))];
  await commit(svc, {
    event: { entity: 'competitions', entity_id: g.id, type: 'golf_results', actor_id: userId, data: notes(null, [{ to: users, type: 'golf_results', payload: { competitionId: g.id, title: g.name } }]) },
    writes: [{ op: 'update', table: 'competitions', where: { id: g.id, golf_results_published_at: null }, set: { golf_results_published_at: at, status: 'finished' }, expect: 1 }],
  });
  // Complete cards go on each golfer's record (G5). An account that entered several players (a parent, a captain)
  // only gets the round played in the account holder's own name.
  try {
    const course = await getCourse(svc, g.golf_settings.courseId);
    const { data: scoreRows } = confirmed.length ? await svc.from('golf_scores').select('entry_id,hole_no,strokes').in('entry_id', confirmed.map((e) => e.id)) : { data: [] };
    const byEntry = new Map<string, HoleScores>();
    for (const r of (scoreRows ?? []) as { entry_id: string; hole_no: number; strokes: number | null }[]) {
      const m = byEntry.get(r.entry_id) ?? {};
      m[r.hole_no] = r.strokes;
      byEntry.set(r.entry_id, m);
    }
    const { data: names } = users.length ? await svc.from('profiles').select('id,name').in('id', users) : { data: [] };
    const nameOf = new Map(((names ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, (p.name ?? '').trim().toLowerCase()]));
    const own = confirmed.filter((e) => {
      // A guest entry (from WaitApp) has no Chabuka record to put the round on.
      if (!e.user_id) return false;
      const n = nameOf.get(e.user_id);
      const several = confirmed.filter((x) => x.user_id === e.user_id).length > 1;
      return !several || (!!n && e.player_name.trim().toLowerCase() === n);
    });
    await roundsFromGolfDay(
      svc,
      g,
      own.map((e) => ({ userId: e.user_id as string, handicapIndex: hcp(e), playingHcp: playingHandicap(hcp(e), g.golf_settings.allowancePct, course.holes), scores: byEntry.get(e.id) ?? {} })),
    );
  } catch {
    // Records never block publishing.
  }
  try {
    const social = await import('./social.js');
    await social.eventNewsToCircle(svc, g.id, `${g.name}: results are in.`);
  } catch {
    // Circle news is best effort.
  }
  return { state: 'published' };
}

// --- Reads --------------------------------------------------------------------------------------------

export async function getGolfDayView(svc: SupabaseClient, userId: string, id: string) {
  const g = await loadGolfDay(svc, id);
  const s = g.golf_settings;
  const course = await getCourse(svc, s.courseId);
  const entries = (await entriesOf(svc, g.id)).filter((e) => e.status === 'confirmed');
  const flights = await flightsOf(svc, g.id);
  const { data: scoreRows } = entries.length ? await svc.from('golf_scores').select('entry_id,hole_no,strokes').in('entry_id', entries.map((e) => e.id)) : { data: [] };
  const scores = new Map<string, HoleScores>();
  for (const r of (scoreRows ?? []) as { entry_id: string; hole_no: number; strokes: number | null }[]) {
    const m = scores.get(r.entry_id) ?? {};
    m[r.hole_no] = r.strokes;
    scores.set(r.entry_id, m);
  }
  const field = entries.map((e) => ({ id: e.id, name: e.player_name, playingHcp: playingHandicap(hcp(e), s.allowancePct, course.holes), scores: scores.get(e.id) ?? {} }));
  const board = golfLeaderboard(course.card, field, s.scoring, 'net');
  const { data: sides } = await svc.from('golf_side_results').select('type,hole,entry_id,note').eq('competition_id', g.id);
  const nameOf = new Map(entries.map((e) => [e.id, e.player_name]));
  const organiser = g.organiser_id === userId;
  const { data: mineAll } = await svc.from('golf_entries').select('*').eq('competition_id', g.id).eq('user_id', userId);
  const mine = ((mineAll ?? []) as EntryRow[]).filter((e) => e.status !== 'cancelled');
  const scorerFlights = flights
    .filter((f) => {
      if (organiser) return true;
      const scorer = f.scorer_entry_id ? entries.find((e) => e.id === f.scorer_entry_id) : null;
      return scorer ? scorer.user_id === userId : entries.some((e) => e.flight_id === f.id && e.user_id === userId);
    })
    .map((f) => f.id);
  return {
    golfDay: {
      id: g.id,
      name: g.name,
      status: g.status,
      area: g.area,
      location: g.location,
      description: g.description,
      banner_url: g.banner_url,
      circle_id: g.circle_id ?? null,
      host_name: g['host_name'] ?? null,
      cause_name: g['cause_name'] ?? null,
      registration_closes_at: g.registration_closes_at,
      waitapp_checkout_url: g.waitapp_checkout_url,
      organiser_id: g.organiser_id,
    },
    settings: s,
    course,
    isOrganiser: organiser,
    published: !!g.golf_results_published_at,
    entered: entries.length,
    // The start list is public, like a race's: name, handicap, flight.
    field: entries.map((e) => ({ entryId: e.id, name: e.player_name, handicapIndex: hcp(e), playingHcp: playingHandicap(hcp(e), s.allowancePct, course.holes), flightId: e.flight_id })),
    flights: flights.map((f) => ({ id: f.id, label: f.label, teeTime: f.tee_time, startHole: f.start_hole, scorerEntryId: f.scorer_entry_id, entryIds: entries.filter((e) => e.flight_id === f.id).map((e) => e.id) })),
    leaderboard: board.map((r) => ({
      entryId: r.id,
      name: r.name,
      playingHcp: r.playingHcp,
      position: r.positionLabel,
      thru: r.totals.thru,
      gross: r.totals.gross,
      net: r.totals.net,
      points: r.totals.points,
      toPar: r.totals.toPar,
      holes: r.totals.perHole.map((h) => ({ holeNo: h.holeNo, gross: h.gross, played: h.played, points: h.points, received: h.received })),
    })),
    sideResults: ((sides ?? []) as { type: string; hole: number; entry_id: string | null; note: string | null }[]).map((x) => ({ type: x.type, hole: x.hole, winner: x.entry_id ? (nameOf.get(x.entry_id) ?? null) : null, note: x.note })),
    mine: mine.map((e) => ({ entryId: e.id, name: e.player_name, status: e.status, flightId: e.flight_id, handicapIndex: hcp(e) })),
    scorerFlights,
  };
}

/** The organiser's entry list, with phones. */
export async function getGolfEntries(svc: SupabaseClient, userId: string, id: string) {
  const g = await loadGolfDay(svc, id);
  requireOrganiser(g, userId);
  return (await entriesOf(svc, g.id))
    .filter((e) => e.status !== 'cancelled')
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((e) => ({ entryId: e.id, name: e.player_name, handicapIndex: hcp(e), phone: e.phone, status: e.status, flightId: e.flight_id, paid: !!e.paid_ref }));
}

/** What someone needs to fill in to enter this golf day from outside Chabuka (WaitApp). Public; rechecked on entry. */
export async function golfEntryForm(svc: SupabaseClient, golfDayId: string, now = new Date()) {
  const g = await loadGolfDay(svc, golfDayId);
  const s = g.golf_settings;
  const taken = (await entriesOf(svc, g.id)).filter((e) => holding(e, now)).length;
  const open = g.status === 'registration' && !(g.registration_closes_at && new Date(g.registration_closes_at) < now);
  let courseName: string | null = null;
  try {
    courseName = (await getCourse(svc, s.courseId)).name;
  } catch {
    courseName = null;
  }
  return {
    kind: 'golf_day' as const,
    competitionId: g.id,
    name: g.name,
    area: (g['area'] as string | null) ?? null,
    location: (g['location'] as string | null) ?? null,
    bannerUrl: (g['banner_url'] as string | null) ?? null,
    courseName,
    firstTeeAt: s.firstTeeAt,
    scoring: s.scoring,
    open,
    closesAt: g.registration_closes_at,
    entryFee: s.entryFee,
    currency: s.currency,
    maxHandicap: s.maxHandicap,
    spotsLeft: Math.max(0, s.fieldLimit - taken),
  };
}
