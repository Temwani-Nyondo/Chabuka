import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { SPONSOR_TIERS } from '@chabuka/shared';
import { ActionError, notifyUsers } from './actions.js';
import { change, commit } from './lifecycle.js';
import { notes } from './notes.js';
import { putOnSale, requireCompetitionAdmin, saleDate } from './billing.js';
import { liveUrl, requireLive } from './sales.js';

// Sponsorship (Chabuka for Organisations, phase 4). The organiser offers packages; a company picks one on the public
// event page and pays on WaitApp (ref "sponsor:<orderId>") or by another route the organiser confirms (a bank transfer
// against an invoice). Once paid, the sponsor's logo goes up in the tier bought. Contacts stay with the organiser.

type Deps = { now?: Date; fetch?: typeof fetch };
type Comp = { id: string; name: string; kind: string; status: string; organiser_id: string; season_id: string | null; org_id: string | null; circle_id?: string | null; starts_on: string | null; ends_on?: string | null; area: string | null; location: string | null; banner_url: string | null; visibility: string | null; sponsor_sale_id: string | null; sponsor_checkout_url: string | null; sponsor_event_id: string | null };
type Pkg = { id: string; competition_id: string; tier: string; name: string; price: number | string; benefits: string | null; slots: number; waitapp_tier_id: string | null; sort: number; active: boolean };

export const sponsorRef = (orderId: string) => `sponsor:${orderId}`;

async function loadComp(svc: SupabaseClient, id: string): Promise<Comp> {
  const { data } = await svc
    .from('competitions')
    .select('id,name,kind,status,organiser_id,season_id,org_id,circle_id,league_id,starts_on,area,location,banner_url,visibility,sponsor_sale_id,sponsor_checkout_url,sponsor_event_id,ends_on')
    .eq('id', id)
    .maybeSingle();
  if (!data) throw new ActionError(404, 'Competition not found.');
  return data as Comp;
}

async function packagesOf(svc: SupabaseClient, competitionId: string): Promise<Pkg[]> {
  const { data } = await svc.from('competition_sponsor_packages').select('*').eq('competition_id', competitionId);
  return ((data ?? []) as Pkg[]).sort((a, b) => SPONSOR_TIERS.indexOf(a.tier as never) - SPONSOR_TIERS.indexOf(b.tier as never) || a.sort - b.sort);
}

async function paidCount(svc: SupabaseClient, competitionId: string): Promise<Map<string, number>> {
  const { data } = await svc.from('competition_sponsor_orders').select('package_id,status').eq('competition_id', competitionId);
  const m = new Map<string, number>();
  for (const o of (data ?? []) as { package_id: string; status: string }[]) if (o.status === 'paid') m.set(o.package_id, (m.get(o.package_id) ?? 0) + 1);
  return m;
}

// --- organiser: packages ---------------------------------------------------------------------------------------------
const packageSchema = z.object({
  competitionId: z.string().uuid(),
  packageId: z.string().uuid().optional(),
  tier: z.enum(SPONSOR_TIERS),
  name: z.string().trim().min(1, 'Name the package.').max(60),
  price: z.number().positive('Set a price.').max(100_000_000),
  benefits: z.string().trim().max(600).optional(),
  slots: z.number().int().min(1).max(50).default(1),
});

export async function savePackage(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = packageSchema.parse(raw);
  const c = await loadComp(svc, input.competitionId);
  await requireCompetitionAdmin(svc, c, userId);
  const row = { tier: input.tier, name: input.name, price: input.price, benefits: input.benefits || null, slots: input.slots };
  if (input.packageId) {
    await svc.from('competition_sponsor_packages').update(row).eq('id', input.packageId).eq('competition_id', c.id);
    return { packageId: input.packageId };
  }
  const existing = await packagesOf(svc, c.id);
  if (existing.length >= 8) throw new ActionError(409, 'Up to eight packages.');
  const id = crypto.randomUUID();
  await svc.from('competition_sponsor_packages').insert({ id, competition_id: c.id, ...row, sort: existing.length, active: true });
  return { packageId: id };
}

export async function removePackage(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ competitionId: z.string().uuid(), packageId: z.string().uuid() }).parse(raw);
  const c = await loadComp(svc, input.competitionId);
  await requireCompetitionAdmin(svc, c, userId);
  // Keep a package someone has already ordered; just stop offering it.
  await svc.from('competition_sponsor_packages').update({ active: false }).eq('id', input.packageId).eq('competition_id', c.id);
  return { removed: true };
}

/** Puts the active packages on sale on WaitApp (one ticket type per package, as many as there are slots). */
export async function openSponsorSales(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const { competitionId } = z.object({ competitionId: z.string().uuid() }).parse(raw);
  const c = await loadComp(svc, competitionId);
  await requireCompetitionAdmin(svc, c, userId);
  const pkgs = (await packagesOf(svc, c.id)).filter((p) => p.active).slice(0, 6);
  if (!pkgs.length) throw new ActionError(400, 'Add a package first.');
  const saleId = c.sponsor_sale_id ?? crypto.randomUUID();
  const sale = await putOnSale(
    svc,
    userId,
    {
      id: saleId,
      kind: 'sponsor',
      seller: { orgId: c.org_id, circleId: c.circle_id, alreadyOnSale: !!c.sponsor_sale_id },
      title: `${c.name}: sponsorship`,
      date: saleDate(c.starts_on, deps.now ?? new Date()),
      lastDay: c.ends_on ?? c.starts_on,
      tiers: pkgs.map((p) => ({ name: p.name.slice(0, 60), price: Number(p.price), capacity: p.slots })),
      capacity: pkgs.reduce((n, p) => n + p.slots, 0),
      city: c.area,
      imageUrl: c.banner_url,
      listed: false,
    },
    deps,
  );
  // WaitApp returns its tier ids in the same order: keep them so a sponsor lands on the right package.
  for (let i = 0; i < pkgs.length; i++) {
    const tierId = sale.tiers?.[i]?.id ?? null;
    if (tierId) await svc.from('competition_sponsor_packages').update({ waitapp_tier_id: tierId }).eq('id', pkgs[i]!.id);
  }
  await svc.from('competitions').update({ sponsor_sale_id: saleId, sponsor_event_id: sale.eventId, sponsor_checkout_url: sale.checkoutUrl, sponsor_currency: sale.currency }).eq('id', c.id);
  return { checkoutUrl: sale.checkoutUrl, currency: sale.currency, status: sale.status };
}

// --- public: what is on offer, and a company's order -------------------------------------------------------------------
export async function publicPackages(svc: SupabaseClient, competitionId: string, c?: { sponsor_checkout_url?: unknown; sponsor_currency?: unknown; status?: unknown; sponsor_event_id?: unknown }) {
  if (!c?.sponsor_checkout_url || c.status === 'finished' || c.status === 'cancelled') return null;
  if (!(await liveUrl(svc, c.sponsor_event_id as string | null | undefined, String(c.sponsor_checkout_url)))) return null;
  const [pkgs, sold] = await Promise.all([packagesOf(svc, competitionId), paidCount(svc, competitionId)]);
  const list = pkgs
    .filter((p) => p.active)
    .map((p) => ({ id: p.id, tier: p.tier, name: p.name, price: Number(p.price), benefits: p.benefits, left: Math.max(0, p.slots - (sold.get(p.id) ?? 0)) }));
  return list.length ? { currency: typeof c.sponsor_currency === 'string' ? c.sponsor_currency : null, packages: list } : null;
}

const orderSchema = z.object({
  competitionId: z.string().uuid(),
  packageId: z.string().uuid(),
  company: z.string().trim().min(2, 'Add the company name.').max(120),
  logoUrl: z.string().url().max(500).optional(),
  website: z.string().url('Enter the full web address, starting with https://').max(300).optional(),
  contactName: z.string().trim().min(2, 'Add a contact name.').max(80),
  contactEmail: z.string().trim().email('Add a contact email.').max(160),
  contactPhone: z.string().trim().max(30).optional(),
});

/** A company asks to sponsor: an order is held for them and they get a WaitApp link to pay. */
export async function requestSponsorship(svc: SupabaseClient, raw: unknown) {
  const input = orderSchema.parse(raw);
  const c = await loadComp(svc, input.competitionId);
  if (c.visibility === 'private' || !c.sponsor_checkout_url || c.status === 'finished' || c.status === 'cancelled') throw new ActionError(409, 'This event is not taking sponsors.');
  await requireLive(svc, c.sponsor_event_id);
  const pkg = (await packagesOf(svc, c.id)).find((p) => p.id === input.packageId && p.active);
  if (!pkg) throw new ActionError(404, 'That package is no longer offered.');
  if (((await paidCount(svc, c.id)).get(pkg.id) ?? 0) >= pkg.slots) throw new ActionError(409, 'That package is taken.');
  const { data: open } = await svc.from('competition_sponsor_orders').select('id,status,contact_email').eq('competition_id', c.id);
  const pendingFromThem = ((open ?? []) as { status: string; contact_email: string }[]).filter((o) => o.status === 'pending' && o.contact_email === input.contactEmail.toLowerCase());
  if (pendingFromThem.length >= 3) throw new ActionError(429, 'You already have orders waiting. Pay one of those, or ask the organiser.');
  const id = crypto.randomUUID();
  await svc.from('competition_sponsor_orders').insert({
    id,
    competition_id: c.id,
    package_id: pkg.id,
    company: input.company,
    logo_url: input.logoUrl ?? null,
    website: input.website ?? null,
    contact_name: input.contactName,
    contact_email: input.contactEmail.toLowerCase(),
    contact_phone: input.contactPhone ?? null,
    status: 'pending',
  });
  try {
    await notifyUsers([c.organiser_id], 'sponsor_requested', { competitionId: c.id, name: c.name, company: input.company, package: pkg.name });
  } catch {
    // best effort
  }
  const url = new URL(c.sponsor_checkout_url);
  url.searchParams.set('cref', sponsorRef(id));
  url.searchParams.set('qty', '1');
  if (pkg.waitapp_tier_id) url.searchParams.set('tier', pkg.waitapp_tier_id);
  return { orderId: id, payUrl: url.toString() };
}

// --- paid: on WaitApp, or confirmed by the organiser ---------------------------------------------------------------
async function publish(svc: SupabaseClient, orderId: string, via: 'waitapp' | 'offline', pay: { paymentId?: string; amount?: number | null; currency?: string | null }) {
  return change(async () => {
  const { data } = await svc.from('competition_sponsor_orders').select('*').eq('id', orderId).maybeSingle();
  const o = data as { id: string; competition_id: string; package_id: string; company: string; logo_url: string | null; website: string | null; status: string; sponsor_id: string | null } | null;
  if (!o) throw new ActionError(404, 'Order not found.');
  if (o.status === 'paid') return { handled: true as const };
  const { data: p } = await svc.from('competition_sponsor_packages').select('tier').eq('id', o.package_id).maybeSingle();
  const tier = (p as { tier?: string } | null)?.tier ?? 'supporter';
  const { data: existing } = await svc.from('competition_sponsors').select('id').eq('competition_id', o.competition_id);
  const { data: comp } = await svc.from('competitions').select('organiser_id,name').eq('id', o.competition_id).maybeSingle();
  const cc = comp as { organiser_id: string; name: string } | null;
  const sponsorId = crypto.randomUUID();
  const at = new Date().toISOString();
  // The logo goes up and the order is marked paid together.
  await commit(svc, {
    event: {
      entity: 'competitions',
      entity_id: o.competition_id,
      type: 'sponsor_paid',
      data: { orderId: o.id, ...notes(null, [cc && { to: [cc.organiser_id], type: 'sponsor_paid', payload: { competitionId: o.competition_id, name: cc.name, company: o.company } }]) },
    },
    writes: [
      {
        op: 'update',
        table: 'competition_sponsor_orders',
        where: { id: o.id, status: o.status },
        set: { status: 'paid', paid_via: via, payment_id: pay.paymentId ?? null, amount: pay.amount ?? null, currency: pay.currency ?? null, sponsor_id: sponsorId, paid_at: at },
        expect: 1,
      },
      { op: 'insert', table: 'competition_sponsors', row: { id: sponsorId, competition_id: o.competition_id, name: o.company, logo_url: o.logo_url, url: o.website, tier, sort: ((existing ?? []) as unknown[]).length, created_at: at } },
    ],
  });
  return { handled: true as const };
  });
}

/** The logo comes down and the order is closed together. */
async function takeDown(svc: SupabaseClient, competitionId: string, o: { id: string; status: string; sponsor_id: string | null }, actorId: string | null) {
  if (o.status === 'cancelled') return;
  await commit(svc, {
    event: { entity: 'competitions', entity_id: competitionId, type: 'sponsor_cancelled', actor_id: actorId, data: { orderId: o.id } },
    writes: [
      { op: 'update', table: 'competition_sponsor_orders', where: { id: o.id, status: o.status }, set: { status: 'cancelled', sponsor_id: null }, expect: 1 },
      ...(o.sponsor_id ? [{ op: 'delete' as const, table: 'competition_sponsors', where: { id: o.sponsor_id } }] : []),
    ],
  });
}

/** WaitApp says a sponsorship was paid (ref "sponsor:<orderId>"). The order must belong to that WaitApp event. */
export async function confirmSponsorFromTicket(svc: SupabaseClient, d: { eventId: string; paymentId: string; ref: string; amount?: number | null; currency?: string | null }) {
  const orderId = d.ref.slice('sponsor:'.length);
  const { data } = await svc.from('competition_sponsor_orders').select('competition_id').eq('id', orderId).maybeSingle();
  const o = data as { competition_id: string } | null;
  if (!o) throw new ActionError(404, 'Order not found.');
  const { data: c } = await svc.from('competitions').select('sponsor_event_id').eq('id', o.competition_id).maybeSingle();
  if ((c as { sponsor_event_id?: string } | null)?.sponsor_event_id !== d.eventId) throw new ActionError(409, 'That payment is for another event.');
  return publish(svc, orderId, 'waitapp', d);
}

export async function sponsorEventFor(svc: SupabaseClient, eventId: string): Promise<string | null> {
  const { data } = await svc.from('competitions').select('id').eq('sponsor_event_id', eventId).maybeSingle();
  return (data as { id?: string } | null)?.id ?? null;
}

/** A refunded sponsorship comes down again. */
export async function sponsorTicketsRefunded(svc: SupabaseClient, competitionId: string, paymentIds: string[]) {
  const { data } = await svc.from('competition_sponsor_orders').select('id,payment_id,sponsor_id,status').eq('competition_id', competitionId);
  for (const o of (data ?? []) as { id: string; payment_id: string | null; sponsor_id: string | null; status: string }[]) {
    if (o.status === 'paid' && o.payment_id && paymentIds.includes(o.payment_id)) {
      await takeDown(svc, competitionId, o, null);
    }
  }
  return { handled: true as const };
}

/** The organiser confirms a sponsorship paid another way (a bank transfer), or cancels an order. */
export async function decideOrder(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ competitionId: z.string().uuid(), orderId: z.string().uuid(), decision: z.enum(['paid', 'cancel']), amount: z.number().positive().optional() }).parse(raw);
  const c = await loadComp(svc, input.competitionId);
  await requireCompetitionAdmin(svc, c, userId);
  const { data } = await svc.from('competition_sponsor_orders').select('id,competition_id,status,sponsor_id').eq('id', input.orderId).maybeSingle();
  const o = data as { id: string; competition_id: string; status: string; sponsor_id: string | null } | null;
  if (!o || o.competition_id !== c.id) throw new ActionError(404, 'Order not found.');
  if (input.decision === 'paid') return publish(svc, o.id, 'offline', { amount: input.amount ?? null });
  await takeDown(svc, c.id, o, userId);
  return { handled: true as const };
}

/** The organiser's sponsorship screen: packages with what is sold, and every order with its contact. */
export async function sponsorshipView(svc: SupabaseClient, userId: string, competitionId: string) {
  const c = await loadComp(svc, competitionId);
  await requireCompetitionAdmin(svc, c, userId);
  const [pkgs, sold, { data: orders }] = await Promise.all([
    packagesOf(svc, c.id),
    paidCount(svc, c.id),
    svc.from('competition_sponsor_orders').select('*').eq('competition_id', c.id),
  ]);
  const { data: cur } = await svc.from('competitions').select('sponsor_currency').eq('id', c.id).maybeSingle();
  return {
    onSale: !!c.sponsor_checkout_url,
    currency: (cur as { sponsor_currency?: string | null } | null)?.sponsor_currency ?? null,
    packages: pkgs.filter((p) => p.active).map((p) => ({ id: p.id, tier: p.tier, name: p.name, price: Number(p.price), benefits: p.benefits, slots: p.slots, sold: sold.get(p.id) ?? 0 })),
    orders: ((orders ?? []) as Record<string, unknown>[])
      .sort((a, b) => String(b['created_at']).localeCompare(String(a['created_at'])))
      .map((o) => ({
        id: String(o['id']),
        packageId: String(o['package_id']),
        company: String(o['company']),
        contactName: String(o['contact_name']),
        contactEmail: String(o['contact_email']),
        contactPhone: (o['contact_phone'] as string | null) ?? null,
        status: String(o['status']),
        paidVia: (o['paid_via'] as string | null) ?? null,
        amount: o['amount'] != null ? Number(o['amount']) : null,
        createdAt: String(o['created_at']),
      })),
    raised: ((orders ?? []) as { status: string; amount: number | string | null; package_id: string }[])
      .filter((o) => o.status === 'paid')
      .reduce((n, o) => n + (o.amount != null ? Number(o.amount) : Number(pkgs.find((p) => p.id === o.package_id)?.price ?? 0)), 0),
  };
}
