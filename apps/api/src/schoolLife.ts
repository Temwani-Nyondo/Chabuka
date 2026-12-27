import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { dayIn } from '@chabuka/shared';
import { ActionError, notifyUsers } from './actions.js';
import { orgHome } from './orgGroups.js';
import { requireStaff, staffRole } from './orgs.js';
import { placeOf } from './place.js';
import { leadSports } from './sportLeads.js';

// The school, college or university sport year: one calendar, the P.E. timetable, duty rotas, awards, club patrons,
// and a sports day's run sheet and entries. Pupils are only ever shown to staff, and to their own parents.

type Deps = { now?: Date };
const uuid = z.string().uuid();
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const timeStr = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 14:30.');
const MANAGE = ['director', 'admin'] as const;
const ANY = ['director', 'admin', 'coach', 'lead'] as const;
const rows = <T>(r: { data: unknown }): T[] => (r.data ?? []) as T[];
const save = (error: unknown) => {
  if (error) throw new ActionError(500, 'Could not save. Try again.');
};
const hm = (t: string | null) => (t ? t.slice(0, 5) : null);

async function namesOf(svc: SupabaseClient, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  return new Map(rows<{ id: string; name: string | null }>(await svc.from('profiles').select('id,name').in('id', ids)).map((p) => [p.id, p.name ?? 'Someone']));
}

const today = async (svc: SupabaseClient, orgId: string, deps: Deps) => dayIn(deps.now ?? new Date(), (await placeOf(svc, 'organisations', orgId)).zone);

// --- calendar -------------------------------------------------------------------------------------------------------

/** Games, sports days and duties from today on, in one list. Games follow what the person may see on the home screen. */
export async function orgCalendar(svc: SupabaseClient, userId: string, orgId: string, deps: Deps = {}) {
  const home = await orgHome(svc, userId, orgId, deps);
  const { zone } = await placeOf(svc, 'organisations', orgId);
  const from = await today(svc, orgId, deps);
  const [seasons, joined, duties] = await Promise.all([
    svc.from('seasons').select('id,name,starts_on,kind').eq('org_id', orgId),
    svc.from('season_members').select('season_id').eq('org_id', orgId).eq('status', 'approved'),
    svc.from('org_duties').select('*').eq('org_id', orgId).gte('on_date', from),
  ]);
  const others = rows<{ season_id: string }>(joined).map((j) => j.season_id);
  const hosted = others.length ? rows<SeasonRow>(await svc.from('seasons').select('id,name,starts_on,kind').in('id', others)) : [];
  const activities = [...new Map([...rows<SeasonRow>(seasons), ...hosted].map((s) => [s.id, s])).values()].filter((s) => s.kind && s.starts_on && s.starts_on >= from);
  const duty = rows<DutyRow>(duties);
  const who = await namesOf(svc, [...new Set(duty.map((d) => d.user_id))]);
  const games = [...home.today, ...home.coming].filter((g) => g.startsAt);
  return {
    today: from,
    items: [
      ...games.map((g) => ({ kind: 'game' as const, id: g.id, date: dayIn(g.startsAt!, zone), time: new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone }).format(new Date(g.startsAt!)), title: `${g.home} v ${g.away}`, detail: null as string | null })),
      ...activities.map((s) => ({ kind: 'activity' as const, id: s.id, date: s.starts_on!, time: null as string | null, title: s.name, detail: null as string | null })),
      ...duty.map((d) => ({ kind: 'duty' as const, id: d.id, date: d.on_date, time: hm(d.starts), title: d.what, detail: [who.get(d.user_id), d.place].filter(Boolean).join(', ') || null })),
    ].sort((a, b) => a.date.localeCompare(b.date) || String(a.time ?? '').localeCompare(String(b.time ?? ''))),
  };
}
interface SeasonRow { id: string; name: string; starts_on: string | null; kind: string | null }
interface DutyRow { id: string; org_id: string; user_id: string; on_date: string; starts: string | null; what: string; place: string | null }

// --- P.E. timetable -------------------------------------------------------------------------------------------------

interface Lesson { id: string; weekday: number; starts: string; ends: string; class_name: string; space_id: string | null; teacher: string | null }

export async function timetable(svc: SupabaseClient, userId: string, orgId: string) {
  const role = await requireStaff(svc, orgId, userId, [...ANY]);
  const lessons = rows<Lesson>(await svc.from('org_timetable').select('*').eq('org_id', orgId));
  const spaces = rows<{ id: string; name: string }>(await svc.from('org_spaces').select('id,name').eq('org_id', orgId));
  return {
    canManage: role === 'director' || role === 'admin',
    spaces,
    lessons: lessons
      .map((l) => ({ id: l.id, weekday: l.weekday, starts: hm(l.starts)!, ends: hm(l.ends)!, className: l.class_name, spaceId: l.space_id, space: spaces.find((s) => s.id === l.space_id)?.name ?? null, teacher: l.teacher }))
      // Monday first.
      .sort((a, b) => ((a.weekday + 6) % 7) - ((b.weekday + 6) % 7) || a.starts.localeCompare(b.starts)),
  };
}

export async function addLesson(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, weekday: z.number().int().min(0).max(6), starts: timeStr, ends: timeStr, className: z.string().trim().min(1).max(40), spaceId: uuid.nullable().optional(), teacher: z.string().trim().max(60).optional() }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  if (input.ends <= input.starts) throw new ActionError(400, 'The lesson has to end after it starts.');
  if (input.spaceId) {
    const { data } = await svc.from('org_spaces').select('id').eq('id', input.spaceId).eq('org_id', input.orgId).maybeSingle();
    if (!data) throw new ActionError(404, 'That space no longer exists.');
    const taken = rows<Lesson>(await svc.from('org_timetable').select('*').eq('space_id', input.spaceId).eq('weekday', input.weekday));
    const clash = taken.find((l) => input.starts < hm(l.ends)! && hm(l.starts)! < input.ends);
    if (clash) throw new ActionError(409, `${clash.class_name} already has that space then.`);
  }
  const lessonId = crypto.randomUUID();
  save((await svc.from('org_timetable').insert({ id: lessonId, org_id: input.orgId, weekday: input.weekday, starts: input.starts, ends: input.ends, class_name: input.className, space_id: input.spaceId ?? null, teacher: input.teacher || null })).error);
  return { lessonId };
}

export async function removeLesson(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, lessonId: uuid }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  await svc.from('org_timetable').delete().eq('id', input.lessonId).eq('org_id', input.orgId);
  return { state: 'removed' as const };
}

// --- duty rotas -----------------------------------------------------------------------------------------------------

export async function duties(svc: SupabaseClient, userId: string, orgId: string, deps: Deps = {}) {
  const role = await requireStaff(svc, orgId, userId, [...ANY]);
  const list = rows<DutyRow>(await svc.from('org_duties').select('*').eq('org_id', orgId).gte('on_date', await today(svc, orgId, deps)).order('on_date'));
  const staff = rows<{ user_id: string }>(await svc.from('org_staff').select('user_id').eq('org_id', orgId)).map((s) => s.user_id);
  const who = await namesOf(svc, [...new Set([...staff, ...list.map((d) => d.user_id)])]);
  return {
    canManage: role === 'director' || role === 'admin',
    staff: staff.map((id) => ({ userId: id, name: who.get(id) ?? 'Staff' })),
    duties: list.map((d) => ({ id: d.id, userId: d.user_id, name: who.get(d.user_id) ?? 'Staff', date: d.on_date, time: hm(d.starts), what: d.what, place: d.place, mine: d.user_id === userId })),
  };
}

export async function addDuty(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, staffUserId: uuid, date: dateStr, time: timeStr.optional(), what: z.string().trim().min(2).max(100), place: z.string().trim().max(60).optional() }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  if (!(await staffRole(svc, input.orgId, input.staffUserId))) throw new ActionError(409, 'Only your staff can be put on duty.');
  const dutyId = crypto.randomUUID();
  save((await svc.from('org_duties').insert({ id: dutyId, org_id: input.orgId, user_id: input.staffUserId, on_date: input.date, starts: input.time ?? null, what: input.what, place: input.place || null })).error);
  if (input.staffUserId !== userId) await notifyUsers([input.staffUserId], 'org_duty', { orgId: input.orgId, what: input.what, date: input.date });
  return { dutyId };
}

export async function removeDuty(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, dutyId: uuid }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  await svc.from('org_duties').delete().eq('id', input.dutyId).eq('org_id', input.orgId);
  return { state: 'removed' as const };
}

// --- awards ---------------------------------------------------------------------------------------------------------

interface AwardRow { id: string; name: string; sport_id: string | null; term: string | null; player_id: string | null; team_id: string | null; created_at: string }

export async function awards(svc: SupabaseClient, userId: string, orgId: string) {
  const role = await requireStaff(svc, orgId, userId, [...ANY]);
  const list = rows<AwardRow>(await svc.from('org_awards').select('*').eq('org_id', orgId).order('created_at', { ascending: false }));
  const who = await namesOf(svc, list.flatMap((a) => (a.player_id ? [a.player_id] : [])));
  const teams = rows<{ id: string; name: string }>(await svc.from('teams').select('id,name').eq('org_id', orgId));
  const sports = rows<{ id: string; name: string }>(await svc.from('sports').select('id,name'));
  return {
    canManage: role !== 'coach',
    /** A sport lead gives awards in their own sports only. */
    mySports: role === 'lead' ? [...(await leadSports(svc, orgId, userId))] : null,
    awards: list.map((a) => ({ id: a.id, name: a.name, term: a.term, sportId: a.sport_id, sport: sports.find((s) => s.id === a.sport_id)?.name ?? null, to: a.player_id ? (who.get(a.player_id) ?? '') : (teams.find((t) => t.id === a.team_id)?.name ?? '') })),
  };
}

async function awardRole(svc: SupabaseClient, orgId: string, userId: string, sportId: string | null): Promise<void> {
  const role = await requireStaff(svc, orgId, userId, ['director', 'admin', 'lead']);
  if (role === 'lead' && !(sportId && (await leadSports(svc, orgId, userId)).has(sportId))) throw new ActionError(403, 'Pick one of the sports you lead.');
}

export async function giveAward(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, name: z.string().trim().min(2).max(80), sportId: uuid.nullable().optional(), term: z.string().trim().max(40).optional(), playerId: uuid.optional(), teamId: uuid.optional() }).parse(raw);
  await awardRole(svc, input.orgId, userId, input.sportId ?? null);
  if (!!input.playerId === !!input.teamId) throw new ActionError(400, 'Pick one person or one team.');
  if (input.playerId) {
    const { data } = await svc.from('org_members').select('player_id').eq('org_id', input.orgId).eq('player_id', input.playerId).maybeSingle();
    if (!data) throw new ActionError(409, 'Only people on your roster can be given an award.');
  } else {
    const { data } = await svc.from('teams').select('id').eq('org_id', input.orgId).eq('id', input.teamId!).maybeSingle();
    if (!data) throw new ActionError(404, 'That team is not yours.');
  }
  const awardId = crypto.randomUUID();
  save((await svc.from('org_awards').insert({ id: awardId, org_id: input.orgId, name: input.name, sport_id: input.sportId ?? null, term: input.term || null, player_id: input.playerId ?? null, team_id: input.teamId ?? null, given_by: userId })).error);
  if (input.playerId) {
    // Parents hear it too: notifyUsers copies a child's guardians in.
    await notifyUsers([input.playerId], 'org_award', { orgId: input.orgId, award: input.name });
  }
  return { awardId };
}

export async function removeAward(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, awardId: uuid }).parse(raw);
  const { data } = await svc.from('org_awards').select('sport_id').eq('id', input.awardId).eq('org_id', input.orgId).maybeSingle();
  await awardRole(svc, input.orgId, userId, (data as { sport_id: string | null } | null)?.sport_id ?? null);
  await svc.from('org_awards').delete().eq('id', input.awardId).eq('org_id', input.orgId);
  return { state: 'removed' as const };
}

// --- a student club's patron ------------------------------------------------------------------------------------------

export async function setPatron(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, teamId: uuid, staffUserId: uuid.nullable() }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  const { data } = await svc.from('teams').select('id').eq('id', input.teamId).eq('org_id', input.orgId).maybeSingle();
  if (!data) throw new ActionError(404, 'That team is not yours.');
  if (input.staffUserId && !(await staffRole(svc, input.orgId, input.staffUserId))) throw new ActionError(409, 'A patron has to be on your staff.');
  save((await svc.from('teams').update({ patron_id: input.staffUserId }).eq('id', input.teamId)).error);
  return { state: 'saved' as const };
}

// --- sports day: run sheet and entries --------------------------------------------------------------------------------

interface EventRow { id: string; season_id: string; name: string; relay: boolean; born_from: number | null; born_to: number | null; sex: string | null; sort: number; starts_at: string | null; place: string | null; in_charge: string | null }

/** The host, or a school that has been let in, and this person's part in it. */
async function meet(svc: SupabaseClient, seasonId: string, userId: string) {
  const { data } = await svc.from('seasons').select('id,org_id,name,kind,starts_on').eq('id', seasonId).maybeSingle();
  const season = data as { id: string; org_id: string; name: string; kind: string | null; starts_on: string | null } | null;
  if (!season?.kind) throw new ActionError(404, 'Activity not found.');
  const playing = new Set([season.org_id, ...rows<{ org_id: string }>(await svc.from('season_members').select('org_id').eq('season_id', seasonId).eq('status', 'approved')).map((m) => m.org_id)]);
  const mine = rows<{ org_id: string; role: string }>(await svc.from('org_staff').select('org_id,role').eq('user_id', userId)).filter((s) => playing.has(s.org_id));
  if (!mine.length) throw new ActionError(404, 'Activity not found.');
  const canManage = mine.some((s) => s.org_id === season.org_id && (s.role === 'director' || s.role === 'admin'));
  return { season, mine: mine.map((s) => s.org_id), canManage };
}

export async function runSheet(svc: SupabaseClient, userId: string, seasonId: string) {
  const { season, mine, canManage } = await meet(svc, seasonId, userId);
  const events = rows<EventRow>(await svc.from('activity_events').select('*').eq('season_id', seasonId).order('sort'));
  // A school sees its own entrants. The organiser sees everyone's, to run the day.
  const all = events.length ? rows<{ event_id: string; player_id: string; org_id: string }>(await svc.from('activity_entries').select('*').in('event_id', events.map((e) => e.id))) : [];
  const entries = canManage ? all : all.filter((e) => mine.includes(e.org_id));
  const roster = rows<{ org_id: string; player_id: string }>(await svc.from('org_members').select('org_id,player_id').in('org_id', mine).eq('status', 'active'));
  const who = await namesOf(svc, [...new Set([...entries.map((e) => e.player_id), ...roster.map((r) => r.player_id)])]);
  return {
    name: season.name,
    date: season.starts_on,
    canManage,
    orgIds: mine,
    roster: roster.map((r) => ({ playerId: r.player_id, orgId: r.org_id, name: who.get(r.player_id) ?? '' })).sort((a, b) => a.name.localeCompare(b.name)),
    events: events
      .map((e) => ({ id: e.id, name: e.name, bornFrom: e.born_from, bornTo: e.born_to, sex: e.sex, startsAt: hm(e.starts_at), place: e.place, inCharge: e.in_charge, sort: e.sort, entries: entries.filter((x) => x.event_id === e.id).map((x) => ({ playerId: x.player_id, orgId: x.org_id, name: who.get(x.player_id) ?? '' })) }))
      .sort((a, b) => (a.startsAt ?? '99').localeCompare(b.startsAt ?? '99') || a.sort - b.sort),
  };
}

export async function setEventTime(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ seasonId: uuid, eventId: uuid, startsAt: timeStr.nullable(), place: z.string().trim().max(60).nullable(), inCharge: z.string().trim().max(60).nullable() }).parse(raw);
  const { canManage } = await meet(svc, input.seasonId, userId);
  if (!canManage) throw new ActionError(403, 'Only the organiser sets the run sheet.');
  save((await svc.from('activity_events').update({ starts_at: input.startsAt, place: input.place || null, in_charge: input.inCharge || null }).eq('id', input.eventId).eq('season_id', input.seasonId)).error);
  return { state: 'saved' as const };
}

/** The whole list of one school's entrants in one event; saving again replaces it. */
export async function setEntries(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ seasonId: uuid, eventId: uuid, orgId: uuid, playerIds: z.array(uuid).max(40) }).parse(raw);
  const { mine } = await meet(svc, input.seasonId, userId);
  if (!mine.includes(input.orgId)) throw new ActionError(403, 'You can only enter your own school.');
  const { data } = await svc.from('activity_events').select('*').eq('id', input.eventId).eq('season_id', input.seasonId).maybeSingle();
  const event = data as EventRow | null;
  if (!event) throw new ActionError(404, 'That event no longer exists.');
  const ids = [...new Set(input.playerIds)];
  if (ids.length) {
    const on = rows<{ player_id: string }>(await svc.from('org_members').select('player_id').eq('org_id', input.orgId).eq('status', 'active').in('player_id', ids));
    if (on.length !== ids.length) throw new ActionError(409, 'Only people on your roster can be entered.');
    const people = rows<{ id: string; name: string | null; birth_date: string | null; gender: string | null }>(await svc.from('profiles').select('id,name,birth_date,gender').in('id', ids));
    for (const p of people) {
      const born = p.birth_date ? Number(p.birth_date.slice(0, 4)) : null;
      // Unknown birth years and sexes are let through: the school knows its own pupils.
      if (born && ((event.born_from && born < event.born_from) || (event.born_to && born > event.born_to))) throw new ActionError(409, `${p.name ?? 'Someone'} is outside the age group for ${event.name}.`);
      if (event.sex && event.sex !== 'mixed' && p.gender && p.gender !== event.sex) throw new ActionError(409, `${p.name ?? 'Someone'} cannot be entered in ${event.name}.`);
    }
  }
  await svc.from('activity_entries').delete().eq('event_id', input.eventId).eq('org_id', input.orgId);
  if (ids.length) save((await svc.from('activity_entries').insert(ids.map((player_id) => ({ event_id: input.eventId, player_id, org_id: input.orgId, entered_by: userId })))).error);
  return { state: 'saved' as const };
}

/** What a parent's children (or the person themselves) are entered in, from today on. */
export async function myEntries(svc: SupabaseClient, userId: string, deps: Deps = {}) {
  const children = rows<{ child_id: string }>(await svc.from('guardianships').select('child_id').eq('guardian_id', userId)).map((g) => g.child_id);
  const list = rows<{ event_id: string; player_id: string; org_id: string }>(await svc.from('activity_entries').select('*').in('player_id', [userId, ...children]));
  if (!list.length) return { entries: [] };
  const events = rows<EventRow>(await svc.from('activity_events').select('*').in('id', list.map((e) => e.event_id)));
  const seasons = rows<{ id: string; name: string; starts_on: string | null }>(await svc.from('seasons').select('id,name,starts_on').in('id', events.map((e) => e.season_id)));
  const who = await namesOf(svc, [...new Set(list.map((e) => e.player_id))]);
  const from = dayIn(deps.now ?? new Date(), (await placeOf(svc, 'profiles', userId)).zone);
  return {
    entries: list
      .flatMap((x) => {
        const e = events.find((v) => v.id === x.event_id);
        const s = seasons.find((v) => v.id === e?.season_id);
        if (!e || !s?.starts_on || s.starts_on < from) return [];
        return [{ activity: s.name, date: s.starts_on, event: e.name, time: hm(e.starts_at), place: e.place, child: x.player_id === userId ? null : (who.get(x.player_id) ?? '') }];
      })
      .sort((a, b) => a.date.localeCompare(b.date) || String(a.time ?? '').localeCompare(String(b.time ?? ''))),
  };
}
