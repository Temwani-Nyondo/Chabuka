// What brought someone here survives sign-up: an invite code (a game, circle, team, club or competition link), or an
// in-app page to come back to (a staff, parent or family link, a club page). It is kept twice:
// - in this browser (localStorage), for the usual case;
// - on the account itself (sign-up user data), because a confirmation email is often opened in a different browser
//   (WhatsApp's browser, then the Gmail app), where the local copy doesn't exist.
import type { User } from '@supabase/supabase-js';
import { supabase } from './supabase';

const KEY = 'chabuka:pending-invite';
const NEXT_KEY = 'chabuka:pending-next';

/** Only an in-app path: never another site. */
export function safeNext(path: string | null | undefined): string | null {
  if (!path) return null;
  const p = path.trim();
  if (!p.startsWith('/') || p.startsWith('//') || p.startsWith('/login') || p.startsWith('/onboarding')) return null;
  return p.slice(0, 300);
}

function read(key: string): string | null {
  try {
    const v = window.localStorage.getItem(key);
    return v && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

function fromUser(user: User | null | undefined, key: 'pending_invite' | 'pending_next'): string | null {
  const v = (user?.user_metadata as Record<string, unknown> | undefined)?.[key];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

export function stashPendingInvite(code: string): void {
  try {
    const clean = code.trim();
    if (clean) window.localStorage.setItem(KEY, clean);
  } catch {
    // Private mode etc: the invite page itself still works.
  }
}

/** An in-app page to come back to after sign-up (staff, parent and family links, a club page). */
export function stashPendingNext(path: string): void {
  const clean = safeNext(path);
  if (!clean) return;
  try {
    window.localStorage.setItem(NEXT_KEY, clean);
  } catch {
    // Nothing to keep it in.
  }
}

export function peekPendingInvite(user?: User | null): string | null {
  return read(KEY) ?? fromUser(user, 'pending_invite');
}

export function peekPendingNext(user?: User | null): string | null {
  return safeNext(read(NEXT_KEY) ?? fromUser(user, 'pending_next'));
}

export function takePendingInvite(user?: User | null): string | null {
  const code = peekPendingInvite(user);
  clearPendingInvite();
  return code;
}

/** Forget what brought them here, in this browser and on the account. */
export function clearPendingInvite(): void {
  try {
    window.localStorage.removeItem(KEY);
    window.localStorage.removeItem(NEXT_KEY);
  } catch {
    // Nothing to clear.
  }
  void clearAccountCopy();
}

async function clearAccountCopy(): Promise<void> {
  if (!supabase) return;
  try {
    const { data } = await supabase.auth.getUser();
    const meta = (data.user?.user_metadata ?? {}) as Record<string, unknown>;
    if (meta['pending_invite'] || meta['pending_next']) {
      await supabase.auth.updateUser({ data: { pending_invite: null, pending_next: null } });
    }
  } catch {
    // Best effort: a stale copy only means one extra "Continue to your invite" later.
  }
}

/** Sign-up user data, so the account remembers the invite whichever browser confirms the email. */
export function pendingForSignUp(): Record<string, string> {
  const out: Record<string, string> = {};
  const code = read(KEY);
  const next = safeNext(read(NEXT_KEY));
  if (code) out['pending_invite'] = code;
  if (next) out['pending_next'] = next;
  return out;
}

/** The confirmation link carries them too (read back by the login page). */
export function pendingQuery(): string {
  const q = new URLSearchParams();
  const code = read(KEY);
  const next = safeNext(read(NEXT_KEY));
  if (code) q.set('invite', code);
  if (next) q.set('next', next);
  const s = q.toString();
  return s ? `&${s}` : '';
}

/** The page link has been opened signed in: no need to come back to it again. */
export function clearPendingNext(path?: string): void {
  try {
    const cur = window.localStorage.getItem(NEXT_KEY);
    if (!path || cur === path) window.localStorage.removeItem(NEXT_KEY);
  } catch {
    // Nothing to clear.
  }
  void clearAccountCopy();
}
