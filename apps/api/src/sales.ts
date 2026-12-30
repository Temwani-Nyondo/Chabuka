// What Chabuka knows about a sale it has on WaitApp: whether buyers can pay yet, when selling ends, and closing it when
// the thing it sells is called off.
import { instantIn, isoIn } from '@chabuka/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ActionError } from './actions.js';
import { sellerCall, type Sale } from './sellers.js';

export type SaleStatus = 'pending' | 'live' | 'cancelled';

export async function recordSale(svc: SupabaseClient, eventId: string, status: SaleStatus): Promise<void> {
  const { error } = await svc.from('waitapp_sale_status').upsert({ waitapp_event_id: eventId, status, updated_at: new Date().toISOString() }, { onConflict: 'waitapp_event_id' });
  if (error) throw new ActionError(500, 'Could not save where the sale stands.');
}

/** No row means live. */
export async function saleStatus(svc: SupabaseClient, eventId: string | null | undefined): Promise<SaleStatus> {
  if (!eventId) return 'live';
  const { data } = await svc.from('waitapp_sale_status').select('status').eq('waitapp_event_id', eventId).maybeSingle();
  return (data as { status?: SaleStatus } | null)?.status ?? 'live';
}

/** The pay link, only while buyers can use it. */
export async function liveUrl(svc: SupabaseClient, eventId: string | null | undefined, url: string | null | undefined): Promise<string | null> {
  if (!url) return null;
  return (await saleStatus(svc, eventId)) === 'live' ? url : null;
}

export async function requireLive(svc: SupabaseClient, eventId: string | null | undefined): Promise<void> {
  const status = await saleStatus(svc, eventId);
  if (status === 'pending') throw new ActionError(409, 'Payments are not open yet: WaitApp is still checking this sale.');
  if (status === 'cancelled') throw new ActionError(409, 'This sale was cancelled.');
}

/** Selling ends at the end of the last day, and never before the date the sale is listed under. */
export function saleEnd(lastDay: string | null | undefined, date: string, zone: string): string {
  const day = lastDay ? lastDay.slice(0, 10) : date.slice(0, 10);
  const end = isoIn(instantIn(day, '23:59', zone), zone);
  return Date.parse(end) > Date.parse(date) ? end : isoIn(instantIn(date.slice(0, 10), '23:59', zone), zone);
}

export interface OpenSale extends Sale {
  eventId: string;
}

/**
 * Closes every sale of something being called off, on behalf of its organiser. All are checked before any is closed:
 * once someone has paid, it has to be cancelled on WaitApp, where the refunds are worked out.
 */
export async function closeSales(svc: SupabaseClient, userId: string, sales: OpenSale[], deps: { fetch?: typeof fetch } = {}): Promise<void> {
  const open: OpenSale[] = [];
  for (const s of sales) if ((await saleStatus(svc, s.eventId)) !== 'cancelled') open.push(s);
  for (const check of [true, false]) {
    for (const { eventId, ...sale } of open) {
      const { status, data } = await sellerCall(svc, userId, { ...sale, alreadyOnSale: true }, `/api/partner/chabuka/events/${encodeURIComponent(eventId)}/close`, { method: 'POST', body: { check } }, deps);
      if (status === 404) continue; // Gone from WaitApp: nothing to close.
      if (status >= 400) {
        const why = typeof data['error'] === 'string' ? data['error'] : 'WaitApp could not close the sale. Try again.';
        const where = data['paid'] === true && typeof data['manageUrl'] === 'string' ? ` ${data['manageUrl']}` : '';
        throw new ActionError(409, `${why}${where}`);
      }
      if (!check) await recordSale(svc, eventId, 'cancelled');
    }
  }
}

/** Who to tell about a sale that isn't a game's: the organiser, the school's or association's staff, or whoever asked for the money. */
export async function saleOwner(svc: SupabaseClient, eventId: string): Promise<{ who: string[]; payload: { name: string; competitionId?: string; seasonId?: string } } | null> {
  for (const col of ['waitapp_event_id', 'spectator_event_id', 'donation_event_id', 'sponsor_event_id']) {
    const { data } = await svc.from('competitions').select('id,name,organiser_id').eq(col, eventId);
    const c = (data as { id: string; name: string; organiser_id: string }[] | null)?.[0];
    if (c) return { who: [c.organiser_id], payload: { competitionId: c.id, name: c.name } };
  }
  const staffOf = async (orgId: string) => {
    const { data } = await svc.from('org_staff').select('user_id').eq('org_id', orgId).in('role', ['director', 'admin']);
    return ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
  };
  const { data: seasons } = await svc.from('seasons').select('id,name,org_id').eq('waitapp_event_id', eventId);
  const season = (seasons as { id: string; name: string; org_id: string }[] | null)?.[0];
  if (season) return { who: await staffOf(season.org_id), payload: { seasonId: season.id, name: season.name } };
  const { data: items } = await svc.from('money_items').select('title,created_by').eq('waitapp_event_id', eventId);
  const item = (items as { title: string; created_by: string }[] | null)?.[0];
  if (item) return { who: [item.created_by], payload: { name: item.title } };
  const { data: spaces } = await svc.from('org_spaces').select('name,org_id').eq('waitapp_event_id', eventId);
  const space = (spaces as { name: string; org_id: string }[] | null)?.[0];
  if (space) return { who: await staffOf(space.org_id), payload: { name: space.name } };
  return null;
}

/** Every sale a competition has on WaitApp, from its row. */
export function salesOf(row: Record<string, unknown>): OpenSale[] {
  const owner = { orgId: (row['org_id'] as string | null) ?? null, circleId: (row['circle_id'] as string | null) ?? null };
  const pairs: [unknown, unknown][] = [
    [row['id'], row['waitapp_event_id']],
    [row['spectator_sale_id'], row['spectator_event_id']],
    [row['donation_sale_id'], row['donation_event_id']],
    [row['sponsor_sale_id'], row['sponsor_event_id']],
  ];
  return pairs.flatMap(([saleId, eventId]) => (typeof saleId === 'string' && typeof eventId === 'string' && eventId ? [{ saleId, eventId, ...owner }] : []));
}
