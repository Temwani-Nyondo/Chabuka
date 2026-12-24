// Google sign-in on Chabuka's own page (Google Identity Services), so Google's chooser says "Sign in to
// chabuka.waitapp.online" instead of naming Supabase's address (what the redirect flow shows). Google hands back an ID
// token, and Supabase checks it (signInWithIdToken), so no Supabase address is ever shown.
//
// Switched on by VITE_GOOGLE_CLIENT_ID at build time (the same Google client Supabase's Google provider uses). That
// client must list this site under "Authorized JavaScript origins" in Google Cloud, or the chooser cannot open; when it
// can't (not set up, blocked, dismissed), the caller falls back to the old redirect, so sign-in never breaks.

interface GoogleId {
  initialize(opts: Record<string, unknown>): void;
  prompt(cb?: (n: Record<string, (() => unknown) | undefined>) => void): void;
  cancel(): void;
}
declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleId } };
  }
}

const CLIENT_ID = (import.meta.env['VITE_GOOGLE_CLIENT_ID'] as string | undefined)?.trim() || '';
export const GOOGLE_CLIENT_ID = CLIENT_ID;

export const googleDirectEnabled = (): boolean => CLIENT_ID.length > 0;

let loading: Promise<GoogleId | null> | null = null;
function loadGis(): Promise<GoogleId | null> {
  if (window.google?.accounts?.id) return Promise.resolve(window.google.accounts.id);
  loading ??= new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve(window.google?.accounts?.id ?? null);
    s.onerror = () => {
      loading = null;
      resolve(null);
    };
    document.head.appendChild(s);
  });
  return loading;
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Opens Google's account chooser on this page. Resolves the ID token and the raw nonce for Supabase, or null when the
 * chooser could not show or the person closed it (the caller then uses the redirect).
 */
export async function googleIdToken(): Promise<{ token: string; nonce: string } | null> {
  if (!CLIENT_ID) return null;
  const gis = await loadGis();
  if (!gis) return null;
  const raw = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const hashed = await sha256Hex(raw);
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: { token: string; nonce: string } | null) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    gis.initialize({
      client_id: CLIENT_ID,
      // Google puts the hashed nonce in the token; Supabase hashes the raw one and compares.
      nonce: hashed,
      context: 'signin',
      auto_select: false,
      cancel_on_tap_outside: true,
      use_fedcm_for_prompt: true,
      callback: (r: { credential?: string }) => finish(r.credential ? { token: r.credential, nonce: raw } : null),
    });
    gis.prompt((n) => {
      const call = (k: string) => (typeof n[k] === 'function' ? (n[k] as () => unknown)() : undefined);
      if (call('isNotDisplayed') === true || call('isSkippedMoment') === true) finish(null);
      if (call('isDismissedMoment') === true && call('getDismissedReason') !== 'credential_returned') finish(null);
    });
    // Nothing happened (a blocked prompt can stay silent): fall back rather than leave the button spinning.
    window.setTimeout(() => finish(null), 90_000);
  });
}

/**
 * Inside the Android app: Google's own account chooser from the phone (Google blocks its web chooser in app web views).
 * Resolves the ID token for Supabase, or null when it was closed or is not set up.
 */
export async function nativeGoogleIdToken(): Promise<string | null> {
  if (!CLIENT_ID) return null;
  try {
    const { SocialLogin } = await import('@capgo/capacitor-social-login');
    await SocialLogin.initialize({ google: { webClientId: CLIENT_ID } });
    const { result } = await SocialLogin.login({ provider: 'google', options: {} });
    return result.responseType === 'online' && result.idToken ? result.idToken : null;
  } catch {
    return null;
  }
}

// ── Google's full account chooser by redirect, back to Chabuka's own /login ──────────────────────────────────────
//
// This replaces Supabase's redirect, the one that made Google say "to continue to <project>.supabase.co". Here Google
// sends the person back to chabuka.waitapp.online/login with an ID token, and Supabase only checks that token
// (signInWithIdToken), so Supabase's address never shows. The client must list <origin>/login under "Authorized
// redirect URIs" in Google Cloud (project chabuka, client "Chabuka web").

const REDIRECT_KEY = 'chabuka.googleRedirect';

const randomHex = (bytes: number): string =>
  [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Sends the browser to Google's account chooser. Resolves only if it could not start (no client set up). */
export async function startGoogleRedirect(): Promise<void> {
  if (!CLIENT_ID) throw new Error('Google sign-in is not set up.');
  const nonce = randomHex(24);
  const state = randomHex(16);
  try {
    sessionStorage.setItem(REDIRECT_KEY, JSON.stringify({ nonce, state, at: Date.now() }));
  } catch {
    throw new Error('Your browser is blocking storage, so Google sign-in cannot finish. Use your email instead.');
  }
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: `${window.location.origin}/login`,
    response_type: 'id_token',
    scope: 'openid email profile',
    nonce: await sha256Hex(nonce),
    state,
    prompt: 'select_account',
  });
  window.location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
}

export type GoogleReturn = { token: string; nonce: string } | { error: string } | null;

/**
 * On /login after Google sends the person back: the ID token and raw nonce for Supabase, an error to show, or null
 * when this page load is not a return from Google. Clears the token from the address bar either way.
 */
export function takeGoogleRedirectResult(): GoogleReturn {
  const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
  if (!hash) return null;
  const p = new URLSearchParams(hash);
  if (!p.has('state') || (!p.has('id_token') && !p.has('error'))) return null;

  let saved: { nonce?: string; state?: string; at?: number } = {};
  try {
    saved = JSON.parse(sessionStorage.getItem(REDIRECT_KEY) ?? '{}') as typeof saved;
    sessionStorage.removeItem(REDIRECT_KEY);
  } catch {
    // fall through: treated as a mismatch below
  }
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);

  if (p.get('error')) {
    return p.get('error') === 'access_denied' ? null : { error: 'Google sign-in did not finish. Try again, or use your email.' };
  }
  const fresh = typeof saved.at === 'number' && Date.now() - saved.at < 15 * 60_000;
  if (!saved.nonce || saved.state !== p.get('state') || !fresh) {
    return { error: 'That Google sign-in expired. Please try again.' };
  }
  return { token: p.get('id_token') ?? '', nonce: saved.nonce };
}
