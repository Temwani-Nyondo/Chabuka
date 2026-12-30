import { canPayOnline, countryOf, DEFAULT_ZONE, instantIn, isoIn } from '@chabuka/shared';
import { placeOf } from './place.js';
import { leagueRole } from './competitions.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError, notifyUsers } from './actions.js';
import { requireStaff } from './orgs.js';
import { recordSale, requireLive, saleEnd, saleStatus } from './sales.js';
import { sellerCall } from './sellers.js';

// Billing for organisers (phase 5): a season's registration fee (paid by each school or club) and a competition's team
// entry fee, both sold on WaitApp like race, golf and pool entries. The organiser opens payments once (a WaitApp event
// with one ticket type); each payment link carries who is paying, and WaitApp's ticket.issued webhook marks them paid.

type Deps = { now?: Date; fetch?: typeof fetch };
// WaitApp accepts a reference of the form "<word>:<letters, digits, dashes>" up to 80 characters (one colon). The two
// ids are fixed-length UUIDs, so they are written back to back and split by length: season:<seasonId><orgId>.
const SEASON_REF = /^season:([0-9a-f-]{36})([0-9a-f-]{36})$/i;
const TEAM_REF = /^team:([0-9a-f-]{36})([0-9a-f-]{36})$/i;
export const seasonRef = (seasonId: string, orgId: string) => `season:${seasonId}${orgId}`;
export const teamRef = (competitionId: string, teamId: string) => `team:${competitionId}${teamId}`;

/** WaitApp wants an event date in the future: the season start if it's ahead, otherwise tomorrow. */
export function saleDate(startsOn: string | null, now: Date, zone: string = DEFAULT_ZONE): string {
  const tomorrow = new Date(now.getTime() + 24 * 3600 * 1000).toISOString().slice(0, 10);
  const day = startsOn && startsOn > tomorrow ? startsOn : tomorrow;
  return isoIn(instantIn(day, '08:00', zone), zone);
}

function withRef(checkoutUrl: string, ref: string): string {
  const sep = checkoutUrl.includes('?') ? '&' : '?';
  return `${checkoutUrl}${sep}cref=${encodeURIComponent(ref)}&qty=1`;
}

/** WaitApp takes mobile money only, so money can only be collected for someone where it does. */
export async function requireOnlinePayments(svc: SupabaseClient, userId: string): Promise<void> {
  const { countryCode } = await placeOf(svc, 'profiles', userId);
  if (!canPayOnline(countryCode)) throw new ActionError(409, `Online payment is not available in ${countryOf(countryCode).name} yet. You can still collect the money yourself.`);
}

export async function putOnSale(
  svc: SupabaseClient,
  userId: string,
  body: {
    id: string;
    kind: 'season' | 'team_entry' | 'spectator' | 'donation' | 'sponsor' | 'membership' | 'grounds';
    title: string;
    date: string;
    /** The last day people can still pay; without it, the day of `date` (a year on for standing sales). */
    lastDay?: string | null;
    zone?: string;
    /** One tier (fees) ... */
    tier?: string;
    price?: number;
    /** ... or several (spectator tickets). */
    tiers?: { name: string; price: number; capacity?: number; donation?: { min: number; max?: number; suggested?: number[] } }[];
    capacity?: number;
    city?: string | null;
    venue?: string | null;
    imageUrl?: string | null;
    /** No single day it happens (fees, fundraisers, grounds hire): WaitApp pays it out without waiting for `date`. */
    standing?: boolean;
    /** Listed in WaitApp's Discover, with its category (lib/eventCategories.ts on WaitApp). */
    listed?: boolean;
    category?: string;
    subcategory?: string;
    /** Whose account: the club's or circle's when it has one (sellers.ts). */
    seller?: { orgId?: string | null; circleId?: string | null; teamId?: string | null; alreadyOnSale?: boolean };
  },
  deps: Deps,
): Promise<{ eventId: string; checkoutUrl: string; currency: string | null; status: string | null; tiers?: { id: string; name: string }[] }> {
  await requireOnlinePayments(svc, userId);
  const lastDay = body.lastDay ?? (body.standing ? new Date(Date.parse(body.date) + 365 * 86_400_000).toISOString() : null);
  const endDate = saleEnd(lastDay, body.date, body.zone ?? DEFAULT_ZONE);
  const tiers = body.tiers ?? [{ name: body.tier ?? 'Ticket', price: body.price ?? 0, capacity: 2000 }];
  const { status, data } = await sellerCall(
    svc,
    userId,
    { saleId: body.id, ...body.seller },
    '/api/partner/chabuka/events',
    {
      method: 'POST',
      body: {
        chabukaMatchId: body.id,
        // Fees are sold only with a reference (who is paying): WaitApp refuses a bare ticket. Spectator tickets are
        // ordinary tickets anyone can buy.
        entryKind: body.kind,
        title: body.title.slice(0, 120),
        date: body.date,
        endDate,
        ...(body.city ? { city: body.city.slice(0, 80) } : {}),
        ...(body.venue ? { venue: body.venue.slice(0, 160) } : {}),
        ...(body.imageUrl ? { imageUrl: body.imageUrl } : {}),
        ...(body.listed !== undefined ? { listed: body.listed } : {}),
        ...(body.standing ? { standing: true } : {}),
        ...(body.category ? { category: body.category } : {}),
        ...(body.subcategory ? { subcategory: body.subcategory } : {}),
        capacity: body.capacity ?? 2000,
        tiers,
      },
    },
    deps,
  );
  if (status >= 400 || typeof data['eventId'] !== 'string') {
    throw new ActionError(status === 409 ? 409 : 400, typeof data['error'] === 'string' ? (data['error'] as string) : 'WaitApp could not open payments.');
  }
  // WaitApp sells in the organiser's own account currency; keep it so Chabuka shows the same currency.
  const currency = typeof data['currency'] === 'string' && /^[A-Z]{3}$/.test(data['currency'] as string) ? (data['currency'] as string) : null;
  const soldTiers = Array.isArray(data['tiers']) ? (data['tiers'] as { id: string; name: string }[]).filter((t) => t && typeof t.id === 'string') : undefined;
  // Waiting for a super admin to look at it: the pay link is held back until WaitApp says it is live.
  if (data['status'] === 'pending_review') await recordSale(svc, data['eventId'] as string, 'pending');
  else if (data['status'] === 'published') await recordSale(svc, data['eventId'] as string, 'live');
  return { eventId: data['eventId'] as string, checkoutUrl: String(data['checkoutUrl'] ?? ''), currency, status: typeof data['status'] === 'string' ? (data['status'] as string) : null, ...(soldTiers ? { tiers: soldTiers } : {}) };
}

// --- season registration fees -------------------------------------------------------------------------------------
export async function openSeasonPayments(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const { seasonId } = z.object({ seasonId: z.string().uuid() }).parse(raw);
  const { data } = await svc.from('seasons').select('id,org_id,name,starts_on,ends_on,registration_fee,waitapp_event_id,waitapp_checkout_url').eq('id', seasonId).maybeSingle();
  const s = data as { id: string; org_id: string; name: string; starts_on: string | null; ends_on?: string | null; registration_fee: number | string; waitapp_event_id: string | null; waitapp_checkout_url: string | null } | null;
  if (!s) throw new ActionError(404, 'Season not found.');
  await requireStaff(svc, s.org_id, userId, ['director', 'admin']);
  const fee = Number(s.registration_fee);
  if (fee <= 0) throw new ActionError(409, 'This season is free to take part in. Set a registration fee first.');
  if (!s.waitapp_event_id) {
    const { zone } = await placeOf(svc, 'organisations', s.org_id);
    const sale = await putOnSale(svc, userId, { id: s.id, kind: 'season', title: `${s.name}: season registration`, date: saleDate(s.starts_on, deps.now ?? new Date(), zone), lastDay: s.ends_on ?? s.starts_on, zone, tier: 'Season registration', price: fee, seller: { orgId: s.org_id } }, deps);
    await svc.from('seasons').update({ waitapp_event_id: sale.eventId, waitapp_checkout_url: sale.checkoutUrl, fee_currency: sale.currency }).eq('id', s.id);
  }
  // Everyone already registered now owes the fee.
  await svc.from('season_members').update({ fee_status: 'due' }).eq('season_id', s.id).eq('fee_status', 'none').in('status', ['pending', 'approved']);
  return { state: 'open' };
}

/** The payment link for one school or club (its staff only). */
export async function seasonPayLink(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ seasonId: z.string().uuid(), orgId: z.string().uuid() }).parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director', 'admin']);
  const [{ data: s }, { data: m }] = await Promise.all([
    svc.from('seasons').select('waitapp_checkout_url,waitapp_event_id').eq('id', input.seasonId).maybeSingle(),
    svc.from('season_members').select('fee_status,status').eq('season_id', input.seasonId).eq('org_id', input.orgId).maybeSingle(),
  ]);
  const member = m as { fee_status: string; status: string } | null;
  if (!member || member.status === 'withdrawn' || member.status === 'rejected') throw new ActionError(404, 'Register for the season first.');
  if (member.fee_status === 'paid') return { state: 'paid', checkoutUrl: null };
  const url = (s as { waitapp_checkout_url?: string | null } | null)?.waitapp_checkout_url;
  if (!url) throw new ActionError(409, 'The association has not opened payments yet.');
  await requireLive(svc, (s as { waitapp_event_id?: string | null } | null)?.waitapp_event_id);
  return { state: 'due', checkoutUrl: withRef(url, seasonRef(input.seasonId, input.orgId)) };
}

// --- team entry fees ----------------------------------------------------------------------------------------------
async function competitionForFee(svc: SupabaseClient, competitionId: string) {
  const { data } = await svc.from('competitions').select('id,name,kind,organiser_id,season_id,org_id,circle_id,league_id,starts_on,ends_on,area,team_entry_fee,waitapp_event_id,waitapp_checkout_url').eq('id', competitionId).maybeSingle();
  const c = data as {
    id: string; name: string; kind: string; organiser_id: string; season_id: string | null; starts_on: string; ends_on?: string | null; area: string | null;
    team_entry_fee: number | string; circle_id: string | null; org_id: string | null; waitapp_event_id: string | null; waitapp_checkout_url: string | null;
  } | null;
  if (!c) throw new ActionError(404, 'Competition not found.');
  if (c.kind !== 'tournament' && c.kind !== 'league') throw new ActionError(409, 'Team entry fees are for team tournaments and leagues.');
  return c;
}

export async function requireCompetitionAdmin(svc: SupabaseClient, c: { organiser_id: string; season_id: string | null; org_id?: string | null; league_id?: string | null }, userId: string) {
  if (c.organiser_id === userId) return;
  if ((await leagueRole(svc, c.league_id, userId)) === 'organiser') return;
  if (c.org_id) {
    const { data } = await svc.from('org_staff').select('role').eq('org_id', c.org_id).eq('user_id', userId).maybeSingle();
    const role = (data as { role?: string } | null)?.role;
    if (role === 'director' || role === 'admin') return;
    throw new ActionError(403, 'Only the organiser can do that.');
  }
  if (!c.season_id) throw new ActionError(403, 'Only the organiser can do that.');
  const { data } = await svc.from('seasons').select('org_id').eq('id', c.season_id).maybeSingle();
  const orgId = (data as { org_id?: string } | null)?.org_id;
  if (!orgId) throw new ActionError(403, 'Only the organiser can do that.');
  await requireStaff(svc, orgId, userId, ['director', 'admin']);
}

export async function setTeamEntryFee(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ competitionId: z.string().uuid(), fee: z.number().min(0).max(1_000_000) }).parse(raw);
  const c = await competitionForFee(svc, input.competitionId);
  await requireCompetitionAdmin(svc, c, userId);
  if (c.waitapp_event_id && Number(c.team_entry_fee) !== input.fee) throw new ActionError(409, 'Entry payments are open: change the price on WaitApp instead.');
  await svc.from('competitions').update({ team_entry_fee: input.fee }).eq('id', c.id);
  return { updated: true };
}

export async function openTeamEntryPayments(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const { competitionId } = z.object({ competitionId: z.string().uuid() }).parse(raw);
  const c = await competitionForFee(svc, competitionId);
  await requireCompetitionAdmin(svc, c, userId);
  const fee = Number(c.team_entry_fee);
  if (fee <= 0) throw new ActionError(409, 'Set a team entry fee first.');
  if (!c.waitapp_event_id) {
    const { zone } = await placeOf(svc, 'competitions', c.id);
    const sale = await putOnSale(svc, userId, { id: c.id, kind: 'team_entry', title: `${c.name}: team entry`, date: saleDate(c.starts_on, deps.now ?? new Date(), zone), lastDay: c.ends_on ?? c.starts_on, zone, tier: 'Team entry', price: fee, city: c.area, seller: { orgId: c.org_id, circleId: c.circle_id } }, deps);
    await svc.from('competitions').update({ waitapp_event_id: sale.eventId, waitapp_checkout_url: sale.checkoutUrl, fee_currency: sale.currency }).eq('id', c.id);
  }
  await svc.from('competition_entries').update({ fee_status: 'due' }).eq('competition_id', c.id).eq('fee_status', 'none').in('status', ['pending', 'approved']);
  return { state: 'open' };
}

/** The entry fee as one person sees it on the competition's page: whether they run it, and the teams they pay for. */
export async function teamFeeView(svc: SupabaseClient, userId: string, competitionId: string) {
  const c = await competitionForFee(svc, competitionId);
  let admin = true;
  try {
    await requireCompetitionAdmin(svc, c, userId);
  } catch (err) {
    if (!(err instanceof ActionError) || err.status !== 403) throw err;
    admin = false;
  }
  const [{ data: entries }, { data: mine }, { data: row }] = await Promise.all([
    svc.from('competition_entries').select('team_id,status,fee_status').eq('competition_id', c.id).in('status', ['pending', 'approved']),
    svc.from('team_members').select('team_id,role').eq('user_id', userId),
    svc.from('competitions').select('fee_currency').eq('id', c.id).maybeSingle(),
  ]);
  const all = (entries ?? []) as { team_id: string; fee_status: string }[];
  const lead = new Set(((mine ?? []) as { team_id: string; role: string }[]).filter((m) => m.role === 'owner' || m.role === 'captain').map((m) => m.team_id));
  const myEntries = all.filter((e) => lead.has(e.team_id));
  const { data: teams } = myEntries.length ? await svc.from('teams').select('id,name').in('id', myEntries.map((e) => e.team_id)) : { data: [] };
  const name = new Map(((teams ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
  return {
    admin,
    fee: Number(c.team_entry_fee),
    currency: (row as { fee_currency?: string | null } | null)?.fee_currency ?? null,
    onSale: !!c.waitapp_event_id,
    sale: await saleStatus(svc, c.waitapp_event_id),
    paid: admin ? all.filter((e) => e.fee_status === 'paid').length : 0,
    entered: admin ? all.length : 0,
    myTeams: myEntries.map((e) => ({ teamId: e.team_id, name: name.get(e.team_id) ?? 'Team', feeStatus: e.fee_status })),
  };
}

/** The payment link for one team (its captains and owner). */
export async function teamPayLink(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ competitionId: z.string().uuid(), teamId: z.string().uuid() }).parse(raw);
  const { data: role } = await svc.from('team_members').select('role').eq('team_id', input.teamId).eq('user_id', userId).maybeSingle();
  const r = (role as { role?: string } | null)?.role;
  if (r !== 'owner' && r !== 'captain') throw new ActionError(403, 'Only a captain or owner can pay the entry.');
  const c = await competitionForFee(svc, input.competitionId);
  const { data: e } = await svc.from('competition_entries').select('fee_status,status').eq('competition_id', c.id).eq('team_id', input.teamId).maybeSingle();
  const entry = e as { fee_status: string; status: string } | null;
  if (!entry || (entry.status !== 'approved' && entry.status !== 'pending')) throw new ActionError(404, 'Enter the team first.');
  if (entry.fee_status === 'paid') return { state: 'paid', checkoutUrl: null };
  if (!c.waitapp_checkout_url) throw new ActionError(409, 'The organiser has not opened entry payments yet.');
  await requireLive(svc, c.waitapp_event_id);
  return { state: 'due', checkoutUrl: withRef(c.waitapp_checkout_url, teamRef(c.id, input.teamId)) };
}

// --- WaitApp webhooks ---------------------------------------------------------------------------------------------
/** ticket.issued with a season or team reference: mark that school, club or team paid. Idempotent on the payment id. */
export async function confirmFeeFromTicket(svc: SupabaseClient, t: { eventId: string; paymentId: string; ticketIds: string[]; ref: string }): Promise<{ handled: boolean }> {
  const at = new Date().toISOString();
  const season = SEASON_REF.exec(t.ref);
  if (season) {
    const [, seasonId, orgId] = season as unknown as [string, string, string];
    const { data: s } = await svc.from('seasons').select('name,waitapp_event_id,org_id').eq('id', seasonId).maybeSingle();
    const row = s as { name: string; waitapp_event_id: string | null; org_id: string } | null;
    if (!row) return { handled: false };
    if (row.waitapp_event_id !== t.eventId) throw new ActionError(400, 'That payment is for another event.');
    const { data: m } = await svc.from('season_members').select('paid_ref,fee_status').eq('season_id', seasonId).eq('org_id', orgId).maybeSingle();
    if ((m as { paid_ref?: string | null } | null)?.paid_ref === t.paymentId) return { handled: true };
    // Already paid: keep the first payment and ask for the second to be returned.
    if ((m as { fee_status?: string } | null)?.fee_status === 'paid') {
      const { data: host } = await svc.from('org_staff').select('user_id').eq('org_id', row.org_id).in('role', ['director', 'admin']);
      await notifyUsers(((host ?? []) as { user_id: string }[]).map((x) => x.user_id), 'fee_paid_twice', { seasonId, name: row.name });
      return { handled: true };
    }
    await svc.from('season_members').update({ fee_status: 'paid', paid_ref: t.paymentId, ticket_ids: t.ticketIds, paid_at: at }).eq('season_id', seasonId).eq('org_id', orgId);
    const { data: staff } = await svc.from('org_staff').select('user_id').in('org_id', [row.org_id, orgId]).in('role', ['director', 'admin']);
    await notifyUsers(((staff ?? []) as { user_id: string }[]).map((x) => x.user_id), 'season_fee_paid', { seasonId, season: row.name });
    return { handled: true };
  }
  const team = TEAM_REF.exec(t.ref);
  if (team) {
    const [, competitionId, teamId] = team as unknown as [string, string, string];
    const { data: c } = await svc.from('competitions').select('name,waitapp_event_id,organiser_id').eq('id', competitionId).maybeSingle();
    const row = c as { name: string; waitapp_event_id: string | null; organiser_id: string } | null;
    if (!row) return { handled: false };
    if (row.waitapp_event_id !== t.eventId) throw new ActionError(400, 'That payment is for another event.');
    const { data: e } = await svc.from('competition_entries').select('paid_ref,fee_status').eq('competition_id', competitionId).eq('team_id', teamId).maybeSingle();
    if ((e as { paid_ref?: string | null } | null)?.paid_ref === t.paymentId) return { handled: true };
    if ((e as { fee_status?: string } | null)?.fee_status === 'paid') {
      await notifyUsers([row.organiser_id], 'fee_paid_twice', { competitionId, name: row.name });
      return { handled: true };
    }
    await svc.from('competition_entries').update({ fee_status: 'paid', paid_ref: t.paymentId, ticket_ids: t.ticketIds, paid_at: at }).eq('competition_id', competitionId).eq('team_id', teamId);
    await notifyUsers([row.organiser_id], 'team_fee_paid', { competitionId, name: row.name });
    return { handled: true };
  }
  return { handled: false };
}

/** Whether a WaitApp event is a season-fee or team-entry sale (their tickets are not game tickets). */
export async function isFeeEvent(svc: SupabaseClient, eventId: string): Promise<boolean> {
  const { data: s } = await svc.from('seasons').select('id').eq('waitapp_event_id', eventId).maybeSingle();
  if (s) return true;
  const { data: c } = await svc.from('competitions').select('kind').eq('waitapp_event_id', eventId).maybeSingle();
  const kind = (c as { kind?: string } | null)?.kind;
  return kind === 'tournament' || kind === 'league';
}

/** ticket.refunded for a season or team-entry event: those payments are no longer paid. Null if the event isn't one. */
export async function feeTicketsRefunded(svc: SupabaseClient, eventId: string, ticketIds: string[]): Promise<{ handled: boolean } | null> {
  const overlaps = (ids: string[] | null) => (ids ?? []).some((x) => ticketIds.includes(x));
  const { data: s } = await svc.from('seasons').select('id').eq('waitapp_event_id', eventId).maybeSingle();
  if (s) {
    const seasonId = (s as { id: string }).id;
    const { data: ms } = await svc.from('season_members').select('org_id,ticket_ids').eq('season_id', seasonId);
    for (const m of (ms ?? []) as { org_id: string; ticket_ids: string[] | null }[]) {
      if (overlaps(m.ticket_ids)) await svc.from('season_members').update({ fee_status: 'refunded' }).eq('season_id', seasonId).eq('org_id', m.org_id);
    }
    return { handled: true };
  }
  const { data: c } = await svc.from('competitions').select('id,kind').eq('waitapp_event_id', eventId).maybeSingle();
  const comp = c as { id: string; kind: string } | null;
  if (comp && (comp.kind === 'tournament' || comp.kind === 'league')) {
    const { data: es } = await svc.from('competition_entries').select('team_id,ticket_ids').eq('competition_id', comp.id);
    for (const e of (es ?? []) as { team_id: string; ticket_ids: string[] | null }[]) {
      if (overlaps(e.ticket_ids)) await svc.from('competition_entries').update({ fee_status: 'refunded' }).eq('competition_id', comp.id).eq('team_id', e.team_id);
    }
    return { handled: true };
  }
  return null;
}
