import type { SupabaseClient } from '@supabase/supabase-js';
import { canMove } from '@chabuka/shared';
import { change, commit, versionOf } from './lifecycle.js';
import type { Check, Json, Write } from './lifecycle.js';
import { notes } from './notes.js';
import type { Told } from './notes.js';

// Entries people pay for themselves (races, golf days, pool tournaments). Counting the places and taking one are one
// step; a payment is matched to its entry once; and a payment that can't be honoured is put in front of the organiser
// as a refund to make, never lost. Chabuka never sends a refund itself: that happens on WaitApp.

export type EntryTable = 'race_entries' | 'golf_entries' | 'pool_entries';
export interface PaidEntryRow {
  id: string;
  competition_id: string;
  user_id: string | null;
  status: string;
  paid_ref: string | null;
  ticket_ids: string[] | null;
  /** Pool: the organiser noted they paid in cash. */
  cash_paid_at?: string | null;
}

/** Many people enter in the same minute when a race opens, so an entry goes round more often than other changes. */
export const ENTRY_TRIES = 25;

/** Save a new entry against the event as it was when its places were counted. */
export async function saveEntry(svc: SupabaseClient, table: EntryTable, event: { id: string; version: number | null }, actor: string | null, entry: Json & { id: string }, more: { checks?: Check[]; writes?: Write[]; told?: Told[] } = {}) {
  await commit(svc, {
    checks: [{ table: 'competitions', id: event.id, version: event.version, touch: true }, ...(more.checks ?? [])],
    event: { entity: table, entity_id: entry.id, type: 'enter', actor_id: actor, data: { competitionId: event.id, status: entry['status'], ...notes(null, more.told ?? []) } },
    writes: [{ op: 'insert', table, row: entry }, ...(more.writes ?? [])],
  });
}

export async function entryNow<E extends PaidEntryRow>(svc: SupabaseClient, table: EntryTable, id: string): Promise<{ entry: E; version: number | null } | null> {
  const version = await versionOf(svc, table, id);
  const { data } = await svc.from(table).select('*').eq('id', id).maybeSingle();
  return data ? { entry: data as E, version } : null;
}

interface EventFacts {
  id: string;
  name: string;
  status: string;
  organiser_id: string;
}

/**
 * A payment for an entry has arrived. `confirm` says what being in means for this kind of event (a bib, a distance).
 * The same payment twice changes nothing.
 */
export async function entryPaid<E extends PaidEntryRow>(
  svc: SupabaseClient,
  table: EntryTable,
  entryId: string,
  t: { paymentId: string; ticketIds: string[] },
  who: (e: E) => string,
  load: (e: E) => Promise<EventFacts>,
  confirm: (e: E, event: EventFacts) => Promise<{ set?: Json; checks?: Check[]; writes?: Write[]; told: (Told | null)[] }>,
): Promise<{ handled: boolean }> {
  return change(async () => {
    const now = await entryNow<E>(svc, table, entryId);
    if (!now) return { handled: false };
    const { entry } = now;
    const event = await load(entry);
    if (entry.paid_ref === t.paymentId || entry.status === 'refunded') return { handled: true };
    const save = (type: string, set: Json, told: (Told | null)[], checks: Check[] = [], writes: Write[] = []) =>
      commit(svc, {
        checks: [{ table, id: entry.id, version: now.version }, ...checks],
        event: { entity: table, entity_id: entry.id, type, key: `paid:${t.paymentId}:${entry.id}`, data: { competitionId: event.id, paymentId: t.paymentId, ...notes(null, told) } },
        writes: [...(Object.keys(set).length ? [{ op: 'update' as const, table, where: { id: entry.id }, set, expect: 1 }] : []), ...writes],
      });
    const refund = (why: 'cancelled' | 'twice'): Told[] => [
      { to: [event.organiser_id], type: 'entry_refund_due', payload: { competitionId: event.id, title: event.name, who: who(entry), why } },
      { to: [entry.user_id], type: 'entry_payment_late', payload: { competitionId: event.id, title: event.name, why } },
    ];
    // They have already paid for this place: keep the first payment, and ask the organiser to return the second.
    if ((entry.paid_ref || entry.cash_paid_at) && entry.status === 'confirmed') {
      await save('paid_twice', {}, refund('twice'));
      return { handled: true };
    }
    // Paid after the event was called off or finished: the money is on record, and has to go back.
    if (event.status === 'cancelled' || event.status === 'finished') {
      await save('paid_late', { paid_ref: t.paymentId, ticket_ids: t.ticketIds, ...(entry.status === 'pending_payment' ? { status: 'cancelled' } : {}) }, refund('cancelled'));
      return { handled: true };
    }
    // Paid means in, even if the hold had lapsed: WaitApp's ticket capacity already stopped overselling.
    const c = await confirm(entry, event);
    await save('paid', { paid_ref: t.paymentId, ticket_ids: t.ticketIds, status: 'confirmed', ...c.set }, c.told, c.checks, c.writes);
    return { handled: true };
  }, ENTRY_TRIES);
}

/** WaitApp returned the money: the place is free, and the person hears once. */
export async function entriesRefunded<E extends PaidEntryRow>(svc: SupabaseClient, table: EntryTable, hit: E[], type: string, payload: (e: E) => Json, extra: Json = {}) {
  for (const { id } of hit) {
    await change(async () => {
      const now = await entryNow<E>(svc, table, id);
      if (!now || now.entry.status === 'refunded' || !canMove(table, now.entry.status, 'refunded')) return;
      await commit(svc, {
        checks: [{ table, id, version: now.version }],
        event: { entity: table, entity_id: id, type: 'refund', data: notes(null, [{ to: [now.entry.user_id], type, payload: payload(now.entry) }]) },
        writes: [{ op: 'update', table, where: { id }, set: { status: 'refunded', ...extra }, expect: 1 }],
      });
    });
  }
  return { handled: true };
}

/** Taking an entry out. `check` throws when this person may not. */
export async function cancelEntry<E extends PaidEntryRow>(svc: SupabaseClient, table: EntryTable, actor: string, entryId: string, missing: () => Error, check: (e: E) => Promise<{ told: Told | null }>, extra: Json = {}) {
  return change(async () => {
    const now = await entryNow<E>(svc, table, entryId);
    if (!now) throw missing();
    const { told } = await check(now.entry);
    if (now.entry.status === 'cancelled' || now.entry.status === 'refunded') return { state: now.entry.status };
    await commit(svc, {
      checks: [{ table, id: entryId, version: now.version }],
      event: { entity: table, entity_id: entryId, type: 'cancel', actor_id: actor, data: notes(actor, [told]) },
      writes: [{ op: 'update', table, where: { id: entryId }, set: { status: 'cancelled', ...extra }, expect: 1 }],
    });
    return { state: 'cancelled' };
  });
}
