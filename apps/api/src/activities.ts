import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ACTIVITY_PRESETS, ACTIVITY_TYPES, BETWEEN, placePoints, pointsRules, pointsSchema, pointsTable } from '@chabuka/shared';
import type { ActivityType, Between, PointsRules } from '@chabuka/shared';
import { ActionError, notifyUsers } from './actions.js';
import { requireCanRun } from './plans.js';
import { createOrgTeam, requireApproved, requireStaff, staffRole } from './orgs.js';

// School activities, points and shared houses (plan Part B, phase 4). An activity is a season with a kind. Its table
// is worked out from recorded places and finished matches every time, so correcting a result replaces its points.
// Sides only: houses, schools and bib numbers. No pupil is ever named here.

const uuid = z.string().uuid();
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const MANAGE = ['director', 'admin'] as const;

interface Activity { id: string; org_id: string; name: string; status: string; starts_on: string | null; kind: ActivityType; between_units: Between; set_id: string | null; points: unknown; is_public: boolean }
interface GroupRow { id: string; set_id: string; org_id: string; name: string; colour: string | null; head_count: number | null }
interface SharedRow { id: string; season_id: string; name: string; colour: string | null }
interface MemberRow { season_id: string; shared_group_id: string; org_id: string; group_id: string; confirmed_at: string | null }
interface EventRow { id: string; season_id: string; name: string; relay: boolean; born_from: number | null; born_to: number | null; sex: string | null; sort: number; starts_at?: string | null; place?: string | null }
interface PlaceRow { id: string; event_id: string; place: number; unit_id: string; bib: string | null }

const rowsOf = <T>(r: { data: unknown }): T[] => (r.data ?? []) as T[];
const save = (error: unknown) => {
  if (error) throw new ActionError(500, 'Could not save. Try again.');
};

async function load(svc: SupabaseClient, seasonId: string): Promise<Activity> {
  const { data } = await svc.from('seasons').select('*').eq('id', seasonId).maybeSingle();
  const s = data as Activity | null;
  if (!s?.kind) throw new ActionError(404, 'Activity not found.');
  return s;
}
async function manage(svc: SupabaseClient, seasonId: string, userId: string): Promise<Activity> {
  const a = await load(svc, seasonId);
  await requireStaff(svc, a.org_id, userId, [...MANAGE]);
  return a;
}

async function myStaff(svc: SupabaseClient, userId: string) {
  return new Map(rowsOf<{ org_id: string; role: string }>(await svc.from('org_staff').select('org_id,role').eq('user_id', userId)).map((r) => [r.org_id, r.role]));
}

/** The host, plus the schools taking part. */
async function schoolIds(svc: SupabaseClient, a: Activity): Promise<string[]> {
  const members = rowsOf<{ org_id: string }>(await svc.from('season_members').select('org_id').eq('season_id', a.id).eq('status', 'approved')).map((m) => m.org_id);
  const { data: host } = await svc.from('organisations').select('kind').eq('id', a.org_id).maybeSingle();
  const hostPlays = (host as { kind?: string } | null)?.kind !== 'association';
  return [...new Set([...(hostPlays ? [a.org_id] : []), ...members])];
}

async function orgNames(svc: SupabaseClient, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  return new Map(rowsOf<{ id: string; name: string }>(await svc.from('organisations').select('id,name').in('id', ids)).map((o) => [o.id, o.name]));
}

/** How many pupils a group has: the number the school typed, or else its placed pupils. Unknown stays unknown. */
async function headCounts(svc: SupabaseClient, groups: GroupRow[]): Promise<Map<string, number | null>> {
  const missing = groups.filter((g) => g.head_count == null).map((g) => g.id);
  const placed = missing.length ? rowsOf<{ group_id: string }>(await svc.from('org_member_groups').select('group_id').in('group_id', missing).is('to_date', null)) : [];
  return new Map(groups.map((g) => [g.id, g.head_count ?? (placed.filter((p) => p.group_id === g.id).length || null)]));
}

const addUp = (counts: (number | null | undefined)[]) => (counts.length && counts.every((c) => c != null) ? counts.reduce<number>((n, c) => n + c!, 0) : null);

interface Unit { id: string; name: string; colour: string | null; headCount: number | null }

async function sharedOf(svc: SupabaseClient, seasonId: string) {
  const [shared, members] = await Promise.all([
    svc.from('shared_groups').select('*').eq('season_id', seasonId).order('name'),
    svc.from('shared_group_members').select('*').eq('season_id', seasonId),
  ]);
  return { shared: rowsOf<SharedRow>(shared), members: rowsOf<MemberRow>(members) };
}

/** Whoever can score in this activity. */
/** For a broadcast or a scorekeeper link: the same right as managing the activity. */
export const manageActivity = manage;

/** The board whether or not it is public yet, for someone already allowed to score it. */
export async function staffBoard(svc: SupabaseClient, seasonId: string) {
  return board(svc, await load(svc, seasonId));
}

async function unitsOf(svc: SupabaseClient, a: Activity): Promise<Unit[]> {
  if (a.between_units === 'houses') {
    if (!a.set_id) return [];
    const groups = rowsOf<GroupRow>(await svc.from('org_groups').select('*').eq('set_id', a.set_id).order('sort'));
    const heads = await headCounts(svc, groups);
    return groups.map((g) => ({ id: g.id, name: g.name, colour: g.colour, headCount: heads.get(g.id) ?? null }));
  }
  if (a.between_units === 'schools') {
    const ids = await schoolIds(svc, a);
    const names = await orgNames(svc, ids);
    const groups = ids.length ? rowsOf<GroupRow>(await svc.from('org_groups').select('*').in('org_id', ids)) : [];
    const sets = ids.length ? rowsOf<{ id: string; org_id: string; kind: string }>(await svc.from('org_group_sets').select('id,org_id,kind').in('org_id', ids)) : [];
    const heads = await headCounts(svc, groups);
    return ids.map((id) => {
      // One set covers the whole school, so the sets are never added to each other. Grades first.
      const mine = ['grades', 'classes', 'houses', 'other'].flatMap((k) => sets.filter((s) => s.org_id === id && s.kind === k));
      const sizes = mine.map((s) => addUp(groups.filter((g) => g.set_id === s.id).map((g) => heads.get(g.id))));
      return { id, name: names.get(id) ?? 'School', colour: null, headCount: sizes.find((n) => n != null) ?? null };
    });
  }
  const { shared, members } = await sharedOf(svc, a.id);
  const confirmed = members.filter((m) => m.confirmed_at);
  const groups = confirmed.length ? rowsOf<GroupRow>(await svc.from('org_groups').select('*').in('id', confirmed.map((m) => m.group_id))) : [];
  const heads = await headCounts(svc, groups);
  return shared.map((s) => ({ id: s.id, name: s.name, colour: s.colour, headCount: addUp(confirmed.filter((m) => m.shared_group_id === s.id).map((m) => heads.get(m.group_id))) }));
}

async function eventsOf(svc: SupabaseClient, seasonId: string) {
  const events = rowsOf<EventRow>(await svc.from('activity_events').select('*').eq('season_id', seasonId).order('sort'));
  const places = events.length ? rowsOf<PlaceRow>(await svc.from('activity_event_places').select('*').in('event_id', events.map((e) => e.id))) : [];
  return events.map((e) => ({ ...e, places: places.filter((p) => p.event_id === e.id).sort((x, y) => x.place - y.place) }));
}

interface Game { id: string; competitionId: string; homeId: string; awayId: string; home: string; away: string; homeScore: number; awayScore: number; winner: 'home' | 'away' | null; startsAt: string | null }

/** Finished matches of the activity's competitions, with which side each team counts for. */
async function gamesOf(svc: SupabaseClient, a: Activity, units: Unit[]): Promise<Game[]> {
  const comps = rowsOf<{ id: string }>(await svc.from('competitions').select('id').eq('season_id', a.id)).map((c) => c.id);
  if (!comps.length) return [];
  const fixtures = rowsOf<{ id: string; competition_id: string; home_team_id: string | null; away_team_id: string | null; home_score: number | null; away_score: number | null; winner_team_id?: string | null; starts_at: string | null }>(
    await svc.from('fixtures').select('*').in('competition_id', comps).eq('status', 'finished'),
  );
  const teamIds = [...new Set(fixtures.flatMap((f) => [f.home_team_id, f.away_team_id]).filter((x): x is string => !!x))];
  const teams = teamIds.length ? rowsOf<{ id: string; org_id: string | null; group_id: string | null; shared_group_id: string | null }>(await svc.from('teams').select('id,org_id,group_id,shared_group_id').in('id', teamIds)) : [];
  const known = new Set(units.map((u) => u.id));
  const members = a.between_units === 'shared' ? (await sharedOf(svc, a.id)).members.filter((m) => m.confirmed_at) : [];
  const sideOf = new Map(
    teams.map((t) => {
      // A house or shared-house team is never also counted for its school.
      const side =
        a.between_units === 'houses' ? t.group_id
        : a.between_units === 'schools' ? (t.group_id || t.shared_group_id ? null : t.org_id)
        : t.shared_group_id ?? members.find((m) => m.group_id === t.group_id)?.shared_group_id;
      return [t.id, side && known.has(side) ? side : null];
    }),
  );
  const name = new Map(units.map((u) => [u.id, u.name]));
  return fixtures.flatMap((f) => {
    const home = sideOf.get(f.home_team_id ?? '');
    const away = sideOf.get(f.away_team_id ?? '');
    if (!home || !away || home === away || f.home_score == null || f.away_score == null) return [];
    const winner = f.winner_team_id === f.home_team_id && f.winner_team_id ? 'home' : f.winner_team_id && f.winner_team_id === f.away_team_id ? 'away' : f.home_score > f.away_score ? 'home' : f.away_score > f.home_score ? 'away' : null;
    return [{ id: f.id, competitionId: f.competition_id, homeId: home, awayId: away, home: name.get(home) ?? '', away: name.get(away) ?? '', homeScore: f.home_score, awayScore: f.away_score, winner, startsAt: f.starts_at } satisfies Game];
  });
}

function scoresOf(rules: PointsRules, events: Awaited<ReturnType<typeof eventsOf>>, games: Game[]) {
  const fromEvents = events.flatMap((e) => e.places.map((p) => ({ unitId: p.unit_id, points: placePoints(rules, p.place, e.relay), first: p.place === 1 })));
  const fromGames = games.flatMap((g) => [
    { unitId: g.homeId, points: g.winner === 'home' ? rules.win : g.winner ? rules.loss : rules.draw, first: g.winner === 'home' },
    { unitId: g.awayId, points: g.winner === 'away' ? rules.win : g.winner ? rules.loss : rules.draw, first: g.winner === 'away' },
  ]);
  return [...fromEvents, ...fromGames];
}

/** The tables, events and scores: what the public page, TV and print page show too. */
async function board(svc: SupabaseClient, a: Activity) {
  const rules = pointsRules(a.points);
  const units = await unitsOf(svc, a);
  const [events, games] = await Promise.all([eventsOf(svc, a.id), gamesOf(svc, a, units)]);
  const names = await orgNames(svc, [a.org_id]);
  const unit = new Map(units.map((u) => [u.id, u]));
  return {
    id: a.id,
    name: a.name,
    type: a.kind,
    between: a.between_units,
    status: a.status,
    date: a.starts_on,
    host: { id: a.org_id, name: names.get(a.org_id) ?? '' },
    rules,
    units,
    table: pointsTable(units, scoresOf(rules, events, games), rules).map((r) => ({ ...r, name: unit.get(r.unitId)?.name ?? '', colour: unit.get(r.unitId)?.colour ?? null })),
    events: events.map((e) => ({
      id: e.id,
      name: e.name,
      relay: e.relay,
      bornFrom: e.born_from,
      bornTo: e.born_to,
      sex: e.sex,
      startsAt: e.starts_at?.slice(0, 5) ?? null,
      place: e.place ?? null,
      places: e.places.filter((p) => unit.has(p.unit_id)).map((p) => ({ place: p.place, unitId: p.unit_id, name: unit.get(p.unit_id)!.name, bib: p.bib, points: placePoints(rules, p.place, e.relay) })),
    })),
    games,
  };
}

export async function publicActivity(svc: SupabaseClient, seasonId: string) {
  const a = await load(svc, seasonId);
  if (!a.is_public || a.status === 'draft') throw new ActionError(404, 'Activity not found.');
  return board(svc, a);
}

/** The activity for staff: its board, plus what they may do with it. */
export async function activityView(svc: SupabaseClient, userId: string, seasonId: string) {
  const a = await load(svc, seasonId);
  const mine = await myStaff(svc, userId);
  const schools = await schoolIds(svc, a);
  const hostRole = mine.get(a.org_id) ?? null;
  if (!hostRole && !schools.some((id) => mine.has(id))) throw new ActionError(404, 'Activity not found.');
  const canManage = hostRole === 'director' || hostRole === 'admin';
  const view = await board(svc, a);
  const { shared, members } = await sharedOf(svc, a.id);
  const ids = a.between_units === 'shared' ? [...new Set([...schools, a.org_id])] : [];
  const houses = ids.length ? rowsOf<{ id: string; org_id: string }>(await svc.from('org_group_sets').select('id,org_id').in('org_id', ids).eq('kind', 'houses')) : [];
  const groups = houses.length ? rowsOf<GroupRow>(await svc.from('org_groups').select('*').in('set_id', houses.map((s) => s.id))) : [];
  const names = await orgNames(svc, ids);
  const teams = shared.length ? rowsOf<{ id: string; shared_group_id: string }>(await svc.from('teams').select('id,shared_group_id').in('shared_group_id', shared.map((s) => s.id))) : [];
  const isMine = (orgId: string) => mine.get(orgId) === 'director' || mine.get(orgId) === 'admin';
  const taken = new Set(members.map((m) => m.group_id));
  const sets = canManage ? rowsOf<{ id: string; name: string }>(await svc.from('org_group_sets').select('id,name').eq('org_id', a.org_id)) : [];
  const earlier = canManage && a.between_units === 'shared' ? rowsOf<{ id: string; name: string }>(await svc.from('seasons').select('id,name').eq('org_id', a.org_id).eq('between_units', 'shared').neq('id', a.id)) : [];
  return {
    ...view,
    isPublic: a.is_public,
    setId: a.set_id,
    canManage,
    canRecord: !!hostRole,
    sets,
    earlier,
    shared: shared.map((s) => ({
      id: s.id,
      name: s.name,
      teamId: teams.find((t) => t.shared_group_id === s.id)?.id ?? null,
      members: members
        .filter((m) => m.shared_group_id === s.id)
        .map((m) => ({ groupId: m.group_id, orgId: m.org_id, orgName: names.get(m.org_id) ?? '', groupName: groups.find((g) => g.id === m.group_id)?.name ?? '', confirmed: !!m.confirmed_at, mine: isMine(m.org_id) })),
    })),
    // Houses not yet in a shared house: the organiser sees every school's, a school sees its own.
    free: groups.filter((g) => !taken.has(g.id) && (canManage || isMine(g.org_id))).map((g) => ({ groupId: g.id, orgId: g.org_id, orgName: names.get(g.org_id) ?? '', name: g.name })),
  };
}

/** Activities an organisation hosts, and the ones it takes part in. */
export async function orgActivities(svc: SupabaseClient, userId: string, orgId: string) {
  await requireStaff(svc, orgId, userId, ['director', 'admin', 'coach', 'lead']);
  const hosted = rowsOf<Activity>(await svc.from('seasons').select('*').eq('org_id', orgId)).filter((s) => s.kind);
  const joined = rowsOf<{ season_id: string }>(await svc.from('season_members').select('season_id').eq('org_id', orgId).eq('status', 'approved')).map((m) => m.season_id);
  const others = joined.length ? rowsOf<Activity>(await svc.from('seasons').select('*').in('id', joined)).filter((s) => s.kind && s.org_id !== orgId) : [];
  const toConfirm = rowsOf<{ season_id: string }>(await svc.from('shared_group_members').select('season_id,confirmed_at').eq('org_id', orgId).is('confirmed_at', null)).map((m) => m.season_id);
  return {
    activities: [...hosted, ...others]
      .map((s) => ({ id: s.id, name: s.name, type: s.kind, between: s.between_units, status: s.status, date: s.starts_on, hosted: s.org_id === orgId, toConfirm: toConfirm.filter((id) => id === s.id).length }))
      .sort((x, y) => String(y.date).localeCompare(String(x.date))),
  };
}

export async function createActivity(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, type: z.enum(ACTIVITY_TYPES), between: z.enum(BETWEEN), name: z.string().trim().min(2).max(120), date: dateStr, setId: uuid.optional() }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  await requireCanRun(svc, input.orgId, 'run school activities');
  const preset = ACTIVITY_PRESETS[input.type];
  if (!preset.between.includes(input.between)) throw new ActionError(400, 'That activity is not played that way.');
  if (input.between === 'houses') {
    if (!input.setId) throw new ActionError(400, 'Add your houses first, then pick them here.');
    const { data } = await svc.from('org_group_sets').select('id').eq('id', input.setId).eq('org_id', input.orgId).maybeSingle();
    if (!data) throw new ActionError(404, 'That grouping no longer exists.');
  }
  const { data: org } = await svc.from('organisations').select('review_status').eq('id', input.orgId).maybeSingle();
  const approved = (org as { review_status?: string } | null)?.review_status === 'approved';
  const seasonId = crypto.randomUUID();
  save((await svc.from('seasons').insert({
    id: seasonId,
    org_id: input.orgId,
    name: input.name,
    starts_on: input.date,
    // A school still being checked can set everything up; it just stays a draft.
    status: approved ? 'open' : 'draft',
    requires_approval: true,
    registration_fee: 0,
    member_kinds: [],
    created_by: userId,
    kind: input.type,
    between_units: input.between,
    set_id: input.between === 'houses' ? input.setId : null,
  })).error);
  if (preset.events.length) save((await svc.from('activity_events').insert(preset.events.map((e, i) => ({ season_id: seasonId, name: e.name, relay: !!e.relay, sort: i })))).error);
  return { seasonId };
}

export async function updateActivity(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ seasonId: uuid, rules: pointsSchema.optional(), isPublic: z.boolean().optional(), publish: z.boolean().optional(), setId: uuid.optional() }).parse(raw);
  const a = await manage(svc, input.seasonId, userId);
  const patch: Record<string, unknown> = {};
  if (input.rules) patch['points'] = input.rules;
  if (input.isPublic !== undefined) patch['is_public'] = input.isPublic;
  if (input.publish || input.isPublic) await requireApproved(svc, a.org_id);
  if (input.publish && a.status === 'draft') patch['status'] = 'open';
  if (input.setId && a.between_units === 'houses') {
    const { data } = await svc.from('org_group_sets').select('id').eq('id', input.setId).eq('org_id', a.org_id).maybeSingle();
    if (!data) throw new ActionError(404, 'That grouping no longer exists.');
    patch['set_id'] = input.setId;
  }
  if (Object.keys(patch).length) save((await svc.from('seasons').update(patch).eq('id', a.id)).error);
  return { state: 'saved' as const };
}

// --- placed events -------------------------------------------------------------------------------------------------

const year = z.number().int().min(1990).max(2100).nullable().optional();

export async function addEvent(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ seasonId: uuid, name: z.string().trim().min(1).max(80), relay: z.boolean().default(false), bornFrom: year, bornTo: year, sex: z.enum(['male', 'female', 'mixed']).nullable().optional() }).parse(raw);
  const a = await manage(svc, input.seasonId, userId);
  const have = rowsOf<{ sort: number }>(await svc.from('activity_events').select('sort').eq('season_id', a.id));
  if (have.length >= 200) throw new ActionError(409, 'That is as many events as one activity takes.');
  const eventId = crypto.randomUUID();
  save((await svc.from('activity_events').insert({ id: eventId, season_id: a.id, name: input.name, relay: input.relay, born_from: input.bornFrom ?? null, born_to: input.bornTo ?? null, sex: input.sex ?? null, sort: have.reduce((m, e) => Math.max(m, e.sort), -1) + 1 })).error);
  return { eventId };
}

async function eventRow(svc: SupabaseClient, eventId: string): Promise<EventRow> {
  const { data } = await svc.from('activity_events').select('*').eq('id', eventId).maybeSingle();
  if (!data) throw new ActionError(404, 'That event no longer exists.');
  return data as EventRow;
}

export async function removeEvent(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ eventId: uuid }).parse(raw);
  await manage(svc, (await eventRow(svc, input.eventId)).season_id, userId);
  await svc.from('activity_events').delete().eq('id', input.eventId);
  return { state: 'removed' as const };
}

/** The whole finishing order of one event; saving again replaces it. Coaches can record. */
export async function recordPlaces(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ eventId: uuid, places: z.array(z.object({ place: z.number().int().min(1).max(50), unitId: uuid, bib: z.string().regex(/^\d{1,6}$/, 'Bib and lane numbers are digits only.').optional() })).max(60) }).parse(raw);
  const e = await eventRow(svc, input.eventId);
  const a = await load(svc, e.season_id);
  await requireStaff(svc, a.org_id, userId, ['director', 'admin', 'coach', 'lead']);
  const known = new Set((await unitsOf(svc, a)).map((u) => u.id));
  if (input.places.some((p) => !known.has(p.unitId))) throw new ActionError(409, 'One of those is not taking part.');
  await svc.from('activity_event_places').delete().eq('event_id', e.id);
  if (input.places.length) save((await svc.from('activity_event_places').insert(input.places.map((p) => ({ event_id: e.id, place: p.place, unit_id: p.unitId, bib: p.bib ?? null })))).error);
  return { state: 'saved' as const };
}

// --- shared houses -------------------------------------------------------------------------------------------------

async function sharedActivity(svc: SupabaseClient, seasonId: string, userId: string) {
  const a = await manage(svc, seasonId, userId);
  if (a.between_units !== 'shared') throw new ActionError(409, 'This activity is not between shared houses.');
  return a;
}

async function tellToConfirm(svc: SupabaseClient, a: Activity, orgIds: string[]) {
  if (!orgIds.length) return;
  const staff = rowsOf<{ user_id: string; org_id: string }>(await svc.from('org_staff').select('user_id,org_id').in('org_id', orgIds).in('role', [...MANAGE]));
  for (const orgId of orgIds) await notifyUsers(staff.filter((s) => s.org_id === orgId).map((s) => s.user_id), 'shared_house_confirm', { orgId, seasonId: a.id, name: a.name });
}

/** Puts houses into shared houses, making the shared house by name if need be. The host's own are confirmed at once. */
async function place(svc: SupabaseClient, a: Activity, userId: string, wanted: { name: string; groupIds: string[] }[]) {
  const playing = new Set([...(await schoolIds(svc, a)), a.org_id]);
  const ids = wanted.flatMap((w) => w.groupIds);
  const groups = ids.length ? rowsOf<GroupRow>(await svc.from('org_groups').select('*').in('id', ids)) : [];
  if (groups.length !== new Set(ids).size || groups.some((g) => !playing.has(g.org_id))) throw new ActionError(409, 'Only houses from schools taking part can join.');
  const { shared, members } = await sharedOf(svc, a.id);
  const byName = new Map(shared.map((s) => [s.name.toLowerCase(), s.id]));
  const taken = new Set(members.map((m) => m.group_id));
  const now = new Date().toISOString();
  const ask = new Set<string>();
  let added = 0;
  for (const w of wanted) {
    const adding = groups.filter((g) => w.groupIds.includes(g.id) && !taken.has(g.id));
    let sharedId = byName.get(w.name.toLowerCase());
    if (!sharedId) {
      sharedId = crypto.randomUUID();
      save((await svc.from('shared_groups').insert({ id: sharedId, season_id: a.id, name: w.name, colour: adding.find((g) => g.colour)?.colour ?? null })).error);
      byName.set(w.name.toLowerCase(), sharedId);
    }
    if (!adding.length) continue;
    save((await svc.from('shared_group_members').insert(adding.map((g) => ({ season_id: a.id, shared_group_id: sharedId, org_id: g.org_id, group_id: g.id, confirmed_at: g.org_id === a.org_id ? now : null, confirmed_by: g.org_id === a.org_id ? userId : null })))).error);
    for (const g of adding) {
      taken.add(g.id);
      added += 1;
      if (g.org_id !== a.org_id) ask.add(g.org_id);
    }
  }
  await tellToConfirm(svc, a, [...ask]);
  return added;
}

export async function addShared(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ seasonId: uuid, name: z.string().trim().min(1).max(60), groupIds: z.array(uuid).max(30).default([]) }).parse(raw);
  const a = await sharedActivity(svc, input.seasonId, userId);
  return { added: await place(svc, a, userId, [{ name: input.name, groupIds: input.groupIds }]) };
}

/** Houses with the same name in two or more schools become one shared house each. */
export async function matchShared(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ seasonId: uuid }).parse(raw);
  const a = await sharedActivity(svc, input.seasonId, userId);
  const ids = [...new Set([...(await schoolIds(svc, a)), a.org_id])];
  const sets = rowsOf<{ id: string }>(await svc.from('org_group_sets').select('id').in('org_id', ids).eq('kind', 'houses'));
  const groups = sets.length ? rowsOf<GroupRow>(await svc.from('org_groups').select('*').in('set_id', sets.map((s) => s.id))) : [];
  const key = (n: string) => n.toLowerCase().replace(/\bhouse\b/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
  const byKey = new Map<string, GroupRow[]>();
  for (const g of groups) if (key(g.name)) byKey.set(key(g.name), [...(byKey.get(key(g.name)) ?? []), g]);
  const wanted = [...byKey.values()].filter((list) => new Set(list.map((g) => g.org_id)).size > 1).map((list) => ({ name: list[0]!.name, groupIds: list.map((g) => g.id) }));
  if (!wanted.length) throw new ActionError(409, 'No two schools have a house with the same name. Pair them yourself below.');
  return { added: await place(svc, a, userId, wanted) };
}

export async function confirmShared(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ seasonId: uuid, groupId: uuid, accept: z.boolean() }).parse(raw);
  const a = await load(svc, input.seasonId);
  const { data } = await svc.from('shared_group_members').select('org_id').eq('season_id', a.id).eq('group_id', input.groupId).maybeSingle();
  const m = data as { org_id: string } | null;
  if (!m) throw new ActionError(404, 'That house is no longer listed.');
  // Only the house's own school says yes; the organiser cannot do it for them.
  const role = await staffRole(svc, m.org_id, userId);
  if (role !== 'director' && role !== 'admin') throw new ActionError(403, 'Only that school can confirm its house.');
  if (input.accept) save((await svc.from('shared_group_members').update({ confirmed_at: new Date().toISOString(), confirmed_by: userId }).eq('season_id', a.id).eq('group_id', input.groupId)).error);
  else await svc.from('shared_group_members').delete().eq('season_id', a.id).eq('group_id', input.groupId);
  return { state: input.accept ? ('confirmed' as const) : ('declined' as const) };
}

export async function removeShared(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ seasonId: uuid, sharedId: uuid, groupId: uuid.optional() }).parse(raw);
  await sharedActivity(svc, input.seasonId, userId);
  if (input.groupId) await svc.from('shared_group_members').delete().eq('season_id', input.seasonId).eq('shared_group_id', input.sharedId).eq('group_id', input.groupId);
  else await svc.from('shared_groups').delete().eq('id', input.sharedId).eq('season_id', input.seasonId);
  return { state: 'removed' as const };
}

/** The same pairings as an earlier activity. Other schools confirm again, because each one lasts for one activity. */
export async function copyShared(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ seasonId: uuid, fromSeasonId: uuid }).parse(raw);
  const a = await sharedActivity(svc, input.seasonId, userId);
  const from = await sharedActivity(svc, input.fromSeasonId, userId);
  const { shared, members } = await sharedOf(svc, from.id);
  const playing = new Set([...(await schoolIds(svc, a)), a.org_id]);
  const wanted = shared.map((s) => ({ name: s.name, groupIds: members.filter((m) => m.shared_group_id === s.id && playing.has(m.org_id)).map((m) => m.group_id) }));
  return { added: await place(svc, a, userId, wanted) };
}

/** One mixed team for a shared house, looked after by the host. */
export async function createSharedTeam(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ seasonId: uuid, sharedId: uuid, sportId: uuid }).parse(raw);
  const a = await load(svc, input.seasonId);
  const { data } = await svc.from('shared_groups').select('*').eq('id', input.sharedId).eq('season_id', a.id).maybeSingle();
  const shared = data as SharedRow | null;
  if (!shared) throw new ActionError(404, 'That shared house no longer exists.');
  const { data: had } = await svc.from('teams').select('id').eq('shared_group_id', shared.id).limit(1);
  if (rowsOf<{ id: string }>({ data: had }).length) throw new ActionError(409, `${shared.name} already has a team.`);
  const { teamId } = await createOrgTeam(svc, userId, { orgId: a.org_id, sportId: input.sportId, name: `${shared.name} (${a.name})`.slice(0, 80) });
  save((await svc.from('teams').update({ shared_group_id: shared.id }).eq('id', teamId)).error);
  return { teamId };
}
