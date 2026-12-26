// What someone came to Chabuka to do. Picked on the landing page or the first sign-up screen, kept in this browser and
// on the account (a confirmation email is often opened in another browser), and used to open the right set-up.
import type { User } from '@supabase/supabase-js';
import { supabase } from './supabase';

export const INTENTS = ['play', 'team', 'league', 'school', 'venue', 'follow'] as const;
export type Intent = (typeof INTENTS)[number];

const KEY = 'chabuka:intent';

const isIntent = (v: unknown): v is Intent => typeof v === 'string' && (INTENTS as readonly string[]).includes(v);

export function stashIntent(intent: Intent | null): void {
  try {
    if (intent) window.localStorage.setItem(KEY, intent);
    else window.localStorage.removeItem(KEY);
  } catch {
    // Private mode: the first screen asks instead.
  }
}

function stored(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function peekIntent(user?: User | null): Intent | null {
  const v = stored() ?? (user?.user_metadata as Record<string, unknown> | undefined)?.['pending_intent'];
  return isIntent(v) ? v : null;
}

/** Sign-up user data, beside the pending invite. */
export function intentForSignUp(): Record<string, string> {
  const v = stored();
  return isIntent(v) ? { pending_intent: v } : {};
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

/** Remembered on the account once sign-up is done. Best effort: it only shapes what opens first. */
export async function saveIntents(intents: Intent[]): Promise<void> {
  stashIntent(null);
  try {
    await supabase?.auth.updateUser({ data: { intents, pending_intent: null } });
  } catch {
    // Nothing depends on it.
  }
}
