import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError } from './actions.js';
import { putOnSale } from './billing.js';
import { liveUrl, requireLive } from './sales.js';
import { isMinor } from './guardians.js';
import { circleRole } from './social.js';
import { isoIn } from '@chabuka/shared';

// Membership fees and fundraisers. A team, club, school or circle asks; members (or a child's guardian) pay on WaitApp
// into that team's or club's own account; Chabuka keeps who has paid. Only those who run it see the list of who paid.

type Deps = { now?: Date; fetch?: typeof fetch };
export type OwnerKind = 'team' | 'org' | 'circle';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
// WaitApp's reference is "<word>:<letters, digits, dashes>": the two ids are written back to back.
const REF = new RegExp(`^money:(${UUID})(${UUID})$`, 'i');
export const moneyRef = (itemId: string, memberId: string) => `money:${itemId}${memberId}`;

interface Item {
  id: string;
  owner_kind: OwnerKind;
  owner_id: string;
  kind: 'membership' | 'fundraiser';
  title: string;
  amount: number | string;
  goal: number | string | null;
  due_on: string | null;
  currency: string | null;
  waitapp_event_id: string | null;
  waitapp_checkout_url: string | null;
  closed_at: string | null;
}

async function rows<T>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new ActionError(500, 'Could not read the money page.');
  return (data ?? []) as T[];
}

/** Who runs the money: a team's owner or captain, a club's or school's director or admin, a circle's admins. Adults only. */
async function canManage(svc: SupabaseClient, kind: OwnerKind, id: string, userId: string): Promise<boolean> {
  if (await isMinor(svc, userId)) return false;
  if (kind === 'circle') return !!(await circleRole(svc, id, userId));
  const [table, column, roles] = kind === 'team' ? (['team_members', 'team_id', ['owner', 'captain']] as const) : (['org_staff', 'org_id', ['director', 'admin']] as const);
  const mine = await rows<{ role: string }>(svc.from(table).select('role').eq(column, id).eq('user_id', userId));
  return mine.some((m) => (roles as readonly string[]).includes(m.role));
}

async function memberIds(svc: SupabaseClient, kind: OwnerKind, id: string): Promise<string[]> {
  if (kind === 'org') return (await rows<{ player_id: string }>(svc.from('org_members').select('player_id').eq('org_id', id).eq('status', 'active'))).map((r) => r.player_id);
  const table = kind === 'team' ? 'team_members' : 'circle_members';
  return (await rows<{ user_id: string }>(svc.from(table).select('user_id').eq(kind === 'team' ? 'team_id' : 'circle_id', id))).map((r) => r.user_id);
}

/** The people someone may pay for here: themselves if a member, and their children who are. */
async function payableFor(svc: SupabaseClient, userId: string, members: Set<string>): Promise<string[]> {
  const children = (await rows<{ child_id: string }>(svc.from('guardianships').select('child_id').eq('guardian_id', userId))).map((r) => r.child_id);
  return [userId, ...children].filter((id) => members.has(id));
}

async function names(svc: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    for (const p of await rows<{ id: string; name: string | null }>(svc.from('profiles').select('id,name').in('id', ids.slice(i, i + 200)))) out.set(p.id, p.name ?? 'Member');
  }
  return out;
}

const hasAccount = async (svc: SupabaseClient, kind: OwnerKind, id: string) =>
  (await rows(svc.from('entity_waitapp_links').select('entity_id').eq('entity_kind', kind).eq('entity_id', id))).length > 0;

const ITEM_COLUMNS = 'id,owner_kind,owner_id,kind,title,amount,goal,due_on,currency,waitapp_event_id,waitapp_checkout_url,closed_at';

export async function moneyPage(svc: SupabaseClient, userId: string, kind: OwnerKind, id: string) {
  const manage = await canManage(svc, kind, id, userId);
  const members = new Set(await memberIds(svc, kind, id));
  const mineIds = await payableFor(svc, userId, members);
  if (!manage && !mineIds.length) throw new ActionError(403, 'The money page is for members and those who run it.');
  const items = await rows<Item>(svc.from('money_items').select(ITEM_COLUMNS).eq('owner_kind', kind).eq('owner_id', id).order('created_at', { ascending: false }).limit(50));
  const payments = items.length
    ? await rows<{ payment_id: string; item_id: string; member_id: string | null; amount: number | string; refunded: boolean; paid_at: string }>(
        svc.from('money_payments').select('payment_id,item_id,member_id,amount,refunded,paid_at').in('item_id', items.map((i) => i.id)),
      )
    : [];
  const nameOf = await names(svc, manage ? [...members] : mineIds);
  return {
    canManage: manage,
    hasAccount: await hasAccount(svc, kind, id),
    items: await Promise.all(items.map(async (item) => {
      const paid = payments.filter((p) => p.item_id === item.id && !p.refunded);
      const paidBy = new Map(paid.filter((p) => p.member_id).map((p) => [p.member_id!, p]));
      const row = (memberId: string) => ({
        memberId,
        name: nameOf.get(memberId) ?? 'Member',
        paid: paidBy.has(memberId),
        byHand: paidBy.get(memberId)?.payment_id.startsWith('manual:') ?? false,
      });
      const membership = item.kind === 'membership';
      return {
        id: item.id,
        kind: item.kind,
        title: item.title,
        amount: Number(item.amount),
        currency: item.currency,
        dueOn: item.due_on,
        goal: item.goal != null ? Number(item.goal) : null,
        closed: !!item.closed_at,
        raised: Math.round(paid.reduce((n, p) => n + Number(p.amount), 0) * 100) / 100,
        payments: paid.length,
        giveUrl: !membership && !item.closed_at ? await liveUrl(svc, item.waitapp_event_id, item.waitapp_checkout_url) : null,
        mine: membership ? mineIds.map(row) : [],
        members: membership && manage ? [...members].map(row).sort((a, b) => Number(a.paid) - Number(b.paid) || a.name.localeCompare(b.name)) : [],
      };
    })),
  };
}

export const moneyItemSchema = z.object({
  kind: z.enum(['membership', 'fundraiser']),
  title: z.string().trim().min(2).max(100),
  amount: z.number().min(1).max(1_000_000),
  goal: z.number().positive().max(100_000_000).optional(),
  dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export async function createMoneyItem(svc: SupabaseClient, userId: string, kind: OwnerKind, id: string, raw: unknown, deps: Deps = {}) {
  const input = moneyItemSchema.parse(raw);
  if (!(await canManage(svc, kind, id, userId))) throw new ActionError(403, 'Only those who run it can ask for money.');
  // Never into a helper's own account: the team, club or circle has its own, with the adult who is paid named on it.
  if (!(await hasAccount(svc, kind, id))) throw new ActionError(409, 'Set up its WaitApp account first, so the money has somewhere to go.');
  const itemId = crypto.randomUUID();
  const membership = input.kind === 'membership';
  // WaitApp sells up to the event's date; a fee stays payable after it falls due.
  const open = new Date((deps.now ?? new Date()).getTime() + 365 * 86_400_000);
  const sale = await putOnSale(
    svc,
    userId,
    {
      id: itemId,
      kind: membership ? 'membership' : 'donation',
      seller: kind === 'team' ? { teamId: id } : kind === 'org' ? { orgId: id } : { circleId: id },
      title: input.title,
      date: isoIn(open, 'Africa/Lusaka'),
      tiers: [membership ? { name: 'Membership', price: input.amount } : { name: 'Gift', price: input.amount, donation: { min: input.amount } }],
      capacity: 100000,
      listed: false,
      standing: true,
      ...(membership ? {} : { category: 'charity_community', subcategory: 'fundraiser' }),
    },
    deps,
  );
  const { error } = await svc.from('money_items').insert({
    id: itemId,
    owner_kind: kind,
    owner_id: id,
    kind: input.kind,
    title: input.title,
    amount: input.amount,
    goal: membership ? null : (input.goal ?? null),
    due_on: input.dueOn ?? null,
    currency: sale.currency,
    waitapp_event_id: sale.eventId,
    waitapp_checkout_url: sale.checkoutUrl,
    created_by: userId,
  });
  if (error) throw new ActionError(500, 'Could not save it.');
  return { id: itemId, checking: sale.status === 'pending_review' || sale.status === 'draft' };
}

async function managedItem(svc: SupabaseClient, userId: string, itemId: string): Promise<Item> {
  const item = (await rows<Item>(svc.from('money_items').select(ITEM_COLUMNS).eq('id', itemId)))[0];
  if (!item) throw new ActionError(404, 'Not found.');
  if (!(await canManage(svc, item.owner_kind, item.owner_id, userId))) throw new ActionError(403, 'Only those who run it can do that.');
  return item;
}

export async function closeMoneyItem(svc: SupabaseClient, userId: string, itemId: string) {
  await managedItem(svc, userId, itemId);
  const { error } = await svc.from('money_items').update({ closed_at: new Date().toISOString() }).eq('id', itemId);
  if (error) throw new ActionError(500, 'Could not close it.');
  return { closed: true };
}

/** For money handed over in person: tick someone as paid, or take the tick off. A payment made on WaitApp is never undone here. */
export async function markPaid(svc: SupabaseClient, userId: string, itemId: string, raw: unknown) {
  const input = z.object({ memberId: z.string().uuid(), paid: z.boolean() }).parse(raw);
  const item = await managedItem(svc, userId, itemId);
  if (item.kind !== 'membership') throw new ActionError(409, 'Only membership fees are ticked off.');
  if (!(await memberIds(svc, item.owner_kind, item.owner_id)).includes(input.memberId)) throw new ActionError(404, 'Not a member.');
  const paymentId = `manual:${itemId}:${input.memberId}`;
  const { error } = input.paid
    ? await svc.from('money_payments').upsert({ payment_id: paymentId, item_id: itemId, member_id: input.memberId, amount: Number(item.amount), recorded_by: userId }, { onConflict: 'payment_id' })
    : await svc.from('money_payments').delete().eq('payment_id', paymentId);
  if (error) throw new ActionError(500, 'Could not save.');
  return { paid: input.paid };
}

/** The WaitApp link that pays one person's membership. */
export async function membershipPayLink(svc: SupabaseClient, userId: string, itemId: string, raw: unknown) {
  const { memberId } = z.object({ memberId: z.string().uuid() }).parse(raw);
  const item = (await rows<Item>(svc.from('money_items').select(ITEM_COLUMNS).eq('id', itemId)))[0];
  if (!item || item.kind !== 'membership') throw new ActionError(404, 'Not found.');
  const members = new Set(await memberIds(svc, item.owner_kind, item.owner_id));
  if (!(await payableFor(svc, userId, members)).includes(memberId)) throw new ActionError(403, 'You can pay for yourself and your own children.');
  if (await isMinor(svc, userId)) throw new ActionError(403, 'A parent or guardian pays this.');
  if (item.closed_at || !item.waitapp_checkout_url) throw new ActionError(409, 'This is closed.');
  await requireLive(svc, item.waitapp_event_id);
  const paid = await rows<{ refunded: boolean }>(svc.from('money_payments').select('refunded').eq('item_id', itemId).eq('member_id', memberId));
  if (paid.some((p) => !p.refunded)) throw new ActionError(409, 'Already paid.');
  const sep = item.waitapp_checkout_url.includes('?') ? '&' : '?';
  return { url: `${item.waitapp_checkout_url}${sep}cref=${encodeURIComponent(moneyRef(itemId, memberId))}&qty=1` };
}

// --- WaitApp's messages ------------------------------------------------------------------------------------------------

export async function moneyItemForEvent(svc: SupabaseClient, eventId: string): Promise<{ id: string; kind: string } | null> {
  const { data } = await svc.from('money_items').select('id,kind').eq('waitapp_event_id', eventId).maybeSingle();
  return (data as { id: string; kind: string } | null) ?? null;
}

export async function recordMoney(
  svc: SupabaseClient,
  item: { id: string; kind: string },
  t: { paymentId: string; ticketIds: string[]; amount: number | null; ref: string | null },
): Promise<{ handled: true }> {
  let memberId: string | null = null;
  const ref = REF.exec(t.ref ?? '');
  if (item.kind === 'membership' && ref && ref[1]!.toLowerCase() === item.id.toLowerCase()) {
    const { data } = await svc.from('profiles').select('id').eq('id', ref[2]!).maybeSingle();
    memberId = (data as { id?: string } | null)?.id ?? null;
  }
  let amount = t.amount;
  if (amount == null) {
    const { data } = await svc.from('money_items').select('amount').eq('id', item.id).maybeSingle();
    amount = Number((data as { amount?: number | string } | null)?.amount ?? 0);
  }
  const { error } = await svc
    .from('money_payments')
    .upsert({ payment_id: t.paymentId, item_id: item.id, member_id: memberId, amount, ticket_ids: t.ticketIds }, { onConflict: 'payment_id', ignoreDuplicates: true });
  if (error) throw new ActionError(500, 'Could not record the payment.');
  return { handled: true };
}

export async function moneyRefunded(svc: SupabaseClient, itemId: string, ticketIds: string[]): Promise<{ handled: true }> {
  const paid = await rows<{ payment_id: string; ticket_ids: string[] | null }>(svc.from('money_payments').select('payment_id,ticket_ids').eq('item_id', itemId));
  for (const p of paid.filter((r) => (r.ticket_ids ?? []).some((x) => ticketIds.includes(x)))) {
    await svc.from('money_payments').update({ refunded: true }).eq('payment_id', p.payment_id);
  }
  return { handled: true };
}

// --- What I still have to pay ------------------------------------------------------------------------------------------

/** Open membership fees not yet paid, for me and my children, wherever they are. So nobody has to know where to look. */
export async function myDues(svc: SupabaseClient, userId: string) {
  if (await isMinor(svc, userId)) return { dues: [] };
  const children = (await rows<{ child_id: string }>(svc.from('guardianships').select('child_id').eq('guardian_id', userId))).map((r) => r.child_id);
  const people = [userId, ...children];
  const [teams, orgs, circles] = await Promise.all([
    rows<{ team_id: string; user_id: string }>(svc.from('team_members').select('team_id,user_id').in('user_id', people)),
    rows<{ org_id: string; player_id: string }>(svc.from('org_members').select('org_id,player_id').in('player_id', people).eq('status', 'active')),
    rows<{ circle_id: string; user_id: string }>(svc.from('circle_members').select('circle_id,user_id').in('user_id', people)),
  ]);
  const belongs = new Map<string, Set<string>>();
  const add = (kind: OwnerKind, owner: string, member: string) => {
    const key = `${kind}:${owner}`;
    belongs.set(key, (belongs.get(key) ?? new Set()).add(member));
  };
  for (const t of teams) add('team', t.team_id, t.user_id);
  for (const o of orgs) add('org', o.org_id, o.player_id);
  for (const c of circles) add('circle', c.circle_id, c.user_id);
  if (!belongs.size) return { dues: [] };
  const owners = [...belongs.keys()].map((k) => k.split(':')[1]!);
  const items = (await rows<Item>(svc.from('money_items').select(ITEM_COLUMNS).eq('kind', 'membership').in('owner_id', owners))).filter(
    (i) => !i.closed_at && belongs.has(`${i.owner_kind}:${i.owner_id}`),
  );
  if (!items.length) return { dues: [] };
  const paid = new Set(
    (await rows<{ item_id: string; member_id: string | null; refunded: boolean }>(svc.from('money_payments').select('item_id,member_id,refunded').in('item_id', items.map((i) => i.id))))
      .filter((p) => !p.refunded)
      .map((p) => `${p.item_id}:${p.member_id}`),
  );
  const nameOf = await names(svc, people);
  const ownerName = new Map<string, string>();
  for (const [kind, table] of [['team', 'teams'], ['org', 'organisations'], ['circle', 'circles']] as const) {
    const ids = items.filter((i) => i.owner_kind === kind).map((i) => i.owner_id);
    if (!ids.length) continue;
    for (const o of await rows<{ id: string; name: string }>(svc.from(table).select('id,name').in('id', ids))) ownerName.set(o.id, o.name);
  }
  const dues = items.flatMap((i) =>
    [...belongs.get(`${i.owner_kind}:${i.owner_id}`)!]
      .filter((m) => !paid.has(`${i.id}:${m}`))
      .map((m) => ({
        itemId: i.id,
        kind: i.owner_kind,
        ownerId: i.owner_id,
        ownerName: ownerName.get(i.owner_id) ?? '',
        title: i.title,
        amount: Number(i.amount),
        currency: i.currency,
        dueOn: i.due_on,
        memberName: m === userId ? null : (nameOf.get(m) ?? 'Your child'),
      })),
  );
  return { dues: dues.sort((a, b) => (a.dueOn ?? '9999').localeCompare(b.dueOn ?? '9999')).slice(0, 20) };
}
