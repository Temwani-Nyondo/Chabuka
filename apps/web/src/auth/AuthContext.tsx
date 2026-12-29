import { createContext, useContext, useEffect, useState } from 'react';
import { googleDirectEnabled, nativeGoogleIdToken, startGoogleRedirect, takeGoogleRedirectResult } from '../lib/googleSignIn';
import { isNativeApp } from '../native/platform';
import { unregisterPush } from '../native/push';
import type { ReactNode } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { profileSchema } from '@chabuka/shared';
import { setMyPlace } from '../lib/place';
import type { Profile } from '@chabuka/shared';
import { rememberWorkspace } from '../lib/workspace';
import { supabase } from '../lib/supabase';

interface AuthValue {
  loading: boolean;
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  sportsCount: number;
  needsOnboarding: boolean;
  signInWithPassword: (email: string, password: string, captchaToken?: string) => Promise<void>;
  signInWithOAuth: (provider: 'facebook' | 'google') => Promise<void>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  /** Set when coming back from Google's chooser failed; the sign-in form shows it. */
  googleReturnError: string | null;
}

const AuthContext = createContext<AuthValue | null>(null);

export const SIGNED_OUT_KEY = 'chabuka-signed-out';

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

async function fetchProfile(userId: string): Promise<{ profile: Profile | null; sportsCount: number }> {
  if (!supabase) return { profile: null, sportsCount: 0 };
  // A read that fails is not an empty profile: asking again keeps a set-up player out of "set up your profile".
  let { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
  for (const wait of [1000, 3000, 6000]) {
    if (!error) break;
    await new Promise((r) => setTimeout(r, wait));
    ({ data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle());
  }
  let profile: Profile | null = null;
  if (data) {
    const parsed = profileSchema.safeParse(data);
    if (parsed.success) profile = parsed.data;
  }
  setMyPlace(profile?.country_code, profile?.time_zone);
  const { count } = await supabase
    .from('user_sports')
    .select('sport_id', { count: 'exact', head: true })
    .eq('user_id', userId);
  return { profile, sportsCount: count ?? 0 };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [sportsCount, setSportsCount] = useState(0);
  const [googleReturnError, setGoogleReturnError] = useState<string | null>(null);

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    // getSession and the listener's first event both report the same session at start-up, and every token refresh
    // reports it again: the profile is only (re)loaded when the signed-in user changes or their account changed.
    let loadedFor: string | null | undefined;
    // A new user is only announced once their profile is in, so nothing mistakes "still loading" for "not set up".
    let ready = false;
    let latest: Session | null = null;
    const load = async (s: Session | null, force = false) => {
      latest = s;
      const uid = s?.user?.id ?? null;
      if (!force && uid === loadedFor) {
        if (ready) setSession(s);
        return;
      }
      if (uid !== loadedFor) ready = false;
      loadedFor = uid;
      if (s?.user) {
        const { profile: p, sportsCount: n } = await fetchProfile(s.user.id);
        if (cancelled || loadedFor !== uid) return;
        setProfile(p);
        setSportsCount(n);
      } else {
        setMyPlace();
        setProfile(null);
        setSportsCount(0);
      }
      if (cancelled) return;
      ready = true;
      setSession(latest);
      setLoading(false);
    };
    // Back from Google's chooser (see startGoogleRedirect): hand the ID token to Supabase to check.
    // The loading screen stays up until the token is checked, so the sign-in form does not flash first.
    const sb = supabase;
    const back = takeGoogleRedirectResult();
    if (back && 'error' in back) setGoogleReturnError(back.error);
    const exchanged =
      back && 'token' in back
        ? sb.auth.signInWithIdToken({ provider: 'google', token: back.token, nonce: back.nonce }).then(({ error }) => {
            if (error && !cancelled) setGoogleReturnError('Google sign-in could not be completed. Try again, or use your email.');
          })
        : Promise.resolve();
    void exchanged
      .then(() => sb.auth.getSession())
      .then(({ data }) => {
        void load(data.session);
      });
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, s) => {
      void load(s, event === 'USER_UPDATED');
    });
    // A sign-in ended elsewhere (signed out everywhere, password changed) still looks alive here until its token runs
    // out, while every request is refused. Ask on opening and on coming back, and drop it so the login page shows.
    const checkStillSignedIn = async () => {
      if (document.visibilityState !== 'visible') return;
      const { data } = await sb.auth.getSession();
      if (!data.session) return;
      const { error } = await sb.auth.getUser();
      // 401 and 403 mean the server no longer accepts it. Anything else (no signal) leaves them signed in.
      if (error && (error.status === 401 || error.status === 403)) await sb.auth.signOut({ scope: 'local' });
    };
    const onVisible = () => void checkStillSignedIn().catch(() => undefined);
    onVisible();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      subscription.unsubscribe();
    };
  }, []);

  const refreshProfile = async () => {
    if (!session?.user) return;
    const { profile: p, sportsCount: n } = await fetchProfile(session.user.id);
    setProfile(p);
    setSportsCount(n);
  };

  // Social sign-in through Supabase Auth's built-in providers. No custom
  // OAuth code anywhere: the App ID/secret live in Supabase settings.
  // Password sign-in sends no email, so Supabase's email rate limits
  // never apply. This is the scalable path for real users.
  const signInWithPassword = async (email: string, password: string, captchaToken?: string) => {
    if (!supabase) throw new Error('Supabase is not configured.');
    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
      options: captchaToken ? { captchaToken } : undefined,
    });
    if (error) throw error;
  };

  // The provider sends people back to /login, where AuthForm routes them on
  // (onboarding, the page they came from, or a pending invite).
  const signInWithOAuth = async (provider: 'facebook' | 'google') => {
    if (!supabase) throw new Error('Supabase is not configured.');
    // Google on Chabuka's own page first (the chooser names Chabuka's site, not Supabase's); the redirect below when
    // that isn't set up or the person closes it. See lib/googleSignIn.ts.
    if (provider === 'google' && isNativeApp()) {
      const idToken = await nativeGoogleIdToken();
      if (idToken) {
        const { error } = await supabase.auth.signInWithIdToken({ provider: 'google', token: idToken });
        if (error) throw error;
        return;
      }
      throw new Error('Google sign-in did not finish. Try again, or use your email.');
    }
    // On the website: Google's account chooser by redirect, back to Chabuka's own /login (takeGoogleRedirectResult
    // finishes it), so Google never names Supabase's address. Supabase's own redirect below only runs when the
    // Google client is not configured in this build.
    if (provider === 'google' && googleDirectEnabled()) {
      await startGoogleRedirect();
      return;
    }
    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${window.location.origin}/login`,
        // Always let people pick the account. Without this Google silently
        // reuses whichever account the browser is signed into.
        ...(provider === 'google' ? { queryParams: { prompt: 'select_account' } } : {}),
      },
    });
    if (error) throw error;
  };

  const signOut = async () => {
    if (!supabase) return;
    // A deliberate sign-out lands on the login page without a "come back to"
    // target; ProtectedRoute reads this flag.
    try {
      sessionStorage.setItem(SIGNED_OUT_KEY, '1');
    } catch {
      // Storage blocked: the login page still works, it just remembers the last page.
    }
    await unregisterPush(session?.access_token).catch(() => undefined);
    // The next person on this device starts on their own Home, not in this one's school or venue.
    rememberWorkspace(null);
    // This device only: signing out on a shared phone must not sign the person out everywhere.
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) throw error;
  };

  const user = session?.user ?? null;
  // A name and an area are all it takes to start: sports are asked for later (Today nudges until some are picked), so
  // someone who came from an invite, or a parent, is not stopped by a sports list.
  const needsOnboarding = user !== null && (!profile || !profile.name || !profile.area);

  return (
    <AuthContext.Provider
      value={{ loading, session, user, profile, sportsCount, needsOnboarding, signInWithPassword, signInWithOAuth, signOut, refreshProfile, googleReturnError }}
    >
      {children}
    </AuthContext.Provider>
  );
}
