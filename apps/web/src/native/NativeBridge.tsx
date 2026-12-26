import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { GOOGLE_CLIENT_ID } from '../lib/googleSignIn';
import { isNativeApp } from './platform';
import { registerPush } from './push';

// Wires the Android app to the site. Mounted once. Does nothing in a normal browser.
//  - the phone's back button walks back through pages, then leaves the app
//  - links to Chabuka (court codes, invites, match pages, TV) open inside the app
//  - the status bar matches the page
//  - navigator.share works (Android web views do not have it, the site calls it in many places)
//  - push: after sign-in, the device registers for notifications; tapping one opens its page
export default function NativeBridge() {
  const navigate = useNavigate();
  const { session } = useAuth();
  const accessToken = session?.access_token;

  const go = (target: string) => {
    try {
      const url = new URL(target, window.location.origin);
      if (url.origin !== window.location.origin) return;
      navigate(url.pathname + url.search + url.hash, { replace: false });
    } catch {
      // Not a link we understand: ignore it.
    }
  };

  useEffect(() => {
    if (!isNativeApp()) return;
    const cleanups: (() => void)[] = [];
    let stopped = false;
    void (async () => {
      const [{ App }, { StatusBar, Style }, { Share }] = await Promise.all([
        import('@capacitor/app'),
        import('@capacitor/status-bar'),
        import('@capacitor/share'),
      ]);
      if (stopped) return;
      const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      StatusBar.setBackgroundColor({ color: dark ? '#141414' : '#ffffff' }).catch(() => undefined);
      StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }).catch(() => undefined);

      // Web Share is missing in Android web views; give the site the same call, backed by the phone's share sheet.
      if (typeof navigator.share !== 'function') {
        Object.defineProperty(navigator, 'share', {
          configurable: true,
          value: async (data: ShareData) => {
            await Share.share({ title: data.title, text: data.text, url: data.url, dialogTitle: 'Share' });
          },
        });
      }

      try {
        const { SocialLogin } = await import('@capgo/capacitor-social-login');
        if (GOOGLE_CLIENT_ID) await SocialLogin.initialize({ google: { webClientId: GOOGLE_CLIENT_ID } });
      } catch {
        // Google sign-in falls back to the redirect.
      }

      const back = await App.addListener('backButton', ({ canGoBack }) => {
        if (canGoBack || window.history.length > 1) window.history.back();
        else void App.exitApp();
      });
      const open = await App.addListener('appUrlOpen', (e) => go(e.url));
      cleanups.push(() => void back.remove(), () => void open.remove());
    })();
    return () => {
      stopped = true;
      cleanups.forEach((c) => c());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isNativeApp() || !accessToken) return;
    let stop: (() => void) | undefined;
    let cancelled = false;
    void registerPush(accessToken, go).then((s) => {
      if (cancelled) s();
      else stop = s;
    });
    return () => {
      cancelled = true;
      stop?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken]);

  return null;
}
