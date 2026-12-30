import { placeOf } from './place.js';
import { maskedEntryNames } from './roster.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RaceDiscipline } from '@chabuka/shared';
import {
  disciplineOfSport,
  checkInRunnerSchema,
  climb,
  createRaceSchema,
  enterRaceSchema,
  finishMarkSchema,
  importResultsSchema,
  moveRaceEntrySchema,
  nextBib,
  openRaceEntriesSchema,
  publishResultsSchema,
  raceEntryIdSchema,
  raceIdSchema,
  setRaceMapCentreSchema,
  snapRouteSchema,
  raceOfficialSchema,
  raceSettingsSchema,
  rankResults,
  removeDistanceSchema,
  resolveMarkSchema,
  routeLength,
  saveRouteSchema,
  setResultSchema,
  poiKm,
  POI_OFF_COURSE_M,
  deleteRouteSchema,
  updateRaceSchema,
  selfStartSchema,
  startGunSchema,
  updateRaceSettingsSchema,
  upsertDistanceSchema,
  venueYmd,
  voidMarkSchema,
  waveFor,
  formatDuration,
  type RaceDistanceInput,
  type RaceSettings,
  type ResultStatus,
  type RoutePoint,
  TSHIRT_SIZES,
} from '@chabuka/shared';
import { change, commit, versionOf } from './lifecycle.js';
import type { Check, Write } from './lifecycle.js';
import { ENTRY_TRIES, cancelEntry, entriesRefunded, entryNow, entryPaid, saveEntry } from './entries.js';
import { notes } from './notes.js';
import type { Told } from './notes.js';
import { ActionError, notifyUsers } from './actions.js';
import { splitPointsOf } from './broadcast.js';
import { detailColumns } from './competitions.js';
import { sellerCall } from './sellers.js';
import { saleEnd } from './sales.js';
import { DEFAULT_ZONE } from '@chabuka/shared';
import { eventNewsToCircle } from './social.js';
import { refusePast } from './pastDates.js';
import { checkSnapCaps, followRoads, planSnap, recordSnapUse } from './googleRoutes.js';

// Race events (marathons, fun runs, trail runs, walks). A race is a competition with kind 'race'. Individual runners
// enter a distance; paid distances are WaitApp ticket tiers (WaitApp takes the money and sends ticket.issued with
// ref "race:<entryId>"), free ones are confirmed at once. Bibs are handed out from each distance's range and never
// reused. Results come from the finish-line tool (volunteers record bibs as runners cross) or a timing company's CSV.
// Every write uses the service client after the checks here.

type Deps = { fetch?: typeof fetch; now?: Date };

interface RaceRow {
  id: string;
  org_id?: string | null;
  organiser_id: string;
  name: string;
  kind: string;
  status: string;
  starts_on: string;
  area: string | null;
  location: string | null;
  description: string | null;
  banner_url: string | null;
  registration_closes_at: string | null;
  race_settings: RaceSettings | null;
  waitapp_event_id: string | null;
  waitapp_checkout_url: string | null;
  registration_questions: { label: string; required: boolean }[] | null;
  sport_id?: string | null;
  visibility?: string | null;
  circle_id?: string | null;
}

export interface DistanceRow {
  id: string;
  competition_id: string;
  name: string;
  distance_km: number;
  laps: number;
  starts_at: string;
  cutoff_minutes: number | null;
  min_age: number | null;
  field_limit: number;
  price: number;
  currency: string;
  waitapp_tier_name: string | null;
  waitapp_tier_id: string | null;
  bib_from: number;
  bib_to: number;
  next_bib: number | null;
  sort: number;
  gun_started_at: string | null;
  results_published: boolean;
}

interface EntryRow {
  id: string;
  competition_id: string;
  distance_id: string;
  /** Null for a guest entry made on WaitApp (no Chabuka account): see guest_email. */
  user_id: string | null;
  guest_email?: string | null;
  runner_name: string;
  gender: 'female' | 'male';
  /** Older entries only: new entries confirm the age limit instead (age_confirmed_at). */
  birth_date?: string | null;
  age_confirmed_at?: string | null;
  age_group: string | null;
  club: string | null;
  expected_minutes: number | null;
  wave: string | null;
  tshirt: string | null;
  status: 'pending_payment' | 'confirmed' | 'cancelled' | 'refunded';
  bib: number | null;
  paid_ref: string | null;
  ticket_ids: string[] | null;
  checked_in_at: string | null;
  created_at: string;
}

const PENDING_HOLD_MS = 2 * 60 * 60 * 1000;
const num = (v: unknown) => (v == null ? null : Number(v));

function settingsOf(race: RaceRow): RaceSettings {
  return raceSettingsSchema.parse(race.race_settings ?? {});
}

async function loadRace(svc: SupabaseClient, id: string): Promise<RaceRow> {
  const { data, error } = await svc.from('competitions').select('*').eq('id', id).maybeSingle();
  if (error) throw new ActionError(500, 'Could not load the race.');
  const race = data as RaceRow | null;
  if (!race || race.kind !== 'race') throw new ActionError(404, 'Race not found.');
  return race;
}

function normDistance(d: Record<string, unknown>): DistanceRow {
  return { ...(d as unknown as DistanceRow), distance_km: Number(d['distance_km']), price: Number(d['price'] ?? 0) };
}

async function loadDistance(svc: SupabaseClient, id: string): Promise<{ distance: DistanceRow; race: RaceRow }> {
  const { data } = await svc.from('race_distances').select('*').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Distance not found.');
  const distance = normDistance(data as Record<string, unknown>);
  return { distance, race: await loadRace(svc, distance.competition_id) };
}

async function distancesOf(svc: SupabaseClient, raceId: string): Promise<DistanceRow[]> {
  const { data } = await svc.from('race_distances').select('*').eq('competition_id', raceId).order('sort');
  return ((data ?? []) as Record<string, unknown>[]).map(normDistance);
}

async function entriesOf(svc: SupabaseClient, raceId: string): Promise<EntryRow[]> {
  const { data } = await svc.from('race_entries').select('*').eq('competition_id', raceId);
  return (data ?? []) as EntryRow[];
}

function requireOrganiser(race: RaceRow, userId: string) {
  if (race.organiser_id !== userId) throw new ActionError(403, 'Only the race organiser can do that.');
}

function refuseCancelled(race: RaceRow) {
  if (race.status === 'cancelled') throw new ActionError(409, 'This race was cancelled.');
}

/**
 * An unpublished race is seen only by its organiser, its staff and people already entered. Everyone else is told it
 * does not exist.
 */
async function requireVisible(svc: SupabaseClient, race: RaceRow, userId: string | null) {
  if (race.visibility !== 'private') return;
  if (userId) {
    if (race.organiser_id === userId) return;
    const { data: staff } = await svc.from('race_officials').select('role').eq('competition_id', race.id).eq('user_id', userId);
    if (((staff ?? []) as unknown[]).length) return;
    const { data: entered } = await svc.from('race_entries').select('id').eq('competition_id', race.id).eq('user_id', userId);
    if (((entered ?? []) as unknown[]).length) return;
  }
  throw new ActionError(404, 'Race not found.');
}

async function isOfficial(svc: SupabaseClient, race: RaceRow, userId: string, role: 'finish' | 'checkin'): Promise<boolean> {
  if (race.organiser_id === userId) return true;
  const { data } = await svc.from('race_officials').select('role').eq('competition_id', race.id).eq('user_id', userId);
  return ((data ?? []) as { role: string }[]).some((r) => r.role === role);
}

/** Pending payments older than the hold stop counting and are closed. Run whenever entries are read or written. */
async function expireStalePending(svc: SupabaseClient, raceId: string, now: Date) {
  const cutoff = new Date(now.getTime() - PENDING_HOLD_MS).toISOString();
  await svc.from('race_entries').update({ status: 'cancelled' }).eq('competition_id', raceId).eq('status', 'pending_payment').lt('created_at', cutoff);
}

function holding(e: EntryRow, now: Date): boolean {
  return e.status === 'confirmed' || (e.status === 'pending_payment' && now.getTime() - new Date(e.created_at).getTime() < PENDING_HOLD_MS);
}

function distanceRow(raceId: string, d: RaceDistanceInput, sort: number, currency?: string) {
  return {
    competition_id: raceId,
    name: d.name,
    distance_km: d.km,
    laps: d.laps,
    starts_at: d.startsAt,
    cutoff_minutes: d.cutoffMinutes ?? null,
    min_age: d.minAge ?? null,
    field_limit: d.fieldLimit,
    price: d.price,
    ...((d.currency ?? currency) ? { currency: d.currency ?? currency } : {}),
    bib_from: d.bibFrom,
    bib_to: d.bibTo,
    sort,
  };
}

function checkBibRanges(list: { name: string; bib_from: number; bib_to: number }[]) {
  const sorted = [...list].sort((a, b) => a.bib_from - b.bib_from);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]!.bib_from <= sorted[i - 1]!.bib_to) {
      throw new ActionError(400, `The bib numbers of ${sorted[i - 1]!.name} and ${sorted[i]!.name} overlap. Give each distance its own range.`);
    }
  }
}

// --- Setup ------------------------------------------------------------------------------------

export async function createRace(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = createRaceSchema.parse(raw);
  checkBibRanges(input.distances.map((d) => ({ name: d.name, bib_from: d.bibFrom, bib_to: d.bibTo })));
  const id = crypto.randomUUID();
  const { error } = await svc.from('competitions').insert({
    id,
    organiser_id: userId,
    sport_id: input.sportId,
    name: input.name,
    kind: 'race',
    format: 'race',
    category: input.category,
    area: input.area,
    starts_on: input.startsOn,
    max_entries: Math.max(2, input.distances.reduce((n, d) => n + d.fieldLimit, 0)),
    status: 'registration',
    // Hidden until the organiser publishes it: set up the course, prices and posters first.
    visibility: 'private',
    requires_approval: false,
    race_settings: input.settings,
    ...detailColumns(input),
  });
  if (error) throw new ActionError(500, 'Could not create the race.');
  const { currency } = await placeOf(svc, 'profiles', userId);
  const rows = input.distances.map((d, i) => ({ ...distanceRow(id, d, i, currency), next_bib: d.bibFrom }));
  const { data, error: dErr } = await svc.from('race_distances').insert(rows).select('id');
  if (dErr) throw new ActionError(500, 'Could not save the distances.');
  return { competitionId: id, distanceIds: ((data ?? []) as { id: string }[]).map((r) => r.id) };
}

/** Publish: the race shows in lists and takes entries. Tells its circle, if it has one. */
export async function publishRace(svc: SupabaseClient, userId: string, raw: unknown) {
  const { competitionId } = raceIdSchema.parse(raw);
  const race = await loadRace(svc, competitionId);
  requireOrganiser(race, userId);
  refuseCancelled(race);
  if (race.visibility !== 'private') return { state: 'published' };
  const { count } = await svc.from('race_distances').select('id', { count: 'exact', head: true }).eq('competition_id', race.id);
  if (!count) throw new ActionError(400, 'Add at least one distance before publishing.');
  await svc.from('competitions').update({ visibility: 'public' }).eq('id', race.id);
  await eventNewsToCircle(svc, race.id, `${race.name}: entries are open.`);
  return { state: 'published' };
}

/** Unpublish: hidden from lists and closed to new entries. Entries already made stay. */
export async function unpublishRace(svc: SupabaseClient, userId: string, raw: unknown) {
  const { competitionId } = raceIdSchema.parse(raw);
  const race = await loadRace(svc, competitionId);
  requireOrganiser(race, userId);
  await svc.from('competitions').update({ visibility: 'private' }).eq('id', race.id);
  return { state: 'unpublished' };
}

/** Where the course map opens (the race's area, looked up once in the browser). */
export async function setRaceMapCentre(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = setRaceMapCentreSchema.parse(raw);
  const race = await loadRace(svc, input.competitionId);
  requireOrganiser(race, userId);
  const settings = { ...settingsOf(race), mapCentre: { lat: input.lat, lng: input.lng } };
  await svc.from('competitions').update({ race_settings: settings }).eq('id', race.id);
  return { state: 'saved' };
}

/**
 * Follow roads for part of a course (organiser only). Capped per race, per user and app-wide each day; over the cap,
 * or when Google is unavailable, it returns no points and the planner keeps the line as drawn.
 */
export async function snapRoute(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps & { key?: string } = {}) {
  const input = snapRouteSchema.parse(raw);
  const race = await loadRace(svc, input.competitionId);
  requireOrganiser(race, userId);
  const day = venueYmd(deps.now ?? new Date());
  const points = input.points as RoutePoint[];
  const over = await checkSnapCaps(svc, day, race.id, userId, planSnap(input.mode, points.length));
  if (over) {
    return { points: null, reason: 'cap' as const, message: 'Road-following is used up for today. Lines will be straight; you can tidy them tomorrow.' };
  }
  const r = await followRoads(input.mode, points, { fetch: deps.fetch, key: deps.key });
  await recordSnapUse(svc, day, race.id, userId, r.used);
  if (!r.points) return { points: null, reason: 'unavailable' as const, message: 'Following roads is not available right now, so the line is kept as drawn.' };
  return { points: r.points, reason: null, message: null };
}

export async function updateRaceSettings(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = updateRaceSettingsSchema.parse(raw);
  const race = await loadRace(svc, input.competitionId);
  requireOrganiser(race, userId);
  await svc.from('competitions').update({ race_settings: input.settings }).eq('id', race.id);
  return { state: 'saved' };
}

export async function upsertDistance(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = upsertDistanceSchema.parse(raw);
  const race = await loadRace(svc, input.competitionId);
  requireOrganiser(race, userId);
  refuseCancelled(race);
  const all = await distancesOf(svc, race.id);
  const others = all.filter((d) => d.id !== input.distanceId);
  checkBibRanges([...others, { name: input.distance.name, bib_from: input.distance.bibFrom, bib_to: input.distance.bibTo }]);
  if (input.distanceId) {
    const current = all.find((d) => d.id === input.distanceId);
    if (!current) throw new ActionError(404, 'Distance not found.');
    const entries = (await entriesOf(svc, race.id)).filter((e) => e.distance_id === current.id && holding(e, new Date()));
    if (input.distance.fieldLimit < entries.length) throw new ActionError(409, `${entries.length} runners have already entered this distance.`);
    if (entries.some((e) => e.bib != null) && (input.distance.bibFrom !== current.bib_from || input.distance.bibTo < (current.next_bib ?? current.bib_from) - 1)) {
      throw new ActionError(409, 'Bibs are already handed out for this distance. You can only make the range longer.');
    }
    if (race.waitapp_event_id && current.price !== input.distance.price) {
      throw new ActionError(409, 'Entry is already on sale on WaitApp. Change the price there, or contact support.');
    }
    const { sort: _s, ...patch } = distanceRow(race.id, input.distance, current.sort);
    await svc.from('race_distances').update(patch).eq('id', current.id);
    return { state: 'saved', distanceId: current.id };
  }
  const { data, error } = await svc
    .from('race_distances')
    .insert({ ...distanceRow(race.id, input.distance, all.length, (await placeOf(svc, 'competitions', race.id)).currency), next_bib: input.distance.bibFrom })
    .select('id')
    .single();
  if (error) throw new ActionError(500, 'Could not add the distance.');
  return { state: 'created', distanceId: (data as { id: string }).id };
}

export async function removeDistance(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = removeDistanceSchema.parse(raw);
  const race = await loadRace(svc, input.competitionId);
  requireOrganiser(race, userId);
  refuseCancelled(race);
  const entries = (await entriesOf(svc, race.id)).filter((e) => e.distance_id === input.distanceId && e.status !== 'cancelled');
  if (entries.length > 0) throw new ActionError(409, 'Runners have entered this distance. Move them first.');
  const others = (await distancesOf(svc, race.id)).filter((d) => d.id !== input.distanceId);
  if (others.length === 0) throw new ActionError(409, 'A race needs at least one distance.');
  await svc.from('race_distances').delete().eq('id', input.distanceId).eq('competition_id', race.id);
  return { state: 'removed' };
}

export async function saveRoute(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = saveRouteSchema.parse(raw);
  const { distance, race } = await loadDistance(svc, input.distanceId);
  requireOrganiser(race, userId);
  refuseCancelled(race);
  const points = input.points as RoutePoint[];
  const lapM = routeLength(points);
  if (lapM < 10) throw new ActionError(400, 'That course has no length. Put the points further apart.');
  // Every POI gets its km along the course, worked out here so the list is always right.
  const placed = input.pois.map((p) => ({ p, on: poiKm(p.type, p.lat, p.lng, points) }));
  const pois = placed.map(({ p, on }) => ({ ...p, km: on.km }));
  const astray = placed.filter(({ on }) => on.offM > POI_OFF_COURSE_M).length;
  const row = {
    distance_id: distance.id,
    points,
    source: input.source,
    distance_m: Math.round(lapM * Math.max(1, distance.laps)),
    climb_m: climb(points) * Math.max(1, distance.laps),
    pois,
    updated_at: new Date().toISOString(),
  };
  const { error } = await svc.from('race_routes').upsert(row, { onConflict: 'distance_id' });
  if (error) throw new ActionError(500, 'Could not save the route.');
  const target = distance.distance_km * 1000;
  const off = Math.abs(row.distance_m - target) / target;
  const warnings = [
    off > 0.02 ? `The course measures ${(row.distance_m / 1000).toFixed(2)} km, not ${distance.distance_km} km.` : null,
    astray ? `${astray === 1 ? 'One pin is' : `${astray} pins are`} more than ${POI_OFF_COURSE_M} m off the course.` : null,
  ].filter(Boolean);
  return {
    state: 'saved',
    distanceM: row.distance_m,
    climbM: row.climb_m,
    warning: warnings.length ? warnings.join(' ') : null,
  };
}

export async function deleteRoute(svc: SupabaseClient, userId: string, raw: unknown) {
  const { distanceId } = deleteRouteSchema.parse(raw);
  const { distance, race } = await loadDistance(svc, distanceId);
  requireOrganiser(race, userId);
  const { error } = await svc.from('race_routes').delete().eq('distance_id', distance.id);
  if (error) throw new ActionError(500, 'Could not delete the course.');
  return { state: 'deleted' };
}

/** Name, date and closing date. Moving the date moves every distance's start with it and tells the entrants. */
export async function updateRace(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = updateRaceSchema.parse(raw);
  const race = await loadRace(svc, input.competitionId);
  requireOrganiser(race, userId);
  refuseCancelled(race);
  if (race.status === 'finished') throw new ActionError(409, 'This race is over.');
  const patch: Record<string, unknown> = {};
  if (input.name && input.name !== race.name) patch['name'] = input.name;
  if (input.registrationClosesAt !== undefined) patch['registration_closes_at'] = input.registrationClosesAt;
  const days = input.startsOn ? Math.round((Date.parse(input.startsOn) - Date.parse(race.starts_on.slice(0, 10))) / 86_400_000) : 0;
  const distances = days ? await distancesOf(svc, race.id) : [];
  if (days) {
    refusePast(input.startsOn!, 'a race', deps.now);
    if (distances.some((d) => d.gun_started_at)) throw new ActionError(409, 'The clock has started: the date can no longer change.');
    if (race.waitapp_event_id) throw new ActionError(409, 'Entry is already on sale on WaitApp with this date. Change it there, or contact support.');
    patch['starts_on'] = input.startsOn;
  }
  if (Object.keys(patch).length === 0) return { state: 'unchanged' };
  const people = days ? (await entriesOf(svc, race.id)).filter((e) => e.status === 'confirmed' || e.status === 'pending_payment').map((e) => e.user_id) : [];
  const date = days ? new Date(`${input.startsOn}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
  // The race, its start times and the message to entrants are saved together.
  await commit(svc, {
    checks: [{ table: 'competitions', id: race.id, version: await versionOf(svc, 'competitions', race.id) }],
    event: {
      entity: 'competitions',
      entity_id: race.id,
      type: 'race_changed',
      actor_id: userId,
      data: notes(userId, days ? [{ to: people, type: 'race_date_changed', payload: { competitionId: race.id, title: (patch['name'] as string | undefined) ?? race.name, date } }] : []),
    },
    writes: [
      { op: 'update', table: 'competitions', where: { id: race.id }, set: patch, expect: 1 },
      ...distances.map((d) => ({ op: 'update' as const, table: 'race_distances', where: { id: d.id }, set: { starts_at: new Date(Date.parse(d.starts_at) + days * 86_400_000).toISOString() } })),
    ],
  });
  return { state: 'saved' };
}

export async function appointRaceOfficial(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = raceOfficialSchema.parse(raw);
  const race = await loadRace(svc, input.competitionId);
  requireOrganiser(race, userId);
  const { data: list } = await svc.auth.admin.listUsers({ page: 1, perPage: 1000 });
  const match = (list?.users ?? []).find((u) => (u.email ?? '').toLowerCase() === input.email.toLowerCase());
  if (!match) throw new ActionError(404, 'No Chabuka account uses that email yet.');
  if (input.remove) {
    await svc.from('race_officials').delete().eq('competition_id', race.id).eq('user_id', match.id).eq('role', input.role);
    return { state: 'removed' };
  }
  await svc.from('race_officials').upsert({ competition_id: race.id, user_id: match.id, role: input.role });
  await notifyUsers([match.id], 'race_official_appointed', { competitionId: race.id, title: race.name, role: input.role });
  return { state: 'appointed', userId: match.id };
}

/** Puts the paid distances on sale on WaitApp: one ticket tier per distance, capped at its field limit. */
export async function openRaceEntries(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = openRaceEntriesSchema.parse(raw);
  const race = await loadRace(svc, input.competitionId);
  requireOrganiser(race, userId);
  const distances = await distancesOf(svc, race.id);
  const paid = distances.filter((d) => d.price > 0);
  if (paid.length === 0) return { state: 'free', checkoutUrl: null };
  if (race.visibility === 'private') throw new ActionError(409, 'Publish the race before putting entries on sale.');
  if (race.waitapp_event_id) return { state: 'open', checkoutUrl: race.waitapp_checkout_url };
  const first = [...distances].sort((a, b) => a.starts_at.localeCompare(b.starts_at))[0]!;
  const { status, data } = await sellerCall(
    svc,
    userId,
    { saleId: race.id, orgId: race.org_id, circleId: race.circle_id },
    '/api/partner/chabuka/events',
    {
      method: 'POST',
      body: {
        chabukaMatchId: race.id,
        // Tickets for this event are only sold through an entry (WaitApp refuses a bare ticket without one).
        entryKind: 'race',
        title: race.name,
        ...(race.description ? { description: race.description.slice(0, 1000) } : {}),
        date: first.starts_at,
        endDate: saleEnd([...distances].map((d) => d.starts_at).sort().at(-1), first.starts_at, DEFAULT_ZONE),
        ...(race.location ? { venue: race.location.slice(0, 160) } : {}),
        ...(race.area ? { city: race.area } : {}),
        ...(race.banner_url ? { imageUrl: race.banner_url } : {}),
        capacity: paid.reduce((n, d) => n + d.field_limit, 0),
        tiers: paid.map((d) => ({ name: d.name.slice(0, 60), price: d.price, capacity: d.field_limit })),
      },
    },
    deps,
  );
  if (status >= 400 || typeof data['eventId'] !== 'string') {
    throw new ActionError(status === 409 ? 409 : 400, typeof data['error'] === 'string' ? (data['error'] as string) : 'WaitApp could not put the race on sale.');
  }
  await svc.from('competitions').update({ waitapp_event_id: data['eventId'], waitapp_checkout_url: String(data['checkoutUrl'] ?? '') }).eq('id', race.id);
  const tiers = Array.isArray(data['tiers']) ? (data['tiers'] as { id?: string; name?: string }[]) : [];
  for (const d of paid) {
    const tierName = d.name.slice(0, 60);
    const tierId = tiers.find((t) => t.name === tierName)?.id ?? null;
    await svc.from('race_distances').update({ waitapp_tier_name: tierName, waitapp_tier_id: tierId }).eq('id', d.id);
  }
  return { state: 'open', checkoutUrl: String(data['checkoutUrl'] ?? '') };
}

// --- Entering ---------------------------------------------------------------------------------

/** The next free number for a distance, or null when its range is used up. The database refuses a number given twice. */
async function freeBib(svc: SupabaseClient, raceId: string, distance: DistanceRow): Promise<{ bib: number; version: number | null } | null> {
  const version = await versionOf(svc, 'race_distances', distance.id);
  const { data } = await svc.from('race_entries').select('bib').eq('competition_id', raceId);
  const taken = new Set(((data ?? []) as { bib: number | null }[]).map((r) => r.bib).filter((b): b is number => b != null));
  const { data: fresh } = await svc.from('race_distances').select('next_bib').eq('id', distance.id).maybeSingle();
  const bib = nextBib(distance.bib_from, distance.bib_to, (fresh as { next_bib: number | null } | null)?.next_bib ?? distance.next_bib, taken);
  return bib == null ? null : { bib, version };
}
/** Giving a number out moves the counter in the same step. */
const bibWork = (distance: DistanceRow, b: { bib: number; version: number | null } | null): { checks: Check[]; writes: Write[] } =>
  b ? { checks: [{ table: 'race_distances', id: distance.id, version: b.version }], writes: [{ op: 'update', table: 'race_distances', where: { id: distance.id }, set: { next_bib: b.bib + 1 } }] } : { checks: [], writes: [] };
const noBibs = (d: DistanceRow) => new ActionError(409, `${d.name} has run out of bib numbers. The organiser needs to extend the range.`);

/**
 * Enter a runner. `userId` is the Chabuka account entering; null for a guest entry made on WaitApp, which carries
 * the WaitApp customer's email instead (deps.guestEmail). Every rule (age, field size, questions) applies the same.
 */
export async function enterRace(svc: SupabaseClient, userId: string | null, raw: unknown, deps: Deps & { guestEmail?: string } = {}) {
  const input = enterRaceSchema.parse(raw);
  const now = deps.now ?? new Date();
  await expireStalePending(svc, input.competitionId, now);
  return change(async () => {
  const version = await versionOf(svc, 'competitions', input.competitionId);
  const race = await loadRace(svc, input.competitionId);
  if (race.status !== 'registration') throw new ActionError(409, 'Entries for this race are closed.');
  if (race.visibility === 'private' && race.organiser_id !== userId) throw new ActionError(409, 'This race is not open for entries yet.');
  if (race.registration_closes_at && new Date(race.registration_closes_at) < now) throw new ActionError(409, 'Entries for this race have closed.');
  const { distance } = await loadDistance(svc, input.distanceId);
  if (distance.competition_id !== race.id) throw new ActionError(400, 'That distance belongs to another race.');
  const settings = settingsOf(race);
  // No date of birth: the entrant confirms the age limit (only when the distance has one) and picks their age group
  // (only when the race gives results by age group).
  if (distance.min_age != null && !input.ageConfirmed) {
    throw new ActionError(400, `Confirm the age limit to enter: the ${distance.name} is for ages ${distance.min_age} and over on race day.`);
  }
  let chosenGroup: string | null = null;
  if (settings.ageGroups) {
    chosenGroup = settings.ageBands.find((b) => b.label === (input.ageGroup ?? '').trim())?.label ?? null;
    if (!chosenGroup) throw new ActionError(400, 'Pick your age group.');
  }
  const entries = await entriesOf(svc, race.id);
  const live = entries.filter((e) => e.distance_id === distance.id && holding(e, now));
  if (live.length >= distance.field_limit) throw new ActionError(409, `The ${distance.name} is full.`);
  const guestEmail = userId ? null : (deps.guestEmail ?? '').trim().toLowerCase() || null;
  if (!userId && !guestEmail) throw new ActionError(400, 'An email is needed for a guest entry.');
  const dupe = entries.find(
    (e) =>
      (userId ? e.user_id === userId : !e.user_id && e.guest_email === guestEmail) &&
      holding(e, now) &&
      e.runner_name.toLowerCase() === input.runnerName.toLowerCase(),
  );
  if (dupe) throw new ActionError(409, `${input.runnerName} is already entered in this race.`);
  const required = (race.registration_questions ?? []).filter((q) => q.required);
  for (const q of required) {
    if (!input.answers.find((a) => a.label === q.label && a.answer.trim())) throw new ActionError(400, `Answer: ${q.label}`);
  }
  const free = distance.price <= 0;
  if (!free && !race.waitapp_checkout_url) throw new ActionError(409, 'Paid entry for this race is not open yet. Check back soon.');
  const number = free ? await freeBib(svc, race.id, distance) : null;
  if (free && !number) throw noBibs(distance);
  const id = crypto.randomUUID();
  const row = {
    id,
    competition_id: race.id,
    distance_id: distance.id,
    user_id: userId,
    ...(guestEmail ? { guest_email: guestEmail, source: 'waitapp' } : {}),
    runner_name: input.runnerName,
    gender: input.gender,
    age_group: chosenGroup,
    age_confirmed_at: distance.min_age != null ? now.toISOString() : null,
    club: input.club || null,
    expected_minutes: input.expectedMinutes ?? null,
    wave: waveFor(input.expectedMinutes, settings.waves),
    tshirt: settings.tshirts ? (input.tshirt ?? null) : null,
    status: free ? 'confirmed' : 'pending_payment',
    ...(number ? { bib: number.bib } : {}),
    answers: input.answers,
    waiver_accepted_at: now.toISOString(),
    created_at: now.toISOString(),
  };
  const work = bibWork(distance, number);
  await saveEntry(svc, 'race_entries', { id: race.id, version }, userId, row, {
    checks: work.checks,
    writes: [
      { op: 'insert', table: 'race_entry_private', row: { entry_id: id, phone: input.phone, emergency_name: input.emergencyName, emergency_phone: input.emergencyPhone, medical_note: null } },
      ...work.writes,
    ],
    ...(number ? { told: [{ to: [userId], type: 'race_entry_confirmed', payload: { competitionId: race.id, title: race.name, distance: distance.name, bib: number.bib, runner: input.runnerName } }] } : {}),
  });
  // Entering themselves and happy to keep it: fill in what their profile is missing, so the next entry does not ask.
  if (userId && input.forSelf && input.saveToProfile) {
    const { data: p } = await svc.from('profiles').select('gender').eq('id', userId).maybeSingle();
    const prof = p as { gender: string | null } | null;
    const patch: Record<string, unknown> = {};
    if (!prof?.gender) patch['gender'] = input.gender;
    if (Object.keys(patch).length) await svc.from('profiles').update(patch).eq('id', userId);
  }

  if (number) return { state: 'confirmed', entryId: id, bib: number.bib, checkoutUrl: null };
  const sep = race.waitapp_checkout_url!.includes('?') ? '&' : '?';
  // One ticket, the right ticket type preselected, and the entry reference WaitApp sends back when it is paid.
  const tier = distance.waitapp_tier_id ? `&tier=${encodeURIComponent(distance.waitapp_tier_id)}` : '';
  const checkoutUrl = `${race.waitapp_checkout_url}${sep}cref=${encodeURIComponent(`race:${id}`)}${tier}&qty=1`;
  return { state: 'pending_payment', entryId: id, bib: null, checkoutUrl, holdMinutes: PENDING_HOLD_MS / 60_000 };
  }, ENTRY_TRIES);
}

/** ticket.issued with ref "race:<entryId>": the entry is paid. Idempotent on the payment id. */
export async function confirmRaceFromTicket(
  svc: SupabaseClient,
  t: { eventId: string; paymentId: string; ticketIds: string[]; ref: string; tierName?: string | null },
): Promise<{ handled: boolean }> {
  const entryId = /^race:([0-9a-f-]{36})$/i.exec(t.ref)?.[1];
  if (!entryId) return { handled: false };
  return entryPaid<EntryRow>(
    svc,
    'race_entries',
    entryId,
    t,
    (e) => e.runner_name,
    async (e) => {
      const race = await loadRace(svc, e.competition_id);
      if (race.waitapp_event_id !== t.eventId) throw new ActionError(400, 'That payment is for another event.');
      return race;
    },
    async (entry, race) => {
      let { distance } = await loadDistance(svc, entry.distance_id);
      const extra: Told[] = [];
      // The runner bought a different ticket type than the distance they filled in: they get the distance they paid for.
      if (t.tierName && distance.waitapp_tier_name && t.tierName !== distance.waitapp_tier_name) {
        const paidFor = (await distancesOf(svc, race.id)).find((d) => d.waitapp_tier_name === t.tierName);
        if (paidFor) distance = paidFor;
        // A ticket type Chabuka doesn't know: they are in for what they filled in, and the organiser is asked to look.
        else extra.push({ to: [race.organiser_id], type: 'race_payment_mismatch', payload: { competitionId: race.id, title: race.name, runner: entry.runner_name, tier: t.tierName } });
      }
      const number = entry.bib == null || distance.id !== entry.distance_id ? await freeBib(svc, race.id, distance) : null;
      const bib = number?.bib ?? (distance.id === entry.distance_id ? entry.bib : null);
      if (bib == null) extra.push({ to: [race.organiser_id], type: 'race_bibs_out', payload: { competitionId: race.id, title: race.name, distance: distance.name, runner: entry.runner_name } });
      return {
        set: { distance_id: distance.id, bib },
        ...bibWork(distance, number),
        told: [{ to: [entry.user_id], type: 'race_entry_confirmed', payload: { competitionId: race.id, title: race.name, distance: distance.name, bib: bib ?? '', runner: entry.runner_name } }, ...extra],
      };
    },
  );
}

/** The WaitApp event behind a race, if `eventId` is one. */
export async function raceForEvent(svc: SupabaseClient, eventId: string): Promise<RaceRow | null> {
  const { data } = await svc.from('competitions').select('*').eq('waitapp_event_id', eventId).maybeSingle();
  const race = data as RaceRow | null;
  return race && race.kind === 'race' ? race : null;
}

/** ticket.refunded for a race: the entry is refunded and its place freed. The bib is never reused. */
export async function raceTicketsRefunded(svc: SupabaseClient, race: RaceRow, ticketIds: string[]) {
  const hit = (await entriesOf(svc, race.id)).filter((e) => (e.ticket_ids ?? []).some((t) => ticketIds.includes(t)) && e.status !== 'refunded');
  return entriesRefunded(svc, 'race_entries', hit, 'race_entry_refunded', (e) => ({ competitionId: race.id, title: race.name, runner: e.runner_name }));
}

export async function cancelRaceEntry(svc: SupabaseClient, userId: string, raw: unknown) {
  const { entryId } = raceEntryIdSchema.parse(raw);
  return cancelEntry<EntryRow>(svc, 'race_entries', userId, entryId, () => new ActionError(404, 'Entry not found.'), async (entry) => {
    const race = await loadRace(svc, entry.competition_id);
    const organiser = race.organiser_id === userId;
    if (entry.user_id !== userId && !organiser) throw new ActionError(403, 'Only the runner who entered or the organiser can cancel.');
    if (entry.paid_ref && !organiser && entry.status === 'confirmed') {
      throw new ActionError(409, 'This entry is paid. Ask the organiser to cancel it: refunds are handled on WaitApp under their policy.');
    }
    if (!organiser && race.status === 'finished') throw new ActionError(409, 'This race is over, so your entry is part of its record.');
    if (organiser) return { told: { to: [entry.user_id], type: 'race_entry_cancelled', payload: { competitionId: race.id, title: race.name, runner: entry.runner_name } } };
    // Only a confirmed place is news to the organiser: an unpaid hold that is dropped never counted.
    return { told: entry.status === 'confirmed' ? { to: [race.organiser_id], type: 'entry_pulled_out', payload: { competitionId: race.id, title: race.name, who: entry.runner_name, kind: 'race' } } : null };
  });
}

export async function moveRaceEntry(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = moveRaceEntrySchema.parse(raw);
  return change(async () => {
    const now = await entryNow<EntryRow>(svc, 'race_entries', input.entryId);
    if (!now) throw new ActionError(404, 'Entry not found.');
    const { entry } = now;
    const raceVersion = await versionOf(svc, 'competitions', entry.competition_id);
    const race = await loadRace(svc, entry.competition_id);
    requireOrganiser(race, userId);
    refuseCancelled(race);
    const { distance } = await loadDistance(svc, input.distanceId);
    if (distance.competition_id !== race.id) throw new ActionError(400, 'That distance belongs to another race.');
    if (distance.id === entry.distance_id) return { state: 'unchanged' };
    if (entry.status === 'cancelled' || entry.status === 'refunded') throw new ActionError(409, 'This entry is no longer in the race.');
    const live = (await entriesOf(svc, race.id)).filter((e) => e.distance_id === distance.id && holding(e, new Date()));
    if (live.length >= distance.field_limit) throw new ActionError(409, `The ${distance.name} is full.`);
    const number = entry.status === 'confirmed' ? await freeBib(svc, race.id, distance) : null;
    if (entry.status === 'confirmed' && !number) throw noBibs(distance);
    const bib = number?.bib ?? null;
    const work = bibWork(distance, number);
    await commit(svc, {
      checks: [{ table: 'race_entries', id: entry.id, version: now.version }, { table: 'competitions', id: race.id, version: raceVersion, touch: true }, ...work.checks],
      event: {
        entity: 'race_entries',
        entity_id: entry.id,
        type: 'move',
        actor_id: userId,
        data: notes(null, [{ to: [entry.user_id], type: 'race_entry_moved', payload: { competitionId: race.id, title: race.name, distance: distance.name, bib, runner: entry.runner_name } }]),
      },
      writes: [
        { op: 'update', table: 'race_entries', where: { id: entry.id }, set: { distance_id: distance.id, bib }, expect: 1 },
        // A time belongs to the distance it was run over.
        { op: 'delete', table: 'race_results', where: { entry_id: entry.id } },
        ...work.writes,
      ],
    });
    return { state: 'moved', bib };
  }, ENTRY_TRIES);
}

export async function checkInRunner(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = checkInRunnerSchema.parse(raw);
  const { data } = await svc.from('race_entries').select('*').eq('id', input.entryId).maybeSingle();
  const entry = data as EntryRow | null;
  if (!entry) throw new ActionError(404, 'Entry not found.');
  const race = await loadRace(svc, entry.competition_id);
  if (!(await isOfficial(svc, race, userId, 'checkin'))) throw new ActionError(403, 'Only race check-in staff can do that.');
  refuseCancelled(race);
  if (entry.status !== 'confirmed') throw new ActionError(409, 'Only confirmed runners can collect a race pack.');
  await svc.from('race_entries').update({ checked_in_at: input.undo ? null : new Date().toISOString() }).eq('id', entry.id);
  return { state: input.undo ? 'undone' : 'checked_in', bib: entry.bib, tshirt: entry.tshirt };
}

// --- Race day: start gun, finish line, results ---------------------------------------------------

export async function startGun(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = startGunSchema.parse(raw);
  const { distance, race } = await loadDistance(svc, input.distanceId);
  if (!(await isOfficial(svc, race, userId, 'finish'))) throw new ActionError(403, 'Only race officials can start the clock.');
  refuseCancelled(race);
  if (input.clear) {
    const { data } = await svc.from('race_finish_marks').select('id').eq('distance_id', distance.id).eq('voided', false);
    if (((data ?? []) as unknown[]).length > 0) throw new ActionError(409, 'Runners have already finished. Fix the start time instead of clearing it.');
    await svc.from('race_distances').update({ gun_started_at: null }).eq('id', distance.id);
    return { state: 'cleared' };
  }
  const at = input.at ?? (deps.now ?? new Date()).toISOString();
  if (!input.confirmEarly && venueYmd(new Date(at)) < venueYmd(new Date(distance.starts_at))) {
    throw new ActionError(409, `The ${distance.name} is planned for ${venueYmd(new Date(distance.starts_at))}. Confirm that you want to start the clock before race day.`);
  }
  await svc.from('race_distances').update({ gun_started_at: at }).eq('id', distance.id);
  if (race.status === 'registration') await svc.from('competitions').update({ status: 'live' }).eq('id', race.id).eq('status', 'registration');
  // Changing the start time re-times every finish so far.
  await retimeDistance(svc, { ...distance, gun_started_at: at });
  return { state: 'started', at };
}

/** A runner says they have set off. It only drives the "running for" clock on screens: official times come from the line. */
export async function selfStart(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = selfStartSchema.parse(raw);
  const now = deps.now ?? new Date();
  const { data } = await svc.from('race_entries').select('*').eq('id', input.entryId).maybeSingle();
  const entry = data as (EntryRow & { self_started_at?: string | null }) | null;
  if (!entry || entry.user_id !== userId) throw new ActionError(404, 'Entry not found.');
  if (input.undo) {
    await svc.from('race_entries').update({ self_started_at: null }).eq('id', entry.id);
    return { state: 'cleared' };
  }
  const { distance, race } = await loadDistance(svc, entry.distance_id);
  refuseCancelled(race);
  if (entry.status !== 'confirmed') throw new ActionError(409, 'This entry is not confirmed yet.');
  const planned = new Date(distance.starts_at).getTime();
  if (!distance.gun_started_at && (now.getTime() < planned - 60 * 60_000 || now.getTime() > planned + 24 * 60 * 60_000)) {
    throw new ActionError(409, 'You can do this from an hour before your start.');
  }
  const { data: done } = await svc.from('race_results').select('entry_id').eq('entry_id', entry.id).maybeSingle();
  if (done) throw new ActionError(409, 'Your finish is already recorded.');
  if (entry.self_started_at) return { state: 'started', at: entry.self_started_at };
  const at = now.toISOString();
  await svc.from('race_entries').update({ self_started_at: at }).eq('id', entry.id);
  return { state: 'started', at };
}

async function retimeDistance(svc: SupabaseClient, distance: DistanceRow) {
  if (!distance.gun_started_at) return;
  const { data } = await svc.from('race_results').select('entry_id,source').eq('distance_id', distance.id);
  const lineResults = ((data ?? []) as { entry_id: string; source: string }[]).filter((r) => r.source === 'line');
  if (lineResults.length === 0) return;
  const { data: marks } = await svc.from('race_finish_marks').select('*').eq('distance_id', distance.id).eq('voided', false);
  const entries = (await entriesOf(svc, distance.competition_id)).filter((e) => e.distance_id === distance.id);
  for (const r of lineResults) {
    const e = entries.find((x) => x.id === r.entry_id);
    const m = ((marks ?? []) as { bib: number | null; recorded_at: string }[]).filter((x) => x.bib === e?.bib).sort((a, b) => a.recorded_at.localeCompare(b.recorded_at))[0];
    if (!m) continue;
    const secs = Math.max(0, (new Date(m.recorded_at).getTime() - new Date(distance.gun_started_at).getTime()) / 1000);
    await svc.from('race_results').update({ gun_seconds: Math.round(secs * 10) / 10 }).eq('entry_id', r.entry_id);
  }
}

interface MarkRow {
  id: string;
  distance_id: string;
  bib: number | null;
  recorded_at: string;
  recorded_by: string | null;
  client_id: string;
  voided: boolean;
}

async function resultFromMark(svc: SupabaseClient, distance: DistanceRow, raceId: string, bib: number, recordedAt: string): Promise<{ entry: EntryRow | null; warning: string | null; seconds: number | null }> {
  const entries = await entriesOf(svc, raceId);
  const entry = entries.find((e) => e.bib === bib && e.status === 'confirmed') ?? null;
  if (!entry) return { entry: null, warning: `No confirmed runner has bib ${bib}.`, seconds: null };
  if (entry.distance_id !== distance.id) {
    const { data: other } = await svc.from('race_distances').select('name').eq('id', entry.distance_id).maybeSingle();
    return { entry, warning: `Bib ${bib} is entered in the ${(other as { name?: string } | null)?.name ?? 'other distance'}.`, seconds: null };
  }
  const { data: existing } = await svc.from('race_results').select('entry_id,source').eq('entry_id', entry.id).maybeSingle();
  if (existing) return { entry, warning: `Bib ${bib} has already finished.`, seconds: null };
  const seconds = distance.gun_started_at ? Math.max(0, (new Date(recordedAt).getTime() - new Date(distance.gun_started_at).getTime()) / 1000) : null;
  await svc.from('race_results').upsert({
    entry_id: entry.id,
    distance_id: distance.id,
    gun_seconds: seconds == null ? null : Math.round(seconds * 10) / 10,
    status: 'finished',
    source: 'line',
    updated_at: new Date().toISOString(),
  });
  return { entry, warning: null, seconds };
}

/**
 * Which taps on the line are finishes: one per runner of this distance, plus blank marks still to be named. A bib typed
 * twice, or one nobody here holds, is kept and shown but takes no position and is not counted.
 */
function placeMarks(marks: MarkRow[], entries: EntryRow[], distanceId: string) {
  const here = new Set(entries.filter((e) => e.status === 'confirmed' && e.distance_id === distanceId && e.bib != null).map((e) => e.bib!));
  const seen = new Set<number>();
  const position = new Map<string, number>();
  const repeated = new Set<string>();
  for (const m of [...marks].sort((a, b) => a.recorded_at.localeCompare(b.recorded_at))) {
    if (m.bib != null) {
      if (seen.has(m.bib)) {
        repeated.add(m.id);
        continue;
      }
      if (!here.has(m.bib)) continue;
      seen.add(m.bib);
    }
    position.set(m.id, position.size + 1);
  }
  return { position, repeated };
}

/**
 * A volunteer records a runner crossing the line: a bib, or a blank mark to fix later. Server time is used unless the
 * phone's time (sent when it was offline) is within two minutes of it. Idempotent per clientId, so a phone can resend.
 */
export async function finishMark(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = finishMarkSchema.parse(raw);
  const now = deps.now ?? new Date();
  const { distance, race } = await loadDistance(svc, input.distanceId);
  if (!(await isOfficial(svc, race, userId, 'finish'))) throw new ActionError(403, 'Only finish-line officials can record finishes.');
  refuseCancelled(race);
  if (!distance.gun_started_at) throw new ActionError(409, `Start the clock for the ${distance.name} first.`);
  const { data: dup } = await svc.from('race_finish_marks').select('*').eq('distance_id', distance.id).eq('client_id', input.clientId).maybeSingle();
  if (dup) return { state: 'duplicate', markId: (dup as MarkRow).id };
  const device = new Date(input.deviceAt).getTime();
  const recordedAt = Math.abs(device - now.getTime()) <= 120_000 || device < now.getTime() ? new Date(Math.min(device, now.getTime())).toISOString() : now.toISOString();
  // A queued mark from an offline phone may be minutes old: trust it only if it's after the gun and not in the future.
  const at = new Date(recordedAt).getTime() < new Date(distance.gun_started_at).getTime() ? now.toISOString() : recordedAt;
  const { data: mark, error } = await svc
    .from('race_finish_marks')
    .insert({ distance_id: distance.id, bib: input.bib, recorded_at: at, recorded_by: userId, client_id: input.clientId, voided: false })
    .select('id')
    .single();
  if (error) throw new ActionError(500, 'Could not record the finish.');
  const { data: all } = await svc.from('race_finish_marks').select('*').eq('distance_id', distance.id).eq('voided', false);
  const placed = placeMarks((all ?? []) as MarkRow[], await entriesOf(svc, race.id), distance.id);
  const position = placed.position.get((mark as { id: string }).id) ?? null;
  let result: { entry: EntryRow | null; warning: string | null; seconds: number | null } = { entry: null, warning: null, seconds: null };
  if (input.bib != null) result = await resultFromMark(svc, distance, race.id, input.bib, at);
  return {
    state: 'recorded',
    markId: (mark as { id: string }).id,
    position,
    bib: input.bib,
    runner: result.entry?.runner_name ?? null,
    time: result.seconds != null ? formatDuration(result.seconds) : null,
    warning: result.warning,
  };
}

async function markForOfficial(svc: SupabaseClient, userId: string, markId: string) {
  const { data } = await svc.from('race_finish_marks').select('*').eq('id', markId).maybeSingle();
  const mark = data as MarkRow | null;
  if (!mark) throw new ActionError(404, 'Mark not found.');
  const { distance, race } = await loadDistance(svc, mark.distance_id);
  if (!(await isOfficial(svc, race, userId, 'finish'))) throw new ActionError(403, 'Only finish-line officials can change finishes.');
  return { mark, distance, race };
}

export async function voidMark(svc: SupabaseClient, userId: string, raw: unknown) {
  const { markId } = voidMarkSchema.parse(raw);
  const { mark, distance, race } = await markForOfficial(svc, userId, markId);
  await svc.from('race_finish_marks').update({ voided: true }).eq('id', mark.id);
  if (mark.bib != null) {
    const { data: others } = await svc.from('race_finish_marks').select('id,bib,voided').eq('distance_id', distance.id).eq('bib', mark.bib).eq('voided', false);
    if (((others ?? []) as unknown[]).length === 0) {
      const entry = (await entriesOf(svc, race.id)).find((e) => e.bib === mark.bib);
      if (entry) {
        const { data: res } = await svc.from('race_results').select('source').eq('entry_id', entry.id).maybeSingle();
        if ((res as { source?: string } | null)?.source === 'line') await svc.from('race_results').delete().eq('entry_id', entry.id);
      }
    }
  }
  return { state: 'voided' };
}

export async function resolveMark(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = resolveMarkSchema.parse(raw);
  const { mark, distance, race } = await markForOfficial(svc, userId, input.markId);
  refuseCancelled(race);
  if (mark.voided) throw new ActionError(409, 'That mark was undone.');
  await svc.from('race_finish_marks').update({ bib: input.bib }).eq('id', mark.id);
  const r = await resultFromMark(svc, distance, race.id, input.bib, mark.recorded_at);
  return { state: 'resolved', runner: r.entry?.runner_name ?? null, warning: r.warning };
}

export async function importResults(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = importResultsSchema.parse(raw);
  const { distance, race } = await loadDistance(svc, input.distanceId);
  requireOrganiser(race, userId);
  refuseCancelled(race);
  const entries = (await entriesOf(svc, race.id)).filter((e) => e.distance_id === distance.id && e.status === 'confirmed' && e.bib != null);
  const byBib = new Map(entries.map((e) => [e.bib!, e]));
  if (input.mode === 'replace') await svc.from('race_results').delete().eq('distance_id', distance.id);
  const unknown: number[] = [];
  let imported = 0;
  for (const r of input.rows) {
    const e = byBib.get(r.bib);
    if (!e) {
      unknown.push(r.bib);
      continue;
    }
    await svc.from('race_results').upsert({
      entry_id: e.id,
      distance_id: distance.id,
      gun_seconds: r.gunSeconds ?? r.chipSeconds,
      chip_seconds: r.chipSeconds,
      status: r.status,
      source: 'csv',
      updated_at: new Date().toISOString(),
    });
    imported += 1;
  }
  return { state: 'imported', imported, unknownBibs: unknown };
}

export async function setResult(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = setResultSchema.parse(raw);
  const { data } = await svc.from('race_entries').select('*').eq('id', input.entryId).maybeSingle();
  const entry = data as EntryRow | null;
  if (!entry) throw new ActionError(404, 'Entry not found.');
  const race = await loadRace(svc, entry.competition_id);
  requireOrganiser(race, userId);
  refuseCancelled(race);
  if (input.status === 'finished' && !(input.gunSeconds ?? input.chipSeconds)) throw new ActionError(400, 'Give a finish time.');
  await svc.from('race_results').upsert({
    entry_id: entry.id,
    distance_id: entry.distance_id,
    gun_seconds: input.status === 'finished' ? (input.gunSeconds ?? input.chipSeconds ?? null) : null,
    chip_seconds: input.status === 'finished' ? (input.chipSeconds ?? null) : null,
    status: input.status,
    source: 'manual',
    updated_at: new Date().toISOString(),
  });
  return { state: 'saved' };
}

/** Ranks a distance's results (overall, gender, age group) and shows them to everyone; runners hear their time. */
export async function publishResults(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = publishResultsSchema.parse(raw);
  return change(async () => {
  const version = await versionOf(svc, 'race_distances', input.distanceId);
  const { distance, race } = await loadDistance(svc, input.distanceId);
  requireOrganiser(race, userId);
  if (race.status === 'cancelled') throw new ActionError(409, 'This race was cancelled.');
  if (!input.publish) {
    await svc.from('race_distances').update({ results_published: false }).eq('id', distance.id);
    return { state: 'hidden' };
  }
  const { data } = await svc.from('race_results').select('*').eq('distance_id', distance.id);
  const entries = new Map((await entriesOf(svc, race.id)).map((e) => [e.id, e]));
  const results = ((data ?? []) as { entry_id: string; gun_seconds: number | string | null; chip_seconds: number | string | null; status: ResultStatus }[]).filter((r) => entries.get(r.entry_id)?.status === 'confirmed');
  if (results.length === 0) throw new ActionError(409, `There are no results for the ${distance.name} yet. Record finishes or import a timing file first.`);
  const ranks = rankResults(
    results.map((r) => ({
      entryId: r.entry_id,
      gender: entries.get(r.entry_id)?.gender ?? 'male',
      ageGroup: entries.get(r.entry_id)?.age_group ?? null,
      status: r.status,
      seconds: num(r.chip_seconds) ?? num(r.gun_seconds),
    })),
  );
  const firstTime = !distance.results_published;
  const finishers = results.filter((r) => r.status === 'finished').length;
  // A distance nobody entered has no results to wait for.
  const waiting = new Set([...entries.values()].filter((e) => e.status === 'confirmed').map((e) => e.distance_id));
  const allDone = (await distancesOf(svc, race.id)).every((d) => d.id === distance.id || d.results_published || !waiting.has(d.id));
  await commit(svc, {
    checks: [{ table: 'race_distances', id: distance.id, version }],
    event: {
      entity: 'competitions',
      entity_id: race.id,
      type: 'race_results',
      actor_id: userId,
      data: {
        distanceId: distance.id,
        ...notes(
          null,
          firstTime
            ? results.map((r) => {
                const e = entries.get(r.entry_id);
                return (
                  e && {
                    to: [e.user_id],
                    type: 'race_result',
                    payload: {
                      competitionId: race.id,
                      title: race.name,
                      distance: distance.name,
                      runner: e.runner_name,
                      time: formatDuration(num(r.chip_seconds) ?? num(r.gun_seconds)),
                      position: ranks.get(r.entry_id)?.overall ?? null,
                      of: finishers,
                      status: r.status,
                    },
                  }
                );
              })
            : [],
        ),
      },
    },
    writes: [
      ...[...ranks].map(([entryId, pos]) => ({ op: 'update' as const, table: 'race_results', where: { entry_id: entryId }, set: { overall_pos: pos.overall, gender_pos: pos.gender, age_pos: pos.age } })),
      { op: 'update', table: 'race_distances', where: { id: distance.id }, set: { results_published: true } },
      ...(allDone && race.status !== 'finished' ? [{ op: 'update' as const, table: 'competitions', where: { id: race.id }, set: { status: 'finished' } }] : []),
    ],
  });
  if (firstTime) await eventNewsToCircle(svc, race.id, `${race.name}: ${distance.name} results are out (${finishers} finishers).`);
  return { state: 'published', finishers };
  });
}

// --- Reads ------------------------------------------------------------------------------------

/** Run or ride, from the race's sport (cycling rides). */
async function sportNameOf(svc: SupabaseClient, sportId: string | null | undefined): Promise<string | null> {
  if (!sportId) return null;
  const { data } = await svc.from('sports').select('name').eq('id', sportId).maybeSingle();
  return (data as { name?: string } | null)?.name ?? null;
}

export async function disciplineOf(svc: SupabaseClient, sportId: string | null | undefined): Promise<RaceDiscipline> {
  return disciplineOfSport(await sportNameOf(svc, sportId));
}

export async function getRaceView(svc: SupabaseClient, userId: string, raceId: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const race = await loadRace(svc, raceId);
  await requireVisible(svc, race, userId);
  await expireStalePending(svc, race.id, now);
  const [distances, entries, routesRes, sponsorsRes, officialsRes] = await Promise.all([
    distancesOf(svc, race.id),
    entriesOf(svc, race.id),
    svc.from('race_routes').select('*').in('distance_id', (await distancesOf(svc, race.id)).map((d) => d.id)),
    svc.from('competition_sponsors').select('*').eq('competition_id', race.id).order('sort'),
    svc.from('race_officials').select('user_id,role').eq('competition_id', race.id),
  ]);
  const roles = ((officialsRes.data ?? []) as { user_id: string; role: string }[]).filter((o) => o.user_id === userId).map((o) => o.role);
  const mineIds = entries.filter((e) => e.user_id === userId).map((e) => e.id);
  const { data: myResults } = mineIds.length ? await svc.from('race_results').select('*').in('entry_id', mineIds) : { data: [] };
  const { data: orgProfile } = await svc.from('profiles').select('name').eq('id', race.organiser_id).maybeSingle();
  return {
    race: { ...race, organiser_name: (orgProfile as { name?: string } | null)?.name ?? null },
    discipline: await disciplineOf(svc, race.sport_id),
    sportName: await sportNameOf(svc, race.sport_id),
    settings: settingsOf(race),
    isOrganiser: race.organiser_id === userId,
    roles,
    distances: distances.map((d) => ({
      ...d,
      entered: entries.filter((e) => e.distance_id === d.id && e.status === 'confirmed').length,
      held: entries.filter((e) => e.distance_id === d.id && holding(e, now)).length,
    })),
    routes: (routesRes.data ?? []) as { distance_id: string; points: RoutePoint[]; source: string; distance_m: number; climb_m: number; pois: unknown[] }[],
    sponsors: sponsorsRes.data ?? [],
    startList: (race.organiser_id === userId ? entries : await maskedEntryNames(svc, entries, 'runner_name', userId))
      .filter((e) => e.status === 'confirmed')
      .map((e) => ({ bib: e.bib, name: e.runner_name, club: e.club, distanceId: e.distance_id, wave: e.wave }))
      .sort((a, b) => (a.bib ?? 0) - (b.bib ?? 0)),
    mine: entries
      .filter((e) => e.user_id === userId && e.status !== 'cancelled')
      .map((e) => ({ ...e, result: ((myResults ?? []) as { entry_id: string }[]).find((r) => r.entry_id === e.id) ?? null })),
  };
}

export async function getRaceEntries(svc: SupabaseClient, userId: string, raceId: string) {
  const race = await loadRace(svc, raceId);
  const checkin = await isOfficial(svc, race, userId, 'checkin');
  if (race.organiser_id !== userId && !checkin) throw new ActionError(403, 'Only the organiser and race staff can see entries.');
  const entries = (await entriesOf(svc, race.id)).filter((e) => e.status !== 'cancelled');
  const ids = entries.map((e) => e.id);
  const { data: priv } = ids.length && race.organiser_id === userId ? await svc.from('race_entry_private').select('*').in('entry_id', ids) : { data: [] };
  const { data: res } = ids.length ? await svc.from('race_results').select('*').in('entry_id', ids) : { data: [] };
  const p = new Map(((priv ?? []) as { entry_id: string }[]).map((x) => [x.entry_id, x]));
  const r = new Map(((res ?? []) as { entry_id: string }[]).map((x) => [x.entry_id, x]));
  return {
    entries: entries
      .map((e) => ({ ...e, private: p.get(e.id) ?? null, result: r.get(e.id) ?? null }))
      .sort((a, b) => (a.bib ?? 1e9) - (b.bib ?? 1e9) || a.runner_name.localeCompare(b.runner_name)),
  };
}

export async function getLineState(svc: SupabaseClient, userId: string, distanceId: string) {
  const { distance, race } = await loadDistance(svc, distanceId);
  if (!(await isOfficial(svc, race, userId, 'finish'))) throw new ActionError(403, 'Only finish-line officials can open the finish line.');
  const { data } = await svc.from('race_finish_marks').select('*').eq('distance_id', distance.id).order('recorded_at', { ascending: false });
  const marks = ((data ?? []) as MarkRow[]).filter((m) => !m.voided);
  const entries = (await entriesOf(svc, race.id)).filter((e) => e.status === 'confirmed');
  const byBib = new Map(entries.map((e) => [e.bib, e]));
  const { position, repeated } = placeMarks(marks, entries, distance.id);
  const gun = distance.gun_started_at ? new Date(distance.gun_started_at).getTime() : null;
  const points = splitPointsOf((distance as { split_points?: unknown }).split_points);
  const { data: splitRows } = points.length ? await svc.from('race_split_marks').select('*').eq('distance_id', distance.id).eq('voided', false).order('recorded_at', { ascending: false }) : { data: [] };
  return {
    splitPoints: points,
    splits: ((splitRows ?? []) as { id: string; km: number | string; bib: number; recorded_at: string }[]).slice(0, 120).map((m) => ({
      id: m.id,
      km: Number(m.km),
      bib: m.bib,
      runner: byBib.get(m.bib)?.runner_name ?? null,
      time: gun ? formatDuration((new Date(m.recorded_at).getTime() - gun) / 1000) : null,
    })),
    race: { id: race.id, name: race.name },
    distance: { id: distance.id, name: distance.name, gunStartedAt: distance.gun_started_at, km: distance.distance_km },
    otherDistances: (await distancesOf(svc, race.id)).map((d) => ({ id: d.id, name: d.name, gunStartedAt: d.gun_started_at })),
    finished: position.size,
    starters: entries.filter((e) => e.distance_id === distance.id).length,
    marks: marks.slice(0, 40).map((m) => ({
      id: m.id,
      bib: m.bib,
      position: position.get(m.id) ?? null,
      repeated: repeated.has(m.id),
      runner: m.bib != null ? (byBib.get(m.bib)?.runner_name ?? null) : null,
      wrongDistance: m.bib != null && byBib.get(m.bib) != null && byBib.get(m.bib)!.distance_id !== distance.id,
      time: gun ? formatDuration((new Date(m.recorded_at).getTime() - gun) / 1000) : null,
      recordedAt: m.recorded_at,
    })),
  };
}

export async function getRaceResults(svc: SupabaseClient, userId: string, raceId: string) {
  const race = await loadRace(svc, raceId);
  await requireVisible(svc, race, userId);
  const distances = await distancesOf(svc, race.id);
  const visible = distances.filter((d) => d.results_published || race.organiser_id === userId);
  const ids = visible.map((d) => d.id);
  const { data } = ids.length ? await svc.from('race_results').select('*').in('distance_id', ids) : { data: [] };
  const all = await entriesOf(svc, race.id);
  const entries = new Map((race.organiser_id === userId ? all : await maskedEntryNames(svc, all, 'runner_name', userId)).map((e) => [e.id, e]));
  const rows = ((data ?? []) as Record<string, unknown>[]).map((r) => {
    const e = entries.get(String(r['entry_id']));
    return {
      entryId: String(r['entry_id']),
      distanceId: String(r['distance_id']),
      bib: e?.bib ?? null,
      name: e?.runner_name ?? '',
      club: e?.club ?? null,
      gender: e?.gender ?? null,
      ageGroup: e?.age_group ?? null,
      gunSeconds: num(r['gun_seconds']),
      chipSeconds: num(r['chip_seconds']),
      status: r['status'] as ResultStatus,
      overall: num(r['overall_pos']),
      genderPos: num(r['gender_pos']),
      agePos: num(r['age_pos']),
      mine: e?.user_id === userId,
    };
  });
  return {
    discipline: await disciplineOf(svc, race.sport_id),
    distances: visible.map((d) => ({ id: d.id, name: d.name, km: d.distance_km, published: d.results_published })),
    results: rows.sort((a, b) => (a.overall ?? 1e9) - (b.overall ?? 1e9) || (a.gunSeconds ?? 1e9) - (b.gunSeconds ?? 1e9)),
  };
}

export async function myRaces(svc: SupabaseClient, userId: string) {
  const { data } = await svc.from('race_entries').select('*').eq('user_id', userId);
  const entries = ((data ?? []) as EntryRow[]).filter((e) => e.status === 'confirmed' || e.status === 'pending_payment');
  if (entries.length === 0) return [];
  const raceIds = [...new Set(entries.map((e) => e.competition_id))];
  const { data: races } = await svc.from('competitions').select('id,name,starts_on,area,banner_url,status').in('id', raceIds);
  const { data: dists } = await svc.from('race_distances').select('*').in('competition_id', raceIds);
  const { data: res } = await svc.from('race_results').select('*').in('entry_id', entries.map((e) => e.id));
  const rMap = new Map(((races ?? []) as { id: string }[]).map((r) => [r.id, r]));
  const dMap = new Map(((dists ?? []) as Record<string, unknown>[]).map((d) => [String(d['id']), normDistance(d)]));
  const resMap = new Map(((res ?? []) as { entry_id: string }[]).map((r) => [r.entry_id, r]));
  return entries
    .map((e) => {
      const d = dMap.get(e.distance_id);
      const result = resMap.get(e.id) as Record<string, unknown> | undefined;
      const published = !!d?.results_published;
      return {
        entryId: e.id,
        race: rMap.get(e.competition_id) ?? null,
        distance: d ? { id: d.id, name: d.name, km: d.distance_km, startsAt: d.starts_at } : null,
        runner: e.runner_name,
        bib: e.bib,
        wave: e.wave,
        status: e.status,
        result:
          result && published
            ? { seconds: num(result['chip_seconds']) ?? num(result['gun_seconds']), status: result['status'] as ResultStatus, overall: num(result['overall_pos']), genderPos: num(result['gender_pos']), agePos: num(result['age_pos']) }
            : null,
      };
    })
    .sort((a, b) => (b.distance?.startsAt ?? '').localeCompare(a.distance?.startsAt ?? ''));
}

/**
 * What someone needs to fill in to enter this race, for an entry form outside Chabuka (WaitApp). Public: the race
 * page already shows all of this. Rules are checked again by enterRace when the entry is sent.
 */
export async function raceEntryForm(svc: SupabaseClient, raceId: string, now = new Date()) {
  const race = await loadRace(svc, raceId);
  await requireVisible(svc, race, null);
  const settings = settingsOf(race);
  const entries = await entriesOf(svc, race.id);
  const distances = (await distancesOf(svc, race.id)).map((d) => ({
    id: d.id,
    name: d.name,
    km: d.distance_km,
    startsAt: d.starts_at,
    price: d.price,
    currency: d.currency,
    minAge: d.min_age,
    spotsLeft: Math.max(0, d.field_limit - entries.filter((e) => e.distance_id === d.id && holding(e, now)).length),
  }));
  const open = race.status === 'registration' && !(race.registration_closes_at && new Date(race.registration_closes_at) < now);
  return {
    kind: 'race' as const,
    discipline: await disciplineOf(svc, race.sport_id),
    competitionId: race.id,
    name: race.name,
    area: race.area,
    location: race.location,
    startsOn: race.starts_on,
    bannerUrl: race.banner_url,
    open,
    closesAt: race.registration_closes_at,
    distances,
    tshirts: settings.tshirts,
    tshirtSizes: TSHIRT_SIZES,
    /** Results by age group: when true the entrant picks one of `ageBands` (no date of birth is asked). */
    ageGroups: settings.ageGroups,
    ageBands: settings.ageGroups ? settings.ageBands.map((b) => b.label) : [],
    waiverText: settings.waiverText,
    questions: (race.registration_questions ?? []).map((q) => ({ label: q.label, required: q.required })),
  };
}

/**
 * What an entry form can fill in for the person entering themselves: gender (and birth year, to preselect an age group) from their profile, and
 * the phone, emergency contact, club and T-shirt from their own most recent race entry. Theirs only, never anyone else's.
 */
export async function myRaceDetails(svc: SupabaseClient, userId: string) {
  const { data: p } = await svc.from('profiles').select('birth_year,gender').eq('id', userId).maybeSingle();
  const prof = p as { birth_year: number | null; gender: string | null } | null;
  const g = (prof?.gender ?? '').trim().toLowerCase();
  const gender = g.startsWith('f') || g.startsWith('w') ? 'female' : g.startsWith('m') ? 'male' : null;
  const { data: mine } = await svc.from('race_entries').select('id,created_at,club,tshirt').eq('user_id', userId);
  const last = ((mine ?? []) as { id: string; created_at: string; club: string | null; tshirt: string | null }[]).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  type Contact = { phone: string | null; emergency_name: string | null; emergency_phone: string | null };
  const contact: Contact | null = last
    ? (((await svc.from('race_entry_private').select('phone,emergency_name,emergency_phone').eq('entry_id', last.id).maybeSingle()).data ?? null) as Contact | null)
    : null;
  return {
    birthYear: prof?.birth_year ?? null,
    gender,
    phone: contact?.phone ?? null,
    emergencyName: contact?.emergency_name ?? null,
    emergencyPhone: contact?.emergency_phone ?? null,
    club: last?.club ?? null,
    tshirt: last?.tshirt ?? null,
  };
}
