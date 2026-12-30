import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError } from './actions.js';
import { putOnSale, requireCompetitionAdmin, saleDate } from './billing.js';
import { liveUrl } from './sales.js';

// Spectator tickets for a tournament or league (Chabuka for Organisations, phase 2). The organiser sets one to four
// tiers (a day pass, the whole event, a free community ticket...). WaitApp sells them, checks them at the gate with its
// scanner and pays the organiser. Chabuka records each ticket so the organiser, and later the impact report, can count
// the crowd. A public event is also listed in WaitApp's Discover (a charity event under Charity & Community).

type Deps = { now?: Date; fetch?: typeof fetch };

const tiersSchema = z
  .array(
    z.object({
      name: z.string().trim().min(1, 'Name each ticket type.').max(60),
      price: z.number().min(0).max(1_000_000),
      capacity: z.number().int().min(1).max(100000).optional(),
    }),
  )
  .min(1, 'Add at least one ticket type.')
  .max(4, 'Up to four ticket types.');

export async function openSpectatorTickets(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ competitionId: z.string().uuid(), tiers: tiersSchema, capacity: z.number().int().min(1).max(100000).optional() }).parse(raw);
  const { data } = await svc
    .from('competitions')
    .select('id,name,kind,status,organiser_id,season_id,org_id,circle_id,league_id,starts_on,ends_on,area,location,category,visibility,banner_url,spectator_sale_id')
    .eq('id', input.competitionId)
    .maybeSingle();
  const c = data as {
    id: string; name: string; kind: string; status: string; organiser_id: string; season_id: string | null; org_id: string | null; circle_id?: string | null;
    starts_on: string | null; ends_on: string | null; area: string | null; location: string | null; category: string | null; visibility: string | null;
    banner_url: string | null; spectator_sale_id: string | null;
  } | null;
  if (!c) throw new ActionError(404, 'Competition not found.');
  if (c.kind !== 'tournament' && c.kind !== 'league') throw new ActionError(409, 'Spectator tickets are for tournaments and leagues.');
  if (c.status === 'finished' || c.status === 'cancelled') throw new ActionError(409, 'This event is over.');
  await requireCompetitionAdmin(svc, c, userId);

  // Its own WaitApp event, separate from team entry fees: WaitApp keeps one event per id we send.
  const saleId = c.spectator_sale_id ?? crypto.randomUUID();
  const capacity = input.capacity ?? Math.max(50, input.tiers.reduce((n, t) => n + (t.capacity ?? 0), 0) || 2000);
  const sale = await putOnSale(
    svc,
    userId,
    {
      id: saleId,
      kind: 'spectator',
      seller: { orgId: c.org_id, circleId: c.circle_id, alreadyOnSale: !!c.spectator_sale_id },
      title: `${c.name}: tickets`,
      date: saleDate(c.starts_on, deps.now ?? new Date()),
      lastDay: c.ends_on ?? c.starts_on,
      tiers: input.tiers,
      capacity,
      city: c.area,
      venue: c.location,
      imageUrl: c.banner_url,
      listed: c.visibility !== 'private',
      category: c.category === 'charity' ? 'charity_community' : 'sports',
      subcategory: c.category === 'charity' ? 'fundraiser' : undefined,
    },
    deps,
  );
  await svc
    .from('competitions')
    .update({
      spectator_sale_id: saleId,
      spectator_event_id: sale.eventId,
      spectator_checkout_url: sale.checkoutUrl,
      spectator_currency: sale.currency,
      spectator_tiers: input.tiers.map((t) => ({ name: t.name, price: t.price })),
    })
    .eq('id', c.id);
  return { eventId: sale.eventId, checkoutUrl: sale.checkoutUrl, currency: sale.currency, status: sale.status };
}

/** For the webhook: the competition whose spectator tickets this WaitApp event sells, if any. */
export async function spectatorEventFor(svc: SupabaseClient, eventId: string): Promise<string | null> {
  const { data } = await svc.from('competitions').select('id').eq('spectator_event_id', eventId).maybeSingle();
  return (data as { id?: string } | null)?.id ?? null;
}

export async function recordSpectatorTickets(
  svc: SupabaseClient,
  competitionId: string,
  t: { paymentId: string; ticketIds: string[]; tierName: string | null; buyerEmail: string },
): Promise<{ handled: true }> {
  if (t.ticketIds.length === 0) return { handled: true };
  const rows = t.ticketIds.map((ticketId) => ({
    ticket_id: ticketId,
    competition_id: competitionId,
    payment_id: t.paymentId,
    tier_name: t.tierName,
    buyer_email: t.buyerEmail.trim().toLowerCase(),
  }));
  const { error } = await svc.from('competition_tickets').upsert(rows, { onConflict: 'ticket_id', ignoreDuplicates: true });
  if (error) throw new ActionError(500, 'Could not record the tickets.');
  return { handled: true };
}

export async function spectatorTicketsStatus(svc: SupabaseClient, competitionId: string, ticketIds: string[], status: 'used' | 'refunded'): Promise<{ handled: true }> {
  // A refunded ticket stays refunded; a used one can still be refunded later.
  let ids = ticketIds;
  if (status === 'used') {
    const { data } = await svc.from('competition_tickets').select('ticket_id,status').eq('competition_id', competitionId).in('ticket_id', ticketIds);
    ids = ((data ?? []) as { ticket_id: string; status: string }[]).filter((r) => r.status !== 'refunded').map((r) => r.ticket_id);
  }
  if (ids.length) {
    // Said again at the moment of writing: a refund that lands in between still wins.
    const { error } = await svc.from('competition_tickets').update({ status, updated_at: new Date().toISOString() }).eq('competition_id', competitionId).in('ticket_id', ids).neq('status', 'refunded');
    if (error) throw new ActionError(500, 'Could not update the tickets.');
  }
  return { handled: true };
}

/** Sales and the crowd, for the organiser (and the impact report). No buyer details. */
export async function spectatorSummary(svc: SupabaseClient, competitionId: string) {
  const { data: c } = await svc.from('competitions').select('spectator_checkout_url,spectator_currency,spectator_tiers,spectator_event_id').eq('id', competitionId).maybeSingle();
  const comp = c as { spectator_checkout_url: string | null; spectator_currency: string | null; spectator_tiers: { name: string; price: number }[] | null; spectator_event_id?: string | null } | null;
  const url = await liveUrl(svc, comp?.spectator_event_id, comp?.spectator_checkout_url);
  const { data } = await svc.from('competition_tickets').select('tier_name,status').eq('competition_id', competitionId);
  const rows = (data ?? []) as { tier_name: string | null; status: string }[];
  const live = rows.filter((r) => r.status !== 'refunded');
  const byTier = new Map<string, number>();
  for (const r of live) byTier.set(r.tier_name ?? 'Ticket', (byTier.get(r.tier_name ?? 'Ticket') ?? 0) + 1);
  return {
    open: !!url,
    checkoutUrl: url,
    currency: comp?.spectator_currency ?? null,
    tiers: comp?.spectator_tiers ?? [],
    sold: live.length,
    checkedIn: rows.filter((r) => r.status === 'used').length,
    refunded: rows.length - live.length,
    byTier: [...byTier.entries()].map(([name, count]) => ({ name, count })),
  };
}
