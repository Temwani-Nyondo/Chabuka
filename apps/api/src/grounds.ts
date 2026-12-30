import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { dayIn } from '@chabuka/shared';
import { ActionError, notifyUsers } from './actions.js';
import { putOnSale } from './billing.js';
import { saleStatus } from './sales.js';
import { isMinor } from './guardians.js';
import { runsTeamForOrg } from './sportLeads.js';
import { isoIn } from '@chabuka/shared';
import { requireApproved, requireStaff, staffRole } from './orgs.js';
import { placeOf } from './place.js';
import { timeStr } from './schoolLife.js';

// A school's own courts, pitches and pool. They are not Chabuka venues and never show in venue search. A space is
// closed until the school gives it outside hours; then only the people it names may ask, and a person says yes or no.
// The school may charge outsiders by the hour: they pay on WaitApp after the yes, into the school's account. The
// school's own classes and teams book free.

// WaitApp's reference on a paid booking.
export const groundsRef = (requestId: string) => `grounds:${requestId}`;
const GROUNDS_REF = /^grounds:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const MAX_PAID_HOURS = 10;

type Deps = { now?: Date; fetch?: typeof fetch };
const uuid = z.string().uuid();
const MANAGE = ['director', 'admin'] as const;
export const AUDIENCES = ['former_students', 'parents', 'clubs', 'anyone'] as const;
const rows = <T>(r: { data: unknown }): T[] => (r.data ?? []) as T[];
const save = (error: unknown) => {
  if (error) throw new ActionError(500, 'Could not save. Try again.');
};
const hm = (t: string | null) => (t ? t.slice(0, 5) : null);
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const overlaps = (a: { starts: string; ends: string }, b: { starts: string; ends: string }) => a.starts.slice(0, 5) < b.ends.slice(0, 5) && b.starts.slice(0, 5) < a.ends.slice(0, 5);

interface Space { id: string; org_id: string; name: string; outside_days: number[]; outside_from: string | null; outside_to: string | null; audiences: string[]; price: number | string | null; currency: string | null; waitapp_event_id: string | null; waitapp_checkout_url: string | null }
interface Request { id: string; space_id: string; requester_id: string; on_date: string; starts: string; ends: string; responsible_name: string; note: string | null; status: string; team_id: string | null; class_name: string | null; amount: number | string | null; hours: number | null; currency: string | null; waitapp_event_id: string | null; waitapp_checkout_url: string | null }

async function orgOf(svc: SupabaseClient, orgId: string) {
  const { data } = await svc.from('organisations').select('id,name,kind,level,review_status,location,location_lat,location_lng').eq('id', orgId).maybeSingle();
  if (!data) throw new ActionError(404, 'Organisation not found.');
  return data as { id: string; name: string; kind: string; level: string | null; review_status: string; location: string | null; location_lat: number | null; location_lng: number | null };
}

async function spaceRow(svc: SupabaseClient, spaceId: string): Promise<Space> {
  const { data } = await svc.from('org_spaces').select('*').eq('id', spaceId).maybeSingle();
  if (!data) throw new ActionError(404, 'That space no longer exists.');
  return data as Space;
}

/** Why the space is not free then, or null. Lessons and approved bookings come first. */
async function busy(svc: SupabaseClient, spaceId: string, date: string, time: { starts: string; ends: string }): Promise<string | null> {
  const lessons = rows<{ starts: string; ends: string }>(await svc.from('org_timetable').select('starts,ends').eq('space_id', spaceId).eq('weekday', weekdayOf(date)));
  if (lessons.some((l) => overlaps(l, time))) return 'There is a lesson there then.';
  const taken = rows<{ starts: string; ends: string }>(await svc.from('space_requests').select('starts,ends').eq('space_id', spaceId).eq('on_date', date).eq('status', 'approved'));
  return taken.some((t) => overlaps(t, time)) ? 'Someone already has it then.' : null;
}

/** Staff view: every space, and the requests waiting or coming up. */
export async function groundsView(svc: SupabaseClient, userId: string, orgId: string, deps: Deps = {}) {
  const role = await requireStaff(svc, orgId, userId, ['director', 'admin', 'coach', 'lead']);
  const manage = role === 'director' || role === 'admin';
  const org = await orgOf(svc, orgId);
  const spaces = rows<Space>(await svc.from('org_spaces').select('*').eq('org_id', orgId).order('created_at'));
  const from = dayIn(deps.now ?? new Date(), (await placeOf(svc, 'organisations', orgId)).zone);
  // Who is asking, and why, is for whoever answers them.
  const asks = manage && spaces.length ? rows<Request>(await svc.from('space_requests').select('*').in('space_id', spaces.map((s) => s.id)).gte('on_date', from).neq('status', 'declined').order('on_date')) : [];
  const who = asks.length ? rows<{ id: string; name: string | null }>(await svc.from('profiles').select('id,name').in('id', asks.map((a) => a.requester_id))) : [];
  // Coaches book for any of the school's teams; a sport lead for theirs.
  const own = spaces.length ? rows<{ id: string; name: string }>(await svc.from('teams').select('id,name').eq('org_id', orgId).order('name')) : [];
  const teams = role === 'lead' ? (await Promise.all(own.map(async (t) => ((await runsTeamForOrg(svc, t.id, userId)) ? t : null)))).filter((t): t is { id: string; name: string } => !!t) : own;
  const paid = await paidOn(svc, asks);
  const teamName = new Map(own.map((t) => [t.id, t.name]));
  const hasAccount = rows(await svc.from('entity_waitapp_links').select('entity_id').eq('entity_kind', 'org').eq('entity_id', orgId)).length > 0;
  return {
    hasAccount,
    teams,
    canManage: manage,
    level: org.level,
    place: { location: org.location ?? '', lat: org.location_lat, lng: org.location_lng },
    spaces: spaces.map((s) => ({ id: s.id, name: s.name, days: s.outside_days, from: hm(s.outside_from), to: hm(s.outside_to), audiences: s.audiences, price: s.price == null ? null : Number(s.price), currency: s.currency })),
    requests: asks.map((a) => ({ id: a.id, forWhom: a.team_id ? (teamName.get(a.team_id) ?? 'A team') : a.class_name, amount: a.amount == null ? null : Number(a.amount), paid: paid.get(a.id) ?? 0, currency: a.currency, space: spaces.find((s) => s.id === a.space_id)?.name ?? '', date: a.on_date, from: hm(a.starts)!, to: hm(a.ends)!, by: who.find((p) => p.id === a.requester_id)?.name ?? 'Someone', responsible: a.responsible_name, note: a.note, status: a.status })),
  };
}

export async function setLevel(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, level: z.enum(['primary', 'secondary']) }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  save((await svc.from('organisations').update({ level: input.level }).eq('id', input.orgId)).error);
  // A primary school's weekdays close at once.
  if (input.level === 'primary') {
    for (const s of rows<Space>(await svc.from('org_spaces').select('*').eq('org_id', input.orgId))) {
      const weekend = s.outside_days.filter((d) => d === 0 || d === 6);
      if (weekend.length !== s.outside_days.length) save((await svc.from('org_spaces').update({ outside_days: weekend }).eq('id', s.id)).error);
    }
  }
  return { state: 'saved' as const };
}

/** Where the grounds are, so someone hiring them can find the gate. */
export async function setPlace(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, location: z.string().trim().max(160), lat: z.number().min(-90).max(90).nullable(), lng: z.number().min(-180).max(180).nullable() }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  save((await svc.from('organisations').update({ location: input.location || null, location_lat: input.lat, location_lng: input.lng }).eq('id', input.orgId)).error);
  return { state: 'saved' as const };
}

export async function saveSpace(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z
    .object({ orgId: uuid, spaceId: uuid.optional(), name: z.string().trim().min(1).max(60), days: z.array(z.number().int().min(0).max(6)).max(7).default([]), from: timeStr.nullable().optional(), to: timeStr.nullable().optional(), audiences: z.array(z.enum(AUDIENCES)).max(4).default([]), price: z.number().min(1).max(100_000).nullable().optional() })
    .parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  const org = await orgOf(svc, input.orgId);
  const days = [...new Set(input.days)].sort();
  if (days.length) {
    await requireApproved(svc, input.orgId);
    if (!input.from || !input.to || input.to <= input.from) throw new ActionError(400, 'Give the hours outsiders may use it.');
    if (!input.audiences.length) throw new ActionError(400, 'Say who may ask for it.');
    if (org.kind === 'school' && !org.level) throw new ActionError(409, 'Say first whether this is a primary or a secondary school.');
    if (org.level === 'primary' && days.some((d) => d !== 0 && d !== 6)) throw new ActionError(409, 'A primary school can open its grounds on weekends only.');
  }
  const fields = { name: input.name, outside_days: days, outside_from: days.length ? input.from : null, outside_to: days.length ? input.to : null, audiences: days.length ? input.audiences : [] };
  const before = input.spaceId ? await spaceRow(svc, input.spaceId) : null;
  if (before && before.org_id !== input.orgId) throw new ActionError(404, 'That space no longer exists.');
  if (!before && rows(await svc.from('org_spaces').select('id').eq('org_id', input.orgId)).length >= 30) throw new ActionError(409, 'That is as many spaces as one school lists.');

  const price = input.price ?? null;
  let sale: { price: number | null; currency: string | null; waitapp_event_id: string | null; waitapp_checkout_url: string | null } = { price: null, currency: null, waitapp_event_id: null, waitapp_checkout_url: null };
  let checking = false;
  if (days.length && price) {
    if (before?.waitapp_event_id && Number(before.price) === price && before.name === input.name) {
      sale = { price, currency: before.currency, waitapp_event_id: before.waitapp_event_id, waitapp_checkout_url: before.waitapp_checkout_url };
    } else {
      if (!rows(await svc.from('entity_waitapp_links').select('entity_id').eq('entity_kind', 'org').eq('entity_id', input.orgId)).length) throw new ActionError(409, 'Set up the school’s WaitApp account first, so the money has somewhere to go.');
      // A new sale each time the price or name changes: WaitApp keeps what was already sold as it was.
      const made = await putOnSale(
        svc,
        userId,
        {
          id: crypto.randomUUID(),
          kind: 'grounds',
          seller: { orgId: input.orgId },
          title: `${input.name}, ${org.name}: hire by the hour`,
          date: isoIn(new Date((deps.now ?? new Date()).getTime() + 365 * 86_400_000), 'Africa/Lusaka'),
          tiers: [{ name: 'One hour', price }],
          capacity: 100000,
          listed: false,
          standing: true,
        },
        deps,
      );
      sale = { price, currency: made.currency, waitapp_event_id: made.eventId, waitapp_checkout_url: made.checkoutUrl };
      checking = made.status === 'pending_review' || made.status === 'draft';
    }
  }
  if (before) {
    save((await svc.from('org_spaces').update({ ...fields, ...sale }).eq('id', before.id)).error);
    return { spaceId: before.id, checking };
  }
  const spaceId = crypto.randomUUID();
  save((await svc.from('org_spaces').insert({ id: spaceId, org_id: input.orgId, ...fields, ...sale })).error);
  return { spaceId, checking };
}

export async function removeSpace(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, spaceId: uuid }).parse(raw);
  await requireStaff(svc, input.orgId, userId, [...MANAGE]);
  await svc.from('org_spaces').delete().eq('id', input.spaceId).eq('org_id', input.orgId);
  return { state: 'removed' as const };
}

/** What an outsider may see: open spaces of an approved school, their hours, and when they are already taken. */
export async function openSpaces(svc: SupabaseClient, orgId: string, deps: Deps = {}) {
  const org = await orgOf(svc, orgId);
  if (org.review_status !== 'approved') return { spaces: [] };
  const open = rows<Space>(await svc.from('org_spaces').select('*').eq('org_id', orgId)).filter((s) => s.outside_days.length);
  if (!open.length) return { spaces: [] };
  const place = { location: org.location ?? '', lat: org.location_lat, lng: org.location_lng };
  const from = dayIn(deps.now ?? new Date(), (await placeOf(svc, 'organisations', orgId)).zone);
  const taken = rows<Request>(await svc.from('space_requests').select('*').in('space_id', open.map((s) => s.id)).eq('status', 'approved').gte('on_date', from));
  return {
    place,
    spaces: open.map((s) => ({
      id: s.id,
      name: s.name,
      days: s.outside_days,
      from: hm(s.outside_from)!,
      to: hm(s.outside_to)!,
      audiences: s.audiences,
      price: s.price == null ? null : Number(s.price),
      currency: s.currency,
      taken: taken.filter((t) => t.space_id === s.id).map((t) => ({ date: t.on_date, from: hm(t.starts)!, to: hm(t.ends)! })),
    })),
  };
}

/** Is this person one of the people the space is open to? */
async function mayAsk(svc: SupabaseClient, space: Space, userId: string): Promise<boolean> {
  if (space.audiences.includes('anyone')) return true;
  if (space.audiences.includes('former_students')) {
    const { data } = await svc.from('org_alumni').select('status').eq('org_id', space.org_id).eq('user_id', userId).maybeSingle();
    if ((data as { status?: string } | null)?.status === 'approved') return true;
  }
  if (space.audiences.includes('parents')) {
    const children = rows<{ child_id: string }>(await svc.from('guardianships').select('child_id').eq('guardian_id', userId)).map((g) => g.child_id);
    if (children.length && rows(await svc.from('org_members').select('player_id').eq('org_id', space.org_id).eq('status', 'active').in('player_id', children)).length) return true;
  }
  if (space.audiences.includes('clubs')) {
    if (rows(await svc.from('team_members').select('team_id').eq('user_id', userId).in('role', ['owner', 'captain'])).length) return true;
  }
  return false;
}

export async function requestSpace(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ spaceId: uuid, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), from: timeStr, to: timeStr, responsibleName: z.string().trim().min(2, 'Name the adult who will be there.').max(80), note: z.string().trim().max(300).optional() }).parse(raw);
  if (await isMinor(svc, userId)) throw new ActionError(403, 'An adult asks for the space.');
  const space = await spaceRow(svc, input.spaceId);
  const org = await orgOf(svc, space.org_id);
  // A closed space is not admitted to exist.
  if (!space.outside_days.length || org.review_status !== 'approved') throw new ActionError(404, 'That space no longer exists.');
  if (!(await mayAsk(svc, space, userId))) throw new ActionError(403, `${org.name} does not open this to you.`);
  const now = dayIn(deps.now ?? new Date(), (await placeOf(svc, 'organisations', space.org_id)).zone);
  if (input.date <= now) throw new ActionError(400, 'Ask at least a day ahead.');
  if (input.to <= input.from) throw new ActionError(400, 'It has to end after it starts.');
  if (!space.outside_days.includes(weekdayOf(input.date)) || input.from < hm(space.outside_from)! || input.to > hm(space.outside_to)!) throw new ActionError(409, 'That is outside the hours the school opens it.');
  // Charged by the hour, so paid bookings are whole hours.
  let charge: Record<string, unknown> = {};
  if (space.price != null) {
    const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const hours = (minutes(input.to) - minutes(input.from)) / 60;
    if (!Number.isInteger(hours) || hours > MAX_PAID_HOURS) throw new ActionError(400, `Book whole hours here, up to ${MAX_PAID_HOURS}.`);
    charge = { hours, amount: Number(space.price) * hours, currency: space.currency, waitapp_event_id: space.waitapp_event_id, waitapp_checkout_url: space.waitapp_checkout_url };
  }
  const why = await busy(svc, space.id, input.date, { starts: input.from, ends: input.to });
  if (why) throw new ActionError(409, why);
  const waiting = rows(await svc.from('space_requests').select('id').eq('requester_id', userId).eq('status', 'pending'));
  if (waiting.length >= 5) throw new ActionError(429, 'You have several requests waiting. Let the school answer them first.');
  const requestId = crypto.randomUUID();
  save((await svc.from('space_requests').insert({ id: requestId, space_id: space.id, requester_id: userId, on_date: input.date, starts: input.from, ends: input.to, responsible_name: input.responsibleName, note: input.note || null, ...charge })).error);
  const staff = rows<{ user_id: string }>(await svc.from('org_staff').select('user_id').eq('org_id', space.org_id).in('role', [...MANAGE]));
  await notifyUsers(staff.map((s) => s.user_id), 'space_requested', { orgId: space.org_id, name: space.name, date: input.date });
  return { requestId };
}

export async function decideSpaceRequest(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ requestId: uuid, approve: z.boolean() }).parse(raw);
  const { data } = await svc.from('space_requests').select('*').eq('id', input.requestId).maybeSingle();
  const ask = data as Request | null;
  if (!ask) throw new ActionError(404, 'That request is gone.');
  const space = await spaceRow(svc, ask.space_id);
  const role = await staffRole(svc, space.org_id, userId);
  if (role !== 'director' && role !== 'admin') throw new ActionError(404, 'That request is gone.');
  // Saying no to one already approved cancels it.
  if (ask.status === 'declined' || (input.approve && ask.status !== 'pending')) throw new ActionError(409, 'That was already answered.');
  if (input.approve) {
    const why = await busy(svc, space.id, ask.on_date, ask);
    if (why) throw new ActionError(409, why);
  }
  save((await svc.from('space_requests').update({ status: input.approve ? 'approved' : 'declined', decided_by: userId }).eq('id', ask.id)).error);
  if (!ask.team_id && !ask.class_name) await notifyUsers([ask.requester_id], 'space_answered', { orgId: space.org_id, name: space.name, date: ask.on_date, approved: input.approve });
  return { state: input.approve ? ('approved' as const) : ('declined' as const) };
}

// --- paying for a booking ---------------------------------------------------------------------------------------

/** What has reached the school for each booking, refunds taken off. */
async function paidOn(svc: SupabaseClient, asks: { id: string }[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!asks.length) return out;
  const paid = rows<{ request_id: string; amount: number | string; refunded: boolean }>(await svc.from('space_payments').select('request_id,amount,refunded').in('request_id', asks.map((a) => a.id)));
  for (const p of paid) if (!p.refunded) out.set(p.request_id, (out.get(p.request_id) ?? 0) + Number(p.amount));
  return out;
}

/** An outsider's own bookings at this school, with the way to pay for one the school has agreed. */
export async function mySpaceRequests(svc: SupabaseClient, userId: string, orgId: string, deps: Deps = {}) {
  const spaces = rows<Space>(await svc.from('org_spaces').select('*').eq('org_id', orgId));
  if (!spaces.length) return { requests: [] };
  const from = dayIn(deps.now ?? new Date(), (await placeOf(svc, 'organisations', orgId)).zone);
  const asks = rows<Request>(await svc.from('space_requests').select('*').eq('requester_id', userId).in('space_id', spaces.map((s) => s.id)).gte('on_date', from).order('on_date')).filter((a) => !a.team_id && !a.class_name);
  const paid = await paidOn(svc, asks);
  const held = new Set<string>();
  for (const id of new Set(asks.map((a) => a.waitapp_event_id))) if (id && (await saleStatus(svc, id)) !== 'live') held.add(id);
  return {
    requests: asks.map((a) => {
      const owed = Math.max(0, Number(a.amount ?? 0) - (paid.get(a.id) ?? 0));
      const url = a.status === 'approved' && owed > 0 && a.waitapp_checkout_url && !held.has(a.waitapp_event_id ?? '') && a.hours ? a.waitapp_checkout_url : null;
      return {
        id: a.id,
        space: spaces.find((s) => s.id === a.space_id)?.name ?? '',
        date: a.on_date,
        from: hm(a.starts)!,
        to: hm(a.ends)!,
        status: a.status,
        amount: a.amount == null ? null : Number(a.amount),
        paid: paid.get(a.id) ?? 0,
        currency: a.currency,
        payUrl: url ? `${url}${url.includes('?') ? '&' : '?'}cref=${encodeURIComponent(groundsRef(a.id))}&qty=${a.hours}` : null,
      };
    }),
  };
}

/** WaitApp says hours were bought. Returns false when the payment is not for a grounds booking. */
export async function recordGroundsPayment(svc: SupabaseClient, t: { eventId: string; paymentId: string; ticketIds: string[]; amount: number | null; ref: string | null }): Promise<boolean> {
  const match = GROUNDS_REF.exec(t.ref ?? '');
  if (!match) return false;
  const { data } = await svc.from('space_requests').select('*').eq('id', match[1]!).maybeSingle();
  const ask = data as Request | null;
  // The reference comes back from the payer's own link: it counts only against the sale that booking was quoted.
  if (!ask || ask.waitapp_event_id !== t.eventId) return true;
  const unit = Number(ask.amount) / (ask.hours || 1);
  const { error } = await svc
    .from('space_payments')
    .upsert({ payment_id: t.paymentId, request_id: ask.id, amount: t.amount ?? unit * t.ticketIds.length, ticket_ids: t.ticketIds }, { onConflict: 'payment_id', ignoreDuplicates: true });
  if (error) throw new ActionError(500, 'Could not record the payment.');
  return true;
}

export async function groundsRefunded(svc: SupabaseClient, eventId: string, ticketIds: string[]): Promise<void> {
  const asks = rows<{ id: string }>(await svc.from('space_requests').select('id').eq('waitapp_event_id', eventId));
  if (!asks.length) return;
  const paid = rows<{ payment_id: string; ticket_ids: string[] | null }>(await svc.from('space_payments').select('payment_id,ticket_ids').in('request_id', asks.map((a) => a.id)));
  for (const p of paid.filter((r) => (r.ticket_ids ?? []).some((x) => ticketIds.includes(x)))) {
    save((await svc.from('space_payments').update({ refunded: true }).eq('payment_id', p.payment_id)).error);
  }
}

export async function isGroundsSale(svc: SupabaseClient, eventId: string): Promise<boolean> {
  return rows<{ waitapp_event_id: string | null }>(await svc.from('space_requests').select('waitapp_event_id').eq('waitapp_event_id', eventId)).some((r) => r.waitapp_event_id === eventId);
}

// --- the school's own classes and teams: free -------------------------------------------------------------------

const BOOKS = ['director', 'admin', 'coach'] as const;

/** May this person book a pitch for this team of the school's? */
async function booksFor(svc: SupabaseClient, userId: string, team: { id: string; org_id: string }): Promise<boolean> {
  if (await isMinor(svc, userId)) return false;
  const role = await staffRole(svc, team.org_id, userId);
  if (role && (BOOKS as readonly string[]).includes(role)) return true;
  if (await runsTeamForOrg(svc, team.id, userId)) return true;
  const { data } = await svc.from('team_members').select('role').eq('team_id', team.id).eq('user_id', userId).maybeSingle();
  return ['owner', 'captain'].includes((data as { role?: string } | null)?.role ?? '');
}

export async function bookOwn(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z
    .object({ spaceId: uuid, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), from: timeStr, to: timeStr, teamId: uuid.optional(), className: z.string().trim().min(1).max(40).optional() })
    .refine((v) => !!v.teamId !== !!v.className, 'Say which team or class it is for.')
    .parse(raw);
  const space = await spaceRow(svc, input.spaceId);
  if (input.teamId) {
    const { data } = await svc.from('teams').select('id,org_id').eq('id', input.teamId).maybeSingle();
    const team = data as { id: string; org_id: string | null } | null;
    if (!team || team.org_id !== space.org_id || !(await booksFor(svc, userId, { id: team.id, org_id: space.org_id }))) throw new ActionError(403, 'You can book for your own school team.');
  } else {
    await requireStaff(svc, space.org_id, userId, [...BOOKS]);
  }
  const now = dayIn(deps.now ?? new Date(), (await placeOf(svc, 'organisations', space.org_id)).zone);
  if (input.date < now) throw new ActionError(400, 'That day has passed.');
  if (input.to <= input.from) throw new ActionError(400, 'It has to end after it starts.');
  const why = await busy(svc, space.id, input.date, { starts: input.from, ends: input.to });
  if (why) throw new ActionError(409, why);
  const role = await staffRole(svc, space.org_id, userId);
  if (input.teamId && role !== 'director' && role !== 'admin') {
    const ahead = rows(await svc.from('space_requests').select('id').eq('team_id', input.teamId).eq('status', 'approved').gte('on_date', now));
    if (ahead.length >= 10) throw new ActionError(429, 'That team already has ten bookings ahead.');
  }
  const { data: me } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
  const name = ((me as { name?: string | null } | null)?.name ?? '').trim().slice(0, 80);
  const requestId = crypto.randomUUID();
  save(
    (
      await svc.from('space_requests').insert({ id: requestId, space_id: space.id, requester_id: userId, on_date: input.date, starts: input.from, ends: input.to, responsible_name: name.length >= 2 ? name : 'School staff', team_id: input.teamId ?? null, class_name: input.className ?? null, status: 'approved', decided_by: userId })
    ).error,
  );
  return { requestId };
}

/** For a school team's page: the school's pitches and this team's bookings, to those who may book for it. */
export async function teamPitches(svc: SupabaseClient, userId: string, teamId: string, deps: Deps = {}) {
  const none = { orgId: null as string | null, spaces: [] as { id: string; name: string }[], bookings: [] as { id: string; space: string; date: string; from: string; to: string }[] };
  const { data } = await svc.from('teams').select('id,org_id').eq('id', teamId).maybeSingle();
  const team = data as { id: string; org_id: string | null } | null;
  if (!team?.org_id || !(await booksFor(svc, userId, { id: team.id, org_id: team.org_id }))) return none;
  const spaces = rows<Space>(await svc.from('org_spaces').select('*').eq('org_id', team.org_id).order('created_at'));
  if (!spaces.length) return none;
  const from = dayIn(deps.now ?? new Date(), (await placeOf(svc, 'organisations', team.org_id)).zone);
  const mine = rows<Request>(await svc.from('space_requests').select('*').eq('team_id', teamId).eq('status', 'approved').gte('on_date', from).order('on_date'));
  return {
    orgId: team.org_id,
    spaces: spaces.map((s) => ({ id: s.id, name: s.name })),
    bookings: mine.map((r) => ({ id: r.id, space: spaces.find((s) => s.id === r.space_id)?.name ?? '', date: r.on_date, from: hm(r.starts)!, to: hm(r.ends)! })),
  };
}

export async function cancelOwn(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ requestId: uuid }).parse(raw);
  const { data } = await svc.from('space_requests').select('*').eq('id', input.requestId).maybeSingle();
  const ask = data as Request | null;
  if (!ask?.team_id) throw new ActionError(404, 'That booking is gone.');
  const space = await spaceRow(svc, ask.space_id);
  if (!(await booksFor(svc, userId, { id: ask.team_id, org_id: space.org_id }))) throw new ActionError(404, 'That booking is gone.');
  save((await svc.from('space_requests').update({ status: 'declined', decided_by: userId }).eq('id', ask.id)).error);
  return { state: 'cancelled' as const };
}
