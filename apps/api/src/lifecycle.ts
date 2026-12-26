import { AsyncLocalStorage } from 'node:async_hooks';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canMove, isLifecycleTable } from '@chabuka/shared';

// The one way Chabuka changes the state of something. A change reads what it needs, works out everything that must
// change with it, and hands the whole set to the database (apply_change), which locks what was read, refuses if any of
// it has moved on, and saves all of it or none of it. What follows (ratings, notifications, the next game in a series)
// hangs off the saved event: done straight away, retried by the hourly job until each step is ticked off.

export type Json = Record<string, unknown>;

export interface Check {
  table: string;
  id: string;
  /** The version that was read. Left out: only lock it. */
  version?: number | null | undefined;
  /** Count this as a change to it, so another change that read the same version is refused (places, spaces, bibs). */
  touch?: boolean;
}

export type Write =
  | { op: 'update'; table: string; where: Json; set: Json; expect?: number }
  | { op: 'insert'; table: string; row?: Json; rows?: Json[]; onConflict?: 'nothing' }
  | { op: 'delete'; table: string; where: Json; expect?: number };

export interface EventInput {
  entity: string;
  entity_id: string;
  type: string;
  actor_id?: string | null;
  data?: Json;
  /** Same key, same change: the second one does nothing. */
  key?: string | null;
}

export interface ChangeSet {
  checks?: Check[];
  event?: EventInput | null;
  writes: Write[];
}

/** Something this change read has since been changed by someone else: read again and decide again. */
export class StaleError extends Error {
  constructor(message = 'Someone changed this first.') {
    super(message);
    this.name = 'StaleError';
  }
}

/** A step that is not on the list of allowed moves. */
export class MoveError extends Error {
  constructor(message = 'That is not possible from here.') {
    super(message);
    this.name = 'MoveError';
  }
}

export class DbError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
  ) {
    super(message);
    this.name = 'DbError';
  }
}

/** Drops writes that would change nothing, and splits inserts so every row in one has the same columns. */
function tidy(w: Write): Write[] {
  if (w.op === 'update') return Object.keys(w.set).length ? [w] : [];
  if (w.op !== 'insert' || !w.rows) return [w];
  const groups = new Map<string, Json[]>();
  for (const r of w.rows) {
    const k = Object.keys(r).sort().join();
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.values()].map((rows) => ({ ...w, rows }));
}

export async function applyChange(svc: SupabaseClient, change: ChangeSet): Promise<{ eventId: string | null; duplicate: boolean }> {
  const p = {
    checks: (change.checks ?? []).map((c) => ({ table: c.table, id: c.id, ...(c.version == null ? {} : { version: c.version }), ...(c.touch ? { touch: true } : {}) })),
    event: change.event ?? null,
    // Nothing to set is nothing to write.
    writes: change.writes.flatMap(tidy),
  };
  const { data, error } = await svc.rpc('apply_change', { p });
  if (error) {
    const code = (error as { code?: string }).code;
    // LC002: moved on. 40001/40P01: the database asks for another go. 23P01: the space was just taken.
    if (code === 'LC002' || code === '23P01' || code === '40001' || code === '40P01') throw new StaleError();
    if (code === 'LC001') throw new MoveError(error.message);
    throw new DbError(error.message, code);
  }
  const out = data as { event_id: string | null; duplicate: boolean };
  return { eventId: out.event_id ?? null, duplicate: !!out.duplicate };
}

/** Read, decide, save; and if someone got there first, read again. */
export async function change<T>(fn: () => Promise<T>, tries = 8): Promise<T> {
  for (let n = 1; ; n += 1) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof StaleError) || n >= tries) throw err;
      await new Promise((r) => setTimeout(r, Math.random() * 15 * n));
    }
  }
}

/** The version of a row as it is now, for a change that will be worked out from it. */
export async function versionOf(svc: SupabaseClient, table: string, id: string): Promise<number | null> {
  const { data } = await svc.from(table).select('version').eq('id', id).maybeSingle();
  return (data as { version?: number } | null)?.version ?? null;
}

/** Refuses a move before anything is written, with a sentence a person can read. */
export function requireMove(table: string, from: string, to: string, message: string): void {
  if (isLifecycleTable(table) && !canMove(table, from, to)) throw new MoveError(message);
}

// --- What follows from a change --------------------------------------------------------------------------------------

export interface LifecycleEvent {
  id: string;
  entity: string;
  entity_id: string;
  type: string;
  actor_id: string | null;
  data: Json;
  created_at: string;
  steps_done: string[];
  settled_at: string | null;
}

/** One thing to do because of a change. It may run again after a failure, so running it twice must be harmless. */
export interface Step {
  name: string;
  run: (svc: SupabaseClient, e: LifecycleEvent) => Promise<void>;
}

const steps = new Map<string, Step[]>();

/** Says what follows from an event ("matches:finish"), or from every event on a table ("matches:*"). */
export function follows(on: string | string[], list: Step[]): void {
  for (const key of Array.isArray(on) ? on : [on]) steps.set(key, [...(steps.get(key) ?? []).filter((s) => !list.some((l) => l.name === s.name)), ...list]);
}

const current = new AsyncLocalStorage<{ id: string }>();
/** The change being followed up right now, so whatever it sends is sent once. */
export const currentEvent = (): string | null => current.getStore()?.id ?? null;

/** Does what follows from one event. Never throws: whatever fails waits for the next run. */
export async function settle(svc: SupabaseClient, eventId: string | null): Promise<boolean> {
  if (!eventId) return true;
  let e: LifecycleEvent | undefined;
  try {
    const { data, error } = await svc.rpc('claim_event', { p_id: eventId });
    if (error) throw new Error(error.message);
    e = ((data ?? []) as LifecycleEvent[])[0];
  } catch (err) {
    console.error('could not follow up a change', eventId, err instanceof Error ? err.message : 'unknown');
    return false;
  }
  if (!e) return true; // done, or someone else has it
  const event = e;
  const list = [...(steps.get(`${e.entity}:${e.type}`) ?? []), ...(steps.get(`${e.entity}:*`) ?? [])];
  const done = new Set(e.steps_done ?? []);
  let failed: string | null = null;
  for (const s of list) {
    if (done.has(s.name)) continue;
    try {
      await current.run({ id: event.id }, () => s.run(svc, event));
      done.add(s.name);
    } catch (err) {
      failed = `${s.name}: ${err instanceof Error ? err.message : 'unknown'}`;
      console.error('a follow-up failed and will be retried', event.entity, event.type, failed);
    }
  }
  await svc
    .from('lifecycle_events')
    .update({ steps_done: [...done], last_error: failed, lease_until: null, ...(failed ? {} : { settled_at: new Date().toISOString() }) })
    .eq('id', event.id);
  return !failed;
}

/** The hourly job's share: anything whose follow-up failed or was cut short. */
export async function settleWaiting(svc: SupabaseClient, limit = 200): Promise<{ settled: number; waiting: number }> {
  const { data } = await svc.from('lifecycle_events').select('id,attempts').is('settled_at', null).order('created_at', { ascending: true }).limit(limit);
  let settled = 0;
  let waiting = 0;
  for (const r of (data ?? []) as { id: string; attempts: number }[]) {
    if (await settle(svc, r.id)) settled += 1;
    else {
      waiting += 1;
      if (r.attempts > 0 && r.attempts % 24 === 0) console.error('a follow-up keeps failing', r.id, r.attempts);
    }
  }
  return { settled, waiting };
}

/** Save a change set and do what follows from it. */
export async function commit(svc: SupabaseClient, set: ChangeSet): Promise<{ eventId: string | null; duplicate: boolean }> {
  const out = await applyChange(svc, set);
  await settle(svc, out.eventId);
  return out;
}
