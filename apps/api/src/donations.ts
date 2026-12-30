import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError } from './actions.js';
import { putOnSale, requireCompetitionAdmin, saleDate } from './billing.js';
import { liveUrl } from './sales.js';

// Fundraising for a cause (Chabuka for Organisations, phase 3). Only an event hosted by an organisation whose charity
// registration a Chabuka admin has verified can take donations. Gifts are paid on WaitApp (the giver chooses the amount;
// WaitApp pays the organisation) and Chabuka adds them up toward the event's goal. A gift made from a team's link
// ("give:<teamId>") counts for that team on the fundraising leaderboard.

type Deps = { now?: Date; fetch?: typeof fetch };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The WaitApp reference that credits a gift to a team: one colon, letters, digits and dashes (WaitApp's rule). */
export const giveRef = (teamId: string) => `give:${teamId}`;

export async function openDonations(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z
    .object({
      competitionId: z.string().uuid(),
      goal: z.number().positive().max(100_000_000).nullable().optional(),
      min: z.number().min(1).max(1_000_000).default(20),
      suggested: z.array(z.number().min(1).max(1_000_000)).max(4).default([]),
    })
    .parse(raw);
  const { data } = await svc
    .from('competitions')
    .select('id,name,kind,status,organiser_id,season_id,org_id,circle_id,league_id,starts_on,area,location,visibility,banner_url,cause_name,donation_sale_id,ends_on')
    .eq('id', input.competitionId)
    .maybeSingle();
  const c = data as {
    id: string; name: string; kind: string; status: string; organiser_id: string; season_id: string | null; org_id: string | null; circle_id?: string | null;
    starts_on: string | null; ends_on?: string | null; area: string | null; location: string | null; visibility: string | null; banner_url: string | null;
    cause_name: string | null; donation_sale_id: string | null;
  } | null;
  if (!c) throw new ActionError(404, 'Competition not found.');
  if (c.status === 'finished' || c.status === 'cancelled') throw new ActionError(409, 'This event is over.');
  await requireCompetitionAdmin(svc, c, userId);
  if (!c.org_id) throw new ActionError(403, 'Donations are for events hosted by a registered charity. Create the event as your organisation.');
  const { data: org } = await svc.from('organisations').select('charity_status').eq('id', c.org_id).maybeSingle();
  if ((org as { charity_status?: string } | null)?.charity_status !== 'verified') {
    throw new ActionError(403, 'Donations open once Chabuka has verified your charity registration. Send it from your organisation page.');
  }
  const suggested = [...new Set(input.suggested.filter((n) => n >= input.min))].sort((a, b) => a - b);
  const saleId = c.donation_sale_id ?? crypto.randomUUID();
  const sale = await putOnSale(
    svc,
    userId,
    {
      id: saleId,
      kind: 'donation',
      seller: { orgId: c.org_id, circleId: c.circle_id, alreadyOnSale: !!c.donation_sale_id },
      title: `${c.cause_name ? `${c.cause_name}: ` : ''}${c.name}`.slice(0, 120),
      date: saleDate(c.starts_on, deps.now ?? new Date()),
      lastDay: c.ends_on ?? c.starts_on,
      tiers: [{ name: 'Donation', price: input.min, donation: { min: input.min, ...(suggested.length ? { suggested } : {}) } }],
      capacity: 100000,
      city: c.area,
      venue: c.location,
      imageUrl: c.banner_url,
      listed: c.visibility !== 'private',
      category: 'charity_community',
      subcategory: 'fundraiser',
    },
    deps,
  );
  await svc
    .from('competitions')
    .update({
      donation_sale_id: saleId,
      donation_event_id: sale.eventId,
      donation_checkout_url: sale.checkoutUrl,
      donation_currency: sale.currency,
      donation_min: input.min,
      donation_suggested: suggested,
      ...(input.goal !== undefined ? { fundraising_goal: input.goal } : {}),
    })
    .eq('id', c.id);
  return { eventId: sale.eventId, checkoutUrl: sale.checkoutUrl, currency: sale.currency, status: sale.status };
}

/** For the webhook: the competition this WaitApp event takes donations for, if any. */
export async function donationEventFor(svc: SupabaseClient, eventId: string): Promise<string | null> {
  const { data } = await svc.from('competitions').select('id').eq('donation_event_id', eventId).maybeSingle();
  return (data as { id?: string } | null)?.id ?? null;
}

export async function recordDonation(
  svc: SupabaseClient,
  competitionId: string,
  d: { paymentId: string; ticketIds: string[]; amount: number | null; currency: string | null; ref: string | null },
): Promise<{ handled: true }> {
  if (!d.amount || d.amount <= 0) return { handled: true };
  // A gift from a team's link counts for that team, if the team is in this event.
  let teamId: string | null = null;
  const fromRef = d.ref?.startsWith('give:') ? d.ref.slice(5) : null;
  if (fromRef && UUID.test(fromRef)) {
    const { data } = await svc.from('competition_entries').select('team_id').eq('competition_id', competitionId).eq('team_id', fromRef).maybeSingle();
    if (data) teamId = fromRef;
  }
  const { error } = await svc
    .from('competition_donations')
    .upsert({ payment_id: d.paymentId, competition_id: competitionId, team_id: teamId, amount: d.amount, currency: d.currency, ticket_ids: d.ticketIds }, { onConflict: 'payment_id', ignoreDuplicates: true });
  if (error) throw new ActionError(500, 'Could not record the donation.');
  return { handled: true };
}

export async function donationsRefunded(svc: SupabaseClient, competitionId: string, ticketIds: string[]): Promise<{ handled: true }> {
  const { data } = await svc.from('competition_donations').select('payment_id,ticket_ids').eq('competition_id', competitionId);
  const hit = ((data ?? []) as { payment_id: string; ticket_ids: string[] }[]).filter((r) => (r.ticket_ids ?? []).some((t) => ticketIds.includes(t)));
  for (const r of hit) await svc.from('competition_donations').update({ refunded: true }).eq('payment_id', r.payment_id);
  return { handled: true };
}

/** Total raised, the goal, the number of gifts and the team leaderboard. Never who gave. */
export async function fundraisingSummary(svc: SupabaseClient, competitionId: string) {
  const { data: c } = await svc
    .from('competitions')
    .select('fundraising_goal,donation_checkout_url,donation_currency,donation_min,donation_suggested,status,donation_event_id')
    .eq('id', competitionId)
    .maybeSingle();
  const comp = c as { fundraising_goal: number | string | null; donation_checkout_url: string | null; donation_currency: string | null; donation_min: number | string | null; donation_suggested: number[] | null; status: string; donation_event_id?: string | null } | null;
  if (!comp?.donation_checkout_url) return null;
  const url = await liveUrl(svc, comp.donation_event_id, comp.donation_checkout_url);
  const { data } = await svc.from('competition_donations').select('amount,team_id,refunded').eq('competition_id', competitionId);
  const gifts = ((data ?? []) as { amount: number | string; team_id: string | null; refunded: boolean }[]).filter((g) => !g.refunded);
  const raised = Math.round(gifts.reduce((n, g) => n + Number(g.amount), 0) * 100) / 100;
  const byTeam = new Map<string, number>();
  for (const g of gifts) if (g.team_id) byTeam.set(g.team_id, (byTeam.get(g.team_id) ?? 0) + Number(g.amount));
  const teamIds = [...byTeam.keys()];
  const { data: teams } = teamIds.length ? await svc.from('teams').select('id,name').in('id', teamIds) : { data: [] };
  const name = new Map(((teams ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
  return {
    open: comp.status !== 'finished' && comp.status !== 'cancelled' && !!url,
    checkoutUrl: url,
    currency: comp.donation_currency,
    goal: comp.fundraising_goal != null ? Number(comp.fundraising_goal) : null,
    min: comp.donation_min != null ? Number(comp.donation_min) : null,
    suggested: comp.donation_suggested ?? [],
    raised,
    gifts: gifts.length,
    teams: [...byTeam.entries()]
      .map(([teamId, amount]) => ({ teamId, name: name.get(teamId) ?? 'Team', amount: Math.round(amount * 100) / 100 }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 10),
  };
}

/** A team's own giving link: gifts made from it count for the team. */
export function teamGiveLink(checkoutUrl: string, teamId: string): string {
  return `${checkoutUrl}${checkoutUrl.includes('?') ? '&' : '?'}cref=${encodeURIComponent(giveRef(teamId))}`;
}
