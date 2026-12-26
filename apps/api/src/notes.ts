import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyUsers } from './actions.js';
import { follows } from './lifecycle.js';
import type { Json, LifecycleEvent } from './lifecycle.js';

// Who hears about a change is decided with the change and saved with it, so the message goes out exactly when the
// change is real: never for one that failed, never twice, and later if sending fell over.

export interface Told {
  to: (string | null | undefined)[];
  type: string;
  payload: Json;
}

/** Leaves out the person who did it, and anything with nobody to tell. */
export function notes(actor: string | null, list: (Told | null | false | undefined)[]): { notes: Told[] } {
  return {
    notes: list
      .filter((n): n is Told => !!n)
      .map((n) => ({ ...n, to: [...new Set(n.to)].filter((u): u is string => !!u && u !== actor) }))
      .filter((n) => n.to.length > 0),
  };
}

const step = {
  name: 'notes',
  run: async (_svc: SupabaseClient, e: LifecycleEvent) => {
    for (const n of (e.data['notes'] as Told[] | undefined) ?? []) await notifyUsers(n.to, n.type, n.payload);
  },
};

follows(['challenges:*', 'bookings:*', 'waitapp_bookings:*', 'venue_slots:*', 'venue_spaces:*', 'venues:*', 'competitions:*', 'teams:*', 'team_join_requests:*', 'race_entries:*', 'golf_entries:*', 'pool_entries:*', 'pool_stakes:*', 'seasons:*'], [step]);
