// What someone came to Chabuka to do. Picked on the landing page or before creating the account, kept in this browser
// and on the account (a confirmation email is often opened in another browser), used to open the right set-up, and
// followed up on Home until each one is done.
import type { User } from '@supabase/supabase-js';
import { supabase } from './supabase';

export const INTENTS = ['play', 'team', 'league', 'school', 'venue', 'follow'] as const;
export type Intent = (typeof INTENTS)[number];

const KEY = 'chabuka:intent';

const isIntent = (v: unknown): v is Intent => typeof v === 'string' && (INTENTS as readonly string[]).includes(v);
const clean = (v: unknown): Intent[] => (Array.isArray(v) ? [...new Set(v.filter(isIntent))] : []);
const meta = (user?: User | null) => (user?.user_metadata ?? {}) as Record<string, unknown>;

export function stashIntents(intents: Intent[]): void {
  try {
    if (intents.length) window.localStorage.setItem(KEY, intents.join(','));
    else window.localStorage.removeItem(KEY);
  } catch {
    // Private mode: the first screen after sign-up asks instead.
  }
}

function stored(): Intent[] {
  try {
    return clean((window.localStorage.getItem(KEY) ?? '').split(','));
  } catch {
    return [];
  }
}

/** Picked before the account existed. */
export function peekIntents(user?: User | null): Intent[] {
  const here = stored();
  if (here.length) return here;
  const m = meta(user);
  const many = clean(m['pending_intents']);
  return many.length ? many : clean([m['pending_intent']]);
}

/** What the account said it came for, for the follow-ups on Home. */
export const savedIntents = (user?: User | null): Intent[] => clean(meta(user)['intents']);

/** Sign-up user data, beside the pending invite. */
export function intentsForSignUp(): Record<string, Intent[]> {
  const v = stored();
  return v.length ? { pending_intents: v } : {};
}

/** Someone here to run something is not asked what they play. */
export const playsSport = (intents: Intent[]) => intents.length === 0 || intents.includes('play') || intents.includes('team');

/** Where to take them once their name is saved: the first thing they picked that needs setting up. */
export function setUpPath(intents: Intent[]): string | null {
  for (const i of intents) {
    if (i === 'school') return '/orgs?create=1';
    if (i === 'venue') return '/venues/dashboard?create=1';
    if (i === 'league') return '/leagues/new';
  }
  if (intents.includes('team') || intents.includes('play')) return '/add-teams';
  if (intents.length === 1 && intents[0] === 'follow') return '/explore';
  return null;
}

/** Remembered on the account. Best effort: it only shapes what opens first and what Home suggests. */
export async function saveIntents(intents: Intent[]): Promise<void> {
  stashIntents([]);
  try {
    await supabase?.auth.updateUser({ data: { intents, pending_intents: null, pending_intent: null } });
  } catch {
    // Nothing depends on it.
  }
}
