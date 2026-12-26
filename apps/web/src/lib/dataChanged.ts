import { useEffect, useRef } from 'react';

// One signal for "something on this screen may have changed": after any change saved anywhere in the app (a result, a
// join, a booking, something Gaffer did) and on coming back to the app. Screens that show live data listen and reload
// quietly, so no page keeps showing what was true ten minutes ago.

const EVENT = 'chabuka:data-changed';
/** Several saves in a row cause one reload. */
const SETTLE_MS = 500;
/** A glance at another app isn't worth a reload. */
const AWAY_MS = 20_000;

let timer: number | undefined;

export function notifyDataChanged(): void {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => window.dispatchEvent(new Event(EVENT)), SETTLE_MS);
}

// Requests that send something but change nothing another screen shows: scoreboard taps (boards have their own live
// connection), Gaffer (says so itself when it acts), phone registrations, clearing a reminder.
const QUIET = [/^\/api\/scoreboards\/[^/]+\/(events|undo)$/, /^\/api\/court(s\/stream|\/events|\/undo)/, /^\/api\/helper/, /^\/api\/devices/, /^\/api\/prompts/, /^\/api\/notifications/, /^\/api\/pass\/[^/]+\/view$/, /preview|quote|search/];

/** Is this finished request a change other screens should hear about? */
export function isChange(method: string, url: string, base: string, origin: string): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())) return false;
  let u: URL;
  try {
    u = new URL(url, origin);
  } catch {
    return false;
  }
  if (u.origin !== new URL(base || origin, origin).origin || !u.pathname.startsWith('/api/')) return false;
  return !QUIET.some((q) => q.test(u.pathname));
}

/** Called once at start-up. Every successful change made through the API raises the signal, whichever screen made it. */
export function watchChanges(base: string): void {
  const send = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const res = await send(input, init);
    const asked = input instanceof Request ? input : null;
    if (res.ok && isChange(init?.method ?? asked?.method ?? 'GET', asked?.url ?? String(input), base, window.location.origin)) notifyDataChanged();
    return res;
  };
  let left = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') left = Date.now();
    else if (left && Date.now() - left > AWAY_MS && navigator.onLine) notifyDataChanged();
  });
  window.addEventListener('online', () => notifyDataChanged());
}

/** Calls `reload` whenever data changes elsewhere. A reload that fails leaves the screen as it was. */
export function useDataChanged(reload: () => unknown): void {
  const latest = useRef(reload);
  useEffect(() => {
    latest.current = reload;
  }, [reload]);
  useEffect(() => {
    const fn = () => void Promise.resolve(latest.current()).catch(() => undefined);
    window.addEventListener(EVENT, fn);
    return () => window.removeEventListener(EVENT, fn);
  }, []);
}
