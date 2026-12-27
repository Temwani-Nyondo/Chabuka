import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { addDays, dayIn, FEE_REMINDER_DAYS, FEE_TRIAL_DAYS, feeStanding, DEFAULT_ZONE } from '@chabuka/shared';
import type { FeeStanding } from '@chabuka/shared';
import { ActionError, notifyUsers } from './actions.js';
import { appUrl } from './invites.js';
import { placeOf } from './place.js';
import { isPlatformAdmin } from './venues.js';
import { baseUrl, partnerSecret } from './waitapp.js';

// Who has paid the yearly fee, what a Listed team may not do, and the way to pay (plan Part B, phase 6). The rule
// itself is feeStanding in packages/shared; WaitApp takes the money and holds the prices.

type Deps = { now?: Date; fetch?: typeof fetch };

/** The day fees begin. Unset: nothing is charged and nothing is locked. */
export function feesFrom(): string | null {
  const raw = process.env.TEAM_FEES_FROM ?? '';
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
}

const today = (deps: Deps) => dayIn(deps.now ?? new Date(), DEFAULT_ZONE);

interface TeamRow { id: string; name: string; created_at: string; listed_at: string | null; claimed_at: string | null; org_id: string | null; group_id: string | null; shared_group_id: string | null }

export interface TeamFee extends FeeStanding {
  teamId: string;
  name: string;
  /** Set when the team is covered by its school's fee. */
  schoolId: string | null;
}

export async function teamFees(svc: SupabaseClient, teamIds: string[], deps: Deps = {}): Promise<Map<string, TeamFee>> {
  const ids = [...new Set(teamIds)];
  if (!ids.length) return new Map();
  const [{ data: teams, error }, { data: leaders }, { data: accounts }] = await Promise.all([
    svc.from('teams').select('id,name,created_at,listed_at,claimed_at,org_id,group_id,shared_group_id').in('id', ids),
    svc.from('team_members').select('team_id,role').in('team_id', ids),
    svc.from('fee_accounts').select('team_id,paid_until').in('team_id', ids),
  ]);
  if (error) throw new ActionError(500, 'Could not check the yearly fee.');
  const rows = (teams ?? []) as TeamRow[];
  const orgIds = [...new Set(rows.map((t) => t.org_id).filter((x): x is string => !!x))];
  const [{ data: orgs }, { data: orgAccounts }] = orgIds.length
    ? await Promise.all([
        svc.from('organisations').select('id,kind,created_at').in('id', orgIds),
        svc.from('fee_accounts').select('org_id,paid_until').in('org_id', orgIds),
      ])
    : [{ data: [] }, { data: [] }];
  const schools = new Map(((orgs ?? []) as { id: string; kind: string; created_at: string }[]).filter((o) => paysAsOne(o.kind)).map((o) => [o.id, o]));
  const led = new Set(((leaders ?? []) as { team_id: string; role: string }[]).filter((m) => m.role !== 'player').map((m) => m.team_id));
  const paid = new Map(((accounts ?? []) as { team_id: string; paid_until: string | null }[]).map((a) => [a.team_id, a.paid_until]));
  const orgPaid = new Map(((orgAccounts ?? []) as { org_id: string; paid_until: string | null }[]).map((a) => [a.org_id, a.paid_until]));

  return new Map(
    rows.map((t) => {
      const school = t.org_id ? schools.get(t.org_id) : undefined;
      // A house, class or shared-house side is free; a school's own teams ride on the school's fee.
      const free = !!t.shared_group_id || (!!school && !!t.group_id);
      const subject = school
        ? { free, createdAt: school.created_at, claimed: true, paidUntil: orgPaid.get(school.id) ?? null }
        : { free, createdAt: t.created_at, listedAt: t.listed_at, claimedAt: t.claimed_at, claimed: !!t.org_id || led.has(t.id), paidUntil: paid.get(t.id) ?? null };
      return [t.id, { teamId: t.id, name: t.name, schoolId: school && !free ? school.id : null, ...feeStanding(subject, today(deps), feesFrom()) }];
    }),
  );
}

/** For anything only an Active team may do. `doing` finishes the sentence "... to <doing>". */
export async function requireActiveTeam(svc: SupabaseClient, teamId: string, doing: string, deps: Deps = {}): Promise<void> {
  if (!feesFrom()) return;
  const fee = (await teamFees(svc, [teamId], deps)).get(teamId);
  if (fee && !fee.active) throw new ActionError(402, `${fee.name}'s yearly fee is due. Pay it on the team page to ${doing}.`);
}

/** For entering competitions. Teams already in this competition carry on whatever their fee. */
export async function requireCanEnter(svc: SupabaseClient, teamIds: string[], competitionId: string | null, deps: Deps = {}): Promise<void> {
  if (!feesFrom() || !teamIds.length) return;
  const { data } = competitionId ? await svc.from('competition_entries').select('team_id,status').eq('competition_id', competitionId).in('team_id', teamIds) : { data: [] };
  const already = new Set(((data ?? []) as { team_id: string; status: string }[]).filter((e) => e.status === 'approved' || e.status === 'pending').map((e) => e.team_id));
  const fees = await teamFees(svc, teamIds.filter((id) => !already.has(id)), deps);
  const due = [...fees.values()].filter((f) => !f.canEnter).map((f) => f.name);
  if (due.length) throw new ActionError(402, `The yearly fee has to be paid before ${due.slice(0, 5).join(', ')}${due.length > 5 ? ` and ${due.length - 5} more` : ''} can enter. A captain or the organiser can pay it on the team page.`);
}

// --- paying -----------------------------------------------------------------------------------------------------

/** These pay one yearly fee (the "school" price) that covers all their teams. */
export const PAYS_AS_ONE = ['school', 'college', 'university'];
const paysAsOne = (kind: string) => PAYS_AS_ONE.includes(kind);

export interface FeeItem { kind: 'team' | 'school'; id: string; name: string }

async function mayPayFor(svc: SupabaseClient, userId: string, teamId: string): Promise<boolean> {
  const { data: member } = await svc.from('team_members').select('user_id').eq('team_id', teamId).eq('user_id', userId).maybeSingle();
  if (member) return true;
  // An organiser may pay for a team in their competition.
  const { data: entries } = await svc.from('competition_entries').select('competition_id').eq('team_id', teamId);
  const compIds = ((entries ?? []) as { competition_id: string }[]).map((e) => e.competition_id);
  if (!compIds.length) return false;
  const { data: comps } = await svc.from('competitions').select('organiser_id,league_id').in('id', compIds);
  const rows = (comps ?? []) as { organiser_id: string; league_id: string | null }[];
  if (rows.some((c) => c.organiser_id === userId)) return true;
  const leagues = rows.map((c) => c.league_id).filter((x): x is string => !!x);
  if (!leagues.length) return false;
  const { data: admin } = await svc.from('league_admins').select('role').eq('user_id', userId).in('league_id', leagues);
  return ((admin ?? []) as { role: string }[]).some((a) => a.role === 'organiser');
}

/** WaitApp checks this with the secret it shares with Chabuka, so the payer cannot change who is being paid for. */
export function signFeeToken(payload: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${crypto.createHmac('sha256', partnerSecret()).update(`fee.${body}`).digest('hex')}`;
}

export interface FeePrice { amount: number; currency: string }

const PRICE_KEPT_MS = 10 * 60_000;
const priceCache = new Map<string, { at: number; price: FeePrice }>();

/**
 * One year's price as WaitApp will charge it, read from its payment page's own endpoint so it is never written down
 * twice. Null when WaitApp can't say: the card then shows no price and WaitApp shows it at payment.
 */
export async function feePrice(userId: string, kind: FeeItem['kind'], countryCode: string, deps: Deps = {}): Promise<FeePrice | null> {
  const at = (deps.now ?? new Date()).getTime();
  const key = `${kind}:${countryCode}`;
  const kept = priceCache.get(key);
  if (kept && at - kept.at < PRICE_KEPT_MS) return kept.price;
  try {
    // A link that only asks the price: it is never given to anyone and runs out in a minute.
    const token = signFeeToken({ v: 1, exp: Math.floor(at / 1000) + 60, by: userId, country: countryCode, items: [{ kind, id: userId, name: 'Price' }], back: `${appUrl()}/` });
    const res = await (deps.fetch ?? fetch)(`${baseUrl()}/api/pay/chabuka/${token}`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { local?: Record<string, FeePrice>; card?: FeePrice };
    const price = body.local?.[countryCode] ?? body.card;
    if (!price || !(price.amount > 0) || typeof price.currency !== 'string') return null;
    priceCache.set(key, { at, price });
    return price;
  } catch {
    return null;
  }
}

type ListedFee = TeamFee & { outlasts?: { name: string; endsOn: string }; price?: FeePrice | null };

const payLinkSchema = z
  .object({ teamIds: z.array(z.string().uuid()).max(40).optional(), orgId: z.string().uuid().optional() })
  .refine((v) => !!v.teamIds?.length || !!v.orgId, 'Choose what to pay for.');

export async function feePayLink(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = payLinkSchema.parse(raw);
  if (!feesFrom()) throw new ActionError(409, 'There is no yearly fee yet.');
  const items: FeeItem[] = [];
  const schools = new Set<string>(input.orgId ? [input.orgId] : []);
  for (const fee of (await teamFees(svc, input.teamIds ?? [], deps)).values()) {
    if (fee.state === 'free') continue;
    if (!(await mayPayFor(svc, userId, fee.teamId))) throw new ActionError(403, `Only ${fee.name} or its organiser can pay for it.`);
    if (fee.schoolId) schools.add(fee.schoolId);
    else items.push({ kind: 'team', id: fee.teamId, name: fee.name });
  }
  for (const orgId of schools) {
    const [{ data: org }, { data: staff }] = await Promise.all([
      svc.from('organisations').select('name,kind').eq('id', orgId).maybeSingle(),
      svc.from('org_staff').select('role').eq('org_id', orgId).eq('user_id', userId).maybeSingle(),
    ]);
    const o = org as { name: string; kind: string } | null;
    if (!o || !paysAsOne(o.kind)) throw new ActionError(409, 'Only schools, colleges and universities pay one fee for all their teams.');
    if (!staff) throw new ActionError(403, `Only the staff of ${o.name} can pay its fee.`);
    items.push({ kind: 'school', id: orgId, name: o.name });
  }
  if (!items.length) throw new ActionError(409, 'There is nothing to pay for.');
  const { countryCode } = await placeOf(svc, 'profiles', userId);
  const token = signFeeToken({ v: 1, exp: Math.floor((deps.now ?? new Date()).getTime() / 1000) + 7 * 86_400, by: userId, country: countryCode, items, back: `${appUrl()}/` });
  return { url: `${baseUrl()}/pay/chabuka/${token}` };
}

/** A competition the team is in that runs past the day its fee ends, the latest if several. */
async function endsAfter(svc: SupabaseClient, teamId: string, until: string): Promise<{ name: string; endsOn: string } | null> {
  const { data: entries } = await svc.from('competition_entries').select('competition_id').eq('team_id', teamId).eq('status', 'approved');
  const ids = ((entries ?? []) as { competition_id: string }[]).map((e) => e.competition_id);
  if (!ids.length) return null;
  const { data } = await svc.from('competitions').select('name,ends_on,status').in('id', ids).gt('ends_on', until);
  const later = ((data ?? []) as { name: string; ends_on: string; status: string }[]).filter((c) => c.status !== 'completed' && c.status !== 'cancelled').sort((a, b) => b.ends_on.localeCompare(a.ends_on))[0];
  return later ? { name: later.name, endsOn: later.ends_on } : null;
}

/** The yearly price shown before someone sets up a team or school. Nothing while there is no fee. */
export async function feeQuote(svc: SupabaseClient, userId: string, kind: FeeItem['kind'], deps: Deps = {}) {
  if (!feesFrom()) return { on: false as const };
  const { countryCode } = await placeOf(svc, 'profiles', userId);
  return { on: true as const, trialDays: FEE_TRIAL_DAYS, price: await feePrice(userId, kind, countryCode, deps) };
}

export interface FeeReceipt { reference: string; names: string; amount: number; currency: string; paidAt: string; coversTo: string | null }

/** What this person has paid in yearly fees for these teams or this school. */
async function receiptsFor(svc: SupabaseClient, userId: string, ids: Set<string>): Promise<FeeReceipt[]> {
  const { data } = await svc.from('fee_payments').select('reference,items,amount,currency,status,periods,created_at').eq('payer_user_id', userId).order('created_at', { ascending: false }).limit(50);
  return ((data ?? []) as { reference: string; items: { id: string; name: string }[]; amount: number | string; currency: string; status: string; periods: { to?: string }[] | null; created_at: string }[])
    .filter((p) => p.status === 'paid' && p.items.some((i) => ids.has(i.id)))
    .slice(0, 5)
    .map((p) => ({ reference: p.reference, names: p.items.map((i) => i.name).join(', '), amount: Number(p.amount), currency: p.currency, paidAt: p.created_at, coversTo: p.periods?.[0]?.to ?? null }));
}

/** The standing of teams (and a school) the person can pay for. Others are left out. */
export async function feeStatus(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ teamIds: z.array(z.string().uuid()).max(100).default([]), orgId: z.string().uuid().optional() }).parse(raw);
  const on = !!feesFrom();
  if (!on) return { on, teams: [] as ListedFee[], school: null, receipts: [] as FeeReceipt[] };
  const teams: ListedFee[] = [];
  const { countryCode } = await placeOf(svc, 'profiles', userId);
  for (const fee of (await teamFees(svc, input.teamIds, deps)).values()) {
    if (!(await mayPayFor(svc, userId, fee.teamId))) continue;
    const outlasts = fee.state === 'paid' && fee.until ? await endsAfter(svc, fee.teamId, fee.until) : null;
    const price = fee.state === 'free' || fee.state === 'off' ? null : await feePrice(userId, fee.schoolId ? 'school' : 'team', countryCode, deps);
    teams.push({ ...fee, ...(outlasts ? { outlasts } : {}), price });
  }
  let school: (FeeStanding & { orgId: string; name: string; price?: FeePrice | null }) | null = null;
  if (input.orgId) {
    const [{ data: org }, { data: staff }, { data: account }] = await Promise.all([
      svc.from('organisations').select('name,kind,created_at').eq('id', input.orgId).maybeSingle(),
      svc.from('org_staff').select('role').eq('org_id', input.orgId).eq('user_id', userId).maybeSingle(),
      svc.from('fee_accounts').select('paid_until').eq('org_id', input.orgId).maybeSingle(),
    ]);
    const o = org as { name: string; kind: string; created_at: string } | null;
    const paidUntil = (account as { paid_until: string | null } | null)?.paid_until ?? null;
    if (o && paysAsOne(o.kind) && staff) school = { orgId: input.orgId, name: o.name, ...feeStanding({ createdAt: o.created_at, claimed: true, paidUntil }, today(deps), feesFrom()), price: await feePrice(userId, 'school', countryCode, deps) };
  }
  const receipts = await receiptsFor(svc, userId, new Set([...teams.map((t) => t.teamId), ...teams.flatMap((t) => (t.schoolId ? [t.schoolId] : [])), ...(school ? [school.orgId] : [])]));
  return { on, teams, school, receipts };
}

// --- WaitApp's messages -----------------------------------------------------------------------------------------

const paidSchema = z.object({
  reference: z.string().min(1).max(100),
  payer: z.string().uuid().nullable().optional(),
  items: z.array(z.object({ kind: z.enum(['team', 'school']), id: z.string().uuid(), name: z.string().max(200) })).min(1).max(40),
  amount: z.number().nonnegative(),
  currency: z.string().length(3),
});

export async function applyFeePaid(svc: SupabaseClient, raw: unknown, deps: Deps = {}) {
  const input = paidSchema.parse(raw);
  const { data, error } = await svc.rpc('apply_fee_payment', { p_reference: input.reference, p_payer: input.payer ?? null, p_items: input.items, p_amount: input.amount, p_currency: input.currency, p_today: today(deps) });
  if (error) throw new ActionError(500, 'Could not record the fee payment.');
  const out = data as { duplicate: boolean; periods: { to: string }[] };
  if (out.duplicate) return { handled: true };
  const people = new Set<string>(input.payer ? [input.payer] : []);
  for (const item of input.items) for (const id of await peopleFor(svc, item.kind, item.id)) people.add(id);
  await notifyUsers([...people], 'fee_paid', { title: input.items.map((i) => i.name).join(', ').slice(0, 200), until: out.periods[0]?.to ?? null, ...(input.items.length === 1 && input.items[0]!.kind === 'team' ? { teamId: input.items[0]!.id } : {}) });
  return { handled: true };
}

export async function applyFeeRefunded(svc: SupabaseClient, raw: unknown) {
  const { reference } = z.object({ reference: z.string().min(1).max(100) }).parse(raw);
  const { data, error } = await svc.rpc('refund_fee_payment', { p_reference: reference });
  if (error) throw new ActionError(500, 'Could not record the refund.');
  return { handled: data === true };
}

async function peopleFor(svc: SupabaseClient, kind: 'team' | 'school', id: string): Promise<string[]> {
  const { data } =
    kind === 'team'
      ? await svc.from('team_members').select('user_id').eq('team_id', id).in('role', ['owner', 'captain'])
      : await svc.from('org_staff').select('user_id').eq('org_id', id).in('role', ['director', 'admin']);
  return ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
}

// --- who has paid (Chabuka admin) -----------------------------------------------------------------------------

/** League by league: how many teams are unclaimed, paid, still free or due, so the gap is visible. */
export async function feeReport(svc: SupabaseClient, userId: string, deps: Deps = {}) {
  if (!(await isPlatformAdmin(svc, userId))) throw new ActionError(403, 'Chabuka admins only.');
  const { data: comps } = await svc.from('competitions').select('id,league_id,status').not('league_id', 'is', null).in('status', ['registration', 'live']);
  const running = (comps ?? []) as { id: string; league_id: string }[];
  if (!running.length) return { on: !!feesFrom(), leagues: [] };
  const [{ data: entries }, { data: leagues }] = await Promise.all([
    svc.from('competition_entries').select('competition_id,team_id,status').in('competition_id', running.map((c) => c.id)).eq('status', 'approved'),
    svc.from('leagues').select('id,name').in('id', running.map((c) => c.league_id)),
  ]);
  const rows = (entries ?? []) as { competition_id: string; team_id: string }[];
  const fees = await teamFees(svc, rows.map((r) => r.team_id), deps);
  const leagueOf = new Map(running.map((c) => [c.id, c.league_id]));
  return {
    on: !!feesFrom(),
    leagues: ((leagues ?? []) as { id: string; name: string }[]).map((l) => {
      const mine = [...new Set(rows.filter((r) => leagueOf.get(r.competition_id) === l.id).map((r) => r.team_id))].map((t) => fees.get(t)).filter((f): f is TeamFee => !!f);
      const count = (...states: string[]) => mine.filter((f) => states.includes(f.state)).length;
      return { id: l.id, name: l.name, teams: mine.length, paid: count('paid', 'grace'), free: count('free', 'trial', 'off'), unclaimed: count('unclaimed'), due: count('listed') };
    }),
  };
}

// --- reminders --------------------------------------------------------------------------------------------------

/** Daily: 30 days before, 7 days before and on the day. Each is sent once. */
export async function runFeeReminders(svc: SupabaseClient, deps: Deps = {}) {
  if (!feesFrom()) return { sent: 0 };
  let sent = 0;
  for (const days of FEE_REMINDER_DAYS) {
    const date = addDays(today(deps), days);
    const { data } = await svc.from('fee_accounts').select('id,team_id,org_id,paid_until').eq('paid_until', date);
    for (const a of (data ?? []) as { id: string; team_id: string | null; org_id: string | null; paid_until: string }[]) {
      const { error } = await svc.from('fee_reminders').insert({ account_id: a.id, paid_until: a.paid_until, days_before: days });
      if (error) continue; // already sent
      const kind = a.team_id ? 'team' : 'school';
      const owner = (a.team_id ?? a.org_id)!;
      const { data: named } = await svc.from(a.team_id ? 'teams' : 'organisations').select('name').eq('id', owner).maybeSingle();
      await notifyUsers(await peopleFor(svc, kind, owner), 'fee_due', { title: (named as { name?: string } | null)?.name ?? '', until: a.paid_until, days, ...(a.team_id ? { teamId: a.team_id } : { orgId: a.org_id }) });
      sent += 1;
    }
  }
  return { sent: sent + (await remindFreePeriods(svc, deps)) };
}

/** A week before and on the last day of a free 30 days, so nobody finds out by being locked out. */
const FREE_REMINDER_DAYS = [7, 0];

async function remindFreePeriods(svc: SupabaseClient, deps: Deps): Promise<number> {
  const startsOn = feesFrom();
  const now = today(deps);
  if (!startsOn || now < startsOn) return 0;
  let sent = 0;
  for (const days of FREE_REMINDER_DAYS) {
    const end = addDays(now, days);
    // A free period ending that day began 30 days before it: when the team was made or claimed, or when fees began.
    const from = addDays(end, -FEE_TRIAL_DAYS);
    if (from < startsOn) continue;
    const next = addDays(from, 1);
    const everyone = from === startsOn;

    const teamQueries = everyone
      ? [svc.from('teams').select('id').lt('created_at', next).limit(10000)]
      : [
          svc.from('teams').select('id').gte('created_at', from).lt('created_at', next),
          svc.from('teams').select('id').gte('claimed_at', from).lt('claimed_at', next),
        ];
    const ids = [...new Set((await Promise.all(teamQueries)).flatMap((r) => ((r.data ?? []) as { id: string }[]).map((t) => t.id)))];
    for (let i = 0; i < ids.length; i += 100) {
      for (const fee of (await teamFees(svc, ids.slice(i, i + 100), deps)).values()) {
        // A school's teams are reminded once, through the school.
        if (fee.state !== 'trial' || fee.until !== end || fee.schoolId) continue;
        if (await sendFreeReminder(svc, 'team', fee.teamId, fee.name, end, days)) sent += 1;
      }
    }

    const base = svc.from('organisations').select('id,name,created_at').in('kind', PAYS_AS_ONE).lt('created_at', next);
    const { data: schools } = await (everyone ? base : base.gte('created_at', from));
    for (const o of (schools ?? []) as { id: string; name: string; created_at: string }[]) {
      const { data: account } = await svc.from('fee_accounts').select('paid_until').eq('org_id', o.id).maybeSingle();
      const paidUntil = (account as { paid_until: string | null } | null)?.paid_until ?? null;
      const fee = feeStanding({ createdAt: o.created_at, claimed: true, paidUntil }, now, startsOn);
      if (fee.state !== 'trial' || fee.until !== end) continue;
      if (await sendFreeReminder(svc, 'school', o.id, o.name, end, days)) sent += 1;
    }
  }
  return sent;
}

/** Once per free period and day. The account row is made empty here: nothing has been paid. */
async function sendFreeReminder(svc: SupabaseClient, kind: 'team' | 'school', id: string, name: string, end: string, days: number): Promise<boolean> {
  const column = kind === 'team' ? 'team_id' : 'org_id';
  await svc.from('fee_accounts').insert(kind === 'team' ? { team_id: id } : { org_id: id }); // fails harmlessly when there is one
  const { data: account } = await svc.from('fee_accounts').select('id').eq(column, id).maybeSingle();
  if (!account) return false;
  const { error } = await svc.from('fee_reminders').insert({ account_id: (account as { id: string }).id, paid_until: end, days_before: days });
  if (error) return false; // already sent
  await notifyUsers(await peopleFor(svc, kind, id), 'fee_due', { title: name, until: end, days, free: true, ...(kind === 'team' ? { teamId: id } : { orgId: id }) });
  return true;
}
