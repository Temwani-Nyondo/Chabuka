import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError } from './actions.js';
import { isEventAdmin } from './competitions.js';
import { requestSpace } from './venueBooking.js';

// Venues in the event (Chabuka for Organisations, phase 6): book the venue's pitches or courts for every day of the
// event in one go. Each booking goes through the venue's normal rules (hours, closures, what is already taken, the
// venue's own approval, and WaitApp payment for a linked venue) and remembers the event it is for.

type Deps = { now?: Date; fetch?: typeof fetch };
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export async function bookEventVenue(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z
    .object({
      competitionId: z.string().uuid(),
      venueId: z.string().uuid(),
      spaceIds: z.array(z.string().min(1).max(80)).min(1, 'Pick at least one space.').max(6),
      dates: z.array(ymd).min(1, 'Pick the day.').max(5, 'Up to five days at a time.'),
      startTime: z.string().regex(/^\d{2}:\d{2}$/),
      hours: z.number().int().min(1).max(8),
      name: z.string().trim().min(2).max(80).optional(),
      phone: z.string().trim().min(6).max(30).optional(),
      note: z.string().trim().max(300).optional(),
    })
    .parse(raw);
  const { data } = await svc.from('competitions').select('id,name,organiser_id,org_id,league_id,venue_id').eq('id', input.competitionId).maybeSingle();
  const c = data as { id: string; name: string; organiser_id: string; org_id: string | null; venue_id: string | null } | null;
  if (!c) throw new ActionError(404, 'Competition not found.');
  if (!(await isEventAdmin(svc, c, userId))) throw new ActionError(403, 'Only the event organisers can book the venue for it.');

  const results: { spaceId: string; date: string; state: 'booked' | 'taken' | 'failed'; status?: string; checkoutUrl?: string | null; reason?: string }[] = [];
  for (const date of [...new Set(input.dates)].sort()) {
    for (const spaceId of [...new Set(input.spaceIds)]) {
      try {
        const r = (await requestSpace(
          svc,
          userId,
          {
            venueId: input.venueId,
            spaceId,
            date,
            startTime: input.startTime,
            hours: input.hours,
            weeks: 1,
            competitionId: c.id,
            note: input.note ?? `For ${c.name}`.slice(0, 300),
            ...(input.name ? { name: input.name } : {}),
            ...(input.phone ? { phone: input.phone } : {}),
          },
          deps,
        )) as { made?: { status: string; checkoutUrl: string | null }[] };
        const made = r.made?.[0];
        results.push({ spaceId, date, state: made ? 'booked' : 'failed', status: made?.status, checkoutUrl: made?.checkoutUrl ?? null });
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Could not book it.';
        results.push({ spaceId, date, state: e instanceof ActionError && e.status === 409 ? 'taken' : 'failed', reason: msg });
      }
    }
  }
  // The venue becomes the event's venue, if it had none.
  if (!c.venue_id && results.some((r) => r.state === 'booked')) await svc.from('competitions').update({ venue_id: input.venueId }).eq('id', c.id);
  return { results, booked: results.filter((r) => r.state === 'booked').length };
}

/** The bookings made for an event, from both kinds of venue, for its organisers. */
export async function eventVenueBookings(svc: SupabaseClient, userId: string, competitionId: string) {
  const { data } = await svc.from('competitions').select('organiser_id,org_id,league_id').eq('id', competitionId).maybeSingle();
  if (!data) throw new ActionError(404, 'Competition not found.');
  if (!(await isEventAdmin(svc, data as { organiser_id: string; org_id: string | null }, userId))) throw new ActionError(403, 'Only the event organisers can see this.');
  const [{ data: native }, { data: linked }] = await Promise.all([
    svc.from('bookings').select('id,venue_id,space_id,starts_at,ends_at,status').eq('competition_id', competitionId),
    svc.from('waitapp_bookings').select('id,venue_id,space_id,starts_at,ends_at,status,checkout_url').eq('competition_id', competitionId),
  ]);
  const rows = [
    ...((native ?? []) as { id: string; venue_id: string; space_id: string; starts_at: string; ends_at: string; status: string }[]).map((b) => ({ ...b, checkoutUrl: null as string | null })),
    ...((linked ?? []) as { id: string; venue_id: string; space_id: string; starts_at: string; ends_at: string; status: string; checkout_url?: string | null }[]).map((b) => ({ ...b, checkoutUrl: b.checkout_url ?? null })),
  ];
  return {
    bookings: rows
      .sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at)))
      .map((b) => ({ id: b.id, venueId: b.venue_id, spaceId: b.space_id, startsAt: b.starts_at, endsAt: b.ends_at, status: b.status, checkoutUrl: b.checkoutUrl })),
  };
}
