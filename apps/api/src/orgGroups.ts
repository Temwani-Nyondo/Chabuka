import { dayIn } from '@chabuka/shared';
import { placeOf } from './place.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError, notifyUsers } from './actions.js';
import { childProfilesAllowed, isMinor } from './guardians.js';
import { requireStaff, staffRole } from './orgs.js';
import { leadSports } from './sportLeads.js';

// Running a school or club day to day (plan Part B, phase 3): the sports it offers, its houses, grades and classes,
// who is in which, its home screen, and someone asking to help run it. Pupil names appear only where the organisation
// already holds them on its roster; group sizes work without any.

type Deps = { now?: Date };
const uuid = z.string().uuid();
const MANAGE = ['director', 'admin'] as const;
const ANY = ['director', 'admin', 'coach', 'lead'] as const;

interface SetRow { id: string; org_id: string; name: string; kind: string; created_at: string }
interface GroupRow { id: string; set_id: string; org_id: string; name: string; colour: string | null; head_count: number | null; sort: number }

const fail = (error: { code?: string; message?: string } | null, taken: string) => {
  if (!error) return;
  if (error.code === '23505') throw new ActionError(409, taken);
  throw new ActionError(500, 'Could not save. Try again.');
};

async function ownSet(svc: SupabaseClient, orgId: string, setId: string): Promise<SetRow> {
  const { data } = await svc.from('org_group_sets').select('*').eq('id', setId).eq('org_id', orgId).maybeSingle();
  if (!data) throw new ActionError(404, 'That grouping no longer exists.');
  return data as SetRow;
}
export async function ownGroup(svc: SupabaseClient, orgId: string, groupId: string): Promise<GroupRow> {
  const { data } = await svc.from('org_groups').select('*').eq('id', groupId).eq('org_id', orgId).maybeSingle();
  if (!data) throw new ActionError(404, 'That group no longer exists.');
  return data as GroupRow;
}

export async function groupsView(svc: SupabaseClient, userId: string, orgId: string) {
  const role = await requireStaff(svc, orgId, userId, [...ANY]);
  const [{ data: sports }, { data: sets }, { data: groups }, { data: placed }, { data: teams }, { data: me }, childrenAllowed] = await Promise.all([
    svc.from('org_sports').select('sport_id').eq('org_id', orgId),
    svc.from('org_group_sets').select('*').eq('org_id', orgId).order('created_at'),
    svc.from('org_groups').select('*').eq('org_id', orgId),
    svc.from('org_member_groups').select('set_id,group_id,player_id').eq('org_id', orgId).is('to_date', null),
    svc.from('teams').select('id,group_id').eq('org_id', orgId),
    svc.from('org_staff').select('title').eq('org_id', orgId).eq('user_id', userId).maybeSingle(),
    childProfilesAllowed(svc, userId),
  ]);
  const rows = (groups ?? []) as GroupRow[];
  const members = (placed ?? []) as { set_id: string; group_id: string; player_id: string }[];
  const withGroup = (teams ?? []) as { id: string; group_id: string | null }[];
  return {
    role,
    title: (me as { title?: string | null } | null)?.title ?? null,
    childrenAllowed,
    sportIds: ((sports ?? []) as { sport_id: string }[]).map((s) => s.sport_id),
    sets: ((sets ?? []) as SetRow[]).map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      groups: rows
        .filter((g) => g.set_id === s.id)
        .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, undefined, { numeric: true }))
        .map((g) => ({ id: g.id, name: g.name, colour: g.colour, headCount: g.head_count, playerIds: members.filter((m) => m.group_id === g.id).map((m) => m.player_id), teams: withGroup.filter((t) => t.group_id === g.id).length })),
    })),
  };
}

export async function setOrgSports(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, sportIds: z.array(uuid).max(30) }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  await svc.from('org_sports').delete().eq('org_id', input.orgId);
  const ids = [...new Set(input.sportIds)];
  if (ids.length) fail((await svc.from('org_sports').insert(ids.map((sport_id) => ({ org_id: input.orgId, sport_id })))).error, 'Already added.');
  return { state: 'saved' as const };
}

export async function setMyTitle(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, title: z.string().trim().max(60) }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...ANY]);
  fail((await svc.from('org_staff').update({ title: input.title || null }).eq('org_id', input.orgId).eq('user_id', userId)).error, 'Already saved.');
  return { state: 'saved' as const };
}

const groupInput = z.object({ name: z.string().trim().min(1).max(60), headCount: z.number().int().min(0).max(5000).nullable().optional(), colour: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional() });

/** A new set of groups with its groups, in the order given. */
export async function createGroupSet(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, name: z.string().trim().min(2).max(40), kind: z.enum(['houses', 'grades', 'classes', 'other']), groups: z.array(groupInput).min(1).max(60) }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  if (new Set(input.groups.map((g) => g.name.toLowerCase())).size !== input.groups.length) throw new ActionError(400, 'Two groups have the same name.');
  const { data: have } = await svc.from('org_group_sets').select('name').eq('org_id', input.orgId);
  if (((have ?? []) as { name: string }[]).some((s) => s.name.toLowerCase() === input.name.toLowerCase())) throw new ActionError(409, `You already have ${input.name}.`);
  const setId = crypto.randomUUID();
  fail((await svc.from('org_group_sets').insert({ id: setId, org_id: input.orgId, name: input.name, kind: input.kind })).error, `You already have ${input.name}.`);
  const { error } = await svc.from('org_groups').insert(input.groups.map((g, i) => ({ id: crypto.randomUUID(), set_id: setId, org_id: input.orgId, name: g.name, head_count: g.headCount ?? null, colour: g.colour ?? null, sort: i })));
  if (error) {
    await svc.from('org_group_sets').delete().eq('id', setId);
    fail(error, 'Two groups have the same name.');
  }
  return { setId };
}

export async function removeGroupSet(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, setId: uuid }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  await ownSet(svc, input.orgId, input.setId);
  await svc.from('org_group_sets').delete().eq('id', input.setId);
  return { state: 'removed' as const };
}

/** Adds a group to a set, or renames one and sets its size. */
export async function saveGroup(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = groupInput.extend({ orgId: uuid, setId: uuid, groupId: uuid.optional() }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  await ownSet(svc, input.orgId, input.setId);
  const fields = { name: input.name, head_count: input.headCount ?? null, ...(input.colour !== undefined ? { colour: input.colour } : {}) };
  if (input.groupId) {
    await ownGroup(svc, input.orgId, input.groupId);
    fail((await svc.from('org_groups').update(fields).eq('id', input.groupId)).error, `There is already a ${input.name}.`);
    return { groupId: input.groupId };
  }
  const { data } = await svc.from('org_groups').select('name,sort').eq('set_id', input.setId);
  const have = (data ?? []) as { name: string; sort: number }[];
  if (have.some((g) => g.name.toLowerCase() === input.name.toLowerCase())) throw new ActionError(409, `There is already a ${input.name}.`);
  const groupId = crypto.randomUUID();
  fail((await svc.from('org_groups').insert({ id: groupId, set_id: input.setId, org_id: input.orgId, sort: have.reduce((m, g) => Math.max(m, g.sort), -1) + 1, ...fields })).error, `There is already a ${input.name}.`);
  return { groupId };
}

export async function removeGroup(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, groupId: uuid }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  await ownGroup(svc, input.orgId, input.groupId);
  await svc.from('org_groups').delete().eq('id', input.groupId);
  return { state: 'removed' as const };
}

async function place(svc: SupabaseClient, orgId: string, setId: string, groupId: string | null, playerIds: string[], today: string): Promise<void> {
  if (!playerIds.length) return;
  const { data } = await svc.from('org_member_groups').select('id,player_id,group_id,from_date').eq('set_id', setId).is('to_date', null).in('player_id', playerIds);
  const open = (data ?? []) as { id: string; player_id: string; group_id: string; from_date: string }[];
  const moving = open.filter((r) => r.group_id !== groupId);
  // Put in the wrong group and moved the same day: that was never true, so it leaves no record.
  const slips = moving.filter((r) => r.from_date === today).map((r) => r.id);
  const moved = moving.filter((r) => r.from_date !== today).map((r) => r.id);
  if (slips.length) await svc.from('org_member_groups').delete().in('id', slips);
  if (moved.length) await svc.from('org_member_groups').update({ to_date: today }).in('id', moved);
  if (!groupId) return;
  const stays = new Set(open.filter((r) => r.group_id === groupId).map((r) => r.player_id));
  const add = playerIds.filter((p) => !stays.has(p));
  if (add.length) fail((await svc.from('org_member_groups').insert(add.map((player_id) => ({ org_id: orgId, set_id: setId, group_id: groupId, player_id, from_date: today, to_date: null })))).error, 'Someone moved them at the same time. Try again.');
}

/** Puts pupils on the roster into a group (or takes them out of the set, with no group). */
export async function assignPupils(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ orgId: uuid, setId: uuid, groupId: uuid.nullable(), playerIds: z.array(uuid).min(1).max(500) }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  await ownSet(svc, input.orgId, input.setId);
  if (input.groupId && (await ownGroup(svc, input.orgId, input.groupId)).set_id !== input.setId) throw new ActionError(400, 'That group is in another set.');
  const ids = [...new Set(input.playerIds)];
  const { data } = await svc.from('org_members').select('player_id').eq('org_id', input.orgId).eq('status', 'active').in('player_id', ids);
  if (((data ?? []) as unknown[]).length !== ids.length) throw new ActionError(409, 'Only people on your roster can be placed.');
  await place(svc, input.orgId, input.setId, input.groupId, ids, dayIn(deps.now ?? new Date(), (await placeOf(svc, 'organisations', input.orgId)).zone));
  return { state: 'saved' as const };
}

/** New school year: everyone moves to the next group in the set; the last group's pupils are marked as left. */
export async function moveUp(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ orgId: uuid, setId: uuid }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  const set = await ownSet(svc, input.orgId, input.setId);
  if (set.kind === 'houses') throw new ActionError(409, 'Houses stay the same from year to year.');
  const today = dayIn(deps.now ?? new Date(), (await placeOf(svc, 'organisations', input.orgId)).zone);
  const { data: g } = await svc.from('org_groups').select('*').eq('set_id', set.id);
  const groups = ((g ?? []) as GroupRow[]).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const { data: m } = await svc.from('org_member_groups').select('group_id,player_id,from_date').eq('set_id', set.id).is('to_date', null);
  const open = (m ?? []) as { group_id: string; player_id: string; from_date: string }[];
  // Pressed twice, everyone would go up two years.
  const { data: done } = await svc.from('org_member_groups').select('id').eq('set_id', set.id).eq('to_date', today).limit(1);
  if (((done ?? []) as unknown[]).length) throw new ActionError(409, 'Pupils already moved today.');
  // Taken before anything moves, so nobody is carried twice.
  const byGroup = groups.map((x) => open.filter((r) => r.group_id === x.id).map((r) => r.player_id));
  for (let i = groups.length - 1; i >= 0; i -= 1) await place(svc, input.orgId, set.id, groups[i + 1]?.id ?? null, byGroup[i]!, today);
  const leavers = byGroup[groups.length - 1] ?? [];
  if (leavers.length) await svc.from('org_members').update({ status: 'left' }).eq('org_id', input.orgId).in('player_id', leavers);
  // Head counts move up with them; the first group is filled in again by hand.
  for (let i = groups.length - 1; i >= 0; i -= 1) await svc.from('org_groups').update({ head_count: i ? groups[i - 1]!.head_count : null }).eq('id', groups[i]!.id);
  return { moved: byGroup.slice(0, -1).flat().length, left: leavers.length };
}

/** What a school or club opens on: what is waiting, and its teams' games. A coach sees only the teams they coach. */
export async function orgHome(svc: SupabaseClient, userId: string, orgId: string, deps: Deps = {}) {
  const role = await requireStaff(svc, orgId, userId, [...ANY]);
  const now = deps.now ?? new Date();
  const { data: t } = await svc.from('teams').select('id,name').eq('org_id', orgId);
  let teams = (t ?? []) as { id: string; name: string }[];
  if (role === 'lead') {
    const sports = await leadSports(svc, orgId, userId);
    const { data: led } = await svc.from('teams').select('id,sport_id').eq('org_id', orgId);
    const mine = new Set(((led ?? []) as { id: string; sport_id: string }[]).filter((x) => sports.has(x.sport_id)).map((x) => x.id));
    teams = teams.filter((x) => mine.has(x.id));
  }
  if (role === 'coach') {
    const { data: m } = await svc.from('team_members').select('team_id,role').eq('user_id', userId);
    const mine = new Set(((m ?? []) as { team_id: string; role: string }[]).filter((x) => x.role !== 'player').map((x) => x.team_id));
    teams = teams.filter((x) => mine.has(x.id));
  }
  const ids = teams.map((x) => x.id);
  const [home, away] = ids.length
    ? await Promise.all([svc.from('fixtures').select('*').in('home_team_id', ids), svc.from('fixtures').select('*').in('away_team_id', ids)])
    : [{ data: [] }, { data: [] }];
  type F = { id: string; competition_id: string; home_team_id: string | null; away_team_id: string | null; home_score: number | null; away_score: number | null; status: string; starts_at: string | null };
  const all = [...new Map([...((home.data ?? []) as F[]), ...((away.data ?? []) as F[])].map((f) => [f.id, f])).values()].filter((f) => f.status !== 'cancelled');
  const others = [...new Set(all.flatMap((f) => [f.home_team_id, f.away_team_id]).filter((x): x is string => !!x))];
  const { data: named } = others.length ? await svc.from('teams').select('id,name').in('id', others) : { data: [] };
  const name = new Map(((named ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name]));
  const view = (f: F) => ({ id: f.id, home: name.get(f.home_team_id ?? '') ?? 'TBC', away: name.get(f.away_team_id ?? '') ?? 'TBC', homeScore: f.home_score, awayScore: f.away_score, status: f.status, startsAt: f.starts_at });
  const { zone } = await placeOf(svc, 'organisations', orgId);
  const today = dayIn(now, zone);
  const on = (f: F) => (f.starts_at ? dayIn(f.starts_at, zone) : null);
  const manage = role === 'director' || role === 'admin';
  const [{ data: joins }, { data: asks }] = manage
    ? await Promise.all([svc.from('org_join_requests').select('user_id').eq('org_id', orgId), svc.from('org_staff_requests').select('user_id,message').eq('org_id', orgId)])
    : [{ data: [] }, { data: [] }];
  const asking = (asks ?? []) as { user_id: string; message: string | null }[];
  const { data: people } = asking.length ? await svc.from('profiles').select('id,name').in('id', asking.map((a) => a.user_id)) : { data: [] };
  const who = new Map(((people ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, p.name ?? 'Someone']));
  return {
    role,
    teams: ids.length,
    joinRequests: ((joins ?? []) as unknown[]).length,
    staffRequests: role === 'director' ? asking.map((a) => ({ userId: a.user_id, name: who.get(a.user_id) ?? 'Someone', message: a.message })) : [],
    today: all.filter((f) => on(f) === today || f.status === 'live').map(view).sort((a, b) => String(a.startsAt).localeCompare(String(b.startsAt))),
    coming: all.filter((f) => f.status !== 'finished' && (on(f) ?? '') > today).map(view).sort((a, b) => String(a.startsAt).localeCompare(String(b.startsAt))).slice(0, 5),
    results: all.filter((f) => f.status === 'finished' && (on(f) ?? '') < today).map(view).sort((a, b) => String(b.startsAt).localeCompare(String(a.startsAt))).slice(0, 5),
  };
}

// --- Already on Chabuka: ask to help run it ---------------------------------------------------------------------------

/** Organisations by name. Their names are public already. */
export async function findOrgs(svc: SupabaseClient, userId: string, search: string) {
  const wanted = search.replace(/[%_\\]/g, '').trim();
  if (wanted.length < 3) return { orgs: [] };
  const { data } = await svc.from('organisations').select('id,name,kind,area,review_status').ilike('name', `%${wanted}%`).limit(8);
  const rows = ((data ?? []) as { id: string; name: string; kind: string; area: string | null; review_status: string }[]).filter((o) => o.review_status !== 'rejected');
  return { orgs: await Promise.all(rows.map(async (o) => ({ id: o.id, name: o.name, kind: o.kind, area: o.area, mine: !!(await staffRole(svc, o.id, userId)) }))) };
}

export async function askToHelpRun(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, message: z.string().trim().max(300).optional() }).parse(raw);
  if (await isMinor(svc, userId)) throw new ActionError(403, 'Staff have to be adults.');
  if (await staffRole(svc, input.orgId, userId)) return { state: 'staff' as const };
  const { data: org } = await svc.from('organisations').select('name').eq('id', input.orgId).maybeSingle();
  if (!org) throw new ActionError(404, 'Organisation not found.');
  const { data: had } = await svc.from('org_staff_requests').select('user_id').eq('org_id', input.orgId).eq('user_id', userId).maybeSingle();
  if (had) return { state: 'asked' as const };
  fail((await svc.from('org_staff_requests').insert({ org_id: input.orgId, user_id: userId, message: input.message || null })).error, 'You already asked.');
  const [{ data: d }, { data: me }] = await Promise.all([
    svc.from('org_staff').select('user_id').eq('org_id', input.orgId).eq('role', 'director'),
    svc.from('profiles').select('name').eq('id', userId).maybeSingle(),
  ]);
  await notifyUsers(((d ?? []) as { user_id: string }[]).map((x) => x.user_id), 'org_staff_requested', { orgId: input.orgId, name: (org as { name: string }).name, person: (me as { name?: string } | null)?.name ?? 'Someone' });
  return { state: 'asked' as const };
}

export async function decideStaffRequest(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, userId: uuid, role: z.enum(['coach', 'admin']).nullable() }).parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director']);
  const { data } = await svc.from('org_staff_requests').select('user_id').eq('org_id', input.orgId).eq('user_id', input.userId).maybeSingle();
  if (!data) throw new ActionError(404, 'That request was already answered.');
  if (input.role && !(await staffRole(svc, input.orgId, input.userId))) fail((await svc.from('org_staff').insert({ org_id: input.orgId, user_id: input.userId, role: input.role })).error, 'They are already staff.');
  await svc.from('org_staff_requests').delete().eq('org_id', input.orgId).eq('user_id', input.userId);
  const { data: org } = await svc.from('organisations').select('name').eq('id', input.orgId).maybeSingle();
  await notifyUsers([input.userId], 'org_staff_answered', { orgId: input.orgId, name: (org as { name?: string } | null)?.name ?? '', approved: !!input.role });
  return { state: input.role ? ('added' as const) : ('declined' as const) };
}
